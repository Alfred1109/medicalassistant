const assert = require('node:assert/strict');
const { existsSync, mkdirSync } = require('node:fs');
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
    guidance_video_url: guidanceVideo, execution_requirements: ['演示医生发布的执行要求'] },
    {item_id:'e'.repeat(24),intervention_type:'exercise',name:'第二项训练',schedule:{sets:3,reps:10}}],
};
const feedback = {
  id: 'f'.repeat(24), plan_id: plan.id, version_id: plan.version_id,
  prescription_item_id: plan.items[0].item_id, recorded_by: 'patient-fixture',
  performed_at: '2026-11-03T08:00:00Z', execution_status: 'completed',
  intervention_type: 'exercise', feelings: '演示记录',
  attachments: [{id:'d'.repeat(32),content_type:'video/mp4',name:'demo.mp4',size:1000}],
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
  let released = false;
  const outcome = {plan_id:plan.id,revision:1,id:'1'.repeat(64),kind:'outcome',status:'published',plan_name:plan.content.name,
    start_date:'2026-11-01',end_date:'2026-11-20',conclusion:'同一量表的疼痛记录值降低。',next_steps:'复评时核对活动状态。',
    snapshot:{publication_id:plan.version_id,patient_name:'演示患者',plan_name:plan.content.name,goal:'独立穿衣',measurements:[],followup_count:1,
      questionnaire_count:1,feedback_count:5,verified_feedback_count:2,accepted_cycle_count:1,
      comparisons:[{source:'plan',title:'疼痛指数',label:'左肩',prior:7,value:3,change:'-4',from:'2026-11-02',to:'2026-11-18'}]}};

  let beyondFirstPage = false;
  let partial = true;
  const second = {...plan, id:'c'.repeat(24), content:{name:'日常生活能力与上肢活动训练 · 第二阶段',goal:'独立完成日常穿衣动作'}};
  const prior = {...plan,id:'1'.repeat(24),content:{name:'历史已结束方案'},completion:{completed_at:'2026-11-10T00:00:00Z',note:'阶段结束'}};
  async function capture(name) {
    if (process.env.REHAB_EPISODE_SHOTS) await page.screenshot({path:path.join(process.env.REHAB_EPISODE_SHOTS,name+'.png'), animations:'disabled'});
  }
  let pending = true;
  let completed = false;
  let noPlans = false;
  let careStage;
  let outcomePlanId;
  let taskFailure = false;
  const currentPlan = () => completed ? { ...plan, completion: { completed_at: '2026-11-15T09:00:00Z', note: '演示结案' } } : plan;
  const submitted = [];
  let rejectFirst = true;
  const exactLookups = [];
  let showTrainingHistory = false;
  let poseState = 'ready';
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
      if (taskFailure) return route.fulfill({status:503,json:{detail:'unavailable'}});
      return route.fulfill({ json: { items: pending ? [todo] : [], source_errors: partial ? ['questionnaires_unavailable'] : [], care_stage:careStage, outcome_plan_id:outcomePlanId, outcome_report_id:outcomePlanId && outcome.id } });
    }
    if (relative === '/api/rehabilitation/publications/my-plans') {
      if (noPlans) return route.fulfill({json:{items:[],total:0,status_counts:{active:0,completed:0},skip:0,limit:Number(url.searchParams.get('limit'))}});
      if (beyondFirstPage) return route.fulfill({json:{
        items:Array.from({length:5},(_,i)=>({...prior,id:String(i+1).repeat(24)})),total:6,
        status_counts:{active:1,completed:5},skip:0,limit:5}});
      if (multiple) return route.fulfill({json:{items:[prior,second,plan],total:3,status_counts:{active:2,completed:1},skip:0,limit:Number(url.searchParams.get("limit"))}});
      return route.fulfill({ json: { items: [currentPlan()], total: 1, status_counts: { active: completed ? 0 : 1, completed: completed ? 1 : 0 }, skip: 0, limit: Number(url.searchParams.get('limit')) } });
    }
    if (relative === '/api/rehabilitation/publications/my-plans/' + plan.id) return route.fulfill({ json: currentPlan() });
    if (relative.endsWith('/pose-analyses') && poseState === 'pending') {
      return route.fulfill({json:{items:[],pose_binding_pending:true}});
    }
    if (relative.endsWith('/pose-analyses') && poseState === 'offline') {
      return route.fulfill({status:503,json:{detail:'temporary failure'}});
    }
    if (relative.endsWith('/pose-analyses')) return route.fulfill({json:{items:[{
      media_id:'d'.repeat(32),status:'completed',video_meta:{sampled_frames:60,detected_frames:50},
      quality:{warnings:[],person_detected:true,paired_angle_gaps:{elbow:{samples:35,mean_abs_deg:8.2}}},
    }]}});
    if (relative === '/api/rehabilitation/plans/' + plan.id + '/patient-feedback') {
      if (route.request().method() === 'POST') {
        assert.equal(route.request().headers()['x-csrf-token'], 'training-fixture');
        if (rejectFirst) {
          rejectFirst = false;
          return route.fulfill({status:422,json:{detail:'invalid time'}});
        }
        submitted.push(route.request().postDataJSON());
        return route.fulfill({ status: 201, json: { created: true } });
      }
      if (url.searchParams.has('feedback_id')) {
        exactLookups.push(url.searchParams.get('feedback_id'));
        return route.fulfill({ json: { items: [feedback], total: 1 } });
      }
      if (!showTrainingHistory && url.searchParams.get('journal')) {
        const items = url.searchParams.has('day') ? [] : [{...feedback,clinical_review:{status:'verified',note:'动作已核验'}}];
        return route.fulfill({json:{items,total:items.length,week:{records:1,completed:1,training_days:1}}});
      }
      if (url.searchParams.get('limit') === '5') return route.fulfill({json:{items:[feedback],total:1}});
      if (showTrainingHistory && !url.searchParams.has('review_status') && url.searchParams.get('limit') === '20') return route.fulfill({json:{items:[{...feedback,id:'b'.repeat(24),feelings:'训练样例',clinical_review:{status:'pending'}}],total:1}});
      // Neither history's first page nor the first pending page has this task.
      return route.fulfill({ json: { items: [], total: 0 } });
    }
    if (relative === '/api/rehabilitation/reports') return route.fulfill({json:malformedReports ? [] : {items:released ? [outcome] : [],has_more:false}});
    if (relative === '/api/rehabilitation/reports/' + outcome.id) return route.fulfill({json:outcome});
    if (relative === '/api/rehabilitation/plans/' + plan.id + '/training-cycles') return route.fulfill({ json: { items: [] } });
    if (relative === '/api/health-records/patient-context') return route.fulfill({ json: { patient_id: 'patient-entity' } });
    if (relative === '/api/health-records/timeline/patient-entity') {
      if (url.searchParams.has('start_date')) return route.fulfill({ json: [{
        id: 'vital-a', item_type: 'vital_sign', title: '演示生命体征',
        timestamp: new Date(Date.now() - 60000).toISOString(), data: { source: { view: 'current' } },
      }] });
      if (url.searchParams.get('item_types') === 'follow_up') return route.fulfill({ json: [
        { id: 'call', item_type: 'follow_up', title: 'phone 随访', description: '随访状态: scheduled' },
        { id: 'custom', item_type: 'follow_up', title: '复诊约定', description: '保留原始描述' },
      ] });
      timelineFilters.push(url.searchParams.getAll('item_types'));
      return route.fulfill({ json: [{ id: 'record', item_type: 'health_record', title: '演示健康记录' }] });
    }
    if (relative.startsWith('/api/')) return route.fulfill({ json: [] });
    if (relative.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, relative) });
    return route.fulfill({ path: path.join(dist, 'index.html') });
  });

  const home = origin + prefix + '/app/patient/main-dashboard';
  const checkCover = async () => {
    // Wait for the responsive shell to finish switching before measuring it.
    const desktop = page.viewportSize().width >= 900;
    const crumb = page.getByRole('navigation',{name:'当前位置'});
    await crumb.waitFor({ state: desktop ? 'visible' : 'hidden' });
    const image = page.locator('main [data-workspace-lead="patient"] img');
    await image.evaluate(el => el.decode());
    const title = await page.locator('main h1').boundingBox();
    const art = await image.boundingBox();
    assert.ok(art && title && title.x + title.width <= art.x, 'patient artwork stays beside the page title');
    assert.equal(await image.getAttribute('alt'), '');
    if (desktop) assert.ok(Math.abs((await crumb.boundingBox()).x - title.x) < 1);
  };
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin + prefix + '/app/rehab-plans');
  const card = page.locator('#plan-card-' + plan.id);
  await card.waitFor();
  await checkCover();
  assert.deepEqual(await page.locator('[id^="plan-card-"]').evaluateAll(nodes => nodes.map(n => n.id)),
    [second,plan,prior].map(p => 'plan-card-' + p.id));
  assert.equal(await page.locator('#plan-card-' + prior.id).getByRole('button',{name:'记录训练'}).count(),0);
  await card.getByRole('button',{name:'记录训练'}).focus();
  await page.keyboard.press('Enter');
  await page.locator('#patient-feedback:focus').waitFor();
  await page.locator('#patient-feedback button[aria-current="step"]').filter({hasText:'记录反馈'}).waitFor();
  assert.ok((await page.getByRole('link',{name:'问问助手'}).getAttribute('href')).endsWith('?version=' + plan.version_id));
  assert.equal(await page.getByText('医护尚未配置').count(),0);
  await page.getByRole('button',{name:'返回我的方案'}).click();
  await page.locator('#plan-card-' + plan.id + ':focus').waitFor();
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
    await page.evaluate(() => window.scrollTo(0,0));
    await capture('progress'+width);
    await checkCover();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.getByText('医护核验：退回补充 · 请补拍演示动作').waitFor();
  showTrainingHistory = true;
  await page.getByRole('link',{name:'去补交'}).press('Enter');
  await page.waitForFunction(id => document.activeElement?.id === 'feedback-' + id, feedback.id);
  assert.deepEqual(exactLookups.splice(0),[feedback.id]);
  const recordedExercise = page.getByRole('button', { name: /演示练习.*最近提交/ });
  for (const width of [390,320]) {
    await page.setViewportSize({width,height:840});
    const name = await recordedExercise.getByText('演示练习', {exact:true}).boundingBox();
    const status = await recordedExercise.getByText(/最近提交/).boundingBox();
    assert.ok(name.width > 60 && name.y + name.height <= status.y + 1,
      '执行时间和状态应在动作名称下方，不得把名称挤成竖排或遮挡名称');
  }
  poseState = 'pending';
  await page.getByRole('link',{name:'执行记录', exact:true}).click();
  const bindAgain = page.getByRole('button',{name:'重试关联'}).first();
  await bindAgain.evaluate(node => node.scrollIntoView({block:'center'}));
  await capture('pose-binding-pending');
  poseState = 'offline';
  await bindAgain.press('Enter');
  const readAgain = page.getByRole('button',{name:'重新读取视频分析'}).first();
  await readAgain.evaluate(node => node.scrollIntoView({block:'center'}));
  await capture('pose-offline');
  poseState = 'ready';
  await readAgain.press('Enter');
  await page.getByText('肘 8.2° · 35 帧').first().scrollIntoViewIfNeeded();
  assert.equal(submitted.length, 0);
  await capture('server-sampling');
  await page.getByRole('button',{name:'返回方案',exact:true}).click();
  await page.waitForFunction(id => document.activeElement?.id === 'feedback-' + id, feedback.id);
  assert.deepEqual(exactLookups.splice(0),[feedback.id]);
  showTrainingHistory = false;
  await page.getByRole('button',{name:'返回康复进度'}).click();
  await page.getByRole('link',{name:'去补交'}).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('expanded'),plan.id);
  await page.getByRole('link',{name:'全部执行记录'}).press('Enter');
  await page.getByRole('heading',{name:'执行记录',exact:true}).waitFor();
  await page.getByRole('button',{name:'返回康复进度'}).press('Enter');
  await page.getByRole('button',{name:'收起进度'}).click();
  await page.getByRole('button',{name:'查看进度'}).waitFor();
  await page.getByRole('button',{name:'查看方案',exact:true}).click();
  await page.getByRole('button',{name:'返回康复进度'}).click();
  await page.getByRole('link',{name:'去补交'}).waitFor();
  released = true;
  await page.reload();
  await page.getByText(outcome.conclusion).waitFor();
  assert.ok(await page.getByRole('button',{name:/查看报告.*康复效果/}).evaluate(el=>el.getBoundingClientRect().top < innerHeight));
  await page.getByRole('button',{name:'查看报告'}).click();
  await page.getByRole('dialog').getByText(outcome.conclusion).waitFor();
  assert.equal(await page.getByRole('button',{name:/AI 重新起草|复核发布/}).count(),0);
  for (const width of [1280,390,320]) {
    await page.setViewportSize({width,height:840});
    await capture('outcome'+width);
    assert.ok(await page.locator('[role=dialog]').evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  await page.keyboard.press('Escape');
  released = false;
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
  await page.getByRole('link',{name:'补交训练视频：'+todo.title, exact:true}).waitFor();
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

  const exercise = page.getByRole('button',{name:/演示练习/});
  const other = page.getByRole('button',{name:/第二项训练/});
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:844});
    await exercise.evaluate(el=>el.scrollIntoView({block:'center'}));
    await page.mouse.move(1, 1);
    const actions = page.getByRole('navigation', {name:'方案导航'}).getByRole('link');
    const controls = await actions.evaluateAll(nodes => nodes.map(node => {
      const css = getComputedStyle(node);
      return { fill:css.backgroundColor, border:css.borderTopWidth, height:node.getBoundingClientRect().height };
    }));
    assert.equal(controls.length,3);
    const [primary,history,assistant] = controls;
    assert.notEqual(primary.fill,history.fill);
    assert.equal(assistant.fill,history.fill);
    assert.ok([history,assistant].every(item=>parseFloat(item.border)>0));
    assert.ok(controls.every(item=>item.height>=44));
    await capture('drawer-list-'+width);
  }
  assert.equal(await exercise.getAttribute('aria-expanded'),'false');
  await exercise.press('Enter');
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
  await page.getByRole('textbox',{name:'您的感受或遇到的问题'}).fill('本次未训练');
  await page.getByRole('link',{name:'执行记录',exact:true}).press('Enter');
  await page.getByText('演示记录',{exact:true}).waitFor();
  await capture('journal');
  await page.evaluate(()=>document.documentElement.style.zoom='1.25');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
  await capture('journal-zoom');
  await page.evaluate(()=>document.documentElement.style.zoom='');
  await page.getByLabel('执行日期（北京时间）').fill('2026-11-02');
  await page.getByText('暂无符合条件的执行记录。').waitFor();
  await page.getByText('清除筛选').click();
  await page.getByText('演示记录',{exact:true}).waitFor();
  await page.getByRole('button',{name:'返回方案',exact:true}).click();
  await other.click();
  assert.equal(await exercise.getAttribute('aria-expanded'),'false');
  assert.equal(await other.getAttribute('aria-expanded'),'true');
  await other.evaluate(el=>el.scrollIntoView({block:'center'}));
  await capture('drawer-open');
  await page.setViewportSize({width:1280,height:850});
  await other.evaluate(el=>el.scrollIntoView({block:'center'}));
  await capture('drawer-open-1280');
  await page.setViewportSize({width:390,height:844});
  await exercise.click();
  assert.equal(await other.getAttribute('aria-expanded'),'false');
  assert.equal(await page.getByRole('textbox',{name:'您的感受或遇到的问题'}).inputValue(),'本次未训练');
  await trainer.getByRole('button', { name: '查看安排', exact: true }).click();
  await trainer.getByRole('button', { name: '记录反馈', exact: true }).click();
  assert.equal(await page.getByRole('textbox',{name:'您的感受或遇到的问题'}).inputValue(), '本次未训练');
  await page.getByRole('button', { name: '提交反馈', exact: true }).click();
  await page.getByText('反馈内容或执行时间不符合要求，请检查后重试。').waitFor();
  assert.equal(await page.getByRole('textbox',{name:'您的感受或遇到的问题'}).inputValue(),'本次未训练');
  await capture('retry');
  await page.getByLabel('执行时间').filter({visible:true}).fill('2026-11-03T15:00');
  await page.getByRole('button', { name: '提交反馈', exact: true }).click();
  await page.getByText('反馈已提交，医护可以查看。').waitFor();
  await capture('retried');
  assert.equal(await exercise.getAttribute('aria-expanded'),'false');
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].version_id, plan.version_id);
  assert.equal(submitted[0].prescription_item_id, plan.items[0].item_id);
  assert.equal(submitted[0].execution_status, 'not_done');
  await page.getByRole('button',{name:/下一项.*第二项训练/}).click();
  assert.equal(await other.getAttribute('aria-expanded'),'true');

  pending = false;
  const taskRefresh = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/api/patients/todo-center') && new URL(response.url()).searchParams.get('routine') === 'true');
  await page.getByRole('button', { name: '返回首页' }).click();
  await taskRefresh;
  await page.getByRole('heading', { name: '患者首页' }).waitFor();
  await page.getByText('暂无待办', { exact: true }).waitFor();
  await openVisit.waitFor();
  await capture('patient-with-visit');
  assert.equal(await next.count(), 0);
  assert.equal(await page.getByRole('link', { name: '去完成待办' }).count(), 0);

  noPlans = true;
  for (const [stage, title] of [
    ['intake_review','入组资料已提交，等待医护核对'],
    ['awaiting_assessment','资料已核对，等待初评'],
    ['awaiting_plan','评估已完成，等待医护安排方案'],
  ]) {
    careStage = stage;
    await page.reload();
    await page.getByText(title, {exact:true}).waitFor();
    assert.equal(await page.getByRole('link',{name:'查看康复效果报告',exact:true}).count(),0);
  }
  noPlans = false;
  careStage = undefined;
  completed = true;
  await page.reload();
  await page.getByRole('heading', { name: '最近的康复方案已完成' }).waitFor();
  assert.equal(await page.getByRole('link',{name:'查看康复效果报告',exact:true}).count(),0);
  assert.equal(await page.getByRole('link',{name:'查看进展与报告',exact:true}).getAttribute('href'), prefix + '/app/rehab-progress?expanded=' + plan.id);
  outcomePlanId = plan.id;
  await page.reload();
  const outcomeLink = page.getByRole('link',{name:'查看康复效果报告',exact:true});
  await outcomeLink.waitFor();
  assert.equal(await outcomeLink.getAttribute('href'), prefix + '/app/rehab-progress?expanded=' + plan.id);
  await outcomeLink.click();
  await page.getByRole('dialog').getByText(outcome.conclusion).waitFor();
  await page.keyboard.press('Escape');
  await page.goBack();
  await outcomeLink.waitFor();
  taskFailure = true;
  await page.reload();
  await page.getByText('健康任务加载失败').waitFor();
  assert.equal(await page.getByRole('link',{name:'查看康复效果报告',exact:true}).count(),0);
  assert.equal(await page.getByRole('link',{name:'查看进展与报告',exact:true}).getAttribute('href'), prefix + '/app/rehab-progress?expanded=' + plan.id);
  taskFailure = false;
  const completedPlan = page.getByRole('link', { name: '回看已完成方案' });
  assert.equal(await completedPlan.getAttribute('href'), prefix + '/app/rehab-plans/' + plan.id);
  await completedPlan.click();
  await page.getByText('本阶段康复已完成', { exact: false }).waitFor();
  await exercise.click();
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

  await page.goto(origin + prefix + '/app/patient/health-records?source=followups');
  await page.getByText('电话随访', { exact: true }).waitFor();
  await page.getByText('已计划', { exact: true }).waitFor();
  await page.getByText('保留原始描述', { exact: true }).waitFor();
  assert.doesNotMatch(await page.locator('main').innerText(), /phone 随访|scheduled|follow_up/);

  await t.test('diet photo requires confirmation, edits clear estimates and manual entry remains available', async () => {
    const base = origin + prefix + '/api/rehabilitation/plans/' + plan.id + '/patient-feedback';
    const diet = { item_id: '9'.repeat(24), intervention_type: 'diet', name: '记录午餐' };
    const estimate = { kcal: 400, protein_g: 20, fat_g: 12, carbs_g: 53 };
    await page.route('**/publications/my-plans/' + plan.id, route =>
      route.fulfill({ json: { ...plan, items: [diet] } }));
    await page.route(base + '/meal-draft', route => route.fulfill({
      json: { food_and_portions: '米饭半碗、鸡肉一份、蔬菜一份', estimate, comparison: ['能量目标 500 kcal · 估算差值 -100.0 kcal'] },
    }));
    await page.route(base + '/media', route => route.fulfill({ json: { id: 'a'.repeat(32), content_type: 'image/jpeg' } }));
    await page.goto(origin + prefix + '/app/rehab-plans/' + plan.id);
    await page.getByRole('button',{name:'记录午餐'}).click();
    await page.getByText('记录一餐', { exact: true }).waitFor();
    await page.locator('input[type=file]').first().setInputFiles({ name: 'lunch.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('fixture') });
    await page.getByRole('button', { name: '识别餐食与营养' }).click();
    const confirm = page.getByRole('button', { name: '确认并填入本餐' });
    await confirm.waitFor();
    const submit = page.getByRole('button', { name: '提交饮食记录' });
    assert.ok(await submit.isDisabled());
    assert.equal(submitted.length, 1);
    for (const width of [320, 1280, 390]) {
      await page.setViewportSize({width,height:844});
      await confirm.evaluate(el => el.scrollIntoView({block:'center'}));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await capture('meal-' + width);
    }
    await confirm.focus();
    await page.keyboard.press('Enter');
    await page.getByLabel('食物及份量').fill('修正份量');
    assert.equal(await page.getByText(/本餐估算/).count(), 0);
    await page.getByRole('button', { name: '按填写内容重新估算' }).click();
    await confirm.click();
    await page.getByRole('combobox').first().click();
    await page.getByRole('option', { name: '午餐' }).click();
    await page.getByLabel('用餐时间').fill('2026-11-03T12:00');
    await page.getByRole('combobox').nth(1).click();
    await page.getByRole('option', { name: '已执行', exact: true }).click();
    await submit.click();
    await page.getByText('饮食记录已提交，医护可以查看。').waitFor();
    assert.deepEqual(submitted.at(-1).diet_log.estimate, estimate);
    assert.equal(submitted.at(-1).diet_log.estimate_confirmed, true);
  });
});

