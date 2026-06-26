<?php
/**
 * DataSentry Phase 19 验证 — Set-Cookie 测试
 *
 * 部署到服务器后，访问此文件验证 webRequest 能否捕获 Set-Cookie 响应头。
 *
 * 预期结果：
 *   - response_header_adv 中出现 Set-Cookie: session=eyJ... 的命中
 *   - JWT 规则命中 eyJ 开头的 Cookie 值
 *   - GitHub Token 规则命中 ghp_ 开头的 Cookie 值
 *   - 以上数据只出现在 background SW 中，不经过 content script
 *
 * 部署方式：
 *   将此文件放到服务器 web 目录，访问 /set-cookie-test.php 即可
 */

header('Set-Cookie: session=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZG1pbiJ9.test_signature; HttpOnly; Path=/; Max-Age=3600', false);
header('Set-Cookie: userToken=ghp_TEST_FAKE_TOKEN_FOR_TESTING_ONLY; Path=/; Max-Age=3600', false);
header('Set-Cookie: phoneNumber=13912345678; Path=/; Max-Age=3600', false);
header('X-Powered-By: DataSentry-Test');
header('X-Debug-Info: session=eyJhbGciOiJIUzI1NiJ9.test; api_key=AKIA_TEST_FAKE_KEY_XXXXX');

echo '<!DOCTYPE html>';
echo '<html lang="zh-CN"><head><meta charset="UTF-8">';
echo '<title>DataSentry Set-Cookie Test</title>';
echo '<style>body{font-family:sans-serif;max-width:600px;margin:50px auto;padding:20px;}</style>';
echo '</head><body>';
echo '<h1>✅ Set-Cookie 测试页</h1>';
echo '<p>以下 Cookie 已通过响应头设置：</p>';
echo '<ul>';
echo '<li><code>session=eyJhbGciOiJIUzI1NiJ9... </code>— JWT 格式，应触发 JWT 规则</li>';
echo '<li><code>userToken=ghp_TEST_FAKE_TOKEN... </code>— GitHub Token 格式，应触发 GitHub Token 规则</li>';
echo '<li><code>phoneNumber=13912345678</code> — 手机号，应触发手机号规则</li>';
echo '</ul>';
echo '<p class="check" style="color:#27ae60;font-weight:600;">↑ 打开 DataSentry Popup，切换到 source = response_header_adv，以上三项应出现命中</p>';
echo '<p>验证步骤：</p>';
echo '<ol>';
echo '  <li>确保已启用 高级网络检测（Options → 实验性功能）</li>';
echo '  <li>刷新本页</li>';
echo '  <li>打开 Popup → 筛选来源 = <strong>response_header_adv</strong></li>';
echo '  <li>应看到 JWT / GitHub Token / 手机号 三类命中</li>';
echo '  <li>筛选来源 = <strong>request_meta</strong> → 应看到本页面的导航请求记录</li>';
echo '</ol>';
echo '</body></html>';
