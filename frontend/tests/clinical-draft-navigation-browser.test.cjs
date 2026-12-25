const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://clinical-draft.example.test';

test('the clinical editor protects dirty drafts across links, history and browser reload', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 35000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'test-csrf', url: origin, secure: true }]);
  const patient = { id: 'patient-a', name: '测试患者' };
  const plan = { _id: 'plan-a', patient_id: patient.id, name: '门诊方案',
    description: '原方案说明', goal: '训练目标', start_date: '2026-12-01T01:00:00Z' };
  const savedDraft = { id: 'draft-a', revision: 1, version_no: 1, content: { ...plan }, items: [] };
  let draftReads = 0;
  let logoutRequests = 0;

  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url()).pathname.replace(/^\/medical/, '');
    let json = [];
    if (url === '/api/auth/config') json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
    else if (url === '/api/auth/logout') { logoutRequests += 1; json = { ok: true }; }
    else if (url === '/api/auth/session') json = { authenticated: true, clinical_access: true, identity_state: 'bound',
      user: { id: 'doctor-a', role: 'doctor', name: '测试医生', is_active: true } };
    else if (url.endsWith('/health-records/patient-a')) json = patient;
    else if (url.endsWith('/doctors/patients')) json = [patient];
    else if (url === '/api/rehabilitation/plans') json = [plan];
    else if (url === '/api/rehabilitation/plans/plan-a') json = plan;
    else if (url.endsWith('/plans/plan-a/draft')) {
      if (request.method() === 'PUT') {
        savedDraft.content = request.postDataJSON().content;
        savedDraft.revision += 1;
      } else draftReads += 1;
      json = { plan_id: plan._id, publication_revision: 0,
        has_publication_history: false, published_version_id: null, draft: savedDraft };
    } else if (url.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, url) });
    else if (!url.startsWith('/api/')) return route.fulfill({ path: path.join(dist, 'index.html') });
    return route.fulfill({ json });
  });

  await page.goto(origin + '/medical/app/rehab-plans?patientId=patient-a');
  const openPlan = async () => {
    await page.getByRole('button', { name: '管理方案' }).click();
    await page.getByRole('tab', { name: '编辑草稿' }).click();
  };
  const description = page.getByLabel('方案说明');
  const dirtyDialog = page.getByRole('dialog', { name: '草稿有未保存的修改' });
  const keepEditing = async () => {
    await dirtyDialog.getByRole('button', { name: '继续编辑' }).click();
    await dirtyDialog.waitFor({ state: 'hidden' });
    assert.equal(await description.inputValue(), '临时修改');
    assert.equal(new URL(page.url()).searchParams.get('planId'), plan._id);
  };
  const openSignOut = async () => {
    await page.locator('button[aria-controls="account-menu"]').click();
    await page.getByRole('menuitem', { name: '退出登录' }).click();
  };

  await openPlan();
  await description.fill('临时修改');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '返回上一页', exact: true }).click();
  await keepEditing();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('link', { name: '返回患者工作区' }).click();
  await keepEditing();
  await page.getByRole('button', { name: '返回方案列表' }).click();
  await keepEditing();
  await page.getByRole('button', { name: '重新加载方案' }).click();
  await keepEditing();
  await page.evaluate(() => window.history.back());
  await keepEditing();
  await openSignOut();
  await keepEditing();
  assert.equal(logoutRequests, 0);

  const unload = page.waitForEvent('dialog');
  await page.evaluate(() => setTimeout(() => window.location.reload(), 0));
  const browserDialog = await unload;
  assert.equal(browserDialog.type(), 'beforeunload');
  await browserDialog.dismiss();
  assert.equal(await description.inputValue(), '临时修改');
  assert.equal(draftReads, 1, 'cancelled navigation preserves the same editor and draft');

  await page.getByRole('button', { name: '重新加载方案' }).click();
  await dirtyDialog.getByRole('button', { name: '放弃修改' }).click();
  await page.waitForFunction(() => document.querySelector('textarea')?.value === '原方案说明');
  await description.fill('保存后的说明');
  // Exercise the second save entry; the layout test exercises the first one.
  await page.getByRole('button', { name: '保存医护草稿', exact: true }).last().click();
  await page.getByText('草稿已保存，患者尚看不到这次修改。').waitFor();
  await page.getByRole('button', { name: '返回方案列表' }).click();
  await page.getByRole('button', { name: '管理方案' }).waitFor();
  await openPlan();
  await description.fill('放弃后退前的修改');
  await page.evaluate(() => window.history.back());
  await dirtyDialog.getByRole('button', { name: '放弃修改' }).click();
  await page.getByRole('button', { name: '管理方案' }).waitFor();
  await openPlan();
  await description.fill('再次修改');
  await page.getByRole('link', { name: '返回患者工作区' }).click();
  await dirtyDialog.getByRole('button', { name: '放弃修改' }).click();
  await page.waitForURL('**/app/doctor/clinical?patientId=patient-a');
  await page.goto(origin + '/medical/app/rehab-plans?patientId=patient-a');
  await openPlan();
  await description.fill('退出前的修改');
  await openSignOut();
  await dirtyDialog.getByRole('button', { name: '放弃修改' }).click();
  await page.waitForURL('**/auth/login');
  assert.equal(logoutRequests, 1);
  assert.equal(savedDraft.content.description, '保存后的说明');
});
