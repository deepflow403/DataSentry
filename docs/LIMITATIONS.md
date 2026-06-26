# DataSentry 已知限制

> 版本：v0.4.0 | 最后更新：2026-06-26

---

## 功能限制

### 1. HTTPS Request Body 不可见

Chrome 的 webRequest API（Manifest V3）不允许扩展读取 HTTPS 请求的 request body。

**影响**：通过 webRequest 模式无法检测 POST/PUT 请求体中的敏感信息。

**现有应对**：Content Script 在 MAIN World 中通过 Hook `fetch()` 和 `XMLHttpRequest` 捕获请求 body，覆盖了大多数场景。但以下情况仍不可见：

- Service Worker 内部发起的 `fetch()` 请求 body
- 原生 `HttpRequest`（非标准封装）的请求 body

### 2. Service Worker 网络请求不可捕获

现代 Web 应用大量使用 Service Worker。SW 运行在独立线程中，其内部发起的网络请求：

- 不经过 MAIN World 的 `fetch()` Hook（SW 有独立的全局作用域）
- 响应头可通过 webRequest（高级模式）读取
- 但请求 body 在 webRequest 中不可见（见上一条）

**影响**：PWA 和大量使用 SW 的应用可能出现检测盲区。

### 3. WebSocket 二进制帧

`content-hooks.js` 通过覆写 `WebSocket.send()` 捕获消息：

- 文本帧（Text Frame）完全可捕获
- 二进制帧（Binary Frame/Body）的字符串化依赖于 Blob/ArrayBuffer 的编码
- 深层嵌套的二进制内容可能无法被正则匹配覆盖

### 4. 跨域 Iframe

manifest.json 中设置了 `all_frames: true`，Content Script 会注入到所有 iframe 中：

- 同源 iframe：完全可检测
- 跨域 iframe：Content Script 注入成功，但 postMessage 通讯受跨域限制
- 每个 iframe 中的检测结果互相独立，按各自的 URL 分组

---

## 架构限制

### 1. Manifest V3 固有限制

MV3 相比 MV2 的主要约束：

| 项目 | MV3 | 影响 |
|------|-----|------|
| Background | Service Worker（非持久） | SW 可能因休眠丢失内存中的数据 |
| API 兼容 | 部分 MV2 API 移除 | 某些监听器需要额外配置（extraHeaders） |
| 远程代码 | 禁止 | 所有代码必须打包在扩展内 |
| 内容策略 | 严格 CSP | 不允许 `eval()` 等不安全操作 |

**DataSentry 的应对**：

- 使用 `chrome.storage.session` 在 SW 休眠前持久化检测数据
- SW 启动时从 Session Storage 恢复数据
- 内存 hitsMap 与 Session Storage 保持同步

### 2. webRequest 高级模式限制

即使启用了 webRequest 模式，仍存在以下限制：

- **仅可见 header，不可见 body**：如 HTTPS Request Body 不可见所述
- **仅限 Browser 发起的请求**：不捕获扩展自身发起的请求
- **请求头可能被截断**：某些敏感头部（如 Authorization）可能在 extraHeaders 模式下仍受限
- **不可修改**：DataSentry 只读，不阻止也不修改任何请求

### 3. MV3 下 content script 的 `run_at: document_start` 陷阱

- `content-hooks.js` 配置为 `run_at: document_start` 以尽早覆盖 `window.fetch`
- 但如果页面通过 `<script>` 在 head 中同步加载代码，可能在 Content Script 注入前已执行
- 这种情况下，初始的少量请求可能漏抓
- 后续请求通过原型链覆盖可以捕获

---

## 误报来源

DataSentry 的设计哲学是"宁可误报，不可漏报"，因此存在误报的可能。

| 误报类型 | 描述 |
|----------|------|
| **身份证格式误报** | 18 位数字字符串符合 ID 格式但非真实号码 |
| **Base64 误判 JWT** | 三段的 Base64 编码字符串可能误判为 JWT Token |
| **测试数据** | 页面代码中含有 `id: "110101199001011234"` 这样的测试数据 |
| **API 路径参数** | URL 中包含看似敏感的参数值 |
| **自定义正则过宽** | 用户编写的正则表达式匹配范围过大 |

**缓解方式**：

- 检测结果按类型分类，用户可快速定位真正关心的问题
- 支持按 Source（DOM/Fetch/XHR/...）筛选
- 支持搜索和关键词过滤
- 自定义正则支持实时测试验证

---

## 漏报来源

| 漏报类型 | 描述 |
|----------|------|
| **HTTPS Body** | POST 请求体中的敏感数据（见功能限制） |
| **SW 内部请求** | Service Worker 内部的 fetch() 请求 |
| **二进制传输** | Protobuf/MessagePack 编码的敏感数据 |
| **图片/扫码** | 二维码或截图中的敏感信息（无 OCR） |
| **算法验证** | 身份证校验码验证未实现，可能漏报格式不符但实质敏感的数据 |

---

## 设计取舍

以下是开发过程中经过权衡后的设计决策。

### 1. 为什么不用校验码验证身份证号？

**考虑过的方案**：对每一位 18 位数字执行身份证号校验码（ISO 7064:1983, MOD 11-2）计算。

**放弃原因**：

- 校验码验证增加计算开销（对大规模 DOM 扫描场景有影响）
- 正则 `/\d{17}[\dXx]/` 已能将大多数非身份证格式过滤掉
- 安全工具的设计原则：宁可误报不可漏报
- 如果有校验码验证，一个符合校验规则的测试数据被误报还是漏报？这不是完美的过滤

**结论**：不实现校验码验证是正确的取舍。

### 2. 为什么 webRequest 默认关闭？

**考虑过的方案**：安装时直接请求 webRequest 权限，默认开启头部检测。

**放弃原因**：

- Chrome 对 webRequest 权限显示"读取和更改您所有网站上的数据"的警告
- 对于只想做 DOM + API 检测的用户，这个警告是不必要的负担
- 头部检测（尤其是 Set-Cookie）属于深度检测场景，大多数用户不需要

**结论**：双模式设计（普通模式默认 + 高级模式按需）是正确的取舍。

---

## 版本规划中的改进方向

以下限制计划在后续版本中改进：

- [ ] 更精细的身份证号检测（校验码验证模块）
- [ ] 检测规则性能优化（减少大规模 DOM 扫描的卡顿）
- [ ] 更多预置检测规则（国际手机号格式、护照号码、SSN 等）
- [ ] 导出结果去重增强
- [ ] 检测规则热更新机制
