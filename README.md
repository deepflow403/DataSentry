# DataSentry 数据哨兵

> **Browser Passive Security Inspector** — 浏览器侧敏感信息被动发现助手

DataSentry 是一款 Chrome 浏览器扩展，在你日常浏览网页的过程中，**被动地**检测页面中可能暴露的敏感信息。

不同于主动扫描器，DataSentry 不发送任何探测请求，只观察你浏览的页面、你的浏览器发出的请求和收到的响应——一切都发生在浏览器本地。

---

## 功能特性

- **全链路数据采集** — 覆盖 DOM / Fetch / XHR / Beacon / WebSocket / Request Headers / Response Headers 七维数据源
- **三级检测规则体系** — 核心规则（身份证、手机号、邮箱等）默认开启；高级规则（云服务密钥、Token）默认关闭；支持用户自定义正则
- **实时 Badge 计数** — 浏览器工具栏图标显示当前页面的命中计数
- **交互式 Popup** — 按 URL 和类型分组展示检测结果，支持搜索、筛选、展开详情
- **多格式导出** — JSON / CSV / Markdown / HTML 四种格式导出检测报告
- **自定义正则引擎** — 支持用户添加自定义检测规则，带实时验证测试
- **双模式设计** — 普通模式（默认）覆盖 90%+ 场景；高级模式（webRequest）提供 HTTP 头部和 Set-Cookie 检测
- **零数据出站** — 所有检测在浏览器本地完成，不向任何服务器发送数据

---

## 核心截图

### Popup 命中详情

![Popup Detail](screenshots/popup-detail.png)

### Options 配置页面

| 页面一 | 页面二 | 页面三 |
|:---:|:---:|:---:|
| ![Options-1](screenshots/options-1.png) | ![Options-2](screenshots/options-2.png) | ![Options-3](screenshots/options-3.png) |

---

## 安装方式

### 开发者模式加载（当前）

```bash
git clone https://github.com/deepflow403/DataSentry.git
```

1. 打开 Chrome 浏览器，访问 `chrome://extensions`
2. 开启右上角的"开发者模式"
3. 点击"加载已解压的扩展程序"
4. 选择项目目录

### Chrome Web Store

*（待发布）*

---

## 使用方法

1. **安装扩展后**，工具栏出现 DataSentry 图标（盾牌）
2. **浏览任意网页**，扩展自动开始被动检测。每发现一条敏感信息，图标上的 Badge 数字 +1
3. **点击图标** 打开 Popup，查看当前页面的所有检测命中
4. **点击命中条目** 展开详情，查看匹配值、数据来源、上下文
5. **使用筛选器** 按类型（身份证/密钥/Token...）、来源（DOM/Fetch/XHR...）快速定位
6. **导出报告** 点击 Export 按钮，选择格式导出当前页面的检测结果

### Options 配置页

右键工具栏图标 → 选项，或 Popup 右上角齿轮按钮：

- **规则管理**：开启/关闭核心规则和高级规则
- **自定义规则**：添加自己的正则检测规则，实时测试验证
- **排除域名**：添加不需要检测的域名（支持通配符）
- **数据存储**：配置存储模式（完整值 / 仅元数据）和保留时间
- **高级网络检测**：开启 webRequest 模式以检测 HTTP 头部和 Set-Cookie
- **外观主题**：切换 VSCode Dark+ / Terminal Green 主题

---

## 检测规则体系

### 核心规则（Core）— 默认开启

| 规则 | 检测目标 | 示例 |
|------|----------|------|
| 身份证号 | 中国公民身份证号码 | `110101199001011234` |
| 手机号 | 中国手机号码 | `13800138000` |
| 邮箱 | 电子邮箱地址 | `user@example.com` |
| 车牌号 | 中国机动车号牌 | `京A12345` |
| 内网 IP | 私有网络 IP 地址 | `192.168.1.1` |
| JWT Token | JSON Web Token | `eyJhbGciOiJIUzI1NiJ9...` |

### 高级规则（Advanced）— 默认关闭

