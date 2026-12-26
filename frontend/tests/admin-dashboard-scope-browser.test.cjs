const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://admin-scope.example.test';

test('admin queue states its scope and links to project people even when a covered check fails', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let syncFailure = false;
  let peopleRequests = 0;
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url()).pathname.replace(/^\/medical/, '');
    let json;
    if (url === '/api/auth/config') json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
    else if (url === '/api/auth/session') json = { authenticated: true, clinical_access: true, identity_state: 'bound', user: { id: 'admin-a', role: 'admin', name: '管理员', is_active: true } };
    else if (url === '/api/users/me') json = { id: 'admin-a', role: 'admin', name: '管理员', is_active: true };
    else if (url.endsWith('/access-applications/summary')) json = { pending_count: 0 };
    else if (url.endsWith('/clinical/content-register')) json = { items: [], total: 0 };
    else if (url.endsWith('/visualization/overview')) json = { data: { patientCount: 5, doctorCount: 1, totalDevices: 2 } };
    else if (url.endsWith('/change-sync/reconciliation')) json = null;
    else if (url.endsWith('/change-sync')) {
      if (syncFailure) return route.fulfill({ status: 503, json: { detail: 'unavailable' } });
      json = { initialized: true, automatic: { status: 'succeeded' } };
    } else if (url.includes('/catalog/projects/') && url.endsWith('/people')) { peopleRequests++; json = { people: [], total: 0 }; }
    else if (url.startsWith('/api/')) json = [];
    else if (url.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, url) });
    else return route.fulfill({ path: path.join(dist, 'index.html') });
    return route.fulfill({ body: JSON.stringify(json), contentType: 'application/json' });
  });
  await page.goto(origin + '/medical/app/admin');
  const tasks = page.getByRole('region', { name: '待处理事项' });
  await tasks.getByText('已核对的四类事项目前没有待处理项。').waitFor();
  await tasks.getByText('此处仅核对接入申请、退回材料、同步异常和来源答卷', { exact: false }).waitFor();
  const assertDesktopHeadersAligned = async () => {
    await page.setViewportSize({ width: 1280, height: 844 });
    const geometry = await page.evaluate(() => {
      const task = document.querySelector('#admin-tasks-heading');
      const overview = document.querySelector('#admin-overview-heading');
      const measure = heading => {
        const section = heading.closest('section');
        return { top: heading.getBoundingClientRect().top,
          inset: heading.getBoundingClientRect().left - section.getBoundingClientRect().left,
          divider: section.querySelector('hr').getBoundingClientRect().top };
      };
      return [measure(task), measure(overview)];
    });
    for (const key of ['top', 'inset', 'divider']) assert.ok(Math.abs(geometry[0][key] - geometry[1][key]) < 1, key);
    await page.setViewportSize({ width: 390, height: 844 });
  };
  await assertDesktopHeadersAligned();
  await tasks.getByText('选择项目，在项目人员中查看待关联和未分配负责人。').waitFor();
  assert.equal(await tasks.getByRole('link', { name: /核对来源项目人员/ }).getAttribute('href'), '/medical/app/admin/patient-links');
  assert.equal(peopleRequests, 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  syncFailure = true;
  await page.getByRole('button', { name: '刷新状态' }).click();
  await tasks.getByText('处理同步异常', { exact: false }).waitFor();
  await tasks.getByText('状态暂不可用', { exact: false }).waitFor();
  await assertDesktopHeadersAligned();
  assert.equal(await tasks.getByText('已核对的四类事项目前没有待处理项。').count(), 0);
  assert.equal(await tasks.getByRole('link', { name: /核对来源项目人员/ }).count(), 1);
  syncFailure = false;
  await tasks.getByRole('button', { name: '重试' }).click();
  await tasks.getByText('已核对的四类事项目前没有待处理项。').waitFor();
  await tasks.getByRole('link', { name: /核对来源项目人员/ }).click();
  await page.waitForURL('**/app/admin/patient-links');
  await page.getByRole('heading', { name: '患者与问卷来源' }).waitFor();
});