test('pending supplements page independently and preserve drafts on failed requests and refresh', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(8000);
  await page.context().addCookies([{name:'__Host-rehab_csrf',value:'training-fixture',url:origin,secure:true}]);
  const records = Array.from({length:41}, (_,i) => ({...feedback,
    id:(100+i).toString(16).padStart(24,'0'), clinical_review:{...feedback.clinical_review,note:'退回记录 '+(i+1)} }));
  let failNext = true, failRefresh = false;
  const requests = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const relative = url.pathname.replace(/^\/medical/, '');
    if (relative.startsWith('/assets/')) return route.fulfill({path:path.join(dist,relative)});
    if (!relative.startsWith('/api/')) return route.fulfill({path:path.join(dist,'index.html')});
    if (relative === '/api/auth/config') return route.fulfill({json:{mode:'oidc',login_url:origin+prefix+'/api/auth/oidc/start'}});
    if (relative === '/api/auth/session') return route.fulfill({json:{authenticated:true,identity_state:'bound',clinical_access:true,
      user:{id:'patient-fixture',role:'patient',name:'演示患者',is_active:true}}});
    if (relative === '/api/rehabilitation/publications/my-plans/'+plan.id) {
      if (failRefresh) { failRefresh = false; return route.fulfill({status:503,json:{detail:'unavailable'}}); }
      return route.fulfill({json:plan});
    }
    if (relative === '/api/rehabilitation/plans/'+plan.id+'/patient-feedback') {
      const p = url.searchParams, skip = Number(p.get('skip')), limit = Number(p.get('limit'));
      if (p.has('review_status')) {
        requests.push(skip);
        if (skip === 20 && failNext) { failNext = false; return route.fulfill({status:503,json:{detail:'unavailable'}}); }
        return route.fulfill({json:{items:records.slice(skip,skip+limit),total:records.length}});
      }
      if (p.has('feedback_id')) return route.fulfill({json:{items:records.filter(row => row.id === p.get('feedback_id')),total:1}});
      if (p.has('journal')) return route.fulfill({json:{items:records.slice(skip,skip+limit),total:records.length}});
      return route.fulfill({json:{items:[],total:0}});
    }
    if (relative.endsWith('/training-cycles')) return route.fulfill({json:{items:[]}});
    return route.fulfill({json:[]});
  });
  const detail = origin+prefix+'/app/rehab-plans/'+plan.id;
  await page.goto(detail);
  const entry = id => page.locator('#feedback-'+id);
  await entry(records[0].id).waitFor();
  assert.equal(await page.locator('[id^="feedback-"]').count(),20);
  assert.equal(await page.getByLabel('补充说明').count(),0);
  await entry(records[0].id).getByRole('button',{name:'填写补交'}).click();
  const note = entry(records[0].id).getByLabel('补充说明');
  await note.fill('尚未提交的补充说明');
  await entry(records[0].id).locator('input[type=file]').setInputFiles({name:'draft.mp4',mimeType:'video/mp4',buffer:Buffer.from('draft')});
  if (process.env.REHAB_EPISODE_SHOTS) {
    mkdirSync(process.env.REHAB_EPISODE_SHOTS, {recursive:true});
    for (const width of [390,320]) {
      await page.setViewportSize({width,height:844});
      await entry(records[0].id).scrollIntoViewIfNeeded();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({path:path.join(process.env.REHAB_EPISODE_SHOTS, 'supplements-'+width+'.png'),animations:'disabled'});
    }
  }

  await page.getByRole('button',{name:'加载更多待补交'}).click();
  await page.getByText('部分待补交的训练反馈暂时无法读取。').waitFor();
  assert.equal(await note.inputValue(),'尚未提交的补充说明');
  await entry(records[0].id).getByText('draft.mp4').waitFor();
  await page.getByRole('button',{name:'加载更多待补交'}).click();
  await entry(records[39].id).waitFor();
  await page.getByRole('button',{name:'加载更多待补交'}).click();
  await entry(records[40].id).waitFor();
  assert.equal(await page.locator('[id^="feedback-"]').count(),41);
  assert.deepEqual(requests.slice(0,4),[0,20,20,40]);
  assert.equal(await page.getByLabel('补充说明').count(),1);
  failRefresh = true;
  await page.getByRole('button',{name:'刷新方案'}).click();
  await page.getByText('无法加载康复方案，请重试。').waitFor();
  assert.equal(await note.inputValue(),'尚未提交的补充说明');
  await entry(records[0].id).getByText('draft.mp4').waitFor();
  await page.goto(detail+'#feedback-'+records[40].id);
  await page.waitForFunction(id => document.activeElement?.id === 'feedback-'+id, records[40].id);
  assert.equal(await entry(records[40].id).count(),1);
  await entry(records[40].id).getByLabel('补充说明').waitFor();
  await page.getByRole('link',{name:'执行记录',exact:true}).click();
  await page.getByText('第 1 页，共 41 条').waitFor();
  await page.getByRole('button',{name:'下一页',exact:true}).click();
  await page.getByText('第 2 页，共 41 条').waitFor();
  await page.getByRole('button',{name:'下一页',exact:true}).click();
  await page.getByText('第 3 页，共 41 条').waitFor();
});
