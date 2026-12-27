const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { existsSync, readFileSync } = require('node:fs');
const { gzipSync } = require('node:zlib');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const base = 'https://home.example.test/medical/';

test('anonymous entry stays small and a failed route download recovers on refresh', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 30000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(6000);
  let bytes = 0, compressed = 0, failChunk = true;
  await page.route('**/*', route => {
    const url = route.request().url();
    if (!url.startsWith(base)) return route.abort();
    const file = url.slice(base.length);
    if (file === 'api/auth/config') return route.fulfill({ json: { mode: 'oidc', login_url: base + 'api/auth/oidc/start' } });
    if (file === 'api/auth/session') return route.fulfill({ json: { authenticated: false } });
    if (!file.startsWith('assets/')) return route.fulfill({ path: path.join(dist, 'index.html') });
    if (failChunk && file.startsWith('assets/NotFound-')) return route.abort();
    const asset = path.join(dist, file);
    if (file.endsWith('.js')) {
      const data = readFileSync(asset);
      bytes += data.length;
      compressed += gzipSync(data).length;
    }
    return route.fulfill({ path: asset });
  });
  await page.goto(base);
  await page.locator('button:enabled').filter({ hasText: '使用 MedVault 账号登录' }).waitFor();
  assert.ok(bytes > 0 && bytes <= 900 * 1024, 'raw entry JS bytes: ' + bytes);
  assert.ok(compressed <= 256 * 1024, 'gzip entry JS bytes: ' + compressed);
  await page.goto(base + 'missing-page');
  await page.getByText(/页面加载失败/).waitFor();
  failChunk = false;
  await page.reload();
  await page.getByRole('heading', { name: '页面未找到' }).waitFor();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: '使用 MedVault 账号登录' }).waitFor();
});
