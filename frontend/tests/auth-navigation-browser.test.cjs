const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); }
catch { /* Use the optional Chromium harness when installed. */ }

const origin = 'https://rehab.test';
const prefix = '/medical';
const dist = path.resolve(__dirname, '../dist');

test('OneID direct entry, callback and pending linkage stay on the correct screen',
  { skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 30000 }, async t => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
      headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 568 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let starts = 0;
    let session = 'absent';
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const relative = url.pathname.replace(/^\/medical(?=\/|$)/, '');
      if (relative === '/api/auth/config') {
        return route.fulfill({ json: { mode: 'oidc', login_url: origin + prefix + '/api/auth/oidc/start' } });
      }
      if (relative === '/api/auth/session') {
        if (session === 'absent') return route.fulfill({ status: 401, json: { authenticated: false } });
        const bound = session === 'bound';
        return route.fulfill({ json: {
          authenticated: true, identity_state: bound ? 'bound' : 'pending_binding', clinical_access: bound,
          user: bound ? { id: 'synthetic-chief', role: 'admin', name: '测试管理员', is_active: true } : null,
        } });
      }
      if (relative === '/api/auth/oidc/start') {
        starts += 1;
        session = 'bound';
        return route.fulfill({ status: 303, headers: { location: prefix + '/auth/oidc/complete' } });
      }
      if (relative === '/api/auth/access-applications/me') return route.fulfill({ json: {} });
      if (relative.startsWith('/api/')) return route.fulfill({ json: {} });
      if (relative.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, relative) });
      return route.fulfill({ path: path.join(dist, 'index.html') });
    });

    const login = page.getByRole('link', { name: '使用 OneID 登录' });
    await page.goto(origin + prefix + '/app/admin');
    await login.waitFor();
    await page.waitForURL('**/auth/login');
    assert.equal(starts, 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.ok((await login.boundingBox()).y < 568);
    await login.click();
    await page.waitForURL('**/app/admin');
    assert.equal(starts, 1);

    session = 'absent';
    await page.goto(origin + prefix + '/auth/oidc/complete?error=OIDC_VALIDATION_FAILED');
    await page.getByText('登录验证未完成，请重新尝试').waitFor();
    await login.waitFor();
    assert.equal(starts, 1);

    session = 'pending';
    await page.goto(origin + prefix + '/');
    await page.getByRole('link', { name: '查看接入状态' }).click();
    await page.getByRole('heading', { name: '申请康复平台接入' }).waitFor();
    assert.equal(await login.count(), 0);
    assert.equal(starts, 1);
    assert.deepEqual(errors, []);
  });
