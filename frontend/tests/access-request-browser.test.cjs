const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://pending.example.test';

test('pending identity can check and submit an access request safely', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45000,
}, async t => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'],
  });
  t.after(() => browser.close());

  async function fixture({ failFirstRead = false, uncertainSubmit = false, current = null } = {}) {
    const page = await browser.newPage({ viewport: { width: 320, height: 568 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'fixture-csrf', url: origin, secure: true }]);
    const state = { reads: 0, submissions: [], signedOut: false, current, logoutFailure: false };
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      const endpoint = url.pathname.replace(/^\/medical(?=\/|$)/, '');
      if (endpoint === '/api/auth/config') return route.fulfill({ json: {
        mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start',
      } });
      if (endpoint === '/api/auth/session') return route.fulfill({ json: state.signedOut
        ? { authenticated: false }
        : { authenticated: true, identity_state: 'pending_binding', clinical_access: false, user: null } });
      if (endpoint === '/api/auth/access-applications/mine') {
        state.reads += 1;
        if (failFirstRead) { failFirstRead = false; return route.fulfill({ status: 503, json: {} }); }
        return route.fulfill({ json: state.current });
      }
      if (endpoint === '/api/auth/access-applications' && request.method() === 'POST') {
        assert.equal(request.headers()['x-csrf-token'], 'fixture-csrf');
        state.submissions.push(request.postDataJSON());
        state.current = { id: 'fixture', status: 'pending', ...request.postDataJSON() };
        // Simulate a request whose result was lost after the server committed it.
        if (uncertainSubmit) return route.abort('failed');
        return route.fulfill({ status: 201, json: state.current });
      }
      if (endpoint === '/api/auth/logout' && request.method() === 'POST') {
        if (state.logoutFailure) return route.fulfill({ status: 503, json: {} });
        state.signedOut = true;
        return route.fulfill({ json: {} });
      }
      if (endpoint.startsWith('/api/')) return route.fulfill({ json: {} });
      if (endpoint.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, endpoint) });
      return route.fulfill({ path: path.join(dist, 'index.html') });
    });
    await page.goto(origin + '/medical/auth/login');
    await page.getByRole('heading', { name: '申请康复平台接入' }).waitFor();
    return { page, state };
  }

  await t.test('uncertain submission is reconciled without a second submission', async () => {
    const { page, state } = await fixture({ uncertainSubmit: true });
    try {
      await page.getByRole('combobox', { name: '申请角色' }).click();
      await page.getByRole('option', { name: '医生' }).click();
      await page.getByLabel('补充说明（选填）').fill('测试申请');
      await page.getByRole('button', { name: '提交接入申请' }).click();
      await page.getByText('申请已提交，等待管理员关联到已有人员。').waitFor();
      assert.deepEqual(state.submissions, [{ requested_role: 'doctor', note: '测试申请' }]);
      assert.equal(await page.getByRole('button', { name: '提交接入申请' }).count(), 0);
      await page.reload();
      await page.getByText('申请已提交，等待管理员关联到已有人员。').waitFor();
      assert.equal(state.submissions.length, 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } finally { await page.close(); }
  });

  await t.test('failed status read is visible and retry restores the form', async () => {
    const { page, state } = await fixture({ failFirstRead: true });
    try {
      await page.getByText('申请状态暂时无法读取，请重新查看。').waitFor();
      assert.equal(await page.getByRole('button', { name: '提交接入申请' }).count(), 0);
      await page.getByRole('button', { name: '切换至英文' }).press('Enter');
      await page.getByText('Request status could not be loaded. Please try again.').waitFor();
      await page.getByRole('button', { name: 'Switch to Chinese' }).press('Enter');
      assert.equal(state.reads, 1, 'changing language does not retry an application');
      await page.getByRole('button', { name: '重新查看申请状态' }).click();
      await page.getByRole('button', { name: '提交接入申请' }).waitFor();
      assert.ok(state.reads >= 2);
      state.logoutFailure = true;
      await page.getByRole('button', { name: '退出当前身份' }).click();
      await page.getByText('退出失败，请重试。当前会话尚未确认退出。').waitFor();
      state.logoutFailure = false;
      await page.getByRole('button', { name: '退出当前身份' }).click();
      await page.getByRole('link', { name: '使用 MedVault 账号登录' }).waitFor();
    } finally { await page.close(); }
  });

  await t.test('keyboard and enlarged English text keep the full requested role readable', async () => {
    const { page, state } = await fixture();
    try {
      await page.addStyleTag({ content: 'html { font-size: 200% !important }' });
      await page.getByRole('button', { name: '切换至英文' }).press('Enter');
      const role = page.getByRole('combobox', { name: 'Requested role' });
      await role.press('Enter');
      await page.getByRole('option', { name: 'Rehabilitation therapist' }).waitFor();
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await page.getByRole('option').first().waitFor({ state: 'hidden' });
      assert.equal(await role.textContent(), 'Rehabilitation therapist');
      assert.ok(await role.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await page.keyboard.press('Tab');
      const note = page.getByLabel('Note (optional)');
      assert.ok(await note.evaluate(el => el === document.activeElement));
      await page.keyboard.type('Test');
      await page.keyboard.press('Tab');
      const submit = page.getByRole('button', { name: 'Submit access request' });
      assert.ok(await submit.evaluate(el => el === document.activeElement));
      await page.keyboard.press('Enter');
      await page.getByText('Request submitted.', { exact: false }).waitFor();
      assert.deepEqual(state.submissions, [{ requested_role: 'health_manager', note: 'Test' }]);
      await page.getByRole('button', { name: 'Sign out' }).press('Enter');
      await page.getByRole('link', { name: 'Sign in with MedVault' }).waitFor();
    } finally { await page.close(); }
  });

  await t.test('rejected application remains legible and can be corrected at large text size', async () => {
    const { page, state } = await fixture({ current: { status: 'rejected', reason: '请核对申请角色' } });
    try {
      await page.addStyleTag({ content: 'html { font-size: 200% !important }' });
      await page.getByText('上次申请未通过：请核对申请角色').waitFor();
      await page.getByRole('combobox', { name: '申请角色' }).click();
      await page.getByRole('option', { name: '康复治疗师' }).click();
      await page.getByLabel('补充说明（选填）').fill('已核对');
      await page.getByRole('button', { name: '提交接入申请' }).press('Enter');
      await page.getByText('申请已提交，等待管理员关联到已有人员。').waitFor();
      assert.deepEqual(state.submissions, [{ requested_role: 'health_manager', note: '已核对' }]);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } finally { await page.close(); }
  });
});
