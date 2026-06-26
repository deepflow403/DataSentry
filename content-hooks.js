/**
 * DataSentry — Main World Hook（运行在 MAIN world）
 *
 * 此文件通过 manifest.json 的 "world": "MAIN" 注入到页面主世界，
 * 负责统一采集五大数据源：请求头、请求体、响应头、响应体。
 *
 * 注意：MAIN world 无法访问 chrome.runtime API，
 * 检测结果通过 window.postMessage 桥接到 ISOLATED world。
 *
 * 安全设计：此文件仅做采集，不做任何过滤或配置判断。
 * 所有数据源开关逻辑在 content.js（ISOLATED world）中执行，避免被页面篡改。
 *
 * 依赖：无（独立运行）
 */

(function () {
    'use strict';

    if (window.__datasentryMain) return;
    window.__datasentryMain = true;

    /* ── 辅助函数 ────────────────────────────── */

    function shouldParseContentType(ct) {
        if (!ct) return false;
        var lower = ct.toLowerCase();
        return lower.indexOf('json') !== -1 ||
               lower.indexOf('text') !== -1 ||
               lower.indexOf('html') !== -1 ||
               lower.indexOf('xml') !== -1 ||
               lower.indexOf('javascript') !== -1;
    }

    function parseResponseText(text, ct) {
        if (!text) return '';
        if (text.length > 1048576) {
            text = text.slice(0, 1048576);
        }
        if (ct && ct.toLowerCase().indexOf('json') !== -1) {
            try {
                text = JSON.stringify(JSON.parse(text));
            } catch (e) {}
        }
        return text;
    }

    function getBodyAsString(body) {
        if (body === null || body === undefined) return null;
        if (typeof body === 'string') return body;
        return null;
    }

    /**
     * 将各种格式的 headers 序列化为统一字符串
     * 支持：Headers 实例、普通对象
     */
    function headersToString(headers) {
        if (!headers) return '';
        var parts = [];
        if (typeof headers.forEach === 'function') {
            headers.forEach(function (v, k) {
                parts.push(k + ': ' + v);
            });
        } else if (typeof headers === 'object') {
            for (var key in headers) {
                if (headers.hasOwnProperty(key)) {
                    parts.push(key + ': ' + headers[key]);
                }
            }
        }
        return parts.join('\n');
    }

    /* ── URL 补全 ────────────────────────────── */

    function resolveUrl(url) {
        if (!url) return '';
        if (url.indexOf('http://') === 0 || url.indexOf('https://') === 0) return url;
        var base = window.location.origin;
        if (url.indexOf('/') === 0) {
            return base + url;
        }
        return base + '/' + url;
    }

    /* ── 桥接上报 ────────────────────────────── */

    function reportToIsolated(type, text, url, method, status, reqType) {
        if (!text) return;
        window.postMessage({
            source: '__datasentry_detect__',
            payload: { type: type, text: text, url: url, method: method, status: status, reqType: reqType || '' }
        }, '*');
    }

    /* ── Fetch 覆写 ──────────────────────────── */

    var originalFetch = window.fetch;

    if (typeof originalFetch === 'function' && !originalFetch.__datasentry) {
        window.fetch = function (input, init) {
            var url = '';
            if (typeof input === 'string') {
                url = resolveUrl(input);
            } else if (input && typeof input === 'object') {
                url = resolveUrl(input.url || '');
            }

            var method = 'GET';
            if (init && init.method) {
                method = init.method.toUpperCase();
            } else if (input && typeof input === 'object' && input.method) {
                method = input.method.toUpperCase();
            }

            // ── 采集请求头 ──
            if (init && init.headers) {
                var reqHdr = headersToString(init.headers);
                if (reqHdr) {
                    reportToIsolated('request_header', reqHdr, url, method, 0, 'fetch');
                }
            }

            // ── 采集请求体 ──
            var reqBody = (init && init.body) || null;
            var bodyStr = getBodyAsString(reqBody);
            if (bodyStr) {
                reportToIsolated('request_body', bodyStr, url, method, 0, 'fetch');
            }

            try {
                return originalFetch.call(window, input, init).then(function (response) {
                    // ── 采集响应头 ──
                    if (response.headers) {
                        var respHdr = headersToString(response.headers);
                        if (respHdr) {
                            reportToIsolated('response_header', respHdr, url, method, response.status, 'fetch');
                        }
                    }

                    // ── 采集响应体 ──
                    var ct = response.headers ? response.headers.get('content-type') : '';
                    if (shouldParseContentType(ct)) {
                        response.clone().text().then(function (text) {
                            text = parseResponseText(text, ct);
                            if (text) {
                                reportToIsolated('response_body', text, url, method, response.status, 'fetch');
                            }
                        }).catch(function () {});
                    }
                    return response;
                });
            } catch (e) {
                return originalFetch.call(window, input, init);
            }
        };

        window.fetch.__datasentry = true;
    }

    /* ── XHR 覆写（prototype 拦截，保持 instanceof 正常） ── */

    if (typeof XMLHttpRequest.prototype.open === 'function' && !XMLHttpRequest.prototype.__datasentry) {

        var _origOpen = XMLHttpRequest.prototype.open;
        var _origSend = XMLHttpRequest.prototype.send;
        var _origSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;

        XMLHttpRequest.prototype.open = function (method, url) {
            var resolved = (typeof url === 'string') ? resolveUrl(url) : (url ? resolveUrl(String(url)) : '');
            this.__ds_meta = {
                method: (typeof method === 'string') ? method.toUpperCase() : 'GET',
                url: resolved
            };
            // 每次 open 重置请求头记录（新的请求）
            this.__ds_headers = null;
            return _origOpen.apply(this, arguments);
        };

        // 覆写 setRequestHeader 以采集请求头
        XMLHttpRequest.prototype.setRequestHeader = function (header, value) {
            if (!this.__ds_headers) this.__ds_headers = {};
            this.__ds_headers[header] = value;
            return _origSetRequestHeader.apply(this, arguments);
        };

        XMLHttpRequest.prototype.send = function (body) {
            var meta = this.__ds_meta || { url: '', method: 'GET' };

            // ── 采集请求头 ──
            if (this.__ds_headers) {
                var reqHdr = headersToString(this.__ds_headers);
                if (reqHdr) {
                    reportToIsolated('request_header', reqHdr, meta.url, meta.method, 0, 'xhr');
                }
            }

            // ── 采集请求体 ──
            var bodyStr = getBodyAsString(body);
            if (bodyStr) {
                reportToIsolated('request_body', bodyStr, meta.url, meta.method, 0, 'xhr');
            }

            // ── 响应体 + 响应头检测（readystatechange） ──
            var self = this;
            this.addEventListener('readystatechange', function () {
                if (self.readyState === 4) {
                    try {
                        // 响应头
                        var allHeaders = self.getAllResponseHeaders ? self.getAllResponseHeaders() : '';
                        if (allHeaders) {
                            reportToIsolated('response_header', allHeaders, meta.url, meta.method, self.status, 'xhr');
                        }

                        // 响应体
                        var ct = self.getResponseHeader('content-type') || '';
                        if (shouldParseContentType(ct)) {
                            var text = self.responseText || '';
                            text = parseResponseText(text, ct);
                            if (text) {
                                reportToIsolated('response_body', text, meta.url, meta.method, self.status, 'xhr');
                            }
                        }
                    } catch (e) {}
                }
            });

            return _origSend.apply(this, arguments);
        };

        XMLHttpRequest.prototype.__datasentry = true;
    }

    /* ── sendBeacon 覆写 ─────────────────────────── */

    if (typeof navigator.sendBeacon === 'function' && !navigator.__datasentryBeacon) {
        var _origSendBeacon = navigator.sendBeacon.bind(navigator);
        navigator.sendBeacon = function (url, data) {
            var bodyStr = getBodyAsString(data);
            if (bodyStr) {
                reportToIsolated('request_body', bodyStr, resolveUrl(url), 'POST', 0, 'beacon');
            }
            return _origSendBeacon(url, data);
        };
        navigator.__datasentryBeacon = true;
    }

    /* ── WebSocket 覆写（prototype 拦截，保持 instanceof 正常） ── */

    if (typeof WebSocket !== 'function') return;
    if (WebSocket.prototype.__datasentryWs) return;

    var _origWsSend = WebSocket.prototype.send;
    var _origWsAddListener = WebSocket.prototype.addEventListener;

    // ── 发送拦截 ──
    WebSocket.prototype.send = function (data) {
        var str = getBodyAsString(data);
        if (str) {
            reportToIsolated('ws_send', str, this.url || '', 'SEND', 0, 'websocket');
        }
        return _origWsSend.apply(this, arguments);
    };

    // ── 接收拦截 路径A：addEventListener('message', ...) ──
    WebSocket.prototype.addEventListener = function (type, listener, options) {
        if (type === 'message' && typeof listener === 'function' && !listener.__datasentry) {
            var self = this;
            var wrapped = function (event) {
                var str = getBodyAsString(event.data);
                if (str) {
                    reportToIsolated('ws_receive', str, self.url || '', 'RECEIVE', 0, 'websocket');
                }
                return listener.apply(this, arguments);
            };
            wrapped.__datasentry = true;
            return _origWsAddListener.call(this, 'message', wrapped, options);
        }
        return _origWsAddListener.apply(this, arguments);
    };

    // ── 接收拦截 路径B：onmessage = fn ──
    try {
        var wsOnMessageDesc = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage');
        if (wsOnMessageDesc && wsOnMessageDesc.configurable) {
            Object.defineProperty(WebSocket.prototype, 'onmessage', {
                get: function () {
                    return wsOnMessageDesc.get ? wsOnMessageDesc.get.call(this) : this.__ds_onmessage;
                },
                set: function (fn) {
                    if (typeof fn === 'function' && !fn.__datasentry) {
                        var self = this;
                        var wrapped = function (event) {
                            var str = getBodyAsString(event.data);
                            if (str) {
                                reportToIsolated('ws_receive', str, self.url || '', 'RECEIVE', 0, 'websocket');
                            }
                            return fn.apply(this, arguments);
                        };
                        wrapped.__datasentry = true;
                        if (wsOnMessageDesc.set) wsOnMessageDesc.set.call(this, wrapped);
                        else this.__ds_onmessage = wrapped;
                    } else {
                        if (wsOnMessageDesc.set) wsOnMessageDesc.set.call(this, fn);
                        else this.__ds_onmessage = fn;
                    }
                }
            });
        }
    } catch (e) {}

    WebSocket.prototype.__datasentryWs = true;

})();
