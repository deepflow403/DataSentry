/**
 * DataSentry — Background Service Worker
 *
 * 职责：
 *   1. 接收 content script 上报的命中数据
 *   2. 按 tabId 分级去重存储（内存 Map + storage.session 落盘）
 *   3. 更新插件图标 Badge（当前页面命中总数）
 *   4. 向 Popup 推送实时更新
 *   5. 定时清理过期数据（24h / 5000 条上限）
 */

// ── 加载检测引擎（兼容 Service Worker 无 window） ──────────────
importScripts('lib/rules.js', 'lib/detector.js');
var _bgDetector = globalThis.DataSentryDetector || null;  // 立即初始化，不等 async config
var _bgContextOpts = { enabled: true, length: 50 };
var _advancedModeEnabled = false;
var _webRequestListenersRegistered = false;

// ── 内存存储 ──────────────────────────────────────────────────
// hits: Map<tabId, Map<dedupKey, hitObject>>
var hits = new Map();

// ── 常量（可被配置覆盖） ─────────────────────────────────────
var MAX_HITS_PER_TAB = 5000;
var CLEANUP_INTERVAL_MS = 3600000; // 1h 检查一次
var MAX_AGE_MS = 86400000;         // 24h（默认）
var STORAGE_MODE = 'full';         // 'full' | 'meta'

// ── 加载用户配置 ────────────────────────────────────────────
function loadConfig() {
    try {
        chrome.storage.sync.get('datasentry_settings', function (items) {
            var settings = items.datasentry_settings || {};
            if (typeof settings.maxHitsPerTab === 'number' && settings.maxHitsPerTab > 0) {
                MAX_HITS_PER_TAB = settings.maxHitsPerTab;
            }
            if (typeof settings.maxAgeHours === 'number' && settings.maxAgeHours > 0) {
                MAX_AGE_MS = settings.maxAgeHours * 3600000;
            }
            if (settings.storageMode === 'full' || settings.storageMode === 'meta') {
                STORAGE_MODE = settings.storageMode;
            }

            // ── 高级网络检测 ──
            var advEnabled = settings.enableAdvancedMode === true;
            _advancedModeEnabled = advEnabled;

            // ── 初始化 background 检测引擎 ──
            _bgDetector = globalThis.DataSentryDetector;
            if (_bgDetector && _bgDetector.init && settings.enabledRules) {
                _bgDetector.init(settings.enabledRules);
            }
            if (_bgDetector && _bgDetector.addCustomRules && settings.customRules) {
                _bgDetector.addCustomRules(settings.customRules);
            }

            // ── 上下文选项 ──
            var ctxOn = settings.enableContext !== false;
            var ctxLen = (typeof settings.contextLength === 'number' && settings.contextLength > 0)
                ? settings.contextLength : 50;
            _bgContextOpts = { enabled: ctxOn, length: ctxLen };

            // ── 根据配置注册/注销 webRequest 监听器 ──
            updateAdvancedMode(advEnabled);
        });
    } catch (e) {
        // storage 不可用时使用默认值
    }
}

// ── 去重 key（含 source + type，防止同一值多源被误去重） ────
function dedupKey(item) {
    return (item.source || '') + '|' + (item.type || '') + '|' + (item.url || '') + '|' + (item.value || '');
}

// ── 存储命中数据（给 tabId 的 hits Map 添加数据） ───────────────
function storeHitsInTab(tabId, data) {
    if (!tabId || tabId === -1) return 0;
    if (!hits.has(tabId)) {
        hits.set(tabId, new Map());
    }
    var tabHits = hits.get(tabId);
    var newCount = 0;

    for (var i = 0; i < data.length; i++) {
        var item = data[i];
        item.timestamp = item.timestamp || Date.now();
        // 元信息模式：不存储具体匹配值
        if (STORAGE_MODE === 'meta') {
            item = { type: item.type, name: item.name, value: '(redacted)', source: item.source, url: item.url, status: item.status, timestamp: item.timestamp, method: item.method, requestType: item.requestType };
        }
        var key = dedupKey(item);
        if (tabHits.has(key)) continue;
        tabHits.set(key, item);
        newCount++;
    }

    if (newCount > 0) {
        updateBadge(tabId, countSensitiveItems(tabHits));
        persistTabHits(tabId);
        notifyPopup(tabId, data);
    }
    return newCount;
}

