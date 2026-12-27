const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { mkdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); }
catch { /* Use the optional Chromium harness when installed. */ }

const origin = 'https://rehab.test';
const prefix = '/medical';
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const idp = 'https://oneid.test';
const reviewDir = process.env.REHAB_AUTH_REVIEW_DIR;
const palettes = [
  { id: 'peach', label: '樱花粉', oneIdButton: 'rgb(205, 33, 100)' },
  { id: 'candy', label: '梦幻糖果色', oneIdButton: 'rgb(158, 43, 91)' },
];
const screens = [
  { id: 'home', label: '首页', route: '/', role: 'button', action: '使用 MedVault 账号登录' },
  { id: 'login', label: '登录', route: '/auth/login', role: 'link', action: '使用 MedVault 账号登录' },
  { id: 'register', label: '注册入口', route: '/auth/register', role: 'link', action: '前往 MedVault 注册' },
  { id: 'callback', label: '回跳失败', route: '/auth/oidc/complete?error=OIDC_VALIDATION_FAILED', role: 'link', action: '重新使用 MedVault 登录' },
];
const viewports = [[320, 568], [390, 844], [1366, 900]];

async function writeReviewIndex() {
  const figure = (palette, screen, width) => {
    const file = `${palette.id}-${screen.id}-${width}.png`;
    return `<figure><figcaption>${palette.label} · ${screen.label} · ${width}px</figcaption>
      <a href="${file}"><img src="${file}" width="${width}" alt="${palette.label} ${screen.label} ${width}px" loading="lazy"></a></figure>`;
  };
  const priority = [
    figure(palettes[0], screens[0], 1366),
    figure(palettes[0], screens[1], 1366),
    figure(palettes[1], screens[3], 320),
  ].join('');
  await writeFile(path.join(reviewDir, 'index.html'), `<!doctype html>
  <html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Rehabman 认证页面视觉证据</title>
  <style>
    body{margin:0 auto;max-width:1400px;padding:24px;background:#f8f7f4;color:#24262b;font:16px/1.5 system-ui,sans-serif}
    h1{font-size:26px} .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:16px}
    figure{margin:0} figcaption{margin:6px 0} img{display:block;max-width:100%;height:auto;border:1px solid #ddd}
    summary{margin:20px 0;cursor:pointer} a:focus-visible,summary:focus-visible{outline:3px solid #315e77}
  </style>
  <h1>Rehabman 认证页面视觉证据</h1>
  <p>24 个组合通过浏览器检查。先看两套主题的主次关系，再看窄屏回跳时错误与重试是否清楚。点击图片可查看原尺寸。</p>
  <div class="grid">${priority}</div>
  <details><summary>查看全部 24 张截图</summary><div class="grid">
    ${viewports.flatMap(([w]) => screens.flatMap(s => palettes.map(p => figure(p, s, w)))).join('')}
  </div></details><p>生成时间 UTC <time>${new Date().toISOString()}</time></p></html>`);
}

