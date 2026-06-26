# DataSentry 架构设计

> 版本：v0.4.0 | 最后更新：2026-06-26

---

## 概述

DataSentry 采用**三层次架构**，从页面数据采集到用户展示，经过三个隔离层：

```
展示与配置层  ── Popup / Options (用户界面)
       │ chrome.runtime (IPC)
后台处理层    ── Background Service Worker (去重/计数/存储/转发)
       │ chrome.runtime (IPC)
       ├── 检测引擎层  ── ISOLATED World (content.js + detector.js)
       │       │ window.postMessage
       │       └── MAIN World (content-hooks.js) ── 数据采集
       │
       └── webRequest 监听器 (Background SW, 高级模式)
```

---

## 双世界架构

### 背景：Chrome MV3 的 Content Script 隔离模型

Chrome Manifest V3 定义了两种 Content Script 执行世界：

| 世界 | 执行环境 | chrome.* API | 页面 JS 对象 |
|------|----------|-------------|-------------|
| **MAIN** | 与页面共享 JS 上下文 | ❌ 不能 | ✅ 完全访问（可 Hook） |
| **ISOLATED** | 独立 JS 上下文 | ✅ 能 | ❌ 不能直接访问 |

DataSentry 利用这一隔离模型，实现了**安全与功能的平衡**。

### MAIN World（content-hooks.js）

**职责**：在页面 JavaScript 运行时中植入 Hook，拦截网络请求数据。

**具体实现**：

- **fetch() Hook** — 覆写 `window.fetch`，捕获请求 URL、method、body
- **XMLHttpRequest Hook** — 覆写 `XMLHttpRequest.prototype.open/send`，捕获 AJAX 请求
- **sendBeacon Hook** — 覆写 `navigator.sendBeacon`，捕获 Beacon 上报
- **WebSocket Hook** — 覆写 `WebSocket` 构造函数和 `send()` 方法，捕获 WebSocket 连接和消息
- **MutationObserver** — 监听 DOM 树变化，实现增量文本检测

**限制**：无法访问 `chrome.*` API，检测结果需通过 `window.postMessage` 传递给 ISOLATED World。

### ISOLATED World（content.js + lib/*）

**职责**：接收 MAIN World 采集的数据，执行检测引擎，将结果上报至 Background。

**具体实现**：

- 通过 `window.addEventListener('message')` 接收来自 MAIN World 的数据
- 调用 `lib/detector.js` 的 `match()` / `matchAll()` 执行正则匹配
- 通过 `chrome.runtime.sendMessage` 将检测命中（Hit）上报到 Background
- 执行 DOM 文本初始扫描（页面加载完成后扫描全 DOM）

**安全优势**：ISOLATED World 不被页面 JS 干扰，检测逻辑和上报通道受到 Chrome 保护。

---

## 数据流设计

```
用户浏览网页
  │
  ▼
MAIN World (content-hooks.js)
  ├── fetch()     ── 拦截 URL + Body
  ├── XHR         ── 拦截 Method + URL + Request Body
  ├── Beacon      ── 拦截 URL + Data
  ├── WS          ── 拦截 URL + Message
  └── DOM         ── MutationObserver
  │
  │  window.postMessage({source: '__datasentry_detect__', ...})
  ▼
ISOLATED World (content.js)
  1. 接收 message 事件
  2. 验证 source 和数据格式
  3. 提取文本 → detector.matchAll()
  4. 聚合检测命中
  5. chrome.runtime.sendMessage()
  │
  │  chrome.runtime.sendMessage
  ▼
Background SW (background.js)
  1. 接收命中数据
  2. TabId 隔离存储
  3. 去重（同 tab + 同 text + 同 type）
  4. 更新内存 Map
  5. chrome.storage.session 持久化
  6. chrome.action.setBadgeText()
  7. 转发到 Popup（长连接）
  8. 自动清理（24h TTL / 5000 上限）
  │
  │  chrome.runtime.connect
  ▼
Popup (popup.js)
  - 实时接收新命中
  - 按 URL 分组聚合
  - 搜索 / 筛选
  - 多格式导出（JSON / CSV / MD / HTML）
```

---

## 双模式架构

DataSentry 设计了两种运行模式，用户可在 Options 页面切换。

### 普通模式（默认）

| 维度 | 说明 |
|------|------|
| 数据来源 | DOM + Fetch + XHR + Beacon + WebSocket |
| 权限需求 | `storage` + `activeTab` + host_permissions |
| 工作方式 | Content Script 在页面运行时注入 Hook |
| 覆盖场景 | 90%+ 的敏感信息泄露场景 |

### 高级模式（webRequest）

| 维度 | 说明 |
|------|------|
| 数据来源 | 普通模式 + 请求头 + 响应头 + Set-Cookie |
| 权限需求 | 普通模式 + `webRequest` 权限 |
| 工作方式 | Background SW 注册 webRequest 监听器 |
| 覆盖场景 | 深度头部检测、HttpOnly Cookie |

高级模式数据流：