// ── 接收 content script 消息 ──────────────────────────────────
chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg.type === 'hit') {
        var tabId = sender.tab ? sender.tab.id : msg.tabId;
        storeHitsInTab(tabId, msg.data || []);
    }

    // ── Popup 查询请求 ──────────────────────────────────────────
    if (msg.type === 'getHits') {
        var tabId = msg.tabId;
        var tabHits = hits.get(tabId);
        var result = {};
        if (tabHits) {
            tabHits.forEach(function (v) {
                // 用 URL 作为外层 key，方便 UI 按来源分组
                var url = v.url || '(unknown)';
                if (!result[url]) result[url] = [];
                result[url].push(v);
            });
        }
        sendResponse({ type: 'hits', data: result, total: tabHits ? tabHits.size : 0 });
        return true; // 保持 sendResponse 通道开放
    }

    // ── 清除当前 tab 数据 ───────────────────────────────────────
    if (msg.type === 'clearHits') {
        var tabId = msg.tabId;
        hits.delete(tabId);
        if (tabId) {
            chrome.action.setBadgeText({ text: '', tabId: tabId });
        }
        persistTabHits(tabId);
        notifyPopup(tabId, []);
        sendResponse({ type: 'cleared', tabId: tabId });
    }

    // ── 配置更新（来自 Options 页面保存） ──────────────────────
    if (msg.type === 'config_updated') {
        loadConfig();
        // 中转广播到所有标签页的 content script
        chrome.tabs.query({}, function (tabs) {
            for (var i = 0; i < tabs.length; i++) {
                chrome.tabs.sendMessage(tabs[i].id, { type: 'datasentry_config_updated' })
                    .catch(function () {});
            }
        });
    }

    // ── 查询当前配置 ─────────────────────────────────────────────
    if (msg.type === 'getConfig') {
        sendResponse({
            type: 'config',
            storageMode: STORAGE_MODE,
            maxHitsPerTab: MAX_HITS_PER_TAB,
            maxAgeHours: Math.round(MAX_AGE_MS / 3600000)
        });
        return true;
    }
});

// ── Popup 长连接（用于实时推送） ──────────────────────────────
chrome.runtime.onConnect.addListener(function (port) {
    if (port.name === 'popup') {
        port.onMessage.addListener(function (msg) {
            if (msg.type === 'getHits') {
                var tabId = msg.tabId;
                var tabHits = hits.get(tabId);
                var result = {};
                if (tabHits) {
                    tabHits.forEach(function (v) {
                        var url = v.url || '(unknown)';
                        if (!result[url]) result[url] = [];
                        result[url].push(v);
                    });
                }
                port.postMessage({ type: 'hits', data: result, total: tabHits ? tabHits.size : 0 });
            }
            if (msg.type === 'listenTab') {
                // Popup 告知监听哪个 tab，后续实时推送用
                port._tabId = msg.tabId;
            }
        });
    }
});

// ── Badge 更新 ───────────────────────────────────────────────
function countSensitiveItems(tabHits) {
    var count = 0;
    tabHits.forEach(function (item) {
        if (item.type !== 'meta_request') count++;
    });
    return count;
}

function updateBadge(tabId, count) {
    var text = count > 0 ? String(count) : '';
    chrome.action.setBadgeText({ text: text, tabId: tabId });
    if (count > 0) {
        chrome.action.setBadgeBackgroundColor({ color: '#e74c3c', tabId: tabId });
    }
}

