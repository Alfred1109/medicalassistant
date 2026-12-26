const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://recommendations.example.test';

test('recommendations distinguish catalog, validate draft receipts and block duplicate or uncertain writes', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 60000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(7000);
  await page.context().addCookies([{name:'__Host-rehab_csrf',value:'test-csrf',url:origin,secure:true}]);
  let role = 'doctor';
  let outcome = 'success';
  const posts = [];
  const longText = '建议内容'.repeat(100) + '\n末尾换行建议';
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url()).pathname.replace(/^\/medical/, '');
    let json;
    if (url === '/api/auth/config') json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
    else if (url === '/api/auth/session') json = { authenticated: true, clinical_access: true, identity_state: 'bound', user: { id: 'actor-' + role, role, name: '示例', is_active: true } };
    else if (url === '/api/users/me') json = { id: 'actor-' + role, role, name: '示例', is_active: true };
    else if (url.endsWith('/health-records/patient-a')) json = { id: 'patient-a', name: '模拟患者' };
    else if (url.endsWith('/doctors/patients')) json = [{ id: 'patient-a', name: '模拟患者' }];
    else if (url.endsWith('/exercises/recommendations')) json = [
      { id: 'model-1', name: '模型建议一', description: longText, source: 'configured_model', model: 'sample' },
      { _id: '0123456789abcdef01234567', name: '真实目录动作', description: '目录说明' },
    ];
    else if (url.endsWith('/rehabilitation/plans') && request.method() === 'POST') {
      const body = request.postDataJSON(); posts.push(body);
      await new Promise(resolve => setTimeout(resolve, 150));
      if (outcome === 'unknown') return route.fulfill({ status: 503, json: { detail: 'unavailable' } });
      json = { _id: 'plan-a', patient_id: outcome === 'mismatch' ? 'patient-b' : body.patient_id, status: 'draft' };
    }
    else if (url.startsWith('/api/')) json = [];
    else if (url.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, url) });
    else return route.fulfill({ path: path.join(dist, 'index.html') });
    return route.fulfill({ body: JSON.stringify(json), contentType: 'application/json' });
  });
  async function query() {
    await page.goto(origin + '/medical/app/exercise-recommendations?patientId=patient-a');
    await page.getByLabel('康复目标（可选）').fill('改善步行');
    await page.getByRole('button', { name: '查询推荐' }).click();
    await page.getByText('模型建议一').waitFor();
  }
  await query();
  assert.equal(await page.locator('a[href*="model-1"]').count(), 0);
  assert.equal(await page.getByRole('link', { name: '查看详情' }).getAttribute('href'), '/medical/app/exercises/0123456789abcdef01234567');
  assert.equal(await page.getByText('末尾换行建议', { exact: false }).count(), 1);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const save = page.getByRole('button', { name: '存为未发布草稿' }).first();
  await save.evaluate(button => { button.click(); button.click(); });
  await page.getByText('已存为未发布草稿，患者暂不可见。', { exact: false }).waitFor();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].patient_id, 'patient-a');
  assert.equal(posts[0].status, 'draft');
  assert.deepEqual(posts[0].exercises, []);
  assert.equal(await page.getByRole('button', { name: '已存为草稿' }).isDisabled(), true);
  for (const next of ['unknown', 'mismatch']) {
    outcome = next;
    await query();
    await page.getByRole('button', { name: '存为未发布草稿' }).first().click();
    await page.getByText('保存结果无法确认。', { exact: false }).waitFor();
    assert.equal(await page.getByRole('button', { name: '存为未发布草稿' }).first().isDisabled(), true);
    assert.equal(await page.getByRole('link', { name: '核对方案列表' }).getAttribute('href'), '/medical/app/rehab-plans?patientId=patient-a');
  }
  assert.equal(posts.length, 3);
  role = 'admin';
  await query();
  assert.equal(await page.getByRole('button', { name: /存为未发布草稿/ }).count(), 0);
});
