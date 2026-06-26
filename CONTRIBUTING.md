# Contributing

感谢你考虑为 DataSentry 做出贡献。

## 开发环境

- Chrome 浏览器（推荐最新稳定版）
- 在 `chrome://extensions` 中开启"开发者模式"
- 加载项目目录作为"已解压的扩展程序"

## 项目结构

```
DataSentry/
├── background.js       # Service Worker
├── content.js          # ISOLATED World content script
├── content-hooks.js    # MAIN World content script (Hook)
├── lib/
│   ├── config.js       # 配置管理
│   ├── rules.js        # 检测规则
│   └── detector.js     # 正则匹配引擎
├── popup/              # Popup UI
├── options/            # 设置页 UI
├── tests/              # 规则测试页
├── docs/               # 文档
└── assets/             # 图标
```

## 开发指南

### 新增检测规则

在 `lib/rules.js` 中添加规则定义：

```javascript
{
    id: 'my_rule',
    type: 'my_rule',
    label: '我的规则',
    pattern: /your-pattern/,
    severity: 'medium',
    group: 'core' // 或 'advanced'
}
```

### 代码风格

- 使用 `var`（项目现有约定，保持统一）
- 缩进使用 4 个空格
- 命名：变量 camelCase，常量 UPPER_CASE
- 不要引入外部依赖或第三方库

### 提交 Checklist

- [ ] 代码通过 `chrome://extensions` 加载无错误
- [ ] 新规则已通过 `tests/rule-test.html` 测试
- [ ] CHANGELOG.md 已更新
- [ ] 非 ASCII 字符串有注释说明

## 许可

本项目使用 Apache-2.0 许可。贡献代码即视为同意在相同许可下发布。
