# DataSentry 威胁模型

> 版本：v0.4.0 | 最后更新：2026-06-26

---

## 概述

DataSentry 是一个浏览器侧被动敏感信息检测工具。本文件详细说明其安全边界、能力范围和信任模型。

在安全工具的设计中，一个核心问题是：**如果被检测的页面是恶意的，会发生什么？**

本文件回答了这个问题。

---

## DataSentry 能做什么

基于已声明的权限，DataSentry 有权访问：

- 当前浏览页面的 **DOM 文本内容**（通过 Content Script 注入）
- 页面发起的 **Fetch/XHR/Beacon 请求的 URL 和 Body**（通过 MAIN World Hook）
- **WebSocket 连接 URL 和收发消息**（通过构造函数 Hook）
- **HTTP 请求头和响应头**（在 webRequest 模式下）
- **Set-Cookie 值**（在 webRequest 模式下）

---

## DataSentry 不能做什么

### 架构性限制（不可突破）

| 限制 | 原因 | 影响 |
|------|------|------|
| 不能访问 HTTPS 请求的 request body | Chrome webRequest API 限制 | POST/PUT body 中的敏感信息不可见 |
| 不能读取非当前标签页的 DOM | Content Script 注入范围限制 | 只有用户浏览的页面被检测 |
| 不能拦截 Service Worker 内部的网络请求 | SW 运行在独立线程 | SW 发出的 fetch() 不可拦截 |
| 不能读取原生 WebSocket 二进制帧深层内容 | ArrayBuffer 编码限制 | 深层嵌套的二进制数据可能漏报 |
| 不能跨标签页访问数据 | TabId 隔离 | 不同标签页的检测结果完全隔离 |
| 不能修改网络请求或响应 | 纯只读监听器 | 不影响页面行为 |
| 不能访问 file:// 或 chrome:// 页面 | host_permissions 范围 | 仅限 http:// 和 https:// |
| 不能向外部服务器发送数据 | 架构根本设计 | 零出站 |

### 设计性限制（刻意不实现）

| 限制 | 原因 |
|------|------|
| 不进行身份证校验码验证 | 宁可误报不可漏报，追求覆盖而非精确 |
| 不实现 OCR 识别 | 需要外部库，偏离简单工具定位 |
| 不主动扫描（Active Scan） | 保持被动检测，不发送额外请求 |
| 不修改页面内容 | 只读监控，不干扰用户操作 |

---

## DataSentry 不会做什么

- 不会修改被检测页面的行为或 DOM 结构
- 不会阻止或修改任何网络请求
- 不会收集用户身份信息、浏览历史、书签等
- 不会发送遥测数据、分析数据或错误报告
- 不会在页面中插入广告、追踪代码或第三方脚本
- 不会修改浏览器设置（首页、搜索引擎、代理等）
- 不会将检测到的敏感数据传输给任何第三方

---

## 信任边界

DataSentry 定义了 4 个信任边界。边界越靠前，信任等级越低。

### Boundary 1: Web Page → MAIN World（content-hooks.js）

**信任等级：低**

```
恶意页面 ──► window.__datasentry_monitor  ──► postMessage ──► ISOLATED World
```

**攻击场景**：页面可以伪造 `window.postMessage` 数据，假装成 `__datasentry_detect__` 消息，向 MAIN World 注入虚假"检测结果"。

**缓解措施**：

1. **消息格式验证**：ISOLATED World 接收到消息后，严格验证数据结构、字段类型、值范围
2. **Source 标记**：每条消息必须携带 `source: '__datasentry_detect__'` 标识
3. **频率限制**：每秒最多处理 20 条消息，超出丢弃
4. **TabId 隔离**：检测结果按 TabId 隔离存储，伪造数据不影响其他标签页

**残余风险**：

- 单标签页的存储空间可能因大量伪造"命中"而耗尽（上限 5000 条/标签页）
- 无法 100% 区分真实数据和伪造数据（同源同框）

### Boundary 2: MAIN World → ISOLATED World（content.js）

**信任等级：中**

```
MAIN World ──► window.postMessage ──► ISOLATED World
```

**攻击场景**：MAIN World 传输的数据可能被页面篡改或伪造。

**缓解措施**：