```
用户请求 → Browser → Server
                │
     chrome.webRequest.onBeforeSendHeaders
                │
         Background SW 扫描请求头
                │
     chrome.webRequest.onHeadersReceived
                │
         Background SW 扫描响应头（含 Set-Cookie）
                │
         存入 hitsMap (tabId 隔离)
                │
         更新 Badge / 转发 Popup
```

### 为什么设计双模式

1. **权限最小化**：webRequest API 在安装时触发"读取所有网站数据"警告。将其设为可选后，大多数用户可以使用普通模式而无需接受此警告。
2. **安全隔离**：Set-Cookie 检测涉及 HttpOnly Cookie，需要更高的安全处理标准。仅在 Background 中处理，不经由 Content Script 或 postMessage 传递。
3. **性能考虑**：webRequest 监听所有请求，在高流量页面有性能开销。普通模式只在 Content Script 层面采集数据，性能影响更小。

---

## 检测引擎

### detector.js

核心匹配函数：

```
match(text, rule) → { matched, type, value, start, end }
  - 对单条文本执行单条规则的匹配
  - 返回匹配位置（start/end），用于高亮显示

matchAll(text, rules) → Hit[]
  - 对单条文本执行所有激活规则的批量匹配
  - 合并重叠匹配（取更详细的结果）
  - 自动去重后返回
```

匹配流程：

```
输入文本 + 激活规则列表
  → 遍历每条规则
    → 规则.pattern.test(文本) ?
      ├── 否 → 跳过
      └── 是 → 提取匹配值 + 类型 + 位置
  → 合并重叠匹配（优先保留更长匹配）
  → 去重（相同文本 + 相同类型 → 合并）
  → 返回 Hit[] 数组
```

### rules.js — 三级规则体系

```
核心规则 (core) — 默认开启
├── id_card     : 身份证号码
├── phone       : 手机号码
├── email       : 电子邮箱
├── plate       : 车牌号
├── ip_internal : 内网 IP 地址
└── jwt         : JWT Token

高级规则 (advanced) — 默认关闭
├── aws_key     : AWS Access Key
├── aliyun_key  : 阿里云 AccessKey
├── tencent_key : 腾讯云 SecretId
├── github_token: GitHub Personal Access Token
├── gitlab_token: GitLab Personal Access Token
└── private_key : RSA/EC/DSA 私钥

自定义规则 (custom) — 用户添加
└── 用户定义的正则表达式，存储于 chrome.storage.sync
```

规则数据格式：

```javascript
{
  id: 'id_card',           // 唯一标识
  type: 'id_card',         // 类型标签
  label: '身份证号码',     // 显示名称
  pattern: /\d{17}[\dXx]/, // 正则表达式
  severity: 'high',        // 严重级别: low | medium | high
  group: 'core'            // 所属分组: core | advanced | custom
}
```

### config.js — 配置管理

- 所有用户配置存储在 `chrome.storage.sync` 中
- 默认配置包括：排除域名列表、启用规则列表、存储模式、主题等
- 配置变更时通过 `chrome.runtime.sendMessage` 通知所有 Content Script

---

## 状态管理

### Background SW 状态

```
hitsMap (内存)
  └── Map<tabId, Hit[]>
       ├── tabId_1: [Hit, Hit, ...]
       ├── tabId_2: [Hit, Hit, ...]
       └── ...

chrome.storage.session (持久化)
  └── hits_<tabId>: Hit[]  (SW 重启后恢复)
```

### 自动清理策略

| 策略 | 值 | 说明 |
|------|-----|------|
| TTL | 24 小时 | 超过 24h 的命中自动清除 |
| 单 Tab 上限 | 5000 条 | 防止存储溢出 |

### 数据生命周期

```
采集 (Content Script)
  → 上报 (chrome.runtime)
    → 去重存储 (Background, 内存 + session)
      → 展示 (Popup, 长连接推送)
        → 自动清理 (24h TTL)
```

---

## 权限架构

| 权限 | 用途 | 必需性 |
|------|------|--------|
| `storage` | 存储用户配置 + Session 数据持久化 | 必需 |
| `activeTab` | 当前标签页 Badge 计数 | 必需 |
| host_permissions | Content Script 注入 + webRequest（高级模式） | 必需 |
| `webRequest`（可选） | 请求/响应头扫描、Set-Cookie 检测 | 仅高级模式 |

> 注意：`webRequest` 权限在安装时不请求，用户在启用"高级网络检测"时，通过 `chrome.permissions.request()` 运行时获取。

---

## 文件职责对照

| 文件 | 所属层 | 职责 |
|------|--------|------|
| `content-hooks.js` | MAIN World | Hook fetch/XHR/Beacon/WS/DOM |
| `content.js` | ISOLATED World | 接收数据、DOM 扫描、调用检测引擎、上报 |
| `lib/config.js` | ISOLATED World | 配置读写 |
| `lib/rules.js` | 共享 | 规则定义 |
| `lib/detector.js` | 共享 | 正则匹配引擎 |
| `background.js` | Background | 去重、存储、Badge、转发 |
| `popup/popup.js` | Popup | 结果展示、筛选、导出 |
| `options/options.js` | Options | 规则管理、配置、自定义正则 |
