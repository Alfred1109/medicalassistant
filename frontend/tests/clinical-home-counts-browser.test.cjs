const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://clinical-counts.example.test';

test('clinician home displays authorized counts and leaves failures explicit', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome' });
  t.after(() => browser.close());
  for (const [role, base, endpoint] of [
    ['doctor', 'doctor', '/api/doctors/statistics'],
    ['health_manager', 'health-manager', '/api/health-managers/statistics'],
  ]) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    let failCounts = false;
    await page.route('**/*', async route => {
      const url = new URL(route.request().url()).pathname.replace(/^\/medical/, '');
      if (url.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, url) });
      if (!url.startsWith('/api/')) return route.fulfill({ path: path.join(dist, 'index.html') });
      let json = [];
      if (url === '/api/auth/config') json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
      if (url === '/api/auth/session') json = { authenticated: true, clinical_access: true, identity_state: 'bound',
        user: { id: 'test-' + role, role, name: '示例', is_active: true } };
      if (url === endpoint) {
        if (failCounts) return route.fulfill({ status: 503, json: { detail: 'unavailable' } });
        json = { patientCount: 7 };
      }
      if (url.endsWith('/followup-workbench')) json = { items: [], total: 4, skip: 0, limit: 3 };
      if (url.endsWith('/training-review-queue')) json = { items: [], total: 6 };
      return route.fulfill({ json });
    });
    await page.goto(origin + '/medical/app/' + base);
    const work = page.getByRole('region', { name: '患者工作' });
    const tasks = page.getByRole('region', { name: '待处理工作' });
    await tasks.getByRole('heading', { name: '待医护审阅 · 4' }).waitFor();
    await tasks.getByRole('heading', { name: '待核验训练 · 6' }).waitFor();
    const countCard = work.getByRole('link', { name: /^在管患者/ });
    await countCard.getByText('7', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    failCounts = true;
    await page.reload();
    const retry = work.getByRole('button', { name: '患者数量读取失败，重试' });
    await retry.waitFor();
    await countCard.getByText('—', { exact: true }).waitFor();
    assert.equal(await work.getByText('7', { exact: true }).count(), 0);
    failCounts = false;
    await retry.click();
    await countCard.getByText('7', { exact: true }).waitFor();
    await retry.waitFor({ state: 'hidden' });
    await page.close();
  }
});
