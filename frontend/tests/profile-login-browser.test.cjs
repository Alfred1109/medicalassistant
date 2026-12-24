const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const origin = 'https://rehab.test';
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');

test('profile offers password changes only to native password holders', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 30000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome' });
  t.after(() => browser.close());
  for (const mode of ['oidc', 'legacy']) {
    const page = await browser.newPage();
    const user = { id: 'staff', role: 'doctor', name: '示例康复医生', is_active: true,
      local_password: true, email: 'doctor@example.invalid' };
    if (mode === 'legacy') await page.addInitScript(() => {
      if (location.pathname === '/medical/app/profile') localStorage.setItem('token', 'fixture');
    });
    let remote = true, signedOut = false;
    const currentId = '1a'.repeat(32), remoteId = 'b2'.repeat(32);
    await page.context().addCookies([{name:'__Host-rehab_csrf',value:'proof',url:origin,secure:true}]);
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const pathname = url.pathname.replace(/^\/medical/, '');
      if (pathname.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, pathname) });
      if (!pathname.startsWith('/api/')) return route.fulfill({ path: path.join(dist, 'index.html') });
      let json = [];
      if (pathname.endsWith('/auth/config')) json = { mode, login_url: origin + '/medical/api/auth/oidc/start' };
      if (pathname.endsWith('/auth/session')) json = { authenticated: !signedOut, identity_state: 'bound', clinical_access: true, user };
      if (pathname.endsWith('/users/me')) json = user;
      if (pathname.endsWith('/account/sessions/all')) {
        assert.equal(route.request().method(),'DELETE');
        if (mode === 'oidc') assert.equal(route.request().headers()['x-csrf-token'],'proof');
        signedOut = true; json = {signed_out:true};
      }
      if (pathname.endsWith('/account/sessions/' + remoteId)) {
        assert.equal(route.request().method(),'DELETE');
        remote = false; json = {revoked:true};
      }
      if (pathname.endsWith('/me/account')) json = {bindings:mode === 'oidc' ? [{active:true}] : [],
        sessions:[{id:currentId,kind:mode === 'oidc' ? 'oneid' : 'web',current:true,expires:'2026-12-12T04:00:00Z'},
          ...(remote ? [{id:remoteId,kind:mode === 'oidc' ? 'mini' : 'native',parent:mode === 'oidc' ? currentId : null,expires:'2026-12-12T03:00:00Z'}] : [])]};
      return route.fulfill({ json });
    });
    await page.goto(origin + '/medical/app/profile');
    await page.getByRole('link', { name: '使用帮助' }).press('Enter');
    const search = page.getByRole('searchbox', { name: '搜索帮助' });
    await search.waitFor();
    if (process.env.REHAB_BROWSER_ARTIFACT_DIR) await page.screenshot({ animations: "disabled",
      path: path.join(process.env.REHAB_BROWSER_ARTIFACT_DIR, "help-index-" + mode + ".png") });
    await page.locator('summary').filter({hasText:'评估与检查报告'}).press('Enter');
    await page.getByText(/带文字的报告会摘录数值/).waitFor();
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await search.fill('摘录');
      await page.getByText(/带文字的报告会摘录数值/).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (process.env.REHAB_BROWSER_ARTIFACT_DIR) await page.screenshot({ animations: 'disabled',
        path: path.join(process.env.REHAB_BROWSER_ARTIFACT_DIR, 'help-' + width + '.png') });
      await search.fill('不存在的词');
      await page.getByText('没有匹配的帮助内容').waitFor();
      await search.press('Escape');
      await page.getByText('登录与个人资料').waitFor();
    }
    await page.getByRole('button', { name: '我的', exact: true }).first().click();
    await page.getByRole('button', { name: '个人资料', exact: true }).click();
    await page.getByRole('heading', { name: '个人资料', level: 1 }).waitFor({ timeout: 6000 });
    const change = page.getByRole('button', { name: '修改密码' });
    assert.equal(await change.count(), mode === 'legacy' ? 1 : 0);
    await page.getByRole('button',{name:'管理登录'}).press('Enter');
    await page.getByText('退出此设备').waitFor();
    for (const width of [1360, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForLoadState('networkidle');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (process.env.REHAB_BROWSER_ARTIFACT_DIR) await page.screenshot({ fullPage: true, animations: 'disabled',
        path: path.join(process.env.REHAB_BROWSER_ARTIFACT_DIR, 'profile-' + mode + '-' + width + '.png') });
    }
    await page.getByText('退出此设备').click();
    await page.getByRole('dialog').getByRole('button',{name:'确认退出', exact:true}).click();
    await page.getByText('退出此设备').waitFor({state:'hidden'});
    assert.equal(remote,false);
    if (mode === 'legacy') {
      await change.press('Enter');
      await page.getByLabel('当前密码').fill('synthetic');
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
    }
    await page.getByText('退出全部设备').click();
    await page.getByRole('dialog').getByRole('button',{name:'返回', exact:true}).click();
    assert.equal(signedOut,false);
    await page.getByText('退出全部设备').click();
    await page.getByRole('dialog').getByRole('button',{name:'确认退出', exact:true}).click();
    await page.waitForURL('**/auth/login', {timeout:6000});
    assert.equal(signedOut,true);
    assert.equal(await page.evaluate(()=>localStorage.getItem('token')),null);
    await page.close();
  }
});
