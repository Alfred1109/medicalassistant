const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, mkdirSync } = require('node:fs');
const path = require('node:path');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://permission-audit.test';

test('permission audit keeps long records readable and details keyboard accessible at mobile and desktop widths', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45_000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 844 }, timezoneId: 'Asia/Shanghai' });
  page.setDefaultTimeout(5000);
  const errors = [], writes = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  const record = {
    id: 'audit-synthetic-1', user_id: 'operator-' + 'long-identity-'.repeat(5), action: 'grant',
    resource_type: 'permission', resource_id: 'target-' + 'long-identity-'.repeat(5), status: 'success',
    ip_address: '2001:db8:85a3:0000:0000:8a2e:0370:7334', created_at: '2026-12-01T10:00:00Z',
    details: { permission: 'clinical-record-access-' + 'long-scope-'.repeat(4),
      target_user_id: 'target-' + 'long-identity-'.repeat(5), role: 'clinical-review-' + 'long-role-'.repeat(4),
      reason: '合成审计记录：用于核对长内容、权限范围和详情展示。' },
  };
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const relative = url.pathname.replace(/^\/medical(?=\/|$)/, '');
    if (!relative.startsWith('/api/')) return route.fulfill({ path: path.join(dist, relative.startsWith('/assets/') ? relative : 'index.html') });
    if (req.method() !== 'GET') writes.push([req.method(), relative]);
    if (relative === '/api/auth/config') return route.fulfill({ json: { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' } });
    if (relative === '/api/auth/session') return route.fulfill({ json: { authenticated: true, identity_state: 'bound', clinical_access: true,
      user: { id: 'admin-fixture', name: '合成管理员', role: 'admin', is_active: true } } });
    if (relative === '/api/audit-logs/') {
      requests.push(['list', url.searchParams.get('resource_type')]);
      return route.fulfill({ json: { items: [record], total: 1 } });
    }
    if (relative === '/api/audit-logs/' + record.id) {
      requests.push(['detail', record.id]);
      return route.fulfill({ json: record });
    }
    return route.fulfill({ json: [] });
  });
  const screenshot = async name => {
    if (!process.env.REHAB_REVIEW_SHOTS) return;
    mkdirSync(process.env.REHAB_REVIEW_SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(process.env.REHAB_REVIEW_SHOTS, name + '.png'), animations: 'disabled', fullPage: true });
  };
  const noPageOverflow = async label => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label);
  await page.goto(origin + '/medical/app/admin/permission-audit');
  await page.getByRole('heading', { name: '权限操作审计日志' }).waitFor();
  await page.getByText(record.user_id, { exact: false }).first().waitFor();
  assert.deepEqual(requests[0], ['list', 'permission']);
  assert.ok(await page.getByText('暂无权限操作记录').count() === 0);
  await noPageOverflow('320px list should not overflow the page');
  await screenshot('permission-320');

  const mobileDetails = page.locator('details').filter({ hasText: '权限与目标' });
  const summary = mobileDetails.locator('summary');
  await summary.focus();
  await page.keyboard.press('Enter');
  assert.equal(await mobileDetails.evaluate(element => element.open), true);
  await mobileDetails.getByText(record.details.target_user_id, { exact: false }).waitFor();
  await noPageOverflow('320px expanded record should not overflow the page');
  await screenshot('permission-320-expanded');
  await page.keyboard.press('Tab');
  const view = page.getByRole('button', { name: '查看详情' });
  assert.equal(await view.evaluate(element => element === document.activeElement), true, 'detail action follows the disclosure in keyboard order');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: '审计日志详情' });
  await dialog.waitFor();
  await dialog.getByText(record.user_id, { exact: true }).waitFor();
  await dialog.getByText(record.ip_address, { exact: true }).waitFor();
  await screenshot('permission-320-detail');
  const ipFits = await dialog.getByText(record.ip_address, { exact: true }).evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getBoundingClientRect().right <= element.getBoundingClientRect().right + 1;
  });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await view.evaluate(element => element === document.activeElement), true, 'focus returns to the opening action');
  await page.setViewportSize({ width: 1366, height: 900 });
  const desktopTable = page.getByRole('table');
  await desktopTable.getByText(record.user_id, { exact: true }).waitFor();
  await noPageOverflow('desktop audit table should not overflow the page');
  await screenshot('permission-1366');
  const actionLines = await desktopTable.getByText('grant', { exact: true }).evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getClientRects().length;
  });
  const desktopView = desktopTable.getByRole('button', { name: '查看详情' });
  await desktopView.focus();
  await page.keyboard.press('Enter');
  await dialog.waitFor();
  await dialog.getByText(record.resource_id, { exact: true }).waitFor();
  await screenshot('permission-1366-detail');
  await dialog.getByRole('button', { name: '关闭' }).focus();
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(requests.filter(([kind]) => kind === 'detail').length, 2);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  assert.ok(ipFits, '320px detail must not clip the IP address');
  assert.equal(actionLines, 1, 'desktop action label must remain readable on one line');
});

