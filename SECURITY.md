# DataSentry 安全审计与威胁模型

> 最后更新: 2026-06-13
> 审计版本: 0.4.0

---

## 架构概述

### 双世界通信模型

```
[MAIN world]         postMessage('*')      [ISOLATED world]
content-hooks.js     ──────────────────►   content.js
页面自身 JS                                  │ chrome.runtime.sendMessage
（不可信）                                     ▼
                                          background.js (SW)
                                               │ chrome.storage.session
                                               ▼
                                          popup (扩展上下文)
```

### 信任边界

| 边界 | 不可信侧 | 可信侧 |
|------|---------|--------|
| MAIN ↔ ISOLATED | 页面 JS + content-hooks.js | content.js |
| content.js ↔ background | content.js（部分可信） | background SW |
| popup ↔ background | popup（扩展页面） | background SW |

---

## 当前风险状态

| ID | 风险 | 等级 | 状态 | 说明 |
|:---|:-----|:----:|:----:|:-----|
| R1 | postMessage 来源伪造 | 🔴 高 | 已缓解 | 恶意页面可伪造 `__datasentry_detect__` 消息注入命中数据 |
| R2 | 配置注入关闭检测 | 🔴 高 | 已修复 | 过滤逻辑从 MAIN world 移至 ISOLATED world |
| M1 | 页面本就能看采集的数据 | 🟡 中 | 接受 | 设计固有，扩展不额外暴露 |
| M2 | 指纹探测 | 🟢 低 | 已修复 | `__DS_CONFIG` 已移除，`__datasentry` 接口已收紧 |
| L1 | ReDoS 风险 | 🟢 低 | 已修复 | 自定义规则 `matchAll` 增加 try-catch 保护 |

---

## R1：postMessage 来源伪造

### 风险描述

content.js 接收 `source='__datasentry_detect__'` 的 postMessage 后直接调用 `detector.match()` 并上报。恶意页面可以：

```javascript
window.postMessage({
    source: '__datasentry_detect__',
    payload: { text: '任意内容', type: 'response_body', url: 'https://bank.com/api', ... }
}, '*');
```

伪造数据直接进入扩展存储，与真实命中无法区分。

### 为什么无法完全修复

content-hooks.js 和页面 JS 同处 MAIN world，共享同一个 JavaScript 执行环境。任何在 MAIN world 生成的 token、存储的变量、DOM 属性，页面 JS 都可以读取。因此基于 shared-secret 的验证方案（如动态 Token）在此架构下无效。

### 已实施的缓解措施

1. **限流**（content.js `checkRateLimit`）：每秒最多处理 20 条 postMessage，防止数据淹没攻击（填满 5000 条上限）—— 2026-06-13
2. **Tab 隔离**：伪造数据只影响当前标签页，不跨 tab，刷新后可通过"清除"一键清理
3. **sender.tab 验证**（background.js）：Chrome 运行时填充 `sender.tab` 不可伪造

### 未修复的残余风险

- 单个标签页的存储上限可被攻击者耗尽
- 伪造数据与真实数据在 Popup 中无法区分

---

## R2：配置注入关闭检测（已修复）

### 修复前

Phase 15 引入了 `__DS_CONFIG`，在 content-hooks.js（MAIN world）中通过 `shouldReport()` 做数据源过滤。恶意页面可以：

```javascript
window.__DS_CONFIG = { enableDOM: false, enableFetch: false, enableXHR: false, enableWebSocket: false };
// → 扩展在当前页面完全失能
```

### 修复内容（2026-06-13）

| 文件 | 改动 |
|------|------|
| content-hooks.js | 移除 `shouldReport()`、`__DS_CONFIG`、配置 postMessage 监听器 |
| content.js | 移除 `injectConfigToMain()`，新增 `shouldProcessBySource()` |

**修复原理**：过滤逻辑从 MAIN world（不可信）移至 ISOLATED world（可信）。content-hooks.js 不再读取任何配置，只做纯粹的采集和上报。content.js 在收到 postMessage 后，用自己的 chrome.storage 配置（页面无法篡改）做数据源过滤。

### 数据流变化

```
修复前：
  content-hooks.js (MAIN, 不可信)
    → shouldReport() 读 __DS_CONFIG (页面可改写)
    → 决定是否 postMessage

修复后：
  content-hooks.js (MAIN, 不可信)
    → 无条件采集，无条件上报
    → 始终 postMessage
  content.js (ISOLATED, 可信)
    → 收到消息
    → shouldProcessBySource() 用 chrome.storage 配置过滤
    → 通过过滤的才 match → reportHits
```

---

## M1：数据泄露判定

### 结论

**当前已实现的所有 11 种数据源**（请求头/请求体/响应头/响应体/DOM/WS 发送/WS 接收），扩展**没有**让页面获取它本来看不到的数据：

| 数据 | 页面本就能看到？ |
|------|:---------------:|
| Authorization header | ✅ 页面自己设的 |
| Cookie（非 HttpOnly） | ✅ 页面 `document.cookie` 可读 |
| Cookie（HttpOnly） | ❌ 页面不可读，扩展也读不到 |
| JWT Token | ✅ 页面自己处理 |
| Private Key | ✅ 页面自己加载 |
| AccessKey | ✅ 页面自己在用 |
| Set-Cookie | ❌ 页面不可读，当前也未捕获 |

### 未来注意

