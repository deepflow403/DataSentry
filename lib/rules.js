/**
 * DataSentry — 敏感信息检测规则定义
 *
 * 三层规则体系：
 *   core     — 核心规则（默认启用），高价值低误报
 *   advanced — 高级规则（默认关闭），专项场景使用
 *   custom   — 自定义规则（用户在 Options 页面维护），存储在 config
 *
 * 每条规则包含：
 *   type            — 唯一标识（英文，用作 key）
 *   name            — 中文显示名
 *   group           — 展示分组（同 group 在 UI 中合并展示）
 *   category        — 'core' | 'advanced'
 *   defaultEnabled  — true | false
 *   pattern         — RegExp 对象（捕获组应是匹配值）
 */

(function () {
    'use strict';

    // ── 车牌用字符集（复用油猴脚本） ──────────────────────────
    var PROVINCES = '京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼';
    var ALL_PROV = PROVINCES + '使领';
    var LETTERS = 'A-HJ-NP-Za-hj-np-z';  // 不含 I、O

    // ── 正则规则列表 ──────────────────────────────────────────

    var RULES = [

        // ============================================================
        //  核心规则（默认启用）
        // ============================================================

        // 1. 身份证号（18 位）
        {
            type: 'id_card',
            name: '身份证号',
            group: 'id_card',
            category: 'core',
            defaultEnabled: true,
            pattern: /(?:^|[^\d])(\d{6}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])(?=$|[^\d])/g
        },

        // 2. 手机号（11 位中国大陆）
        {
            type: 'phone',
            name: '手机号',
            group: 'phone',
            category: 'core',
            defaultEnabled: true,
            pattern: /(?:^|[^\d])(1[3-9]\d{9})(?=$|[^\d])/g
        },

        // 3. 邮箱地址
        {
            type: 'email',
            name: '邮箱地址',
            group: 'email',
            category: 'core',
            defaultEnabled: true,
            pattern: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g
        },

        // 4. 普通车牌（7 位）
        {
            type: 'plate_regular',
            name: '普通车牌',
            group: 'plate',
            category: 'core',
            defaultEnabled: true,
            pattern: new RegExp(
                '(?:^|[^A-Za-z' + ALL_PROV + '·])' +
                '([' + ALL_PROV + '][' + LETTERS + '][' + LETTERS + '0-9]{4}[' + LETTERS + '0-9挂学警港澳])' +
                '(?=$|[^A-Za-z0-9一-鿿])', 'g'
            )
        },

        // 5. 新能源小型车牌（8 位，DF 在第 3 位）
        {
            type: 'plate_new_energy_small',
            name: '新能源小型车牌',
            group: 'plate',
            category: 'core',
            defaultEnabled: true,
            pattern: new RegExp(
                '(?:^|[^A-Za-z' + ALL_PROV + '·])' +
                '([' + ALL_PROV + '][' + LETTERS + '][DF][' + LETTERS + '0-9][0-9]{4})' +
                '(?=$|[^A-Z0-9一-鿿])', 'g'
            )
        },

        // 6. 新能源大型车牌（8 位，DF 在末尾）
        {
            type: 'plate_new_energy_large',
            name: '新能源大型车牌',
            group: 'plate',
            category: 'core',
            defaultEnabled: true,
            pattern: new RegExp(
                '(?:^|[^A-Za-z' + ALL_PROV + '·])' +
                '([' + ALL_PROV + '][' + LETTERS + '][0-9]{5}[DF])' +
                '(?=$|[^A-Z0-9一-鿿])', 'g'
            )
        },

        // 7. 港澳车牌（粤Z 字头）
        {
            type: 'plate_hk_macau',
            name: '港澳车牌',
            group: 'plate',
            category: 'core',
            defaultEnabled: true,
            pattern: /(?:^|[^\w·])(粤Z[·]?[A-Z0-9]{4}[港澳])(?=$|[^\w])/g
        },

        // 8. 内网 IP（A/B/C 三类私有地址）
        {
            type: 'internal_ip',
            name: '内网 IP',
            group: 'internal_ip',
            category: 'core',
            defaultEnabled: true,
            pattern: /(?:^|[^\d])(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})(?=$|[^\d])/g
        },

        // 9. JWT Token（eyJ 前缀，现代认证令牌）
        {
            type: 'jwt',
            name: 'JWT Token',
            group: 'jwt',
            category: 'core',
            defaultEnabled: true,
            pattern: /(?:^|[^a-zA-Z0-9_\-])(eyJ[a-zA-Z0-9_\-]+\.[a-zA-Z0-9_\-]+\.[a-zA-Z0-9_\-]+)(?=$|[^a-zA-Z0-9_\-])/g
        },

        // ============================================================
        //  高级规则（默认关闭）
        // ============================================================

        // 10. AWS AccessKey（AKIA 开头）
        {
            type: 'aws_access_key',
            name: 'AWS AccessKey',
            group: 'aws_access_key',
            category: 'advanced',
            defaultEnabled: false,
            pattern: /(?:^|[^A-Z0-9])(AKIA[0-9A-Z]{16})(?=$|[^A-Z0-9])/g
        },

        // 11. 阿里云 AccessKey（LTAI 开头）
        {
            type: 'aliyun_access_key',
            name: '阿里云 AccessKey',
            group: 'aliyun_access_key',
            category: 'advanced',
            defaultEnabled: false,
            pattern: /(?:^|[^A-Za-z0-9])(LTAI[0-9A-Za-z]{12,20})(?=$|[^A-Za-z0-9])/g
        },

        // 12. 腾讯云 SecretId（AKID 开头）
        {
            type: 'tencent_secret_id',
            name: '腾讯云 SecretId',
            group: 'tencent_secret_id',
            category: 'advanced',
            defaultEnabled: false,
            pattern: /(?:^|[^A-Za-z0-9])(AKID[a-zA-Z0-9]{15,30})(?=$|[^A-Za-z0-9])/g
        },

        // 13. GitHub Token（ghp_ / gho_ / github_pat_ 前缀）
        {
            type: 'github_token',
            name: 'GitHub Token',
            group: 'github_token',
            category: 'advanced',
            defaultEnabled: false,
            pattern: /(?:^|[^a-zA-Z0-9_])(ghp_[a-zA-Z0-9]{36}|gho_[a-zA-Z0-9]{36}|github_pat_[a-zA-Z0-9]{22}_[a-zA-Z0-9]{59})(?=$|[^a-zA-Z0-9_])/g
        },

        // 14. GitLab Token（glpat- 前缀）
        {
            type: 'gitlab_token',
            name: 'GitLab Token',
            group: 'gitlab_token',
            category: 'advanced',
            defaultEnabled: false,
            pattern: /(?:^|[^a-zA-Z0-9_-])(glpat-[a-zA-Z0-9_\-]{20,40})(?=$|[^a-zA-Z0-9_-])/g
        },

        // 15. Private Key（PEM 格式头）
        // 注意：此为 PEM 头部检测，完整私钥通常跨多行。头部本身即高价值线索。
        {
            type: 'private_key',
            name: 'Private Key',
            group: 'private_key',
            category: 'advanced',
            defaultEnabled: false,
            pattern: /-----BEGIN\s*(?:RSA|DSA|EC|OPENSSH|SSH2)?\s*PRIVATE\s*KEY-----/g
        },

    ];

    // ── 导出 ──────────────────────────────────────────────────
    // Content script (window) / Service Worker (globalThis) 兼容
    var EXPORT_TARGET = typeof window !== 'undefined' ? window : globalThis;
    EXPORT_TARGET.DataSentryRules = RULES;

})();
