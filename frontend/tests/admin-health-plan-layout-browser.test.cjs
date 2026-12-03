const assert = require('node:assert/strict');
const { existsSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://layout.example.test';
const testApi = process.env.REHAB_TEST_LAYOUT_API;
const evidence = process.env.REHAB_LAYOUT_SCREENSHOTS;

test('admin creates, reorders and reopens a personal health plan layout', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45000,
}, async t => {
  if (testApi) assert.equal(new URL(testApi).hostname, '127.0.0.1');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'synthetic-layout-csrf', url: origin, secure: true }]);
  const drafts = new Map();
  const title = '门诊康复随访方案';
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const routePath = url.pathname.replace(/^\/medical/, '');
    if (routePath.startsWith('/api/admin/health-plan-drafts')) {
      if (testApi) {
        const response = await route.fetch({ url: testApi + routePath + url.search });
        return route.fulfill({ response });
      }
      const id = routePath.split('/')[4];
      if (!id) return route.fulfill({ json: { items: [...drafts.values()], has_more: false } });
      if (request.method() === 'PUT') {
        const payload = request.postDataJSON();
        if (payload.revision !== (drafts.get(id)?.revision || 0)) return route.fulfill({ status: 409, json: { detail: 'stale draft' } });
        drafts.set(id, { ...payload, id, revision: payload.revision + 1 });
      }
      return route.fulfill({ json: drafts.get(id) });
    }
    if (routePath === '/api/auth/config') return route.fulfill({ json: { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' } });
    if (routePath === '/api/auth/session') return route.fulfill({ json: { authenticated: true, clinical_access: true, identity_state: 'bound',
      user: { id: 'browser-layout-demo', role: 'admin', name: '示例管理员', is_active: true } } });
    if (routePath.endsWith('/access-applications/summary')) return route.fulfill({ json: { pending_count: 0 } });
    if (routePath.endsWith('/change-sync/reconciliation')) return route.fulfill({ json: null });
    if (routePath.endsWith('/change-sync')) return route.fulfill({ json: { initialized: true } });
    if (routePath.startsWith('/api/')) return route.fulfill({ json: [] });
    return route.fulfill({ path: path.join(dist, routePath.startsWith('/assets/') ? routePath : 'index.html') });
  });
  await page.goto(origin + '/medical/app/admin');
  await page.getByRole('heading', { name: '健康方案 · 节点配置', exact: true }).waitFor();
  const menu = page.getByRole('navigation', { name: '主导航' });
  await menu.getByText('服务运营', { exact: true }).click();
  await menu.getByText('管理工作台', { exact: true }).click();
  await page.getByRole('heading', { name: '管理工作台', exact: true }).waitFor();
  await page.getByRole('navigation', { name: '管理工作页' }).getByRole('link', { name: '首页', exact: true }).click();
  await page.getByRole('heading', { name: '健康方案 · 节点配置', exact: true }).waitFor();
  await page.getByRole('textbox', { name: '方案名称' }).fill(title);
  await page.getByRole('button', { name: '健康宣教', exact: true }).click();
  await page.getByRole('button', { name: '随访任务', exact: true }).click();
  await page.getByLabel('节点名称').fill('回访训练情况');
  await page.getByLabel('计划时点').fill('下一次随访');
  await page.getByRole('button', { name: '上移', exact: true }).click();
  await page.getByRole('button', { name: '保存草稿', exact: true }).click();
  await page.getByText('草稿已保存。').waitFor();
  await page.reload();
  await page.getByRole('combobox', { name: '打开草稿' }).click();
  await page.getByRole('option', { name: title + ' · v1', exact: true }).first().click();
  assert.equal(await page.getByLabel('节点名称').inputValue(), '回访训练情况');
  assert.equal(await page.getByLabel('计划时点').inputValue(), '下一次随访');
  await page.getByRole('heading', { name: '节点库', exact: true }).click();
  await page.locator('.MuiPopover-root:visible').first().waitFor({ state: 'hidden' });
  const panels = ['节点库', '方案编排', '节点配置'].map(name => page.getByRole('heading', { name, exact: true }));
  const desktop = await Promise.all(panels.map(panel => panel.boundingBox()));
  assert.ok(desktop[0].x < desktop[1].x && desktop[1].x < desktop[2].x);
  if (evidence) {
    mkdirSync(evidence, {recursive: true});
    await page.screenshot({ animations: 'disabled', path: path.join(evidence, 'admin-health-plan.png') });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await Promise.all(panels.map(panel => panel.boundingBox()));
  assert.ok(mobile[0].y < mobile[1].y && mobile[1].y < mobile[2].y);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (evidence) await page.screenshot({ path: path.join(evidence, 'admin-health-plan-mobile.png'), fullPage: true });
});