// ============================================================
//  webRequest 高级网络检测（Phase 19）
//  所有回调仅在 background SW 中执行，Set-Cookie 等隐私头部
//  不会通过 postMessage 进入 content script。
// ============================================================

/**
 * 将请求头/响应头数组序列化为文本供检测
 * 格式：每行 "Header-Name: value"
 */
function headersToString(headers) {
    if (!headers || !headers.length) return '';
    var lines = [];
    for (var i = 0; i < headers.length; i++) {
        var h = headers[i];
        var val = (h.value || '').slice(0, 2048);  // 单头截断 2KB
        lines.push(h.name + ': ' + val);
    }
    return lines.join('\n');
}

/**
 * onBeforeRequest — request_meta
 * 直接存储，不经过 detector
 */
function onBeforeRequestHandler(details) {
    // 仅处理有有效 tabId 的请求
    if (!details.tabId || details.tabId === -1) return;
    // 跳过扩展自身请求
    if (details.url.indexOf('chrome-extension://') === 0) return;

    var item = {
        type: 'meta_request',
        name: '网络请求',
        value: details.method + ' ' + details.url,
        source: 'request_meta',
        url: details.url,
        status: 0,
        timestamp: Date.now(),
        method: details.method || '',
        requestType: details.type || ''
    };
    storeHitsInTab(details.tabId, [item]);
}

/**
 * onBeforeSendHeaders — request_header_adv
 * 序列化请求头 → detector.match
 */
function onBeforeSendHeadersHandler(details) {
    if (!_bgDetector || !details.tabId || details.tabId === -1) return;
    if (details.url.indexOf('chrome-extension://') === 0) return;
    if (!details.requestHeaders) return;

    var text = headersToString(details.requestHeaders);
    if (!text) return;

    var hits = _bgDetector.match(text, 'request_header_adv', details.url, 0, _bgContextOpts);
    if (hits.length > 0) {
        for (var i = 0; i < hits.length; i++) {
            hits[i].method = details.method || '';
            hits[i].requestType = details.type || '';
        }
        storeHitsInTab(details.tabId, hits);
    }
}

/**
 * onHeadersReceived — response_header_adv
 * 序列化响应头 → detector.match
 * Set-Cookie 在此路径中被检测，全程在 SW 中闭环
 */
function onHeadersReceivedHandler(details) {
    if (!_bgDetector || !details.tabId || details.tabId === -1) return;
    if (details.url.indexOf('chrome-extension://') === 0) return;
    if (!details.responseHeaders) return;

    var text = headersToString(details.responseHeaders);
    if (!text) return;

    var statusCode = details.statusCode || details.status || 0;
    var hits = _bgDetector.match(text, 'response_header_adv', details.url, statusCode, _bgContextOpts);
    if (hits.length > 0) {
        for (var i = 0; i < hits.length; i++) {
            hits[i].method = details.method || '';
            hits[i].requestType = details.type || '';
        }
        storeHitsInTab(details.tabId, hits);
    }
}

// ── 注册 / 注销 webRequest 监听器 ────────────────────────────
function registerWebRequestListeners() {
    if (_webRequestListenersRegistered) return;

    chrome.webRequest.onBeforeRequest.addListener(
        onBeforeRequestHandler,
        { urls: ['<all_urls>'] },
        []
    );
    chrome.webRequest.onBeforeSendHeaders.addListener(
        onBeforeSendHeadersHandler,
        { urls: ['<all_urls>'] },
        ['requestHeaders', 'extraHeaders']
    );
    chrome.webRequest.onHeadersReceived.addListener(
        onHeadersReceivedHandler,
        { urls: ['<all_urls>'] },
        ['responseHeaders', 'extraHeaders']
    );

    _webRequestListenersRegistered = true;
    console.log('[DataSentry] webRequest 高级模式已激活');
}

