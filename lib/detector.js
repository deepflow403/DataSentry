/**
 * DataSentry — 检测引擎
 *
 * 依赖 rules.js（定义 window.DataSentryRules）。
 * 暴露两个核心函数：
 *   match(text, sourceType, url, status)
 *   matchAll(text)
 *
 * 依赖关系：rules.js → detector.js（先后注入 content script）
 */

(function () {
    'use strict';

    var RULES_TARGET = typeof window !== 'undefined' ? window : globalThis;
    var rules = RULES_TARGET.DataSentryRules || [];

    // 编译所有规则：确保 pattern 启用了 global flag（供 matchAll 使用）
    function ensureGlobal(re) {
        return re.global ? re : new RegExp(re.source, re.flags + 'g');
    }

    var compiledRules = rules.map(function (rule) {
        return {
            type: rule.type,
            name: rule.name,
            group: rule.group,
            pattern: ensureGlobal(rule.pattern)
        };
    });

    // 大写去重辅助
    function toUpper(val) {
        return typeof val === 'string' ? val.toUpperCase() : val;
    }

    /**
     * 对给定文本执行所有规则检测
     *
     * @param {string} text       — 待检测文本
     * @param {string} sourceType — 数据来源: 'dom' | 'request_header' | 'request_body' | 'response_header' | 'response_body'
     * @param {string} url        — 来源 URL（可选）
     * @param {number} status     — HTTP 状态码（可选）
     * @param {Object} [contextOpts] — 上下文截取配置 { enabled, length }
     * @returns {Array<{type, name, value, source, url, status, timestamp, context}>}
     */
    function match(text, sourceType, url, status, contextOpts) {
        if (!text || typeof text !== 'string') return [];
        var results = [];
        var ts = Date.now();

        // 上下文截取配置
        var ctxEnabled = contextOpts && contextOpts.enabled !== false;
        var ctxLen = (contextOpts && typeof contextOpts.length === 'number' && contextOpts.length > 0)
            ? contextOpts.length : 50;

        for (var i = 0; i < compiledRules.length; i++) {
            var rule = compiledRules[i];
            var matches;
            try {
                matches = text.matchAll(rule.pattern);
            } catch (e) {
                continue;  // 规则异常（如自定义 ReDoS）跳过，不影响其余规则
            }
            for (var m of matches) {
                var val = m[1] || m[0];

                // 截取上下文：直接用 match.index 做 substring，O(1)
                var ctx = '';
                if (ctxEnabled) {
                    var start = Math.max(0, m.index - ctxLen);
                    var end = Math.min(text.length, m.index + m[0].length + ctxLen);
                    ctx = text.substring(start, end);
                }

                results.push({
                    type: rule.type,
                    name: rule.name,
                    value: val,
                    source: sourceType || 'dom',
                    url: url || '',
                    status: status || 0,
                    timestamp: ts,
                    context: ctx
                });
            }
        }

        return results;
    }

    /**
     * 全量扫描并去重（用于 DOM 初次检测）
     * 同值只保留第一条，不保留原始位置信息
     *
     * @param {string} text
     * @returns {Array} 去重后的结果数组
     */
    function matchAll(text, pageUrl, contextOpts) {
        var raw = match(text, 'dom', pageUrl || '', 0, contextOpts);
        var seen = {};
        var deduped = [];
        for (var i = 0; i < raw.length; i++) {
            var key = raw[i].type + '|' + toUpper(raw[i].value);
            if (seen[key]) continue;
            seen[key] = true;
            deduped.push(raw[i]);
        }
        return deduped;
    }

    /**
     * 重新初始化检测引擎，只编译启用的内置规则
     * 在 config 加载完成后调用，替换默认的 compiledRules
     *
     * @param {Object} enabledRules — { id_card: true, phone: true, ... }
     */
    function init(enabledRules) {
        compiledRules = [];

        if (!enabledRules || typeof enabledRules !== 'object') {
            // 无配置时启用全部规则
            for (var i = 0; i < rules.length; i++) {
                var r = rules[i];
                compiledRules.push({
                    type: r.type,
                    name: r.name,
                    group: r.group,
                    pattern: ensureGlobal(r.pattern)
                });
            }
            return;
        }

        for (var i = 0; i < rules.length; i++) {
            var r = rules[i];
            // 使用 group 作为配置 key（plate 子规则聚合到 plate 配置项）
            var configKey = r.group || r.type;
            if (enabledRules[configKey] === false) continue;
            compiledRules.push({
                type: r.type,
                name: r.name,
                group: r.group,
                pattern: ensureGlobal(r.pattern)
            });
        }
    }

    /**
     * 动态添加自定义规则到检测引擎
     * 在 config 加载完成后调用，将用户自定义规则注入 compiledRules
     *
     * @param {Array} customRules — 规则数组 [{id, name, pattern, flags, enabled}]
     */
    function addCustomRules(customRules) {
        if (!customRules || !customRules.length) return;
        for (var i = 0; i < customRules.length; i++) {
            var r = customRules[i];
            if (!r.enabled) continue;
            try {
                var re = new RegExp(r.pattern, r.flags || 'g');
                compiledRules.push({
                    type: r.id,
                    name: r.name,
                    group: 'custom',
                    pattern: ensureGlobal(re)
                });
            } catch (e) {
                // 非法正则跳过（存储时已校验，这里不应触发）
            }
        }
    }

    // ── 导出 ──────────────────────────────────────────────────
    var EXPORT_TARGET = typeof window !== 'undefined' ? window : globalThis;
    EXPORT_TARGET.DataSentryDetector = {
        match: match,
        matchAll: matchAll,
        init: init,
        addCustomRules: addCustomRules
    };

})();