启用 Set-Cookie 捕获（高级模式）时，此结论会改变。Set-Cookie 包含 HttpOnly Cookie，页面 JS 正常情况下无法读取。

---

## 高级模式安全模型（Phase 19 — webRequest 实现）

### 概述

Phase 19 实现了 `chrome.webRequest` 只读监控，将数据采集从 content script（双世界模型）扩展到 background Service Worker。新增三种 source 类型：

| source | Chrome API | 数据内容 |
|--------|-----------|----------|
| `request_meta` | `onBeforeRequest` | URL、HTTP 方法、请求类型 |
| `request_header_adv` | `onBeforeSendHeaders` | 完整请求头（含 Cookie、Authorization） |
| `response_header_adv` | `onHeadersReceived` | 完整响应头（含 Set-Cookie、Location） |

### 安全边界

```
[MAIN world]          [ISOLATED world]          [background SW] ← NEW
content-hooks.js ──►  content.js ──►            background.js
 不可信                部分可信                   可信（扩展上下文）
                                                  │
                                                  ├── webRequest onHeadersReceived
                                                  │      └── Set-Cookie 在此闭环
                                                  └── detector.match()
                                                         └── 隐私头仅在此检测
```

### 为什么 Set-Cookie 安全

Set-Cookie 响应头包含 HttpOnly Cookie，页面 JS 正常情况下无法读取。如果通过 content script 路径采集，存在以下风险：

1. **postMessage 泄露**：content-hooks.js（MAIN world）本就能读取响应头，但 Set-Cookie 若经 postMessage 传入 ISOLATED world，恶意页面可通过 `window.postMessage` 监听器截获
2. **MAIN world 污染**：即便只在 content-hooks.js 内部处理，页面 JS 也能读取该上下文中的任何变量

**解法：webRequest 回调在 background SW（扩展上下文）中执行，页面 JS 无法访问。**

### 已实施的安全措施

1. **全程闭环**：`webRequest` 的三个监听器全部注册在 background.js，Set-Cookie 等隐私头部只在此路径中被检测和存储，不经过任何 postMessage 或 content script（对应 SECURITY.md 中的 M1 风险更新）
2. **只读监听**：三个 listener 均不返回 `blockingResponse`，不修改请求/响应，不存在中间人注入风险
3. **source 隔离**：高级模式数据使用独立 source 类型（`request_header_adv` / `response_header_adv` / `request_meta`），dedupKey 包含 source 字段，与普通模式数据天然隔离
4. **权限可控**：`webRequest` 权限在 Options 页面通过 `chrome.permissions.request()` 获取，用户可随时关闭
5. **关闭即止**：关闭高级模式时，`unregisterWebRequestListeners()` 移除所有 listener，已存数据保留但不再新增
6. **单头截断**：`headersToString()` 对单条头部值截断 2KB，防止超大头滥用存储空间

### 残余风险

| ID | 风险 | 等级 | 说明 |
|:---|:-----|:----:|:-----|
| W1 | webRequest 权限更新时禁用扩展 | 🟡 中 | Manifest 中声明 `webRequest` 后，Chrome 在扩展更新时会自动禁用并弹权限提示。这是 Chrome 平台行为，无法避免。 |
| W2 | 无 `tabId` 的请求丢失 | 🟢 低 | Service Worker、扩展自身发出的请求 `tabId === -1`，被主动跳过。在扩展自身通信中可能存在敏感信息。 |
| W3 | request_meta 可能包含页面导航历史 | 🟢 低 | `request_meta` 存储每个请求的 URL，可能暴露用户访问历史。仅在用户明确启用高级模式后采集。 |

### M1 风险最新判定

Phase 19 的实现**部分改变了** M1 的风险判定：

| 数据 | 页面本就能看到？ | Phase 19 后 |
|------|:---------------:|:-----------:|
| Cookie（HttpOnly） | ❌ 页面不可读 | ✅ 现可通过 webRequest 捕获，仅在 background SW 中闭环 |
| Set-Cookie | ❌ 页面不可读 | ✅ 现可通过 webRequest 捕获，仅在 background SW 中闭环 |
| Cookie（非 HttpOnly） | ✅ 页面 `document.cookie` 可读 | 不变 |
| Authorization header | ✅ 页面自己设的 | 不变 |

**结论**：HttpOnly Cookie 和 Set-Cookie 是页面 JS 正常情况下无法读取的数据，扩展已能捕获。但捕获操作全程在可信的 background SW 中执行，不会通过 postMessage 传递给 MAIN/ISOLATED world，因此不会扩大页面本身的数据泄露面。

---

## 自定义规则 ReDoS 风险

### 风险

用户可能在 Options 页面输入复杂的正则表达式，导致 `String.matchAll()` 卡死。

### 当前状态

- 内置 16 条规则：全部使用字符类 + 固定量词，无嵌套量词或交替分组，安全
- 自定义规则：只在保存时校验能否 `new RegExp()` 编译，不校验执行性能

### 修复（2026-06-13）

在 `detector.js` 的 `match()` 函数中，对所有规则的 `matchAll` 调用增加异常捕获：

```javascript
try {
    matches = text.matchAll(rule.pattern);
} catch (e) {
    continue;  // 规则异常（如自定义 ReDoS）跳过，不影响其余规则
}
```

这样即使某条自定义规则导致灾难性回溯，也不会阻塞其余规则的检测。
