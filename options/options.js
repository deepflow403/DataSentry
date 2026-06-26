/**
 * DataSentry — 设置页面逻辑
 *
 * 依赖：lib/config.js（已在前置 script 标签加载）
 */
(function () {
    'use strict';
    var config = window.DataSentryConfig;
    if (!config) {
        document.body.innerHTML = '<p style="color:red;padding:20px;">配置模块加载失败</p>';
        return;
    }
    // ── DOM 引用 ──────────────────────────────────────────────
    var DOM = {
        excludedDomains: document.getElementById('excludedDomains'),
        rulesCheckboxes: document.querySelectorAll('[data-rule]'),
        storageRadios: document.querySelectorAll('[name="storageMode"]'),
        enableDOM: document.getElementById('enableDOM'),
        enableFetch: document.getElementById('enableFetch'),
        enableXHR: document.getElementById('enableXHR'),
        enableWebSocket: document.getElementById('enableWebSocket'),
        maxHitsPerTab: document.getElementById('maxHitsPerTab'),
        maxAgeHours: document.getElementById('maxAgeHours'),
        enableContext: document.getElementById('enableContext'),
        contextLengthRadios: document.querySelectorAll('[name="contextLength"]'),
        enableAdvancedMode: document.getElementById('enableAdvancedMode'),
        advModeNote: document.getElementById('advModeNote'),
        themeSelect: document.getElementById('themeSelect'),
        customRulesList: document.getElementById('customRulesList'),
        noCustomRules: document.getElementById('noCustomRules'),
        btnAddRule: document.getElementById('btnAddRule'),
        ruleModal: document.getElementById('ruleModal'),
        modalTitle: document.getElementById('modalTitle'),
        btnCloseModal: document.getElementById('btnCloseModal'),
        btnCancelModal: document.getElementById('btnCancelModal'),
        btnSaveRule: document.getElementById('btnSaveRule'),
        editRuleName: document.getElementById('editRuleName'),
        editRulePattern: document.getElementById('editRulePattern'),
        patternStatus: document.getElementById('patternStatus'),
        testText: document.getElementById('testText'),
        testResult: document.getElementById('testResult'),
        btnSave: document.getElementById('btnSave'),
        btnReset: document.getElementById('btnReset'),
        saveStatus: document.getElementById('saveStatus')
    };
    // ── 状态 ──────────────────────────────────────────────────
    var _customRules = [];     // 当前内存中的自定义规则
    var _editingId = null;     // 正在编辑的规则 ID（null=新增）
    // ── 工具 ──────────────────────────────────────────────────
    function generateId() {
        return 'custom_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    }
    // ── 主题加载与预览 ────────────────────────────────────────
    function applyTheme(theme) {
        document.documentElement.setAttribute('data-theme', theme || 'vscode-dark');
    }
    function loadTheme() {
        config.get(function (settings) {
            var theme = settings.theme;
            if (!theme) {
                theme = window.matchMedia('(prefers-color-scheme: light)').matches
                    ? 'light' : 'vscode-dark';
            }
            applyTheme(theme);
        });
    }
    // ── 加载配置到界面 ────────────────────────────────────────
    function loadSettings() {
        config.get(function (settings) {
            // 排除域名
            DOM.excludedDomains.value = (settings.excludedDomains || []).join('\n');
            // 规则开关
            for (var i = 0; i < DOM.rulesCheckboxes.length; i++) {
                var cb = DOM.rulesCheckboxes[i];
                var rule = cb.getAttribute('data-rule');
                cb.checked = settings.enabledRules[rule] !== false;
            }
            // 存储模式
            for (var j = 0; j < DOM.storageRadios.length; j++) {
                if (DOM.storageRadios[j].value === settings.storageMode) {
                    DOM.storageRadios[j].checked = true;
                }
            }
            // 检测范围
            DOM.enableDOM.checked = settings.enableDOM !== false;
            DOM.enableFetch.checked = settings.enableFetch !== false;
            DOM.enableXHR.checked = settings.enableXHR !== false;
            DOM.enableWebSocket.checked = settings.enableWebSocket !== false;
            // 数据存储
            DOM.maxHitsPerTab.value = settings.maxHitsPerTab || 5000;
            DOM.maxAgeHours.value = settings.maxAgeHours || 24;
            // 命中上下文
            DOM.enableContext.checked = settings.enableContext !== false;
            syncContextUI();
            var ctxLen = settings.contextLength || 50;
            for (var k = 0; k < DOM.contextLengthRadios.length; k++) {
                if (parseInt(DOM.contextLengthRadios[k].value, 10) === ctxLen) {
                    DOM.contextLengthRadios[k].checked = true;
                }
            }
            // 自定义规则
            _customRules = (settings.customRules || []).map(function (r) { return JSON.parse(JSON.stringify(r)); });
            renderCustomRules();
            // 高级网络检测
            DOM.enableAdvancedMode.checked = settings.enableAdvancedMode === true;
            toggleAdvModeNote(settings.enableAdvancedMode === true);
            // 主题
            DOM.themeSelect.value = settings.theme || 'vscode-dark';
        });
    }
    // ── 渲染自定义规则列表 ────────────────────────────────────
    function renderCustomRules() {
        var list = DOM.customRulesList;
        var empty = DOM.noCustomRules;
        if (_customRules.length === 0) {
            list.innerHTML = '';
            empty.style.display = 'block';
            return;
        }
        empty.style.display = 'none';
        var html = '';
        for (var i = 0; i < _customRules.length; i++) {
            var r = _customRules[i];
            var patternDisplay = r.pattern.length > 40 ? escapeHtml(r.pattern.slice(0, 37)) + '...' : escapeHtml(r.pattern);
            html += '<div class="rules-table-row" data-id="' + r.id + '">' +
                '<span class="col-enabled"><input type="checkbox" class="rule-toggle" ' + (r.enabled ? 'checked' : '') + '></span>' +
                '<span class="col-name">' + escapeHtml(r.name) + '</span>' +
                '<span class="col-pattern mono">' + patternDisplay + '</span>' +
                '<span class="col-actions">' +
                    '<button class="btn-icon-sm btn-edit" title="编辑">' +
                    '<svg viewBox="0 0 24 24" width="14" height="14" style="vertical-align:middle;stroke:currentColor;fill:none;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round;"><path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/></svg>' +
                    '</button>' +
                    '<button class="btn-icon-sm btn-delete" title="删除">' +
                    '<svg viewBox="0 0 24 24" width="14" height="14" style="vertical-align:middle;stroke:currentColor;fill:none;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round;"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>' +
                    '</button>' +
                '</span>' +
            '</div>';
        }
        list.innerHTML = html;
        // 事件绑定：启用/禁用切换
        var toggles = list.querySelectorAll('.rule-toggle');
        for (var t = 0; t < toggles.length; t++) {
            toggles[t].addEventListener('change', function () {
                var row = this.closest('.rules-table-row');
                var id = row.getAttribute('data-id');
                for (var n = 0; n < _customRules.length; n++) {
                    if (_customRules[n].id === id) {
                        _customRules[n].enabled = this.checked;
                        break;
                    }
                }
            });
        }
        // 事件绑定：编辑按钮
        var editBtns = list.querySelectorAll('.btn-edit');
        for (var e = 0; e < editBtns.length; e++) {
            editBtns[e].addEventListener('click', function () {
                var row = this.closest('.rules-table-row');
                openEditModal(row.getAttribute('data-id'));
            });
        }
        // 事件绑定：删除按钮
        var delBtns = list.querySelectorAll('.btn-delete');
        for (var d = 0; d < delBtns.length; d++) {
            delBtns[d].addEventListener('click', function () {
                var row = this.closest('.rules-table-row');
                var id = row.getAttribute('data-id');
                if (confirm('确认删除规则「' + getRuleName(id) + '」？')) {
                    _customRules = _customRules.filter(function (r) { return r.id !== id; });
                    renderCustomRules();
                }
            });
        }
    }
    function getRuleName(id) {
        for (var i = 0; i < _customRules.length; i++) {
            if (_customRules[i].id === id) return _customRules[i].name;
        }
        return '';
    }
    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }
    // ── 弹窗控制 ──────────────────────────────────────────────
    function openEditModal(id) {
        _editingId = id || null;
        var isNew = !_editingId;
        DOM.modalTitle.textContent = isNew ? '新增规则' : '编辑规则';
        DOM.editRuleName.value = '';
        DOM.editRulePattern.value = '';
        DOM.patternStatus.textContent = '';
        DOM.patternStatus.className = 'pattern-status';
        DOM.testText.value = '';
        DOM.testResult.textContent = '';
        DOM.testResult.className = 'test-result';
        if (!isNew) {
            for (var i = 0; i < _customRules.length; i++) {
                if (_customRules[i].id === _editingId) {
                    DOM.editRuleName.value = _customRules[i].name;
                    DOM.editRulePattern.value = _customRules[i].pattern;
                    validatePattern();
                    break;
                }
            }
        }
        DOM.ruleModal.style.display = 'flex';
        DOM.editRuleName.focus();
    }
    function closeModal() {
        DOM.ruleModal.style.display = 'none';
        _editingId = null;
    }
    // ── 正则校验 ──────────────────────────────────────────────
    function validatePattern() {
        var pattern = DOM.editRulePattern.value.trim();
        var status = DOM.patternStatus;
        if (!pattern) {
            status.textContent = '';
            status.className = 'pattern-status';
            return false;
        }
        try {
            new RegExp(pattern, 'g');
            status.textContent = '[✓] 正则表达式合法';
            status.className = 'pattern-status valid';
            return true;
        } catch (e) {
            status.textContent = '[X] ' + e.message;
            status.className = 'pattern-status invalid';
            return false;
        }
    }
    // ── 正则测试 ──────────────────────────────────────────────
    function runTest() {
        var pattern = DOM.editRulePattern.value.trim();
        var text = DOM.testText.value;
        var result = DOM.testResult;
        if (!text) {
            result.textContent = '';
            result.className = 'test-result';
            return;
        }
        try {
            var re = new RegExp(pattern, 'g');
            var matches = Array.from(text.matchAll(re));
            if (matches.length === 0) {
                result.textContent = '[X] 无匹配结果';
                result.className = 'test-result fail';
            } else {
                var vals = matches.map(function (m) { return m[1] || m[0]; });
                result.innerHTML = '[OK] 匹配成功 (' + matches.length + ' 个):<br>' +
                    vals.map(function (v) { return '<code>' + escapeHtml(v) + '</code>'; }).join(' ');
                result.className = 'test-result success';
            }
        } catch (e) {
            result.textContent = '[X] 正则错误: ' + e.message;
            result.className = 'test-result fail';
        }
    }
    // ── 保存规则（从弹窗） ────────────────────────────────────
    function saveRuleFromModal() {
        var name = DOM.editRuleName.value.trim();
        var pattern = DOM.editRulePattern.value.trim();
        if (!name) { alert('请输入规则名称'); DOM.editRuleName.focus(); return; }
        if (!pattern) { alert('请输入正则表达式'); DOM.editRulePattern.focus(); return; }
        // 校验正则
        try {
            new RegExp(pattern, 'g');
        } catch (e) {
            alert('正则表达式不合法: ' + e.message);
            return;
        }
        var isNew = !_editingId;
        if (isNew) {
            _customRules.push({
                id: generateId(),
                name: name,
                pattern: pattern,
                flags: 'g',
                enabled: true
            });
        } else {
            for (var i = 0; i < _customRules.length; i++) {
                if (_customRules[i].id === _editingId) {
                    _customRules[i].name = name;
                    _customRules[i].pattern = pattern;
                    break;
                }
            }
        }
        renderCustomRules();
        closeModal();
    }
    // ── 从界面收集配置 ──────────────────────────────────────
    function collectSettings() {
        var domains = DOM.excludedDomains.value
            .split('\n')
            .map(function (s) { return s.trim(); })
            .filter(function (s) { return s.length > 0; });
        var enabledRules = {};
        for (var i = 0; i < DOM.rulesCheckboxes.length; i++) {
            var cb = DOM.rulesCheckboxes[i];
            enabledRules[cb.getAttribute('data-rule')] = cb.checked;
        }
        var storageMode = 'full';
        for (var j = 0; j < DOM.storageRadios.length; j++) {
            if (DOM.storageRadios[j].checked) {
                storageMode = DOM.storageRadios[j].value;
                break;
            }
        }
        var contextLength = 50;
        for (var k = 0; k < DOM.contextLengthRadios.length; k++) {
            if (DOM.contextLengthRadios[k].checked) {
                contextLength = parseInt(DOM.contextLengthRadios[k].value, 10);
                break;
            }
        }
        return {
            excludedDomains: domains,
            enabledRules: enabledRules,
            storageMode: storageMode,
            enableDOM: DOM.enableDOM.checked,
            enableFetch: DOM.enableFetch.checked,
            enableXHR: DOM.enableXHR.checked,
            enableWebSocket: DOM.enableWebSocket.checked,
            maxHitsPerTab: parseInt(DOM.maxHitsPerTab.value, 10) || 5000,
            maxAgeHours: parseInt(DOM.maxAgeHours.value, 10) || 24,
            enableContext: DOM.enableContext.checked,
            contextLength: contextLength,
            enableAdvancedMode: DOM.enableAdvancedMode.checked,
            customRules: _customRules,
            theme: DOM.themeSelect.value || 'vscode-dark'
        };
    }
    // ── 保存 ──────────────────────────────────────────────────
    function saveSettings() {
        var settings = collectSettings();
        DOM.saveStatus.textContent = '[*] 保存中...';
        DOM.saveStatus.className = 'save-status saving';
        // 如果启用高级网络检测，先确认 webRequest 权限
        function doSave() {
            config.save(settings, function (success) {
                if (success) {
                    DOM.saveStatus.textContent = '[OK] 设置已保存';
                    DOM.saveStatus.className = 'save-status success';
                    // 通知 background 刷新并广播到所有标签页
                    notifyBackgroundConfigUpdated();
                } else {
                    DOM.saveStatus.textContent = '[X] 保存失败';
                    DOM.saveStatus.className = 'save-status error';
                }
                setTimeout(function () {
                    if (DOM.saveStatus.textContent !== '[*] 保存中...') {
                        DOM.saveStatus.textContent = '';
                        DOM.saveStatus.className = 'save-status';
                    }
                }, 3000);
            });
        }
        if (settings.enableAdvancedMode) {
            chrome.permissions.contains({ permissions: ['webRequest'] }, function (granted) {
                if (granted) {
                    doSave();
                } else {
                    chrome.permissions.request({ permissions: ['webRequest'] }, function (granted2) {
                        if (granted2) {
                            doSave();
                        } else {
                            DOM.enableAdvancedMode.checked = false;
                            settings.enableAdvancedMode = false;
                            DOM.saveStatus.textContent = '[X] 需要 webRequest 权限才能启用高级模式';
                            DOM.saveStatus.className = 'save-status error';
                            setTimeout(function () {
                                DOM.saveStatus.textContent = '';
                                DOM.saveStatus.className = 'save-status';
                            }, 3000);
                        }
                    });
                }
            });
        } else {
            doSave();
        }
    }
    // ── 恢复默认 ──────────────────────────────────────────────
    function resetSettings() {
        if (!confirm('确认恢复为默认设置？（自定义规则也将被清空）')) return;
        config.reset(function (success) {
            if (success) {
                loadSettings();
                DOM.saveStatus.textContent = '[OK] 已恢复默认设置';
                DOM.saveStatus.className = 'save-status success';
                
                notifyBackgroundConfigUpdated();
                setTimeout(function () {
                    DOM.saveStatus.textContent = '';
                    DOM.saveStatus.className = 'save-status';
                }, 3000);
            }
        });
    }
    // ── 通知 background 配置已更新 ──────────────────────────────
    function notifyBackgroundConfigUpdated() {
        try {
            chrome.runtime.sendMessage({ type: 'config_updated' }).catch(function () {});
        } catch (e) {}
    }
    // ── 上下文 UI 联动 ──────────────────────────────────────────
    function syncContextUI() {
        var enabled = DOM.enableContext.checked;
        var group = document.getElementById('contextLengthGroup');
        if (enabled) {
            group.classList.remove('disabled');
            for (var i = 0; i < DOM.contextLengthRadios.length; i++) {
                DOM.contextLengthRadios[i].disabled = false;
            }
        } else {
            group.classList.add('disabled');
            for (var i = 0; i < DOM.contextLengthRadios.length; i++) {
                DOM.contextLengthRadios[i].disabled = true;
            }
        }
    }
    // ── 事件绑定 ──────────────────────────────────────────────
    DOM.btnSave.addEventListener('click', saveSettings);
    DOM.btnReset.addEventListener('click', resetSettings);
    // 自定义规则：新增
    DOM.btnAddRule.addEventListener('click', function () { openEditModal(null); });
    // 弹窗：关闭
    DOM.btnCloseModal.addEventListener('click', closeModal);
    DOM.btnCancelModal.addEventListener('click', closeModal);
    DOM.ruleModal.addEventListener('click', function (e) {
        if (e.target === DOM.ruleModal) closeModal();
    });
    // 弹窗：保存
    DOM.btnSaveRule.addEventListener('click', saveRuleFromModal);
    // 正则：实时校验
    DOM.editRulePattern.addEventListener('input', function () {
        validatePattern();
        runTest();
    });
    // 上下文开关联动
    DOM.enableContext.addEventListener('change', syncContextUI);
    // 高级模式提示联动
    function toggleAdvModeNote(enabled) {
        DOM.advModeNote.style.display = enabled ? 'block' : 'none';
    }
    DOM.enableAdvancedMode.addEventListener('change', function () {
        toggleAdvModeNote(this.checked);
    });
    // 测试：实时匹配
    DOM.testText.addEventListener('input', runTest);
    // 主题切换即时预览
    DOM.themeSelect.addEventListener('change', function () {
        applyTheme(this.value);
    });
    // ── 启动 ──────────────────────────────────────────────────
    loadTheme();
    loadSettings();
})();