for (const language of ['zh-CN', 'en-US']) {
  test(`audit filters show applied scope, distinguish empty results and recover (${language})`, {
    skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45_000,
  }, async t => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 844 }, timezoneId: 'Asia/Shanghai' });
    page.setDefaultTimeout(5000);
    await page.addInitScript(value => localStorage.setItem('rehabman.interface-language', value), language);
    const en = language === 'en-US';
    const label = (zh, english) => en ? english : zh;
    const paramsSeen = [];
    let emptyAll = false;
    let failNext = false;
    const record = { id: 'audit-filter-1', user_id: 'sample-operator', action: 'grant', resource_type: 'permission',
      resource_id: 'sample-target', status: 'success', created_at: '2026-12-01T10:00:00Z', details: {} };
    await page.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const relative = url.pathname.replace(/^\/medical(?=\/|$)/, '');
      if (!relative.startsWith('/api/')) return route.fulfill({ path: path.join(dist, relative.startsWith('/assets/') ? relative : 'index.html') });
      if (relative === '/api/auth/config') return route.fulfill({ json: { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' } });
      if (relative === '/api/auth/session') return route.fulfill({ json: { authenticated: true, identity_state: 'bound', clinical_access: true,
        user: { id: 'admin-fixture', name: '合成管理员', role: 'admin', is_active: true } } });
      if (relative === '/api/audit-logs/') {
        paramsSeen.push(Object.fromEntries(url.searchParams));
        if (failNext) { failNext = false; return route.fulfill({ status: 503, json: { detail: 'unavailable' } }); }
        const filtered = Boolean(url.searchParams.get('user_id') || url.searchParams.get('action') || url.searchParams.get('resource_id') || url.searchParams.get('start_date') || url.searchParams.get('end_date'));
        const items = filtered || emptyAll ? [] : [record];
        return route.fulfill({ json: { items, total: items.length } });
      }
      return route.fulfill({ json: [] });
    });
    await page.goto(origin + '/medical/app/admin/permission-audit');
    await page.getByText('sample-operator', { exact: false }).first().waitFor();
    await page.addStyleTag({ content: 'html { font-size: 125%; }' });
    const openFilter = () => page.getByRole('button', { name: label('过滤', 'Filter'), exact: true }).click();
    const dialog = page.getByRole('dialog', { name: label('过滤权限审计日志', 'Filter permission audit log') });
    const readsBeforeCancel = paramsSeen.length;
    await openFilter();
    await dialog.getByLabel(label('操作者ID', 'Operator ID')).fill('draft-only');
    await dialog.getByRole('button', { name: label('取消', 'Cancel') }).click();
    assert.equal(await page.getByRole('region', { name: label('已应用筛选', 'Applied filters') }).count(), 0);
    assert.equal(paramsSeen.length, readsBeforeCancel, 'cancel must not apply or issue a filtered request');

    await openFilter();
    await dialog.getByLabel(label('操作者ID', 'Operator ID')).fill('no-match');
    await dialog.getByLabel(label('目标用户ID', 'Target user ID')).fill('target-test');
    await dialog.getByRole('combobox', { name: label('操作类型', 'Action type') }).click();
    await page.getByRole('option', { name: label('授予权限', 'Grant permission') }).click();
    await dialog.getByLabel(label('开始日期', 'Start date')).fill('2026-12-01');
    await dialog.getByLabel(label('结束日期', 'End date')).fill('2026-12-02');
    await dialog.getByLabel(label('结束日期', 'End date')).press('Tab');
    await dialog.getByRole('button', { name: label('应用', 'Apply') }).click();
    const applied = page.getByRole('region', { name: label('已应用筛选', 'Applied filters') });
    await applied.getByText(/no-match/).waitFor();
    await applied.getByText(/target-test/).waitFor();
    await applied.getByText(label('操作类型: 授予权限', 'Action: Grant permission'), { exact: true }).waitFor();
    await applied.getByText(/2026-12-01/).waitFor();
    await applied.getByText(/2026-12-02/).waitFor();
    await page.getByText(label('没有符合当前筛选条件的权限操作记录。', 'No permission audit records match the current filters.'), { exact: true }).first().waitFor();
    const filtered = paramsSeen.at(-1);
    assert.equal(filtered.resource_type, 'permission');
    assert.equal(filtered.user_id, 'no-match');
    assert.equal(filtered.resource_id, 'target-test');
    assert.equal(filtered.action, 'grant');
    assert.ok(filtered.start_date && filtered.end_date && Date.parse(filtered.start_date) < Date.parse(filtered.end_date));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    failNext = true;
    await page.getByRole('button', { name: label('刷新', 'Refresh'), exact: true }).click();
    await page.getByText(label('权限审计记录暂时无法读取。', 'Permission audit records could not be loaded.')).waitFor();
    await applied.getByText(/no-match/).waitFor();
    await page.getByRole('button', { name: label('重试', 'Retry') }).click();
    await page.getByText(label('没有符合当前筛选条件的权限操作记录。', 'No permission audit records match the current filters.')).first().waitFor();
    await applied.getByRole('button', { name: label('清除筛选', 'Clear filters') }).click();
    await page.getByText('sample-operator', { exact: false }).first().waitFor();
    assert.equal(paramsSeen.at(-1).resource_type, 'permission');
    assert.equal(paramsSeen.at(-1).user_id, undefined);
    assert.equal(paramsSeen.at(-1).start_date, undefined);
    assert.equal(await applied.count(), 0);
    emptyAll = true;
    await page.getByRole('button', { name: label('刷新', 'Refresh'), exact: true }).click();
    await page.getByText(label('暂无权限操作记录。', 'No permission audit records yet.'), { exact: true }).first().waitFor();

    emptyAll = false;
    await page.goto(origin + '/medical/app/admin/audit-logs');
    await page.getByText('sample-operator', { exact: false }).first().waitFor();
    await page.getByRole('button', { name: label('筛选', 'Filter'), exact: true }).click();
    const systemDialog = page.getByRole('dialog', { name: label('过滤审计日志', 'Filter Audit Logs') });
    await systemDialog.getByLabel(label('用户ID', 'User ID')).fill('no-match');
    await systemDialog.getByRole('button', { name: label('应用', 'Apply') }).click();
    const systemApplied = page.getByRole('region', { name: label('已应用筛选', 'Applied filters') });
    await systemApplied.getByText(/no-match/).waitFor();
    await page.getByText(label('没有符合当前筛选条件的审计记录。', 'No audit records match the current filters.')).first().waitFor();
    await systemApplied.getByRole('button', { name: label('清除筛选', 'Clear filters') }).click();
    await page.getByText('sample-operator', { exact: false }).first().waitFor();
    assert.equal(await systemApplied.count(), 0);
    emptyAll = true;
    await page.getByRole('button', { name: label('刷新', 'Refresh'), exact: true }).click();
    await page.getByText(label('暂无审计记录。', 'No audit records yet.')).first().waitFor();
  });
}