- ISOLATED World **不依赖** MAIN World 提供的数据做安全决策（如权限判断、配置读取）
- 检测引擎运行在 ISOLATED World 中，其代码和配置不受 MAIN World 影响
- ISOLATED World 访问 `chrome.storage` 获取配置，不信任 MAIN World 的任何配置数据

**残余风险**：

- 如果 MAIN World 停止提供数据，ISOLATED World 丢失部分检测维度（但仍可通过 DOM 扫描检测）

### Boundary 3: Content Script → Background SW

**信任等级：高**

```
ISOLATED World ──► chrome.runtime.sendMessage ──► Background SW
```

该通信链路受 Chrome 浏览器内部 IPC 机制保护，不受页面 JS 影响。

- 消息走浏览器内部进程间通信（IPC）
- 页面代码无法监听或篡改 `chrome.runtime` 消息
- Background SW 可验证消息来源的 TabId

### Boundary 4: Background SW → Storage

**信任等级：高**

```
Background SW ──► chrome.storage.session / sync
```

Chrome 的 Storage API 提供加密存储：

- `chrome.storage.session`：SW 重启时自动清空 — 不持久保留检测结果
- `chrome.storage.sync`：仅存储用户配置（规则开关、排除域名等）— 不存储检测结果
- 敏感检测数据不会被持久化到磁盘

---

## 威胁场景分析

### T1: 恶意网页注入虚假敏感信息

**描述**：恶意网页故意在 DOM 中放置大量"身份证号"或"密钥"，制造大量检测命中，试图消耗或混淆检测结果。

**影响**：该 Tab 的检测数据被污染，但不影响其他 Tab。

**缓解**：
- TabId 隔离防止跨 Tab 影响
- 5000 条/标签页上限防止存储溢出
- Popup 显示时按 URL 分组，用户可识别来源

### T2: 恶意网页通过 postMessage 攻击 Content Script

**描述**：恶意网页通过 `window.postMessage` 发送大量或恶意格式的数据，试图引发 Content Script 崩溃或拒绝服务。

**影响**：该标签页的 Content Script 停止工作，不影响其他标签页。

**缓解**：
- 频率限制（20条/秒）
- try-catch 包裹所有 message 处理逻辑
- TabId 隔离限制影响范围

### T3: 恶意网页尝试利用检测规则进行 ReDoS

**描述**：精心构造的输入文本，利用正则表达式的回溯特性导致检测引擎挂起。

**影响**：仅影响当前标签页的检测线程。

**缓解**：
- 系统规则经过 ReDoS 审查（无嵌套量词、无重叠交替）
- 用户自定义规则在保存时可通过测试验证性能
- Content Script 的单线程模型天然防止 ReDoS 扩散到其他 Tab

### T4: 隐私泄露 — 扩展本身成为泄露通道

**描述**：恶意修改或假冒的扩展试图将检测到的敏感数据发送到外部服务器。

**影响**：数据泄露。

**缓解**（代码层面）：
- DataSentry 不包含任何 `fetch()`、`XMLHttpRequest`、`WebSocket` 连接到外部服务器的代码
- 不集成任何第三方 SDK、分析库、广告库
- 所有代码开源，可供审查

---

## 为什么所有检测在本地完成

1. **数据敏感度**：检测过程中处理的可能是身份证号、银行卡号、云密钥等高度敏感数据。将此类数据传输到外部服务器存在不可接受的泄露风险。

2. **计算能力充分**：正则匹配在客户端即可高效完成，不需要服务端算力。

3. **零信任原则**：用户不需要信任 DataSentry 作者或任何第三方服务器来安全处理其浏览数据。所有代码都在用户浏览器中运行，受 Chrome 沙箱保护。

4. **法律合规简化**：数据处理完全在用户终端，不涉及服务器端数据存储和处理，降低了合规复杂度。

---

## 总结

DataSentry 的安全模型建立在三个核心原则之上：

1. **纵深防御**：即使某一层被突破，其他层仍提供保护
2. **最小权限**：只请求当前模式必需的最小权限集
3. **默认安全**：高级功能默认关闭，用户知情后按需启用

这种设计确保 DataSentry 作为一个敏感信息检测工具，本身不会成为新的安全风险。
