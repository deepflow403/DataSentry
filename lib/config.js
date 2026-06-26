/**
 * DataSentry — 配置管理模块
 *
 * 统一封装 chrome.storage.sync 的读写逻辑，
 * 供 options.js、background.js、content.js 共享。
 * 依赖：在 manifest.json content_scripts 中优先注入。
 */

(function () {
    'use strict';

    // ── 默认配置 ──────────────────────────────────────────────
    var DEFAULT_SETTINGS = {
        excludedDomains: ['localhost', '127.0.0.1', 'bank.example.com'],
        enabledRules: {
            // 核心规则（默认启用）
            id_card: true,
            phone: true,
            email: true,
            plate: true,
            internal_ip: true,
            jwt: true,
            // 高级规则（默认关闭）
            aws_access_key: false,
            aliyun_access_key: false,
            tencent_secret_id: false,
            github_token: false,
            gitlab_token: false,
            private_key: false
        },
        storageMode: 'full',          // 'full' | 'meta'
        maxHitsPerTab: 5000,
        maxAgeHours: 24,
        // 检测范围（按数据源控制）
        enableDOM: true,              // DOM 文本检测
        enableFetch: true,            // Fetch 全阶段（请求头/体 + 响应头/体）
        enableXHR: true,              // XHR 全阶段（请求头/体 + 响应头/体）
        enableWebSocket: true,        // WebSocket 发送 + 接收
        enableContext: true,          // 是否保存命中上下文
        contextLength: 50,            // 上下文截取长度（字符）
        enableAdvancedMode: false,    // 高级网络检测（webRequest 只读监控）
        customRules: [],              // 自定义规则数组
        theme: 'vscode-dark'          // 主题: 'vscode-dark' | 'terminal-green'
    };

    var SETTINGS_KEY = 'datasentry_settings';

    /**
     * 获取用户配置（合并默认值）
     * @param {Function} callback — function(settings)
     */
    function getSettings(callback) {
        try {
            chrome.storage.sync.get(SETTINGS_KEY, function (items) {
                var saved = items[SETTINGS_KEY] || {};
                var merged = mergeDefaults(saved);
                if (callback) callback(merged);
            });
        } catch (e) {
            // storage 不可用时返回默认值
            if (callback) callback(deepClone(DEFAULT_SETTINGS));
        }
    }

    /**
     * 保存用户配置
     * @param {Object} settings — 完整的配置对象
     * @param {Function} callback — function(success)
     */
    function saveSettings(settings, callback) {
        try {
            chrome.storage.sync.set({ [SETTINGS_KEY]: settings }, function () {
                if (callback) callback(true);
            });
        } catch (e) {
            if (callback) callback(false);
        }
    }

    /**
     * 重置为默认配置
     * @param {Function} callback
     */
    function resetSettings(callback) {
        saveSettings(deepClone(DEFAULT_SETTINGS), callback);
    }

    // ── 内部辅助 ──────────────────────────────────────────────

    function mergeDefaults(saved) {
        var result = deepClone(DEFAULT_SETTINGS);

        if (saved.excludedDomains && Array.isArray(saved.excludedDomains)) {
            result.excludedDomains = saved.excludedDomains;
        }
        if (saved.enabledRules && typeof saved.enabledRules === 'object') {
            for (var key in result.enabledRules) {
                if (typeof saved.enabledRules[key] === 'boolean') {
                    result.enabledRules[key] = saved.enabledRules[key];
                }
            }
        }
        if (saved.storageMode === 'full' || saved.storageMode === 'meta') {
            result.storageMode = saved.storageMode;
        }
        if (typeof saved.maxHitsPerTab === 'number' && saved.maxHitsPerTab > 0) {
            result.maxHitsPerTab = saved.maxHitsPerTab;
        }
        if (typeof saved.maxAgeHours === 'number' && saved.maxAgeHours > 0) {
            result.maxAgeHours = saved.maxAgeHours;
        }
        if (typeof saved.enableContext === 'boolean') {
            result.enableContext = saved.enableContext;
        }
        if (typeof saved.contextLength === 'number' && saved.contextLength > 0) {
            result.contextLength = saved.contextLength;
        }

        // ── 检测范围：新字段名（优先级高） ──
        if (typeof saved.enableDOM === 'boolean') {
            result.enableDOM = saved.enableDOM;
        }
        if (typeof saved.enableFetch === 'boolean') {
            result.enableFetch = saved.enableFetch;
        }
        if (typeof saved.enableXHR === 'boolean') {
            result.enableXHR = saved.enableXHR;
        }
        if (typeof saved.enableWebSocket === 'boolean') {
            result.enableWebSocket = saved.enableWebSocket;
        }
        if (typeof saved.enableAdvancedMode === 'boolean') {
            result.enableAdvancedMode = saved.enableAdvancedMode;
        }
        if (saved.theme === 'vscode-dark' || saved.theme === 'terminal-green') {
            result.theme = saved.theme;
        }

        // ── 兼容迁移：旧字段名 → 新字段名（仅当新字段未设置时） ──
        if (typeof saved.mutationObserver === 'boolean' && typeof saved.enableDOM !== 'boolean') {
            result.enableDOM = saved.mutationObserver;
        }
        if (typeof saved.enableFetchDetection === 'boolean' && typeof saved.enableFetch !== 'boolean') {
            result.enableFetch = saved.enableFetchDetection;
        }
        if (typeof saved.enableXhrDetection === 'boolean' && typeof saved.enableXHR !== 'boolean') {
            result.enableXHR = saved.enableXhrDetection;
        }
        if (typeof saved.enableWebSocketDetection === 'boolean' && typeof saved.enableWebSocket !== 'boolean') {
            result.enableWebSocket = saved.enableWebSocketDetection;
        }
        if (saved.customRules && Array.isArray(saved.customRules)) {
            result.customRules = saved.customRules;
        }

        return result;
    }

    function deepClone(obj) {
        return JSON.parse(JSON.stringify(obj));
    }

    // ── 导出 ──────────────────────────────────────────────────
    window.DataSentryConfig = {
        DEFAULT: deepClone(DEFAULT_SETTINGS),
        get: getSettings,
        save: saveSettings,
        reset: resetSettings
    };

})();
