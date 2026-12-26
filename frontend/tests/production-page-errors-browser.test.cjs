const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://rehab-page-errors.test';
const planId = 'a'.repeat(24);

for (const [name, role, routePath, expected] of [
  ['legacy plan without exercises renders its publication state', 'doctor', '/rehab-plans/' + planId, '尚未发布处方'],
  ['tag management renders stored hexadecimal colors', 'admin', '/admin/tags', '随访标签'],
  ['unauthorized research user never requests tasks', 'doctor', '/research?status=running&task=fixture', '本账号未获研究工作台授权'],
]) {
  test(name, { skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 15000 }, async t => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    let researchRequests = 0;
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url()).pathname.replace(/^\/medical/, '');
      if (url === '/api/auth/config') return route.fulfill({ json: { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' } });
      if (url === '/api/auth/session') return route.fulfill({ json: { authenticated: true, clinical_access: true,
        identity_state: 'bound', user: { id: 'fixture', role, name: '测试账号', is_active: true } } });
      if (url === '/api/rehabilitation/plans/' + planId) return route.fulfill({ json: { _id: planId, name: '旧方案', status: 'active' } });
      if (url === '/api/admin/tags') return route.fulfill({ json: [{ id: 'tag', name: '随访标签', category: '业务', color: '#dbeafe' }] });
      if (url === '/api/research/access') return route.fulfill({ json: { allowed: false } });
      if (url.startsWith('/api/research/tasks')) {
        researchRequests++;
        return route.fulfill({ status: 403, json: { detail: '本账号未获研究工作台授权' } });
      }
      if (url.startsWith('/api/')) return route.fulfill({ json: {} });
      if (url.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, url) });
      return route.fulfill({ path: path.join(dist, 'index.html') });
    });
    await page.goto(origin + '/medical/app' + routePath);
    await page.getByText(expected, { exact: true }).waitFor({ timeout: 3500 }).catch(error => {
      assert.deepEqual(errors, [], 'page render errors');
      assert.equal(researchRequests, 0, 'requests to research tasks without authorization');
      throw error;
    });
    assert.deepEqual(errors, []);
    assert.equal(researchRequests, 0);
  });
}
