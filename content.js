/**
 * DataSentry — Content Script（运行在 ISOLATED world）
 *
 * 职责：
 *   1. 监听 MAIN world 通过 postMessage 发来的检测请求（来自 content-hooks.js）
 *   2. 运行 DOM 文本初次检测 + MutationObserver 增量监听
 *   3. 统一通过 chrome.runtime.sendMessage 上报给 background.js
 *
 * 架构说明：
 *   覆写 fetch/XHR 由 content-hooks.js（MAIN world）处理，
 *   检测结果通过 window.postMessage 桥接到此文件（ISOLATED world），
 *   再由本文件调用 chrome.runtime.sendMessage 上报。
 *
 * 依赖：rules.js → detector.js（先于本文件注入，run_at: document_start）
 */

(function () {
    'use strict';

    // ── 依赖检查 ──────────────────────────────────────────────
    var detector = window.DataSentryDetector;
    if (!detector) {
        console.warn('[DataSentry] detector 未加载，跳过注入');
        return;
    }

    // ── 配置 ──────────────────────────────────────────────────
    var DOM_SCAN_DELAY = 800;
    var MUTATION_THROTTLE = 300;

    var userConfig = null;
    var configLoaded = false;

    function loadConfig(callback) {
        var cfg = window.DataSentryConfig;
        if (!cfg) {
            userConfig = {
                excludedDomains: [],
                enabledRules: { id_card: true, phone: true, email: true, plate: true, internal_ip: true, jwt: true },
                enableDOM: true,
                enableFetch: true,
                enableXHR: true,
                enableWebSocket: true,
                enableContext: true,
                contextLength: 50,
                customRules: []
            };
            configLoaded = true;
            if (callback) callback(userConfig);
            return;
        }
        cfg.get(function (settings) {
            userConfig = settings;
            configLoaded = true;
            // 初始化检测引擎：只编译已启用的内置规则
            if (detector.init) {
                detector.init(settings.enabledRules);
            }
            // 加载自定义规则到检测引擎
            if (detector.addCustomRules && settings.customRules) {
                detector.addCustomRules(settings.customRules);
            }
            if (callback) callback(settings);
        });
    }

    function isExcludedDomain() {
        if (!userConfig || !userConfig.excludedDomains || userConfig.excludedDomains.length === 0) return false;
        var hostname = window.location.hostname.toLowerCase();
        for (var i = 0; i < userConfig.excludedDomains.length; i++) {
            var pattern = userConfig.excludedDomains[i].toLowerCase().trim();
            if (!pattern) continue;
            if (pattern.indexOf('*.') === 0) {
                var suffix = pattern.slice(1);
                if (hostname === suffix.slice(2) || hostname.endsWith(suffix)) return true;
            } else if (hostname === pattern || hostname.endsWith('.' + pattern)) {
                return true;
            }
        }
        return false;
    }

    function filterByEnabledRules(hits) {
        if (!userConfig || !userConfig.enabledRules) return hits;
        var result = [];
        for (var i = 0; i < hits.length; i++) {
            var ruleType = hits[i].type;
            var key = ruleType.indexOf('plate') === 0 ? 'plate' : ruleType;
            if (userConfig.enabledRules[key] !== false) {
                result.push(hits[i]);
            }
        }
        return result;
    }

    // ── 上下文配置辅助 ────────────────────────────────────────
    function getContextOpts() {
        if (!userConfig || userConfig.enableContext === false) return { enabled: false };
        return { enabled: true, length: userConfig.contextLength || 50 };
    }

    function reportHits(hits) {
        if (!hits || hits.length === 0) return;
        if (userConfig && isExcludedDomain()) return;
        hits = filterByEnabledRules(hits);
        if (hits.length === 0) return;
        try {
            chrome.runtime.sendMessage({ type: 'hit', data: hits }).catch(function () {});
        } catch (e) {}
    }

    // ============================================================
    //  桥接：接收 MAIN world 发来的检测请求
    // ============================================================

    /**
     * 数据源过滤（ISOLATED world，可信）
     * 根据用户配置决定是否处理来自某个数据源的 postMessage。
     * 此过滤在 MAIN world 不可信的情况下执行，页面无法篡改。
     */
    function shouldProcessBySource(payload) {
        if (!userConfig) return true;
        var type = payload.type || '';
        var reqType = payload.reqType || '';

        if (type === 'dom') return userConfig.enableDOM !== false;
        if (type === 'ws_send' || type === 'ws_receive') return userConfig.enableWebSocket !== false;
        if (reqType === 'fetch' || reqType === 'beacon') return userConfig.enableFetch !== false;
        if (reqType === 'xhr') return userConfig.enableXHR !== false;
        return true;
    }

    // ── 限流：防止恶意页面 postMessage 淹没 ──
    var _rateLimitLastTime = 0;
    var _rateLimitCount = 0;

    function checkRateLimit() {
        var now = Date.now();
        if (now - _rateLimitLastTime > 1000) {
            _rateLimitCount = 0;
            _rateLimitLastTime = now;
        }
        _rateLimitCount++;
        return _rateLimitCount <= 20;  // 每秒最多 20 条
    }

    function setupMessageBridge() {
        window.addEventListener('message', function (event) {
            if (event.source !== window) return;
            if (!event.data || event.data.source !== '__datasentry_detect__') return;

            var payload = event.data.payload;
            if (!payload || !payload.text) return;

            // 限流（防数据淹没攻击）
            if (!checkRateLimit()) return;

            // 按数据源过滤：检查用户配置中此来源是否启用（在 ISOLATED world 执行，可信）
            if (!shouldProcessBySource(payload)) return;

            // URL 兜底：如果请求没有来源 URL，则使用当前页面地址
            var sourceUrl = payload.url || window.location.href || '';
            var hits = detector.match(payload.text, payload.type, sourceUrl, payload.status, getContextOpts());
            if (hits.length > 0) {
                for (var i = 0; i < hits.length; i++) {
                    hits[i].method = payload.method || '';
                    hits[i].requestType = payload.reqType || '';
                }
                reportHits(hits);
            }
        });
    }

    // ============================================================
    //  DOM 文本检测
    // ============================================================

    var seenDomValues = {};

    function scanDOM() {
        try {
            if (!document.body) return;
            var text = document.body.innerText;
            if (!text) return;

            var results = detector.matchAll(text, window.location.href, getContextOpts());
            var newResults = [];
            for (var i = 0; i < results.length; i++) {
                var key = results[i].type + '|' + results[i].value.toUpperCase();
                if (seenDomValues[key]) continue;
                seenDomValues[key] = true;
                newResults.push(results[i]);
            }
            if (newResults.length > 0) {
                for (var i = 0; i < newResults.length; i++) {
                    newResults[i].requestType = 'dom';
                }
                reportHits(newResults);
            }
        } catch (e) {
            console.warn('[DataSentry] DOM 扫描异常:', e);
        }
    }

    var mutationTimer = null;
    var _domObserver = null;

    function onMutation() {
        if (mutationTimer) return;
        mutationTimer = setTimeout(function () {
            mutationTimer = null;
            scanDOM();
        }, MUTATION_THROTTLE);
    }

    function setupMutationObserver() {
        if (userConfig && userConfig.enableDOM === false) return;
        if (_domObserver) return; // 已监听，避免重复
        try {
            var target = document.body || document.documentElement;
            if (!target) {
                window.addEventListener('load', function () {
                    var el = document.body || document.documentElement;
                    if (el && !_domObserver) {
                        _domObserver = new MutationObserver(onMutation);
                        _domObserver.observe(el, {
                            childList: true,
                            subtree: true
                        });
                    }
                });
                return;
            }
            _domObserver = new MutationObserver(onMutation);
            _domObserver.observe(target, {
                childList: true,
                subtree: true
            });
        } catch (e) {
            console.warn('[DataSentry] MutationObserver 设置失败:', e);
        }
    }

    function disconnectMutationObserver() {
        if (_domObserver) {
            _domObserver.disconnect();
            _domObserver = null;
        }
    }

    // ============================================================
    //  启动
    // ============================================================

    function boot() {
        // 1. 建立桥接监听（MAIN world → ISOLATED world）
        setupMessageBridge();

        console.log('[DataSentry] 桥接监听已建立（MAIN world Hook 由 content-hooks.js 注入）');

        // 2. 加载用户配置
        loadConfig(function (settings) {
            if (isExcludedDomain()) {
                console.log('[DataSentry] 当前页面在排除列表中，跳过 DOM 检测');
                return;
            }
            console.log('[DataSentry] 配置已加载，检测规则:',
                Object.keys(settings.enabledRules).filter(function (k) { return settings.enabledRules[k]; }).join(', '));
            if (settings.storageMode) {
                console.log('[DataSentry] 存储模式:', settings.storageMode === 'meta' ? '仅元信息' : '完整值');
            }
        });

        // 3. DOM 初次检测 + MutationObserver
        function onReady() {
            setTimeout(function () {
                function tryScan() {
                    if (!configLoaded) {
                        setTimeout(tryScan, 100);
                        return;
                    }
                    if (isExcludedDomain()) return;
                    if (userConfig && userConfig.enableDOM === false) {
                        console.log('[DataSentry] DOM 检测已关闭');
                        return;
                    }
                    scanDOM();
                    setupMutationObserver();
                    console.log('[DataSentry] DOM 检测已启动');
                }
                tryScan();
            }, DOM_SCAN_DELAY);
        }

        if (document.readyState === 'complete') {
            onReady();
        } else {
            window.addEventListener('load', onReady);
        }
    }

    // ============================================================
    //  配置实时刷新（Phase 18）
    //  监听来自 Options 页面的配置变更通知，无需刷新页面即可生效。
    // ============================================================

    function reloadConfig() {
        var cfg = window.DataSentryConfig;
        if (!cfg) return;
        cfg.get(function (settings) {
            if (!settings) return;
            userConfig = settings;
            configLoaded = true;

            // 重新初始化检测引擎（规则开关可能已变更）
            if (detector.init) {
                detector.init(settings.enabledRules);
            }
            if (detector.addCustomRules && settings.customRules) {
                detector.addCustomRules(settings.customRules);
            }

            // 处理 DOM 检测开关实时生效
            var domEnabled = settings.enableDOM !== false;
            if (!domEnabled) {
                disconnectMutationObserver();
                console.log('[DataSentry] 配置已更新: DOM 检测已关闭');
            } else {
                setupMutationObserver();
                scanDOM();
                console.log('[DataSentry] 配置已更新: DOM 检测已恢复');
            }
            // shouldProcessBySource 自动读取 userConfig，无需额外处理
        });
    }

    chrome.runtime.onMessage.addListener(function (msg) {
        if (msg.type === 'datasentry_config_updated') {
            reloadConfig();
        }
    });

    boot();

    // ── 导出调试接口 ──────────────────────────────────────────
    // 注意：ISOLATED world 的 window 对象，页面 JS（MAIN world）无法直接访问
    // 仅保留 scanDOM 供手动调试，detector 和 reportHits 不被暴露
    window.__datasentry = {
        scanDOM: scanDOM
    };

})();