test('OneID direct entry, callback and pending linkage stay on the correct screen',
  { skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 60000 }, async t => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
      headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 568 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let starts = 0;
    let session = 'absent';
    let registrationEnabled = true;
    const serveFixture = async route => {
      const url = new URL(route.request().url());
      if (url.origin === idp) {
        assert.equal(url.search, '', 'the protected path stays on the relying party');
        return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(origin + prefix + '/api/auth/oidc/callback?state=fixture&code=fixture')})</script>` });
      }
      if (url.origin !== origin) return route.abort();
      const relative = url.pathname.replace(/^\/medical(?=\/|$)/, '');
      if (relative === '/api/auth/config') {
        return route.fulfill({ json: {
          mode: 'oidc',
          login_url: origin + prefix + '/api/auth/oidc/start',
          ...(registrationEnabled ? { registration_url: idp + '/register/rehabman' } : {}),
        } });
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
        assert.equal(url.search, '');
        return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(idp + '/authorize')})</script>` });
      }
      if (relative === '/api/auth/oidc/callback') {
        session = 'bound';
        return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(prefix + '/auth/oidc/complete')})</script>` });
      }
      if (relative === '/api/auth/access-applications/mine') return route.fulfill({ json: null });
      if (relative.startsWith('/api/')) return route.fulfill({ json: {} });
      if (relative.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, relative) });
      return route.fulfill({ path: path.join(dist, 'index.html') });
    };
    await page.route('**/*', serveFixture);

    const login = page.getByRole('link', { name: '使用 MedVault 账号登录' });
    const task = '/app/admin/audit-logs?severity=warning#recent';
    await page.goto(origin + prefix + task);
    await login.waitFor();
    await page.waitForURL('**/auth/login');
    assert.equal(starts, 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.ok((await login.boundingBox()).y < 568);
    await login.click();
    await page.waitForURL(origin + prefix + task);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('rehab.login.return')), null);
    assert.equal(starts, 1);

    session = 'absent';
    await page.goto(origin + prefix + '/app/doctor/patients');
    await login.click();
    await page.waitForURL('**/app/admin');
    assert.equal(starts, 2);

    // The callback consumes only valid same-app destinations.
    await page.evaluate(() => sessionStorage.setItem('rehab.login.return',
      JSON.stringify({ path: '/app/%2e%2e/auth/login', expires: Date.now() + 60000 })));
    await page.goto(origin + prefix + '/auth/oidc/complete');
    await page.waitForURL('**/app/admin');

    session = 'absent';
    await page.goto(origin + prefix + '/auth/oidc/complete?error=OIDC_VALIDATION_FAILED');
    await page.getByText('登录验证未完成，请重新尝试').waitFor();
    const retry = page.getByRole('link', { name: '重新使用 MedVault 登录' });
    await retry.waitFor();
    assert.equal(await retry.getAttribute('href'), origin + prefix + '/api/auth/oidc/start');
    assert.equal(starts, 2);
    await retry.click();
    await page.waitForURL('**/app/admin');
    assert.equal(starts, 3);

    // The public home uses the same identity provider without an extra gateway.
    session = 'absent';
    await page.goto(origin + prefix + '/');
    const homeLogin = page.getByRole('button', { name: '使用 MedVault 账号登录', exact: true });
    await homeLogin.waitFor();
    const homeRegister = page.getByRole('link', { name: '创建账号', exact: true });
    assert.equal(await homeRegister.getAttribute('href'), idp + '/register/rehabman');
    const about = page.getByRole('button', { name: '适用角色与功能', exact: true });
    await about.focus();
    await page.keyboard.press('Enter');
    const aboutDialog = page.getByRole('dialog', { name: '关于 RehabAssist' });
    await aboutDialog.waitFor();
    for (const capability of ['康复计划和待办', '随访和医患沟通', '健康档案和设备记录']) {
      assert.equal(await aboutDialog.getByText(capability, { exact: true }).count(), 1);
    }
    await page.keyboard.press('Escape');
    await page.waitForFunction(el => document.activeElement === el, await about.elementHandle());
    await homeLogin.click();
    await page.waitForURL('**/app/admin');
    assert.equal(starts, 4);

    session = 'pending';
    await page.goto(origin + prefix + '/');
    await page.getByRole('link', { name: '查看接入状态' }).click();
    await page.getByRole('heading', { name: '申请康复平台接入' }).waitFor();
    assert.equal(await login.count(), 0);
    assert.equal(starts, 4);
    assert.deepEqual(errors, []);

    // The registration control is absent when the identity service does not provide a URL.
    session = 'absent';
    registrationEnabled = false;
    const withoutRegistration = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await withoutRegistration.route('**/*', serveFixture);
    await withoutRegistration.goto(origin + prefix + '/');
    await withoutRegistration.getByRole('button', { name: '使用 MedVault 账号登录', exact: true }).waitFor();
    assert.equal(await withoutRegistration.getByRole('link', { name: '创建账号', exact: true }).count(), 0);
    await withoutRegistration.goto(origin + prefix + '/auth/login');
    await withoutRegistration.getByRole('link', { name: '使用 MedVault 账号登录', exact: true }).waitFor();
    assert.equal(await withoutRegistration.getByRole('link', { name: '创建账号', exact: true }).count(), 0);
    await withoutRegistration.goto(origin + prefix + '/auth/register');
    await withoutRegistration.getByText('统一注册入口暂不可用，请先前往统一登录。').waitFor();
    assert.equal(await withoutRegistration.getByRole('link', { name: '前往 MedVault 注册' }).count(), 0);
    await withoutRegistration.close();
    registrationEnabled = true;

    // Guest display preferences stay operable with the keyboard and do not obscure navigation.
    const display = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    await display.route('**/*', serveFixture);
    await display.goto(origin + prefix + '/');
    const displayLogin = display.getByRole('button', { name: '使用 MedVault 账号登录', exact: true });
    await displayLogin.waitFor();
    await display.getByRole('button', { name: '切换至英文' }).press('Enter');
    await display.waitForFunction(() => document.documentElement.lang === 'en-US');
    await display.getByRole('button', { name: 'Switch to Chinese' }).press('Enter');
    await display.waitForFunction(() => document.documentElement.lang === 'zh-CN');
    const lightButtonColor = await displayLogin.evaluate(el => getComputedStyle(el).backgroundColor);
    const displayControl = display.getByRole('button', { name: '外观', exact: true });
    await displayControl.focus();
    await display.keyboard.press('Enter');
    const settings = display.getByRole('dialog');
    const dark = settings.getByRole('button', { name: '深色', exact: true });
    await dark.focus();
    await display.keyboard.press('Enter');
    assert.equal(await dark.getAttribute('aria-pressed'), 'true');
    await display.keyboard.press('Escape');
    await display.waitForFunction(el => document.activeElement === el, await displayControl.elementHandle());
    const expectButtonColor = async color => {
      await display.waitForFunction(([el, expected]) => getComputedStyle(el).backgroundColor === expected,
        [await displayLogin.elementHandle(), color], { timeout: 3000 });
    };
    await expectButtonColor('rgb(255, 152, 190)');
    await display.reload();
    await expectButtonColor('rgb(255, 152, 190)');
    assert.equal(await display.evaluate(() => document.documentElement.dataset.theme), 'dark');
    await displayControl.press('Enter');
    const light = settings.getByRole('button', { name: '浅色', exact: true });
    await light.press('Enter');
    assert.equal(await light.getAttribute('aria-pressed'), 'true');
    await display.keyboard.press('Escape');
    await expectButtonColor(lightButtonColor);
    await displayLogin.hover();
    await expectButtonColor('rgb(174, 23, 79)');
    await display.close();

    const viewportWorkers = process.env.REHAB_SERIAL_BROWSER_SCENARIOS === '1' ? 1 : 3;
    await t.test('each theme keeps the primary action in the first viewport', { concurrency: viewportWorkers }, async matrix => {
      session = 'absent';
      if (reviewDir) await mkdir(reviewDir, { recursive: true });
      let passed = 0;
      await Promise.all(viewports.map(([width, height]) => matrix.test(`${width}px`, async viewportTest => {
        const view = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
        viewportTest.after(() => view.close());
        const viewportErrors = [];
        view.on('pageerror', error => viewportErrors.push(error.message));
        await view.route('**/*', serveFixture);
        await view.goto(origin + prefix + '/auth/login');
        const appearance = view.getByRole('button', { name: '外观', exact: true });
        const loginButtonColors = new Set();
        for (const palette of palettes) {
          await appearance.click();
          const dialog = view.getByRole('dialog');
          const choice = dialog.getByRole('button', { name: palette.label, exact: true });
          await choice.click();
          assert.equal(await choice.getAttribute('aria-pressed'), 'true');
          await view.keyboard.press('Escape');
          // Keep the pointer off the next screen's primary button when sampling its resting color.
          await view.mouse.move(0, 0);
          await appearance.waitFor();
          await view.waitForFunction(el => document.activeElement === el, await appearance.elementHandle());
          for (const screen of screens) {
            await view.goto(origin + prefix + screen.route);
            const action = view.getByRole(screen.role, { name: screen.action, exact: true });
            await action.waitFor();
            const scenario = `${palette.label} / ${screen.label} / ${width}px`;
            assert.equal(await view.evaluate(() => localStorage.getItem('rehabman.patient-palette')), palette.id, scenario);
            assert.ok(await view.evaluate(() => document.documentElement.scrollWidth <= innerWidth), scenario);
            const box = await action.boundingBox();
            assert.ok(box && box.y >= 0 && box.y + box.height <= height, `${scenario}: action fits in viewport`);
            assert.equal(await action.isEnabled(), true, scenario);
            const color = await action.evaluate(el => getComputedStyle(el).backgroundColor);
            assert.equal(color, palette.oneIdButton, scenario + ': match OneID before hover');
            if (screen.id === 'login') loginButtonColors.add(color);
            if (screen.id === 'register') {
              assert.equal(await action.getAttribute('href'), idp + '/register/rehabman', scenario);
            }
            if (screen.id === 'callback') {
              assert.equal(await action.getAttribute('href'), origin + prefix + '/api/auth/oidc/start', scenario);
            }
            await view.waitForFunction(() => document.querySelector('main img')?.naturalWidth > 0);
            if (screen.id === 'callback') {
              await view.getByRole('alert').getByText('登录验证未完成，请重新尝试').waitFor();
            }
            if (reviewDir) await view.screenshot({
              path: path.join(reviewDir, `${palette.id}-${screen.id}-${width}.png`), fullPage: true,
            });
          }
        }
        assert.equal(loginButtonColors.size, palettes.length, 'each theme renders a distinct login button color');
        assert.deepEqual(viewportErrors, []);
        passed += 1;
      })));
      if (reviewDir && passed === viewports.length) await writeReviewIndex();
    });
  });
