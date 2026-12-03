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
const guidanceVideo = '/api/rehabilitation/exercises/media/' + 'e'.repeat(32) + '.mp4';
const plan = {
  id: 'a'.repeat(24), version_id: 'b'.repeat(24), publication_revision: 1,
  published_at: '2026-11-01T08:00:00Z',
  content: { name: '演示训练计划' },
  items: [{ item_id: 'd'.repeat(24), intervention_type: 'exercise', name: '演示练习',
    guidance_video_url: guidanceVideo, execution_requirements: ['演示医生发布的执行要求'] }],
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

test('patient follows a published exercise, submits feedback and can revisit the completed plan', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 30000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'training-fixture', url: origin, secure: true }]);
  let pending = true;
  let completed = false;
  const currentPlan = () => completed ? { ...plan, completion: { completed_at: '2026-11-15T09:00:00Z', note: '演示结案' } } : plan;
  const submitted = [];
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
    if (relative === '/api/communications/contacts') return route.fulfill({ json: [{ id: 'doctor-1', name: '李医生', role: 'doctor' }] });
    if (relative === '/api/clinical/education') return route.fulfill({ json: { materials: [
      { id: 'education-1', title: '饮食宣教', status: 'assigned', assignment_id: 'assignment-1' },
    ], courses: [] } });
    if (relative === '/api/patients/todo-center') {
      return route.fulfill({ json: { items: pending ? [todo] : [], source_errors: [] } });
    }
    if (relative === '/api/rehabilitation/publications/my-plans') {
      return route.fulfill({ json: { items: [currentPlan()], total: 1, status_counts: { active: completed ? 0 : 1, completed: completed ? 1 : 0 }, skip: 0, limit: 5 } });
    }
    if (relative === '/api/rehabilitation/publications/my-plans/' + plan.id) return route.fulfill({ json: currentPlan() });
    if (relative === '/api/rehabilitation/plans/' + plan.id + '/patient-feedback') {
      if (route.request().method() === 'POST') {
        assert.equal(route.request().headers()['x-csrf-token'], 'training-fixture');
        submitted.push(route.request().postDataJSON());
        return route.fulfill({ status: 201, json: { created: true } });
      }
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
      if (url.searchParams.has('start_date')) return route.fulfill({ json: [{
        id: 'vital-a', item_type: 'vital_sign', title: '演示生命体征',
        timestamp: new Date(Date.now() - 60000).toISOString(), data: { source: { view: 'current' } },
      }] });
      timelineFilters.push(url.searchParams.getAll('item_types'));
      return route.fulfill({ json: [{ id: 'record', item_type: 'health_record', title: '演示健康记录' }] });
    }
    if (relative.startsWith('/api/')) return route.fulfill({ json: [] });
    if (relative.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, relative) });
    return route.fulfill({ path: path.join(dist, 'index.html') });
  });

  const home = origin + prefix + '/app/patient/main-dashboard';
  await page.goto(home);
  await page.getByRole('heading', { name: '康复方案进行中' }).waitFor();
  const care = page.getByRole('link', { name: /医生 · 李医生/ });
  assert.equal(await care.getAttribute('href'), prefix + '/app/patient/contact-doctor');
  assert.equal(await page.getByRole('link', { name: /宣教材料待阅读/ }).getAttribute('href'), prefix + '/app/patient/education');
  const statusCard = page.getByRole('region', { name: '我的康复进度' });
  assert.equal(await statusCard.getByRole('link', { name: '健康档案' }).getAttribute('href'), prefix + '/app/patient/health-records');
  assert.equal(await statusCard.getByRole('link', { name: '我的随访' }).getAttribute('href'), prefix + '/app/patient/follow-ups');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  const checkin = page.getByRole('region', { name: '今日打卡' });
  assert.equal(await checkin.getByRole('link', { name: '历史数据' }).getAttribute('href'), prefix + '/app/patient/health-records?section=timeline');
  const weekly = page.getByRole('region', { name: '近 7 天记录' });
  await weekly.getByRole('heading', { name: '近 7 天记录概览' }).waitFor();
  assert.equal(await weekly.getByText('1 条记录，涉及 1 天').isVisible(), true);
  assert.equal(await checkin.getByRole('link', { name: '处理此任务' }).getAttribute('href'), prefix + todo.href);
  await checkin.getByRole('tab', { name: '日常记录' }).click();
  assert.equal(await checkin.getByRole('link', { name: '打开日常记录' }).getAttribute('href'), prefix + '/app/patient/daily-records');
  await checkin.getByRole('tab', { name: '健康指标' }).click();
  assert.equal(await checkin.getByText('暂无健康指标数据').isVisible(), true);
  await checkin.getByRole('tab', { name: '健康任务' }).click();
  assert.equal(await checkin.getByText(plan.content.name).isVisible(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  const next = page.getByRole('link', { name: '补交训练视频' });
  await next.waitFor();
  assert.equal(await next.getAttribute('href'), prefix + todo.href);
  await next.click();
  await page.getByRole('heading', { name: '待补充的训练反馈' }).waitFor();
  await page.waitForFunction(id => document.activeElement?.id === 'feedback-' + id, feedback.id);
  assert.deepEqual(exactLookups, [feedback.id]);

  const trainer = page.getByRole('group', { name: '跟练步骤' });
  await trainer.getByRole('button', { name: '查看安排', exact: true }).waitFor();
  assert.equal(await page.getByText('演示医生发布的执行要求', { exact: false }).isVisible(), true);
  assert.equal(await page.locator('video').count(), 0);
  await page.getByRole('button', { name: '去看跟练示范' }).click();
  assert.equal(await trainer.getByRole('button', { name: '跟练示范' }).getAttribute('aria-current'), 'step');
  assert.equal(await page.locator('video').count(), 1);
  assert.equal(await page.locator('video').getAttribute('src'), prefix + guidanceVideo);
  await page.getByRole('button', { name: '记录本次执行' }).click();
  assert.equal(await page.locator('video').count(), 0);
  await page.getByRole('combobox', { name: '执行情况' }).click();
  await page.getByRole('option', { name: '未执行' }).click();
  await page.getByLabel('执行时间').fill('2026-11-03T16:00');
  await page.getByLabel('您的感受或遇到的问题').fill('本次未训练');
  await trainer.getByRole('button', { name: '查看安排', exact: true }).click();
  await trainer.getByRole('button', { name: '记录反馈', exact: true }).click();
  assert.equal(await page.getByLabel('您的感受或遇到的问题').inputValue(), '本次未训练');
  await page.getByRole('button', { name: '提交反馈', exact: true }).click();
  await page.getByText('反馈已提交，医护可以查看。').waitFor();
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].version_id, plan.version_id);
  assert.equal(submitted[0].prescription_item_id, plan.items[0].item_id);
  assert.equal(submitted[0].execution_status, 'not_done');

  pending = false;
  const taskRefresh = page.waitForResponse(response => response.url().endsWith('/api/patients/todo-center'));
  await page.getByRole('button', { name: '返回首页' }).click();
  await taskRefresh;
  await page.getByRole('heading', { name: '患者首页' }).waitFor();
  assert.equal(await next.count(), 0);
  assert.equal(await page.getByRole('link', { name: '去完成待办' }).count(), 0);

  completed = true;
  await page.reload();
  await page.getByRole('heading', { name: '最近的康复方案已完成' }).waitFor();
  const completedPlan = page.getByRole('link', { name: '回看已完成方案' });
  assert.equal(await completedPlan.getAttribute('href'), prefix + '/app/rehab-plans/' + plan.id);
  await completedPlan.click();
  await page.getByText('本阶段康复已完成', { exact: false }).waitFor();
  assert.equal(await trainer.getByRole('button', { name: '记录反馈', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '提交反馈', exact: true }).count(), 0);
  await trainer.getByRole('button', { name: '跟练示范', exact: true }).click();
  assert.equal(await page.locator('video').getAttribute('src'), prefix + guidanceVideo);

  await page.goto(origin + prefix + '/app/patient/health-records?source=records');
  await page.getByText('演示健康记录', { exact: true }).waitFor();
  assert.deepEqual(timelineFilters, [['health_record']]);
  assert.equal(await page.getByRole('link', { name: '日常记录', exact: true }).last().getAttribute('href'),
    prefix + '/app/patient/daily-records');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
});
