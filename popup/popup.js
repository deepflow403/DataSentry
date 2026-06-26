/**
 * DataSentry — Popup 面板逻辑
 *
 * 通过长连接查询 Background 获取当前标签页的命中数据，
 * 按来源 URL → 类型分组展示，支持导出 JSON / CSV / Markdown / HTML。
 */

(function () {
    'use strict';

    // ── DOM 引用 ──────────────────────────────────────────────
    var $results = document.getElementById('results');
    var $badge = document.getElementById('totalBadge');
    var $filterType = document.getElementById('filterType');
    var $filterSource = document.getElementById('filterSource');
    var $filterUrl = document.getElementById('filterUrl');
    var $searchText = document.getElementById('searchText');
    var $statsBar = document.getElementById('statsBar');
    var $status = document.getElementById('statusText');
    var $modeIndicator = document.getElementById('modeIndicator');
    var $btnJSON = document.getElementById('btnExportJSON');
    var $btnCSV = document.getElementById('btnExportCSV');
    var $btnMD = document.getElementById('btnExportMD');
    var $btnHTML = document.getElementById('btnExportHTML');
    var $btnCopy = document.getElementById('btnCopyJSON');
    var $btnClear = document.getElementById('btnClear');
    var $btnSettings = document.getElementById('btnSettings');

    var currentTabId = null;
    var currentData = {}; // url -> [items]
    var _selectedTypes = [];   // 多选选中的 type key 数组
    var _filterMode = 'include'; // 'include' | 'exclude'
    var _hostFoldState = {};   // host 分组折叠状态 { 'host': true/false }
    var _typeFoldState = {};   // type 分组折叠状态 { 'host|reqtype': true/false }

    // ── 类型名称映射（从 rules.js 构建） ──────────────────────
    var typeNameMap = {};

    function buildTypeMap() {
        var rules = window.DataSentryRules || [];
        for (var i = 0; i < rules.length; i++) {
            var r = rules[i];
            // 以 group 为 key（plate 子规则共享一个名字）
            if (!typeNameMap[r.group]) {
                typeNameMap[r.group] = r.name;
            }
        }
    }

    // ── 动态构建类型筛选下拉（内置规则 + 自定义规则） ──────────
    function populateTypeFilter() {
        var rules = window.DataSentryRules || [];
        var seen = {};
        var html = '<option value="">全部类型</option>';

        for (var i = 0; i < rules.length; i++) {
            var r = rules[i];
            var key = r.group || r.type;
            if (seen[key]) continue;
            seen[key] = true;
            html += '<option value="' + key + '">' + escapeHtml(r.name) + '</option>';
        }

        $filterType.innerHTML = html;

        // 异步加载自定义规则追加到下拉
        try {
            chrome.storage.sync.get('datasentry_settings', function (items) {
                var settings = items.datasentry_settings || {};
                var customRules = settings.customRules || [];
                for (var c = 0; c < customRules.length; c++) {
                    var cr = customRules[c];
                    if (!cr.enabled) continue;
                    if (seen[cr.id]) continue;
                    seen[cr.id] = true;
                    var opt = document.createElement('option');
                    opt.value = cr.id;
                    opt.textContent = cr.name;
                    $filterType.appendChild(opt);
                }
            });
        } catch (e) {}
    }

    // ── 初始化：获取当前标签页 ────────────────────────────────
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        if (tabs && tabs[0]) {
            currentTabId = tabs[0].id;
            loadData(currentTabId);
        }
    });

    // ── 加载数据（短连接请求） ────────────────────────────────
    function loadData(tabId) {
        chrome.runtime.sendMessage({ type: 'getHits', tabId: tabId }, function (resp) {
            if (resp && resp.type === 'hits') {
                currentData = resp.data || {};
                render(currentData);
            }
        });
    }

    // ── 渲染 ──────────────────────────────────────────────────
    function render(data) {
        // 获取过滤条件
        var typeVal = $filterType.value;
        var sourceVal = $filterSource.value;
        var urlVal = $filterUrl.value.trim().toLowerCase();
        var searchVal = $searchText.value.trim().toLowerCase();

        // 扁平化 + 多条件过滤
        var flat = flattenData(data);
        flat = flat.filter(function (item) {
            if (!matchesSource(item, sourceVal)) return false;
            if (!matchesType(item, typeVal)) return false;
            if (urlVal && !matchesUrl(item, urlVal)) return false;
            if (searchVal && !matchesSearch(item, searchVal)) return false;
            return true;
        });

        // 分裂数据：仅 request_meta（纯元数据）不进敏感列表
        // 其他所有来源（包括网络来源的检测结果）都要展示敏感值
        var metaHits = flat.filter(function (item) { return item.source === 'request_meta'; });
        var sensitiveHits = flat.filter(function (item) { return item.source !== 'request_meta'; });

        // 网络面板聚合所有网络来源（用于结构展示）
        var networkItems = flat.filter(function (item) { return isNetworkSource(item.source); });

        // 统计条基于所有敏感数据（不含纯元数据的 request_meta）
        var statsItems = sensitiveHits.slice();

        // 多选/排除过滤（仅作用于敏感数据）
        if (_selectedTypes.length > 0) {
            sensitiveHits = sensitiveHits.filter(function (item) {
                var key = matchesTypeGroup(item.type, item.group);
                var isMatch = _selectedTypes.indexOf(key) !== -1;
                return _filterMode === 'include' ? isMatch : !isMatch;
            });
        }

        $badge.textContent = sensitiveHits.length;

        // 渲染统计条
        renderStats(statsItems);

        if (sensitiveHits.length === 0 && metaHits.length === 0) {
            $results.innerHTML =
                '<div class="empty-state">' +
                '<svg viewBox="0 0 24 24"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>' +
                '  <p>暂无匹配结果</p>' +
                '  <p class="hint">尝试调整筛选条件，或浏览更多页面</p>' +
                '</div>';
            $status.textContent = '共 0 条';
            return;
        }

        var html = '';

        // ── 网络请求面板（统一展示所有网络流量，三级聚合） ─────
        if (networkItems.length > 0) {
            html += '<div class="request-meta-panel">';
            html += '<div class="request-meta-header">网络请求 <span class="host-count">(' + networkItems.length + ')</span></div>';
            html += renderNetworkPanel(networkItems);
            html += '</div>';
        }

        // ── 敏感数据列表（不含 request_meta 纯元数据） ──────────
        if (sensitiveHits.length > 0) {
            var urlGroups = {};
            for (var i = 0; i < sensitiveHits.length; i++) {
                var item = sensitiveHits[i];
                var u = item.url || '(unknown)';
                if (!urlGroups[u]) urlGroups[u] = [];
                urlGroups[u].push(item);
            }

            var urls = Object.keys(urlGroups).sort();

            for (var u = 0; u < urls.length; u++) {
                var url = urls[u];
                var urlItems = urlGroups[url];
                var groups = groupBy(urlItems, 'type');

                html += '<div class="source-group">';
                var firstReqType = urlItems[0] ? urlItems[0].requestType : '';
                html += renderUrl(url, firstReqType);

                var typeKeys = Object.keys(groups).sort();
                for (var t = 0; t < typeKeys.length; t++) {
                    var type = typeKeys[t];
                    var items = groups[type];
                    var displayName = getTypeName(items[0]) || type;

                    html += '<div class="type-group">';
                    html += '<div class="type-header">' + escapeHtml(displayName) +
                        ' <span style="color:#999;font-weight:400;">(' + items.length + ')</span></div>';

                    for (var i = 0; i < items.length; i++) {
                        var item = items[i];
                        var sourceLabel = sourceTag(item.source);
                        var methodTag = renderMethodTag(item.method);
                        var ctx = item.context || '';

                        html += '<div class="type-item">' +
                            '<div class="type-item-row" tabindex="0">' +
                                '<span>' + escapeHtml(item.value) + '</span>' +
                                '<span class="meta">' + methodTag + sourceLabel +
                                (item.status ? ' · ' + item.status : '') +
                                '</span>' +
                            '</div>' +
                            (ctx ? '<div class="context-toggle" tabindex="0">▼ 查看上下文</div>' : '') +
                            (ctx ? '<div class="context-box"><pre class="context-text">' + escapeHtml(ctx) + '</pre></div>' : '') +
                        '</div>';
                    }

                    html += '</div>';
                }

                html += '</div>';
            }
        }

        $results.innerHTML = html;
        $status.textContent = '共 ' + (sensitiveHits.length + metaHits.length) + ' 条';
    }

    // ── 渲染网络请求面板（三级：Host → RequestType → Method+Path） ─────
    function renderNetworkPanel(items) {
        var hosts = hostGroupRequests(items);
        var html = '';
        for (var h = 0; h < hosts.length; h++) {
            var entry = hosts[h];
            var isHostOpen = _hostFoldState[entry.host] === true;
            html += '<div class="host-group">' +
                '<div class="host-header' + (isHostOpen ? ' open' : '') + '" data-host="' + escapeHtml(entry.host) + '">' +
                escapeHtml(entry.host) + ' <span class="host-count">(' + entry.total + ')</span>' +
                '</div>';
            if (isHostOpen) {
                html += '<div class="host-children">';
                for (var t = 0; t < entry.types.length; t++) {
                    var type = entry.types[t];
                    var typeKey = entry.host + '|' + type.requestType;
                    var isTypeOpen = _typeFoldState[typeKey] === true;
                    html += '<div class="host-type-section">' +
                        '<div class="host-type-header' + (isTypeOpen ? ' open' : '') + '" ' +
                            'data-host="' + escapeHtml(entry.host) + '" ' +
                            'data-reqtype="' + escapeHtml(type.requestType) + '">' +
                        escapeHtml(type.typeLabel) + ' <span class="type-count">(' + type.total + ')</span>' +
                        '</div>';
                    if (isTypeOpen) {
                        html += '<div class="host-type-children">';
                        for (var p = 0; p < type.paths.length; p++) {
                            var path = type.paths[p];
                            html += '<div class="host-request">' +
                                escapeHtml(path.methodPath) +
                                (path.count > 1 ? ' <span class="request-count">(' + path.count + ')</span>' : '') +
                                '</div>';
                        }
                        html += '</div>';
                    }
                    html += '</div>';
                }
                html += '</div>';
            }
            html += '</div>';
        }
        return html;
    }

    // ── 统计条（可点击多选筛选） ──────────────────────────────
    function renderStats(items) {
        if (items.length === 0) {
            $statsBar.innerHTML = '';
            return;
        }

        // 按 type key 统计（存 key 用于过滤）
        var typeCounts = {};
        var typeKeys = {};
        for (var i = 0; i < items.length; i++) {
            var key = items[i].type || 'unknown';
            // 对于 plate 子类型（plate_regular / plate_new_energy_small 等），
            // 统一使用 group 名 'plate' 作为筛选 key，与 type 下拉框 value 保持一致
            if (items[i].group === 'plate' || key.indexOf('plate') === 0) {
                key = 'plate';
            }
            var name = getTypeName(items[i]);
            typeCounts[name] = (typeCounts[name] || 0) + 1;
            typeKeys[name] = key;
        }

        // 按数量降序排列
        var sorted = Object.keys(typeCounts).sort(function (a, b) {
            return typeCounts[b] - typeCounts[a];
        });

        var html = '';
        for (var j = 0; j < sorted.length; j++) {
            var n = sorted[j];
            var typeKey = typeKeys[n];
            var isSelected = _selectedTypes.indexOf(typeKey) !== -1;
            var activeClass = isSelected ? ' active' : '';
            var excludedClass = (_filterMode === 'exclude' && isSelected) ? ' excluded' : '';
            html += '<span class="stat-tag' + activeClass + excludedClass + '" data-stat-type="' + escapeHtml(typeKey) + '"><strong>' + escapeHtml(n) + '</strong> (' + typeCounts[n] + ')</span>';
        }

        $statsBar.innerHTML = html;
    }

    // ── 统计条点击筛选（多选 toggle） ────────────────────────
    function setupStatsFilter() {
        $statsBar.addEventListener('click', function (e) {
            var tag = e.target.closest('.stat-tag');
            if (!tag) return;
            var typeKey = tag.getAttribute('data-stat-type');
            toggleSelectedType(typeKey);
            render(currentData);
        });
    }

    // ── 模式切换（包含/排除） ──────────────────────────────
    function setupModeToggle() {
        document.addEventListener('click', function (e) {
            var btn = e.target.closest('.mode-btn');
            if (!btn) return;
            var mode = btn.getAttribute('data-mode');
            if (mode === _filterMode) return;
            _filterMode = mode;
            document.querySelectorAll('.mode-btn').forEach(function (b) {
                b.classList.toggle('active', b.getAttribute('data-mode') === mode);
            });
            render(currentData);
        });
    }

    // ── 上下文展开/收起（事件委托） ────────────────────────
    function setupContextToggles() {
        $results.addEventListener('click', function (e) {
            // Host 折叠/展开
            var hostHeader = e.target.closest('.host-header');
            if (hostHeader) {
                var host = hostHeader.getAttribute('data-host');
                if (host) {
                    _hostFoldState[host] = !_hostFoldState[host];
                    render(currentData);
                }
                return;
            }

            // RequestType 折叠/展开（三级结构第二级）
            var typeHeader = e.target.closest('.host-type-header');
            if (typeHeader) {
                var tHost = typeHeader.getAttribute('data-host');
                var tType = typeHeader.getAttribute('data-reqtype');
                if (tHost && tType) {
                    var typeKey = tHost + '|' + tType;
                    _typeFoldState[typeKey] = !_typeFoldState[typeKey];
                    render(currentData);
                }
                return;
            }

            // Path 敏感数据展开/收起（三级结构第三级）

            var target = e.target.closest('.context-toggle, .type-item-row');
            if (!target) return;

            var toggle = target.classList.contains('context-toggle')
                ? target
                : target.parentNode.querySelector('.context-toggle');
            if (!toggle) return;
            var box = toggle.parentNode.querySelector('.context-box');
            if (!box) return;
            var isOpen = box.classList.contains('open');
            if (isOpen) {
                box.classList.remove('open');
                box.style.display = 'none';
                toggle.textContent = '▼ 查看上下文';
            } else {
                box.classList.add('open');
                box.style.display = 'block';
                toggle.textContent = '▲ 隐藏上下文';
            }
        });
    }
    setupContextToggles();

    // ── 辅助函数 ──────────────────────────────────────────────

    /** 获取类型显示名 */
    function getTypeName(item) {
        if (!item) return '';
        // 优先用 data 自带的 name
        if (item.name) return item.name;
        // 其次从 typeNameMap 查找 group
        var type = item.type || '';
        var group = item.group || '';
        return typeNameMap[group] || typeNameMap[type] || type;
    }

    /** 多选 toggle：已存在则移除，不存在则追加 */
    function toggleSelectedType(typeKey) {
        var idx = _selectedTypes.indexOf(typeKey);
        if (idx !== -1) {
            _selectedTypes.splice(idx, 1);
        } else {
            _selectedTypes.push(typeKey);
        }
    }

    /** 归一化 type key（plate 子类型 → 'plate'）*/
    function matchesTypeGroup(type, group) {
        if (group === 'plate' || (type && type.indexOf('plate') === 0)) return 'plate';
        return type;
    }

    // ── 网络请求聚合辅助函数 ────────────────────────────────────

    /** 从 URL 提取 hostname（支持 http/https/ws/wss） */
    function extractHostFromUrl(url) {
        var m = url.match(/(https?|wss?):\/\/([^\/\?]+)/);
        return m ? m[2] : '(unknown)';
    }

    /** 从 URL 提取 "GET /path"（用于非 WebSocket 请求） */
    function extractPathname(url, method) {
        var m = url.match(/(https?|wss?):\/\/[^\/]+(\/[^?\s]*)/);
        var path = m ? (m[2] || '/') : url;
        return (method || 'GET') + ' ' + path;
    }

    /** 将 requestType 值转为可读标签 */
    function getRequestTypeLabel(type) {
        var labels = {
            'xmlhttprequest': 'XMLHttpRequest',
            'fetch': 'Fetch',
            'websocket': 'WebSocket',
            'beacon': 'Beacon',
            'main_frame': 'Main Frame',
            'sub_frame': 'Sub Frame',
            'stylesheet': 'Stylesheet',
            'script': 'Script',
            'image': 'Image',
            'font': 'Font',
            'ping': 'Ping',
            'other': 'Other'
        };
        return labels[(type || '').toLowerCase()] || type || 'Unknown';
    }

    /** 网络来源列表（用于 split 和聚合） */
    var NETWORK_SOURCES = ['request_meta', 'request_header_adv', 'response_header_adv',
                           'request_body', 'response_body', 'ws_send', 'ws_receive'];

    /** 判断是否为网络来源 */
    function isNetworkSource(source) {
        return NETWORK_SOURCES.indexOf(source) !== -1;
    }

    /**
     * 将网络来源 items 按 host → requestType → method+path 三级聚合
     * 使用 url/method 字段（所有 item 都有），而非 value 字段。
     * WebSocket 请求保留完整 URL。
     */
    function hostGroupRequests(items) {
        var hosts = {};
        for (var i = 0; i < items.length; i++) {
            var it = items[i];
            var url = it.url || '';
            var method = it.method || '';
            var reqType = (it.requestType || 'other').toLowerCase();
            var host = extractHostFromUrl(url);
            var isWs = url.match(/^wss?:/);
            var mp = isWs ? (method + ' ' + url.replace(/\?.*$/, '')) : extractPathname(url, method);

            if (!hosts[host]) hosts[host] = { types: {} };
            if (!hosts[host].types[reqType]) hosts[host].types[reqType] = { paths: {}, total: 0 };
            if (!hosts[host].types[reqType].paths[mp]) {
                hosts[host].types[reqType].paths[mp] = { count: 0, method: items[i].method || '' };
            }
            hosts[host].types[reqType].paths[mp].count++;
            hosts[host].types[reqType].total++;
        }

        var result = [];
        var hostNames = Object.keys(hosts);
        for (var h = 0; h < hostNames.length; h++) {
            var host = hostNames[h];
            var typeEntries = [];
            var hostTotal = 0;
            var typeNames = Object.keys(hosts[host].types);

            for (var t = 0; t < typeNames.length; t++) {
                var reqType = typeNames[t];
                var typeData = hosts[host].types[reqType];
                var pathKeys = Object.keys(typeData.paths);
                var paths = [];
                for (var p = 0; p < pathKeys.length; p++) {
                    paths.push({
                        methodPath: pathKeys[p],
                        count: typeData.paths[pathKeys[p]].count
                    });
                }
                paths.sort(function (a, b) { return b.count - a.count; });

                typeEntries.push({
                    requestType: reqType,
                    typeLabel: getRequestTypeLabel(reqType),
                    total: typeData.total,
                    paths: paths
                });
                hostTotal += typeData.total;
            }
            typeEntries.sort(function (a, b) { return b.total - a.total; });

            result.push({ host: host, total: hostTotal, types: typeEntries });
        }
        result.sort(function (a, b) { return b.total - a.total; });
        return result;
    }

    /** 将所有数据扁平化为数组 */
    function flattenData(data) {
        var arr = [];
        var urls = Object.keys(data);
        for (var u = 0; u < urls.length; u++) {
            for (var i = 0; i < data[urls[u]].length; i++) {
                arr.push(data[urls[u]][i]);
            }
        }
        return arr;
    }

    /** 按类型过滤 */
    function matchesType(item, type) {
        if (!type) return true;
        // 'plate' 匹配所有 plate_* 子类型
        if (type === 'plate') return item.group === 'plate' || item.type.indexOf('plate') === 0;
        return item.type === type || item.group === type;
    }

    /** 按来源过滤 */
    function matchesSource(item, source) {
        if (!source) return true;
        return item.source === source;
    }

    /** 按 URL 过滤 */
    function matchesUrl(item, urlText) {
        if (!urlText) return true;
        var u = (item.url || '').toLowerCase();
        return u.indexOf(urlText) !== -1;
    }

    /** 按搜索文本过滤 */
    function matchesSearch(item, searchText) {
        if (!searchText) return true;
        var val = (item.value || '').toLowerCase();
        return val.indexOf(searchText) !== -1;
    }

    /** 按字段分组 */
    function groupBy(items, field) {
        var groups = {};
        for (var i = 0; i < items.length; i++) {
            var key = items[i][field] || 'unknown';
            if (!groups[key]) groups[key] = [];
            groups[key].push(items[i]);
        }
        return groups;
    }

    /** 来源标签 */
    function sourceTag(s) {
        if (s === 'request_header') return '请求头';
        if (s === 'request_body') return '请求体';
        if (s === 'response_header') return '响应头';
        if (s === 'response_body') return '响应体';
        if (s === 'ws_send') return 'WS 发送';
        if (s === 'ws_receive') return 'WS 接收';
        if (s === 'dom') return 'DOM';
        if (s === 'request_header_adv') return '请求头(高)';
        if (s === 'response_header_adv') return '响应头(高)';
        if (s === 'request_meta') return '请求元信息';
        return s;
    }

    /** 简单转义 */
    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    /** 渲染请求类型标签 */
    function renderReqTypeTag(reqType) {
        if (!reqType) return '';
        var lower = reqType.toLowerCase();
        var label = lower === 'fetch' ? 'Fetch' : lower === 'xhr' ? 'XHR' : lower === 'dom' ? 'DOM' : lower === 'beacon' ? 'Beacon' : reqType;
        return '<span class="reqtype-tag ' + lower + '">' + label + '</span>';
    }

    /** 渲染 HTTP 方法标签 */
    function renderMethodTag(method) {
        if (!method) return '';
        var lower = method.toLowerCase();
        return '<span class="method-tag ' + lower + '">' + escapeHtml(method) + '</span>';
    }

    /** 渲染来源 URL（可点击链接或纯文本） */
    function renderUrl(url, requestType) {
        var reqTag = renderReqTypeTag(requestType);

        if (!url || url === '(unknown)' || url === '') {
            return '<div class="source-url">' + reqTag + '<span class="unknown">(unknown)</span></div>';
        }
        if (url.indexOf('http://') === 0 || url.indexOf('https://') === 0) {
            var display = url.length > 64 ? escapeHtml(url.slice(0, 61)) + '...' : escapeHtml(url);
            return '<div class="source-url">' + reqTag + '<a href="' + escapeHtml(url) + '" target="_blank" title="' + escapeHtml(url) + '">' + display + '</a></div>';
        }
        return '<div class="source-url">' + reqTag + '<span title="' + escapeHtml(url) + '">' + escapeHtml(url) + '</span></div>';
    }

    // ── 过滤事件 ──────────────────────────────────────────────
    $filterType.addEventListener('change', function () {
        render(currentData);
    });
    $filterSource.addEventListener('change', function () { render(currentData); });

    // 文本输入：防抖 200ms 后重新渲染
    var _filterTimer = null;
    function scheduleFilter() {
        if (_filterTimer) clearTimeout(_filterTimer);
        _filterTimer = setTimeout(function () {
            _filterTimer = null;
            render(currentData);
        }, 200);
    }
    $filterUrl.addEventListener('input', scheduleFilter);
    $searchText.addEventListener('input', scheduleFilter);

    // ── 导出 JSON ─────────────────────────────────────────────
    $btnJSON.addEventListener('click', function () {
        var data = flattenData(currentData);
        if (data.length === 0) { alert('暂无数据可导出'); return; }
        var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        downloadBlob(blob, 'datasentry-' + exportTimestamp() + '.json');
    });

    // ── 导出 CSV ─────────────────────────────────────────────
    $btnCSV.addEventListener('click', function () {
        var data = flattenData(currentData);
        if (data.length === 0) { alert('暂无数据可导出'); return; }
        var headers = ['timestamp', 'type', 'name', 'value', 'source', 'url', 'method', 'requestType', 'context', 'status'];
        var rows = data.map(function (item) {
            return [
                item.timestamp ? new Date(item.timestamp).toISOString() : '',
                item.type || '',
                item.name || '',
                '"' + (item.value || '').replace(/"/g, '""') + '"',
                item.source || '',
                '"' + (item.url || '').replace(/"/g, '""') + '"',
                item.method || '',
                item.requestType || '',
                '"' + (item.context || '').replace(/"/g, '""') + '"',
                item.status || ''
            ].join(',');
        });
        var csv = headers.join(',') + '\n' + rows.join('\n');
        var blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
        downloadBlob(blob, 'datasentry-' + exportTimestamp() + '.csv');
    });

    // ── 导出 Markdown ─────────────────────────────────────────
    $btnMD.addEventListener('click', function () {
        var data = flattenData(currentData);
        if (data.length === 0) { alert('暂无数据可导出'); return; }
        var md = generateMarkdown(data);
        var blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
        downloadBlob(blob, 'datasentry-' + exportTimestamp() + '.md');
    });

    function generateMarkdown(items) {
        var now = new Date().toISOString();
        var lines = [];
        lines.push('# DataSentry 检测报告');
        lines.push('');
        lines.push('> 导出时间：' + now);
        lines.push('> 总命中数：' + items.length);
        lines.push('');

        // 按 URL 分组
        var urlGroups = {};
        for (var i = 0; i < items.length; i++) {
            var item = items[i];
            var u = item.url || '(unknown)';
            if (!urlGroups[u]) urlGroups[u] = [];
            urlGroups[u].push(item);
        }

        var urls = Object.keys(urlGroups).sort();
        for (var u = 0; u < urls.length; u++) {
            var url = urls[u];
            var group = urlGroups[url];
            lines.push('## ' + url);
            lines.push('');
            lines.push('| 类型 | 来源 | 方法 | 匹配值 | 状态码 | 上下文 |');
            lines.push('|------|------|------|--------|--------|--------|');

            for (var i = 0; i < group.length; i++) {
                var item = group[i];
                var typeName = getTypeName(item);
                var src = sourceTag(item.source);
                var method = item.method || '-';
                var val = item.value || '';
                var status = item.status || '-';
                var ctx = item.context || '';
                // 转义 Markdown 表格中的管道符
                val = val.replace(/\|/g, '\\|');
                ctx = ctx.replace(/\|/g, '\\|').replace(/\n/g, ' ');
                lines.push('| ' + typeName + ' | ' + src + ' | ' + method + ' | `' + val + '` | ' + status + ' | ' + ctx + ' |');
            }
            lines.push('');
        }

        return lines.join('\n');
    }

    // ── 导出 HTML ─────────────────────────────────────────────
    $btnHTML.addEventListener('click', function () {
        var data = flattenData(currentData);
        if (data.length === 0) { alert('暂无数据可导出'); return; }
        var html = generateHTML(data);
        var blob = new Blob([html], { type: 'text/html;charset=utf-8' });
        downloadBlob(blob, 'datasentry-' + exportTimestamp() + '.html');
    });

    function generateHTML(items) {
        var now = new Date().toISOString();

        // 按 URL 分组
        var urlGroups = {};
        for (var i = 0; i < items.length; i++) {
            var item = items[i];
            var u = item.url || '(unknown)';
            if (!urlGroups[u]) urlGroups[u] = [];
            urlGroups[u].push(item);
        }

        var urls = Object.keys(urlGroups).sort();
        var bodyHtml = '';

        // 统计摘要
        var typeCounts = {};
        for (var i = 0; i < items.length; i++) {
            var name = getTypeName(items[i]);
            typeCounts[name] = (typeCounts[name] || 0) + 1;
        }
        var typeNames = Object.keys(typeCounts).sort(function (a, b) {
            return typeCounts[b] - typeCounts[a];
        });
        bodyHtml += '<div class="summary">';
        for (var t = 0; t < typeNames.length; t++) {
            bodyHtml += '<span class="tag">' + escapeHtml(typeNames[t]) + ' (' + typeCounts[typeNames[t]] + ')</span>';
        }
        bodyHtml += '</div>';

        // 各域名详情
        for (var u = 0; u < urls.length; u++) {
            var url = urls[u];
            var group = urlGroups[url];
            bodyHtml += '<div class="source-section">';
            bodyHtml += '<h2>' + escapeHtml(url) + '</h2>';
            bodyHtml += '<table><thead><tr>' +
                '<th>类型</th><th>来源</th><th>方法</th><th>匹配值</th><th>状态</th><th>上下文</th>' +
                '</tr></thead><tbody>';

            for (var i = 0; i < group.length; i++) {
                var item = group[i];
                bodyHtml += '<tr>' +
                    '<td>' + escapeHtml(getTypeName(item)) + '</td>' +
                    '<td>' + sourceTag(item.source) + '</td>' +
                    '<td>' + escapeHtml(item.method || '-') + '</td>' +
                    '<td><code>' + escapeHtml(item.value || '') + '</code></td>' +
                    '<td>' + (item.status || '-') + '</td>' +
                    '<td class="ctx">' + escapeHtml(item.context || '') + '</td>' +
                    '</tr>';
            }

            bodyHtml += '</tbody></table></div>';
        }

        return '<!DOCTYPE html>' +
        '<html lang="zh-CN"><head><meta charset="UTF-8">' +
        '<title>DataSentry 检测报告</title>' +
        '<style>' +
            'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;max-width:960px;margin:30px auto;padding:0 20px;color:#333;font-size:14px;}' +
            'h1{color:#1a1a2e;border-bottom:2px solid #e74c3c;padding-bottom:8px;}' +
            'h2{font-size:16px;color:#2c3e50;margin-top:24px;word-break:break-all;}' +
            '.meta{color:#999;font-size:13px;margin:-8px 0 20px;}' +
            '.summary{margin:16px 0;line-height:2;}' +
            '.tag{display:inline-block;background:#e8f5e9;color:#27ae60;padding:2px 10px;border-radius:12px;font-size:13px;margin:2px 4px;}' +
            '.source-section{background:#fff;border:1px solid #eee;border-radius:8px;padding:12px 16px;margin-bottom:16px;}' +
            'table{width:100%;border-collapse:collapse;font-size:13px;}' +
            'th{text-align:left;padding:6px 8px;background:#f5f6f8;font-weight:600;color:#555;border-bottom:2px solid #ddd;}' +
            'td{padding:5px 8px;border-bottom:1px solid #f0f0f0;word-break:break-all;}' +
            'tr:hover{background:#fafbfc;}' +
            'code{font-family:"Courier New",monospace;background:#f5f5f5;padding:1px 4px;border-radius:3px;font-size:12px;word-break:break-all;}' +
            '.ctx{font-size:12px;color:#888;max-width:200px;}' +
            '.footer{text-align:center;color:#bbb;font-size:12px;margin:30px 0;}' +
        '</style></head><body>' +
        '<h1>DataSentry 检测报告</h1>' +
        '<p class="meta">导出时间：' + now + ' ｜ 总命中数：' + items.length + '</p>' +
        bodyHtml +
        '<p class="footer">Generated by DataSentry</p>' +
        '</body></html>';
    }

    // ── 复制 JSON ─────────────────────────────────────────────
    $btnCopy.addEventListener('click', function () {
        var data = flattenData(currentData);
        if (data.length === 0) { alert('暂无数据可复制'); return; }
        var text = JSON.stringify(data, null, 2);
        navigator.clipboard.writeText(text).then(function () {
            $status.textContent = '[OK] 已复制 ' + data.length + ' 条';
            setTimeout(function () { $status.textContent = '就绪'; }, 2000);
        }).catch(function () {
            var ta = document.createElement('textarea');
            ta.value = text;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            $status.textContent = '[OK] 已复制';
            setTimeout(function () { $status.textContent = '就绪'; }, 2000);
        });
    });

    function exportTimestamp() {
        var d = new Date();
        return d.getFullYear() +
            String(d.getMonth() + 1).padStart(2, '0') +
            String(d.getDate()).padStart(2, '0') + '_' +
            String(d.getHours()).padStart(2, '0') +
            String(d.getMinutes()).padStart(2, '0');
    }

    function downloadBlob(blob, filename) {
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    // ── 清除 ──────────────────────────────────────────────────
    $btnClear.addEventListener('click', function () {
        if (!currentTabId) return;
        if (!confirm('确认清除当前页面的所有检测记录？')) return;
        chrome.runtime.sendMessage({ type: 'clearHits', tabId: currentTabId }, function () {
            currentData = {};
            render(currentData);
        });
    });

    // ── 加载主题 ──────────────────────────────────────────────
    function loadTheme() {
        chrome.storage.sync.get('datasentry_settings', function (items) {
            var settings = items.datasentry_settings || {};
            var theme = settings.theme;
            if (!theme) {
                theme = window.matchMedia('(prefers-color-scheme: light)').matches
                    ? 'light' : 'vscode-dark';
            }
            document.documentElement.setAttribute('data-theme', theme);
        });
    }

    // ── 加载模式指示 ────────────────────────────────────────────
    chrome.runtime.sendMessage({ type: 'getConfig' }, function (resp) {
        if (resp && resp.type === 'config') {
            if (resp.storageMode === 'meta') {
                $modeIndicator.innerHTML = '' +
                    '<svg viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>' +
                    ' 仅元信息';
                $modeIndicator.className = 'mode-badge meta';
            } else {
                $modeIndicator.innerHTML = '' +
                    '<svg viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>' +
                    ' 完整值';
                $modeIndicator.className = 'mode-badge full';
            }
        }
    });

    // ── 设置按钮 ──────────────────────────────────────────────
    $btnSettings.addEventListener('click', function () {
        chrome.runtime.openOptionsPage();
    });

    // ── 实时更新监听 ──────────────────────────────────────────
    chrome.runtime.onMessage.addListener(function (msg) {
        if (msg.type === 'update' && msg.tabId === currentTabId && msg.data) {
            var newItems = msg.data;
            for (var i = 0; i < newItems.length; i++) {
                var item = newItems[i];
                var url = item.url || '(unknown)';
                if (!currentData[url]) currentData[url] = [];
                var exists = currentData[url].some(function (ex) {
                    return ex.value === item.value && ex.type === item.type;
                });
                if (!exists) {
                    currentData[url].push(item);
                }
            }
            render(currentData);
        }
    });

    // ── 启动 ──────────────────────────────────────────────────
    loadTheme();
    buildTypeMap();
    populateTypeFilter();
    setupStatsFilter();
    setupModeToggle();

})();
