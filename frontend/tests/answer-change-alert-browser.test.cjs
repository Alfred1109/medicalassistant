const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); }
catch { /* Browser regression requires the optional Playwright runtime. */ }

const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://rehab.test';
const syncPath = '/api/integrations/forms/change-sync';
const reconciliationPath = syncPath + '/reconciliation';

test('administrators see automatic failures arrive and clear after applying a reconciled checkpoint', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')),
  timeout: 30000,
}, async t => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.install();
  page.setDefaultTimeout(6000);
  await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'csrf-fixture', url: origin }]);

  let status = 'retrying';
  let failureCode = 'CHANGE_SOURCE_UNAVAILABLE';
  let pulls = 0;
  let statusReads = 0;
  const reconciliation = {
    run_id: 'reconciliation-1',
    status: 'ready',
    counts: { source_rows: 1, local_rows: 1 },
    differences: [],
  };

  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const relative = url.pathname.replace(/^\/medical(?=\/|$)/, '');
    if (relative === '/api/auth/config') return route.fulfill({ json: { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' } });
    if (relative === '/api/auth/session') return route.fulfill({ json: {
      authenticated: true, clinical_access: true, identity_state: 'bound',
      user: { id: 'admin', role: 'admin', name: '测试管理员', is_active: true },
    } });
    if (relative === syncPath && request.method() === 'GET') {
      statusReads += 1;
      return route.fulfill({ json: {
        initialized: true, last_seq: status === 'pending' ? 7 : 3, updated_at: null,
        automatic: {
          enabled: true, status, failure_code: failureCode, consecutive_failures: failureCode ? 2 : 0,
          last_attempt_at: '2026-12-01T01:30:00Z', last_success_at: '2026-12-01T01:00:00Z',
          next_attempt_at: status === 'retrying' ? '2026-12-01T01:35:00Z' : null,
        },
      } });
    }
    if (relative === syncPath && request.method() === 'POST') {
      pulls += 1;
      return route.fulfill({ status: 502, json: { detail: {
        error: 'CHANGE_SOURCE_UNAVAILABLE', message: 'untrusted upstream detail',
      } } });
    }
    if (relative === reconciliationPath) return route.fulfill({ json: reconciliation });
    if (relative === reconciliationPath + '/reconciliation-1/apply') {
      assert.deepEqual(request.postDataJSON(), { acknowledge_differences: false });
      status = 'pending';
      failureCode = null;
      return route.fulfill({ json: { ...reconciliation, status: 'applied' } });
    }
    if (relative.startsWith('/api/')) return route.fulfill({ json: {} });
    if (relative.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, relative) });
    return route.fulfill({ path: path.join(dist, 'index.html') });
  });

  await page.goto(origin + '/medical/app/admin/integration-runs');
  await page.getByText('自动同步失败，等待重试', { exact: true }).waitFor();
  await page.getByText('连续失败 2', { exact: false }).waitFor();
  await page.getByText('下次尝试', { exact: false }).waitFor();

  const pull = page.getByRole('button', { name: '同步下一页', exact: true });
  const manualFailure = page.waitForResponse(response => response.request().method() === 'POST' && response.status() === 502);
  await pull.click();
  await manualFailure;
  await pull.and(page.locator('button:enabled')).waitFor();
  assert.equal(pulls, 1);
  assert.equal(await page.getByText('untrusted upstream detail').count(), 0);

  const readsBeforePoll = statusReads;
  status = 'attention_required';
  failureCode = 'CURSOR_EXPIRED';
  await page.clock.fastForward(15_000);
  await page.getByText('自动同步需要人工处理', { exact: true }).waitFor();
  assert.ok(statusReads > readsBeforePoll, 'the alert updated without refreshing the page');
  assert.equal(await pull.isDisabled(), true);
  const reconcileLink = page.getByRole('link', { name: '前往历史对账' });
  assert.equal(await reconcileLink.getAttribute('href'), '#answer-reconciliation');
  await reconcileLink.click();
  await page.getByRole('button', { name: '应用检查点', exact: true }).click();
  await page.getByText('自动同步等待运行', { exact: true }).waitFor();
  assert.equal(await page.getByText('自动同步需要人工处理', { exact: true }).count(), 0);
  assert.equal(await pull.isEnabled(), true);
});
