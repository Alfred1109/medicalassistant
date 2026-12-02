const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://rehab-completion.example.test';

test('doctor chooses an approved reassessment, sees the cycle gate and completes the plan', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 30000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const patient = { id: 'patient-a', name: '演示患者 A' };
  const version = '1'.repeat(24);
  const reassessment = '2'.repeat(24);
  const start = '2026-12-01T08:00:00+08:00';
  const note = '末次复评已核对，保留后续安排';
  const plan = { _id: 'plan-a', patient_id: patient.id, name: '康复方案演练',
    description: '方案说明', goal: '演练目标', start_date: start };
  let complete = false;
  const submitted = [];

  await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'test-csrf', url: origin, secure: true }]);
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url()).pathname.replace(/^\/medical/, '');
    let json = [];
    if (url === '/api/auth/config') json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
    else if (url === '/api/auth/session') json = { authenticated: true, clinical_access: true, identity_state: 'bound',
      user: { id: 'doctor-a', role: 'doctor', name: '演示医生', is_active: true } };
    else if (url.endsWith('/health-records/patient-a')) json = patient;
    else if (url.endsWith('/doctors/patients')) json = [patient];
    else if (url === '/api/rehabilitation/plans') json = [{ ...plan, status: complete ? 'completed' : 'active' }];
    else if (url === '/api/rehabilitation/plans/plan-a') json = plan;
    else if (url.endsWith('/plans/plan-a/draft')) {
      const published = { id: plan._id, version_id: version, publication_revision: 1, published_at: start, content: plan, items: [] };
      if (complete) published.completion = { completed_at: start, note };
      json = { plan_id: plan._id, publication_revision: 1, has_publication_history: true, draft: null,
        published_version_id: version, published, completion_reassessment_id: complete ? reassessment : null };
    } else if (url.endsWith('/completion-reassessments')) {
      json = { items: [{ id: reassessment, version: 3, title: '演示末次复评', reviewed_at: start }] };
    } else if (url.endsWith('/plans/plan-a/complete')) {
      submitted.push(request.postDataJSON());
      assert.equal(request.headers()['x-csrf-token'], 'test-csrf');
      if (submitted.length === 1) return route.fulfill({ status: 409,
        json: { error: 'REHAB_COMPLETION_CYCLES_PENDING', message: '请先验收方案中尚未验收的训练周期' } });
      complete = true;
      json = { plan_id: 'plan-a', status: 'completed', completed_at: start, note };
    } else if (url.endsWith('/training-cycles') || url.endsWith('/patient-feedback')) json = { items: [], total: 0 };
    else if (url.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, url) });
    else if (!url.startsWith('/api/')) return route.fulfill({ path: path.join(dist, 'index.html') });
    return route.fulfill({ json });
  });

  await page.goto(origin + '/medical/app/rehab-plans?patientId=patient-a');
  await page.getByRole('button', { name: '管理内容、发布与患者反馈' }).click();
  await page.getByRole('tab', { name: '确认发布' }).click();
  await page.getByRole('button', { name: '核对末次复评并办理结案' }).click();
  const confirm = page.getByRole('button', { name: '签认并完成康复' });
  assert.equal(await confirm.isEnabled(), false);
  await page.getByRole('combobox', { name: '已审阅的末次复评' }).click();
  await page.getByRole('option', { name: /演示末次复评/ }).click();
  await page.getByLabel('结案结论与后续安排（患者可见）').fill(note);
  await page.getByLabel('我已核对末次复评和所需周期验收，确认本阶段康复结束').check();
  await confirm.click();
  await page.getByText('请先验收方案中尚未验收的训练周期').waitFor();
  await confirm.click();
  await page.getByText(/本阶段康复已完成/).waitFor();
  assert.equal(submitted.length, 2);
  assert.deepEqual(submitted[0], submitted[1]);
  assert.equal(submitted[0].expected_reassessment_version, 3);
  assert.equal(submitted[0].expected_publication_id, version);
  assert.equal(submitted[0].reassessment_id, reassessment);
  assert.equal(submitted[0].confirmed, true);
  assert.equal(submitted[0].note, note);
  assert.match(await page.getByRole('link', { name: '查看末次复评记录' }).getAttribute('href'), new RegExp(reassessment + '$'));
  assert.equal(await page.getByRole('button', { name: '设置训练周期' }).count(), 0);
});
