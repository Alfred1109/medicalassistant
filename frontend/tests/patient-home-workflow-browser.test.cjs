const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); }
catch { /* Use the optional Chromium harness when installed. */ }

const origin = 'https://rehab.test';
const prefix = '/medical';
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const plan = {
  id: 'a'.repeat(24), version_id: 'b'.repeat(24), publication_revision: 1,
  published_at: '2026-11-01T08:00:00Z',
  content: { name: '演示训练计划' },
  items: [{ item_id: 'd'.repeat(24), intervention_type: 'exercise', name: '演示练习' }],
};
const feedback = {
  id: 'f'.repeat(24), plan_id: plan.id, version_id: plan.version_id,
  prescription_item_id: plan.items[0].item_id, recorded_by: 'patient-fixture',
  performed_at: '2026-11-03T08:00:00Z', execution_status: 'completed',
  intervention_type: 'exercise', feelings: '演示记录',
  clinical_review: { status: 'return_for_supplement', revision: 1, note: '请补拍演示动作' },
};
const todo = {
  id: 'training-supplement:' + feedback.id, type: 'training_supplement', status: 'pending',
  title: plan.content.name, description: feedback.clinical_review.note,
  href: '/app/rehab-plans/' + plan.id + '#feedback-' + feedback.id,
};

test('patient opens an older requested supplement directly and can filter the health timeline by source', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 30000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let pending = true;
  const exactLookups = [];
  const timelineFilters = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const relative = url.pathname.slice(prefix.length);
    if (relative === '/api/auth/config') return route.fulfill({ json: {
      mode: 'oidc', login_url: origin + prefix + '/api/auth/oidc/start',
    } });
    if (relative === '/api/auth/session') return route.fulfill({ json: {
      authenticated: true, identity_state: 'bound', clinical_access: true,
      user: { id: 'patient-fixture', role: 'patient', name: '演示患者', is_active: true },
    } });
    if (relative === '/api/patients/todo-center') {
      return route.fulfill({ json: { items: pending ? [todo] : [], source_errors: [] } });
    }
    if (relative === '/api/rehabilitation/publications/my-plans') {
      return route.fulfill({ json: { items: [plan], total: 1, skip: 0, limit: 5 } });
    }
    if (relative === '/api/rehabilitation/publications/my-plans/' + plan.id) return route.fulfill({ json: plan });
    if (relative === '/api/rehabilitation/plans/' + plan.id + '/patient-feedback') {
      if (url.searchParams.has('feedback_id')) {
        exactLookups.push(url.searchParams.get('feedback_id'));
        return route.fulfill({ json: { items: [feedback], total: 1 } });
      }
      // Neither history's first page nor the first pending page has this task.
      return route.fulfill({ json: { items: [], total: 0 } });
    }
    if (relative === '/api/rehabilitation/plans/' + plan.id + '/training-cycles') return route.fulfill({ json: { items: [] } });
    if (relative === '/api/health-records/patient-context') return route.fulfill({ json: { patient_id: 'patient-entity' } });
    if (relative === '/api/health-records/timeline/patient-entity') {
      timelineFilters.push(url.searchParams.getAll('item_types'));
      return route.fulfill({ json: [{ id: 'record', item_type: 'health_record', title: '演示健康记录' }] });
    }
    if (relative.startsWith('/api/')) return route.fulfill({ json: [] });
    if (relative.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, relative) });
    return route.fulfill({ path: path.join(dist, 'index.html') });
  });

  const home = origin + prefix + '/app/patient/main-dashboard';
  await page.goto(home);
  const next = page.getByRole('link', { name: '补交训练视频' });
  await next.waitFor();
  assert.equal(await next.getAttribute('href'), prefix + todo.href);
  await next.click();
  await page.getByRole('heading', { name: '待补充的训练反馈' }).waitFor();
  await page.waitForFunction(id => document.activeElement?.id === 'feedback-' + id, feedback.id);
  assert.deepEqual(exactLookups, [feedback.id]);
  pending = false;
  const taskRefresh = page.waitForResponse(response => response.url().endsWith('/api/patients/todo-center'));
  await page.getByRole('button', { name: '返回首页' }).click();
  await taskRefresh;
  await page.getByRole('heading', { name: '患者首页' }).waitFor();
  assert.equal(await next.count(), 0);
  assert.equal(await page.getByRole('link', { name: '去完成待办' }).count(), 0);

  await page.goto(origin + prefix + '/app/patient/health-records?source=records');
  await page.getByText('演示健康记录', { exact: true }).waitFor();
  assert.deepEqual(timelineFilters, [['health_record']]);
  assert.equal(await page.getByRole('link', { name: '日常记录', exact: true }).last().getAttribute('href'),
    prefix + '/app/patient/daily-records');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
});
