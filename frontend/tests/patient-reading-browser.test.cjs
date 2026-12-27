const assert = require('node:assert/strict');
const { existsSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://rehab.test';
const prefix = '/medical';
const taskId = 'a'.repeat(24);

test('patient reading actions reflow and timeline filters retain their meaning', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 800 } });
  page.setDefaultTimeout(8000);
  const queries = [];
  const shots = process.env.REHAB_REVIEW_SHOTS;
  if (shots) mkdirSync(shots, { recursive: true });
  const question = '本周康复自评与随访记录核对';
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname.slice(prefix.length);
    if (p === '/api/auth/config') return route.fulfill({ json: { mode: 'oidc', login_url: origin + prefix + '/api/auth/oidc/start' } });
    if (p === '/api/auth/session') return route.fulfill({ json: { authenticated: true, identity_state: 'bound', clinical_access: true, user: { id: 'fixture', role: 'patient', name: '演示患者', is_active: true } } });
    if (p === '/api/integrations/forms/patient-self/tasks/' + taskId) return route.fulfill({ json: { id: taskId, status: 'assigned', remoteRefs: { questionnaire_id: 1 }, questionnaireTitle: '演示问卷' } });
    if (p === '/api/health-records/patient-context') return route.fulfill({ json: { patient_id: 'fixture-patient' } });
    if (p === '/api/patients/todo-center') return route.fulfill({ json: { items: [{
      id: taskId, type: 'questionnaire', title: question, status: 'pending', href: '/app/patient/questionnaires/' + taskId,
    }], source_errors: [] } });
    if (p === '/api/health-records/timeline/fixture-patient') {
      queries.push(url.searchParams.toString());
      return route.fulfill({ json: [{ id: 'record', item_type: 'health_record', title: '演示健康记录' }] });
    }
    if (p === '/api/devices/') return route.fulfill({ json: [] });
    if (p.startsWith('/api/')) return route.fulfill({ json: [] });
    if (p.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, p) });
    return route.fulfill({ path: path.join(dist, 'index.html') });
  });
  const zoom = () => page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const noOverflow = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal page overflow');
  await page.goto(origin + prefix + '/app/patient/todos');
  const title = page.getByText(question, { exact: true });
  await title.waitFor();
  await zoom();
  const todo = page.getByRole('link', { name: '填写问卷：' + question });
  const titleRect = await title.boundingBox();
  const todoRect = await todo.boundingBox();
  assert.ok(titleRect.width > 160 && todoRect.y >= titleRect.y + titleRect.height);
  await noOverflow();
  await todo.press('Enter');
  await page.waitForURL('**/questionnaires/' + taskId);
  await page.getByRole('button', { name: '开始填写' }).waitFor();
  await zoom();
  const start = await page.getByRole('button', { name: '开始填写' }).boundingBox();
  const refresh = await page.getByRole('button', { name: '刷新提交状态' }).boundingBox();
  assert.ok(start && refresh && refresh.y >= start.y + start.height && start.width > 100);
  await noOverflow();
  await page.goto(origin + prefix + '/app/patient/devices');
  await page.getByText('暂无已绑定设备').waitFor();
  await zoom();
  const heading = await page.getByText('已绑定设备', { exact: true }).boundingBox();
  const add = await page.getByRole('button', { name: '添加设备' }).boundingBox();
  assert.ok(heading && add && add.y >= heading.y + heading.height && add.width > 100);
  await noOverflow();
  await page.goto(origin + prefix + '/app/patient/health-records?source=records');
  await page.getByText('演示健康记录', { exact: true }).waitFor();
  await zoom();
  assert.ok(queries.some(q => new URLSearchParams(q).get('item_types') === 'health_record'));
  await page.getByRole('button', { name: /筛选时间线/ }).click();
  await page.getByLabel('记录视图').click();
  const historyRequest = page.waitForResponse(response => response.url().includes('/health-records/timeline/fixture-patient') && new URL(response.url()).searchParams.get('view') === 'history');
  await page.getByRole('option', { name: '只读历史快照' }).click();
  await page.waitForURL(/view=history/);
  await historyRequest;
  assert.ok(queries.some(q => new URLSearchParams(q).get('view') === 'history'));
  const warning = page.getByText(/可能与当前事实不同.*已删除来源/);
  await page.getByRole('button', { name: /筛选时间线/ }).click();
  await page.getByLabel('记录视图').waitFor({ state: 'hidden' });
  assert.ok(await warning.isVisible());
  await noOverflow();
  await page.reload();
  await warning.waitFor();
  assert.equal(await page.getByRole('button', { name: /筛选时间线/ }).getAttribute('aria-expanded'), 'false');
  if (shots) await page.screenshot({ path: path.join(shots, 'history-320.png') });
});