function unregisterWebRequestListeners() {
    if (!_webRequestListenersRegistered) return;

    chrome.webRequest.onBeforeRequest.removeListener(onBeforeRequestHandler);
    chrome.webRequest.onBeforeSendHeaders.removeListener(onBeforeSendHeadersHandler);
    chrome.webRequest.onHeadersReceived.removeListener(onHeadersReceivedHandler);

    _webRequestListenersRegistered = false;
    console.log('[DataSentry] webRequest 高级模式已关闭');
}

function updateAdvancedMode(enabled) {
    if (enabled && !_webRequestListenersRegistered) {
        registerWebRequestListeners();
    } else if (!enabled && _webRequestListenersRegistered) {
        unregisterWebRequestListeners();
    }
    _advancedModeEnabled = enabled;
}

// ── 通知 Popup ────────────────────────────────────────────────
function notifyPopup(tabId, data) {
    // 向所有 popup 长连接推送
    chrome.runtime.onConnect.listeners_ = chrome.runtime.onConnect.listeners_ || [];
    // 无法直接枚举 port，所以走 broadcast 消息
    chrome.runtime.sendMessage({ type: 'update', tabId: tabId, data: data }).catch(function () {
        // 没有接收者时忽略
    });
}

// ── 持久化 ────────────────────────────────────────────────────
function persistTabHits(tabId) {
    var tabHits = hits.get(tabId);
    if (!tabHits) {
        chrome.storage.session.remove('hits_' + tabId);
        return;
    }
    var obj = {};
    tabHits.forEach(function (v, k) {
        obj[k] = v;
    });
    chrome.storage.session.set({ ['hits_' + tabId]: obj }).catch(function () {
        // storage.session 容量不足时静默降级
    });
}

// 启动时从 storage.session 恢复
function restoreFromStorage() {
    chrome.storage.session.get(null, function (items) {
        if (!items) return;
        Object.keys(items).forEach(function (key) {
            var match = key.match(/^hits_(\d+)$/);
            if (!match) return;
            var tabId = parseInt(match[1], 10);
            var map = new Map();
            var obj = items[key];
            Object.keys(obj).forEach(function (k) {
                map.set(k, obj[k]);
            });
            if (map.size > 0) {
                hits.set(tabId, map);
            }
        });
    });
}

// ── 自动清理 ──────────────────────────────────────────────────
function cleanup() {
    var now = Date.now();
    hits.forEach(function (tabHits, tabId) {
        var toDelete = [];
        tabHits.forEach(function (item, key) {
            if (now - item.timestamp > MAX_AGE_MS) {
                toDelete.push(key);
            }
        });
        toDelete.forEach(function (key) {
            tabHits.delete(key);
        });
        if (tabHits.size === 0) {
            hits.delete(tabId);
            chrome.action.setBadgeText({ text: '', tabId: tabId });
        } else if (tabHits.size > MAX_HITS_PER_TAB) {
            // 超出上限：删除最旧的数据
            var sorted = Array.from(tabHits.entries())
                .sort(function (a, b) { return a[1].timestamp - b[1].timestamp; });
            var toRemove = sorted.slice(0, tabHits.size - MAX_HITS_PER_TAB);
            toRemove.forEach(function (entry) {
                tabHits.delete(entry[0]);
            });
        }
        if (tabHits.size > 0) {
            persistTabHits(tabId);
            updateBadge(tabId, countSensitiveItems(tabHits));
        }
    });
}

// ── 启动 ──────────────────────────────────────────────────────

// 提前注册 webRequest 监听器，避免 SW 重启后 async config 回调前的窗口期丢失请求。
// loadConfig() 回调中会根据 enableAdvancedMode 配置决定保留或移除监听器。
registerWebRequestListeners();

loadConfig();
restoreFromStorage();
setInterval(cleanup, CLEANUP_INTERVAL_MS);

// 标签页关闭时清理该 tab 数据
chrome.tabs.onRemoved.addListener(function (tabId) {
    hits.delete(tabId);
    chrome.storage.session.remove('hits_' + tabId);
});

console.log('[DataSentry] Background Service Worker 已启动');