| 规则 | 检测目标 | 示例 |
|------|----------|------|
| AWS Access Key | AWS 访问密钥 | `AKIAIOSFODNN7EXAMPLE` |
| 阿里云 AccessKey | 阿里云访问密钥 | `LTAI5t8SbZLwExample` |
| 腾讯云 SecretId | 腾讯云密钥 ID | `AKIDxxxxxExamplexxxxxxxxxxxxxx` |
| GitHub Token | GitHub 个人访问令牌 | `ghp_xxxxxxxxxxxxxxxxxxxx` |
| GitLab Token | GitLab 个人访问令牌 | `glpat-xxxxxxxxxxxxxxxx` |
| 私钥 | RSA/EC/DSA 私钥 | `-----BEGIN RSA PRIVATE KEY-----` |

### 自定义规则（Custom）— 用户添加

支持用户通过 Options 页面添加自定义正则规则，提供实时输入测试验证。

---

## 架构设计

```
MAIN World                  ISOLATED World            Background SW
─────────────────     ────────────────────     ────────────────────
content-hooks.js    →   content.js            →  background.js
  fetch XHR Beacon       detector.js             命中去重
  WebSocket DOM          rules.js                Badge 计数
  postMessage            config.js               session 持久化
                                                  Popup 转发
```

详细架构说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

---

## 数据流

```
网页浏览
   │
   ▼
MAIN World (content-hooks.js)
  │ Hook: fetch / XHR / Beacon / WebSocket / DOM
  │
  ▼ [window.postMessage]
ISOLATED World (content.js)
  │ 验证数据 → 调用 detector.matchAll() → 聚合命中
  │
  ▼ [chrome.runtime.sendMessage]
Background SW (background.js)
  │ 去重 → 存储 → 更新 Badge → 转发 Popup
  │
  ▼ [chrome.runtime.connect]
Popup (popup.js)
  搜索 / 筛选 / 导出
```

---

## 双模式说明

### 普通模式（默认）

- 覆盖：DOM + Fetch + XHR + Beacon + WebSocket
- 权限：`storage` + `activeTab`
- 启动：安装即用

### 高级模式（可选）

- 覆盖：普通模式 + 请求头 + 响应头 + Set-Cookie
- 权限：需额外授予 `webRequest` 权限
- 启动：Options → 开启"高级网络检测"

> 设计动机：webRequest 触发 Chrome "读取所有网站数据"权限警告。设为可选后，大多数用户可使用普通模式而不被权限警告干扰。

---

## 隐私与安全

- **零外部网络请求** — DataSentry 不向任何服务器发送数据
- **无分析/无遥测/无跟踪** — 不集成任何第三方 SDK
- **本地处理** — 所有检测在浏览器本地完成
- **TabId 隔离** — 不同标签页的检测结果互不可见
- **开源自审** — 所有代码可供审查，无隐藏行为

威胁模型详见 [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md)。
已知限制见 [docs/LIMITATIONS.md](docs/LIMITATIONS.md)。

---

## 权限说明

| 权限 | 用途 |
|------|------|
| `storage` | 保存用户配置和 Session 数据 |
| `activeTab` | 显示工具栏 Badge 计数 |
| `webRequest`（可选） | 高级模式下的 HTTP 头部检测 |
| `host_permissions` | 向网页注入内容脚本 |

---

## 技术栈

- Chrome Extension Manifest V3
- 纯 JavaScript（无框架依赖）
- Service Worker + Content Scripts（MAIN + ISOLATED World）
- chrome.storage API

---

## Roadmap

- [ ] v1.0 稳定版（API 冻结 + 完整测试）
- [ ] 英文语言支持（i18n）
- [ ] 更多检测规则（国际手机号、SSN、护照号等）
- [ ] 检测规则热更新机制
- [ ] 导出功能增强（报告模板）
- [ ] 身份号校验码验证模块
- [ ] CI/CD 发布流程

---

## 项目背景

DataSentry 是一个由 Claude AI（Anthropic）辅助开发的 Vibe Coding 实践项目。从 2026 年 6 月 12 日到 6 月 15 日，4 天内完成了从零到 v0.4.0 的完整迭代。

项目定位不是商业产品，而是一个展示 AI 辅助开发可能性、分享 Chrome Extension 安全编程经验的开源项目。

---

## License

[Apache-2.0](LICENSE)

---

## 相关文档

| 文档 | 说明 |
|------|------|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 系统架构设计详解 |
| [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) | 安全威胁模型 |
| [docs/LIMITATIONS.md](docs/LIMITATIONS.md) | 已知限制与设计取舍 |
| [CHANGELOG.md](CHANGELOG.md) | 版本发布日志 |
| [SECURITY.md](SECURITY.md) | 安全审计报告 |
