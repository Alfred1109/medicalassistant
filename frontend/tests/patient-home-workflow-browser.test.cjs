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
  let visitFailed = true;
  const visit = { id:'9'.repeat(24), patient_id:'8'.repeat(24), follow_up_type:'phone', scheduled_date:'2026-12-13T02:00:00Z', status:'scheduled' };
  let multiple = true;
  let malformedReports = true;
  let beyondFirstPage = false;
  let partial = true;
  const second = {...plan, id:'c'.repeat(24), content:{name:'日常生活能力与上肢活动训练 · 第二阶段',goal:'独立完成日常穿衣动作'}};
  const prior = {...plan,id:'1'.repeat(24),content:{name:'历史已结束方案'},completion:{completed_at:'2026-11-10T00:00:00Z',note:'阶段结束'}};
  async function capture(name) {
    if (process.env.REHAB_EPISODE_SHOTS) await page.screenshot({path:path.join(process.env.REHAB_EPISODE_SHOTS,name+'.png'), animations:'disabled'});
  }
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
    if (relative === '/api/health-records/followups/upcoming') {
      assert.equal(url.search, '?days=7');
      return route.fulfill({ json: visitFailed ? {} : [visit] });
    }
    if (relative === '/api/health-records/followups/' + visit.id) return route.fulfill({json:visit});
    if (relative === '/api/patients/todo-center') {
      return route.fulfill({ json: { items: pending ? [todo] : [], source_errors: partial ? ['questionnaires_unavailable'] : [] } });
    }
    if (relative === '/api/rehabilitation/publications/my-plans') {
      if (beyondFirstPage) return route.fulfill({json:{
        items:Array.from({length:5},(_,i)=>({...prior,id:String(i+1).repeat(24)})),total:6,
        status_counts:{active:1,completed:5},skip:0,limit:5}});
      if (multiple) return route.fulfill({json:{items:[prior,second,plan],total:3,status_counts:{active:2,completed:1},skip:0,limit:5}});
      return route.fulfill({ json: { items: [currentPlan()], total: 1, status_counts: { active: completed ? 0 : 1, completed: completed ? 1 : 0 }, skip: 0, limit: Number(url.searchParams.get('limit')) } });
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
      if (url.searchParams.get('limit') === '5') return route.fulfill({json:{items:[feedback],total:1}});
      // Neither history's first page nor the first pending page has this task.
      return route.fulfill({ json: { items: [], total: 0 } });
    }
    if (relative === '/api/rehabilitation/reports') return route.fulfill({json:malformedReports ? [] : {items:[],has_more:false}});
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
  multiple = false;
  await page.goto(origin + prefix + '/app/rehab-progress?expanded=' + plan.id);
  await page.getByText('演示记录',{exact:true}).waitFor();
  await page.getByText('暂时无法读取康复报告。').waitFor();
  malformedReports = false;
  await page.getByRole('button',{name:'重试',exact:true}).click();
  await page.getByText('医护尚未发布本方案的康复报告。').waitFor();
  for (const width of [1280,390,320]) {
    await page.setViewportSize({width,height:840});
    await page.getByText('演示记录',{exact:true}).evaluate(el=>el.scrollIntoView({block:'center'}));
    await capture('patient-review'+width);
  }
  await page.getByText('医护核验：退回补充 · 请补拍演示动作').waitFor();
  await page.getByRole('link',{name:'去补交'}).press('Enter');
  await page.waitForFunction(id => document.activeElement?.id === 'feedback-' + id, feedback.id);
  assert.deepEqual(exactLookups.splice(0),[feedback.id]);
  await page.getByRole('button',{name:'返回康复进度'}).click();
  await page.getByRole('link',{name:'去补交'}).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('expanded'),plan.id);
  multiple = true; await page.setViewportSize({width:390,height:844});
  await page.goto(home);
  await page.getByRole('heading', {name:'康复方案进行中'}).waitFor();
  await page.getByRole('link',{name:'补交训练视频'}).waitFor();
  await page.getByText(/问卷任务暂时无法读取/).waitFor();
  await page.getByText('随访安排暂时无法读取').waitFor();
  assert.equal(await page.getByText('近期没有待进行的随访').count(),0);
  visitFailed = false;
  await page.getByRole('button',{name:'重试读取随访'}).press('Enter');
  const openVisit = page.getByRole('link',{name:'查看随访详情'});
  await openVisit.waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  assert.equal(await openVisit.getAttribute('href'),prefix+'/app/follow-ups/'+visit.id);
  assert.equal(await page.getByText(prior.content.name).count(),0);
  assert.equal(await page.getByRole('link',{name:'查看方案：'+second.content.name}).getAttribute('href'),
    prefix+'/app/rehab-plans/'+second.id);
  assert.equal(await page.getByRole('link',{name:'查看方案：'+plan.content.name}).getAttribute('href'),
    prefix+'/app/rehab-plans/'+plan.id);
  assert.equal(await page.getByText(/全程协作助手/).count(),0);
  for (const width of [390,320,1280]) {
    await page.setViewportSize({width,height:844});
    const all = await page.getByRole('link',{name:'查看全部方案'}).boundingBox();
    assert.ok(all && all.y + all.height < 760);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
    await capture('patient'+width);
  }
  partial = false;
  await page.getByRole('button',{name:'重新读取待办'}).press('Enter');
  await page.getByText(/你有 1 项健康任务待处理/).waitFor();
  assert.equal(await page.getByText(/问卷任务暂时无法读取/).count(),0);
  partial = true;
  await page.getByRole('link',{name:'全部待办'}).click();
  await page.getByText(/问卷任务暂时无法读取/).waitFor();
  partial = false;
  await page.getByRole('button',{name:'重新读取待办'}).click();
  await page.getByRole('link',{name:'处理：'+todo.title}).waitFor();
  assert.equal(await page.getByText(/问卷任务暂时无法读取/).count(),0);
  await openVisit.press('Enter');
  await page.getByRole('button',{name:'返回待办中心'}).press('Enter');
  await page.getByRole('heading',{name:'待办中心'}).waitFor();
  beyondFirstPage = true;
  await page.goto(home);
  await page.getByText(/还有 1 份进行中的方案/).waitFor();
  assert.equal(await page.getByText(prior.content.name).count(),0);
  assert.equal(await page.getByRole('link',{name:'查看全部方案'}).getAttribute('href'),prefix+'/app/rehab-plans');
  beyondFirstPage = false;
  multiple = false;
  await page.setViewportSize({width:390,height:844});
  await page.reload();
  await page.getByRole('heading', { name: '待办', exact: true }).waitFor();
  await page.getByRole('heading', { name: '康复方案进行中' }).waitFor();
  assert.equal(await page.getByRole('link', { name: '全部待办' }).getAttribute('href'), prefix + '/app/patient/todos');
  assert.equal(await page.getByRole('link', { name: '宣教材料待阅读' }).count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  const next = page.getByRole('link', { name: '补交训练视频' });
  await next.waitFor();
  assert.equal(await next.getAttribute('href'), prefix + todo.href);
  await openVisit.press('Enter');
  await page.getByRole('button',{name:'返回患者首页'}).press('Enter');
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
  await page.getByText('暂无待填问卷、待签同意书或待补交视频').waitFor();
  await openVisit.waitFor();
  await capture('patient-with-visit');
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
