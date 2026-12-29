const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://workspace.example.test';

test('admin actions fit a narrow viewport and clinician editor preserves the selected patient', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45000,
}, async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome', args:['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{width:390, height:844} });
  let role = 'admin';
  let pending = 0;
  let syncFailures = 1;
  let focusedFeedback = '';
  const recommendations = [];
  const item = { _id:'plan-a', name:'步行安排', patient_id:'patient-a', description:'指引', goal:'目标', start_date:'2026-12-01' };
  const draft = { plan_id:item._id, publication_revision:0, has_publication_history:false, published_version_id:null,
    draft:{revision:1, version_no:1, content:item, items:[{item_id:'first', intervention_type:'exercise', name:'短距离步行'}]} };
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url()).pathname.replace(/^\/medical/,'');
    let json;
    if (url === '/api/auth/config') json = {mode:'oidc',login_url:origin+'/medical/api/auth/oidc/start'};
    else if (url === '/api/auth/session') json={authenticated:true,clinical_access:true,identity_state:'bound',user:{id:'layout-'+role,role,name:'示例',is_active:true}};
    else if (url === '/api/users/me') json={id:'layout-'+role,role,name:'示例',is_active:true};
    else if (url.endsWith('/clinical/content-register')) json={items:[],total:0};
    else if (url.endsWith('/access-applications/summary')) json={pending_count:pending};
    else if (url.endsWith('/access-applications')) json={applications:[{id:'example',requested_role:'doctor',status:'pending',note:'模拟申请'}]};
    else if (url.endsWith('/example/candidates')) json={items:[{id:'1234',name:'候选医生'}],more:false};
    else if (url.endsWith('/change-sync/reconciliation')) json=null;
    else if (url.endsWith('/change-sync')) {
      if (syncFailures > 0) {
        syncFailures -= 1;
        return route.fulfill({status:503, json:{detail:'模拟同步服务暂不可用'}});
      }
      json={initialized:true,automatic:{status:'succeeded'}};
    }
    else if (url.endsWith('/visualization/overview')) json={data:{patientCount:5,doctorCount:1,totalDevices:2}};
    else if (url.endsWith('/exercises/recommendations')) {
      recommendations.push(new URL(request.url()).searchParams.get('patient_id'));
      json=[];
    }
    else if (url.endsWith('/health-records/patient-a')) json={name:'模拟患者',id:'patient-a'};
    else if (url.endsWith('/clinical/patients/patient-a/portrait')) json={
      patient:{id:'patient-a',name:'模拟患者'},followups:[],plans:[],timeline:[],missing_followup_time:0,overdue_followups:0};
    else if (url.endsWith('/doctors/patients')) json=[{id:'patient-a',name:'模拟患者'},{id:'patient-b',name:'另一位患者'}];
    else if (url.endsWith('/training-review-queue')) json={items:[{id:'feedback-a',patient_id:'patient-a',
      patient_name:'模拟患者',plan_id:'plan-a',plan_name:'步行安排',item_name:'短距离步行',performed_at:'2026-12-01T06:00:00Z'}],total:1};
    else if (url.endsWith('/health/alerts/alerts')) json=[{id:'alert-a',patient_id:'patient-a',data_type:'heart_rate',
      value:123,unit:'bpm',alert_level:'warning',recorded_at:'2026-12-01T06:00:00Z'}];
    else if (url.endsWith('/patient-feedback')) {
      focusedFeedback=new URL(request.url()).searchParams.get('feedback_id');
      json={items:[{id:'feedback-a',plan_id:'plan-a',version_id:'first-version',prescription_item_id:'first',intervention_type:'exercise',
        performed_at:'2026-12-01T06:00:00Z',execution_status:'partial',feelings:'模拟训练自述',clinical_review:{status:'pending',revision:0}}],total:1};
    }
    else if (url.endsWith('/rehabilitation/plans')) json=[item];
    else if (url.endsWith('/rehabilitation/plans/plan-a')) json=item;
    else if (url.endsWith('/plans/plan-a/draft')) json=draft;
    else if (url.endsWith('/signature-declaration')) json={declaration:'测试声明'};
    else if (url.startsWith('/api/')) json=[];
    else if (url.startsWith('/assets/')) return route.fulfill({path:path.join(dist,url)});
    else return route.fulfill({path:path.join(dist,'index.html')});
    return route.fulfill({body:JSON.stringify(json),contentType:'application/json'});
  });
  await page.setViewportSize({width:320,height:844});
  await page.goto(origin+'/medical/app/admin/tags');
  const categories = page.getByRole('combobox',{name:/按类别筛选/});
  await categories.waitFor();
  const label = page.getByText('按类别筛选:',{exact:true});
  for (const scale of [100,200]) {
    await page.evaluate(scale => document.documentElement.style.fontSize = scale + '%', scale);
    const bounds = await label.boundingBox();
    const control = await categories.locator('..').boundingBox();
    assert.ok(bounds.height < 2 * parseFloat(await label.evaluate(el => getComputedStyle(el).fontSize)));
    assert.ok(Math.abs(bounds.x-control.x) < 1 && bounds.y+bounds.height < control.y);
    assert.ok(control.x+control.width <= 320);
  }
  await categories.press('Enter');
  await page.getByRole('listbox').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('listbox').waitFor({state:'hidden'});
  assert.ok(await categories.evaluate(el => document.activeElement === el));
  await page.goto(origin+'/medical/app/admin/workspace');
  const tasks = page.getByRole('region', { name: '待处理事项' });
  await tasks.getByText('状态暂不可用', { exact: false }).waitFor();
  const delta = await tasks.getByRole('alert').filter({hasText:'状态暂不可用'}).evaluate(alert => {
    const range = document.createRange();
    range.selectNodeContents(alert.querySelector('.MuiAlert-message'));
    const first = range.getClientRects()[0];
    const icon = alert.querySelector('.MuiAlert-icon svg').getBoundingClientRect();
    return Math.abs(icon.y+icon.height/2-first.y-first.height/2);
  });
  assert.ok(delta < 3, 'alert icon follows its first line at 320px');
  await page.setViewportSize({width:390,height:844});
  assert.equal(await tasks.getByText('已核对的四类事项目前没有待处理项。').count(), 0);
  await tasks.getByRole('button', { name: '重试' }).click();
  await tasks.getByText('已核对的四类事项目前没有待处理项。').waitFor();
  await page.waitForURL('**/app/admin');
  const allTools = page.getByRole('main').getByRole('link',{name:'我的 · 全部功能',exact:true});
  const bounds = await allTools.boundingBox();
  assert.ok(bounds && bounds.y + bounds.height < 844);
  const workflows = page.getByRole('region', { name: '康复业务入口' });
  for (const [label, path] of [
    ['查看患者康复进度', '/app/admin/clinical'], ['分配机构服务包', '/app/admin/service-packages'],
    ['提交医学内容审核', '/app/content-review'],
  ]) assert.equal(await workflows.getByRole('link', { name: new RegExp(label) }).getAttribute('href'), '/medical' + path);
  await allTools.click();
  const directory = page.getByRole('navigation', { name: /全部功能|菜单搜索结果/ });
  for (const [label, path] of [
    ['患者管理','/app/admin/patients'], ['康复方案', '/app/rehab-plans'], ['康复评估', '/app/rehab-assessment'], ['练习库', '/app/exercises'],
    ['智能问答', '/app/agents'], ['训练推荐', '/app/exercise-recommendations'], ['权限审计', '/app/admin/permission-audit'],
  ]) {
    assert.equal(await directory.getByRole('link', { name: label, exact: true }).getAttribute('href'), '/medical' + path);
  }
  assert.equal(await directory.getByRole('link', { name: '康复报告', exact: true }).count(), 0);
  const serviceSearch = directory.getByRole('searchbox', { name: '搜索菜单' });
  await serviceSearch.fill('权限审计');
  assert.equal(await directory.getByRole('link').count(), 1);
  assert.equal(await directory.getByRole('link', { name: '权限审计' }).getAttribute('href'), '/medical/app/admin/permission-audit');
  await serviceSearch.fill('找不到的业务');
  await directory.getByText('没有匹配的功能').waitFor();
  await directory.getByRole('button', { name: '清除搜索' }).click();
  assert.equal(await serviceSearch.inputValue(), '');
  await directory.locator('section a[href="/medical/app/admin"]').click();
  await tasks.getByText('已核对的四类事项目前没有待处理项。').waitFor();
  pending=1;
  await page.getByRole('button', { name: '刷新状态' }).click();
  await page.getByRole('link',{name:/审核接入申请/}).click();
  await page.getByRole('button',{name:/模拟申请/}).click();
  await page.getByRole('combobox').fill('候选');
  await page.getByRole('option',{name:/候选医生/}).click();
  assert.equal(await page.getByRole('button',{name:'通过',exact:true}).isDisabled(),true);
  await page.getByLabel('通过时的核实依据').fill('模拟核验记录');
  assert.equal(await page.getByRole('button',{name:'通过',exact:true}).isEnabled(),true);

  await page.getByRole('dialog').getByRole('button', {name:'关闭', exact:true}).click();
  await page.getByRole('button', {name:'放弃填写'}).click();
  await page.getByRole('link', {name:'我的',exact:true}).click();
  const menuSearch = page.getByLabel('搜索菜单', {exact:true});
  await menuSearch.fill('患者管理');
  await page.getByRole('navigation', {name:'菜单搜索结果'}).getByText('患者管理', {exact:true}).click();
  await page.getByText('暂无患者数据', {exact:true}).waitFor();
  const patientSearch = page.getByLabel('搜索患者', {exact:true});
  await patientSearch.fill('没有匹配的姓名');
  await page.getByText('没有符合搜索条件的患者', {exact:true}).waitFor();
  assert.equal(await patientSearch.evaluate(input => document.activeElement === input), true);
  await page.getByRole('button', {name:'清除搜索'}).click();
  assert.equal(await patientSearch.inputValue(), '');

  await page.setViewportSize({width:1440,height:900});
  const openPages = page.getByRole('navigation', {name:'管理工作页'});
  assert.equal(await openPages.getByRole('link', {name:'患者管理'}).getAttribute('aria-current'), 'page');
  await openPages.getByRole('link', {name:'首页'}).click();
  await page.goto(origin+'/medical/app/admin/workspace');
  await allTools.click();
  await directory.locator('section').getByRole('link', {name:'医生管理'}).click();
  await openPages.getByRole('link', {name:'医生管理'}).waitFor();
  await openPages.getByRole('button', {name:'关闭医生管理'}).click();
  await page.waitForURL('**/app/admin');
  await openPages.getByRole('link', {name:'医生管理'}).waitFor({state:'detached'});

  for (const suffix of ['', '/new', '/edit/plan-a', '/plan-a']) {
    await page.goto(origin+'/medical/app/rehab-plans'+suffix);
    const frame = page.locator('main > .MuiContainer-root');
    await frame.waitFor();
    assert.ok(Math.abs((await openPages.boundingBox()).x - (await frame.boundingBox()).x) < 2,
      'admin plan navigation follows its content frame: ' + suffix);
  }

  await page.goto(origin+'/medical/app/exercise-recommendations');
  await page.getByRole('main').getByRole('heading',{name:'训练推荐'}).waitFor();
  assert.equal(await page.locator('main a[href*="rehab-progress"]').count(),0);
  assert.equal(await page.getByRole('main').getByRole('link',{name:'康复计划'}).getAttribute('href'), '/medical/app/rehab-plans');

  role='doctor';
  await page.goto(origin+'/medical/app/doctor/health-records');
  await page.getByRole('region',{name:'授权患者目录'}).getByText('模拟患者').click();
  await page.waitForURL('**/doctor/health-records/patient-a');
  await page.goto(origin+'/medical/app/doctor/clinical?patientId=patient-a');
  for (const [domain,name,route] of [['评估','评估报告','rehab-assessment'],['方案与执行','训练推荐','exercise-recommendations']]) {
    await page.getByRole('navigation',{name:'患者康复流程'}).getByRole('link',{name:domain,exact:true}).click();
    await page.getByRole('navigation',{name:'当前模块子项'}).getByRole('link',{name,exact:true}).click();
    await page.waitForURL('**/app/'+route+'?patientId=patient-a');
    const next = page.getByRole('navigation',{name:'患者康复流程'});
    assert.equal(await next.getByRole('link',{name:domain,exact:true}).getAttribute('aria-current'),'page');
    if (route === 'exercise-recommendations') {
      assert.equal(await next.getByRole('navigation',{name:'当前模块子项'}).getByRole('link',{name:'训练进度',exact:true}).getAttribute('href'),'/medical/app/rehab-progress?patientId=patient-a');
      assert.deepEqual(recommendations, []);
      await page.getByRole('textbox',{name:/康复目标/}).fill('阶段目标');
      await page.getByRole('button',{name:'查询推荐'}).click();
      await page.getByText('暂无匹配的训练推荐').waitFor();
      assert.deepEqual(recommendations, ['patient-a']);
      await page.getByRole('combobox',{name:'选择患者'}).click();
      await page.getByRole('option',{name:/另一位患者/}).click();
      await page.waitForURL('**/exercise-recommendations?patientId=patient-b');
      assert.equal(await page.getByRole('textbox',{name:/康复目标/}).inputValue(),'');
      assert.equal(await next.getByRole('link',{name:'方案与执行',exact:true}).getAttribute('href'),'/medical/app/rehab-plans?patientId=patient-b');
      assert.deepEqual(recommendations, ['patient-a']);
      await page.goBack();
      await page.waitForURL('**/exercise-recommendations?patientId=patient-a');
    }
    await next.getByRole('link',{name:'总览',exact:true}).click();
    await page.waitForURL('**/doctor/clinical?patientId=patient-a');
  }
  await page.setViewportSize({width:1440,height:900});
  await page.goto(origin+'/medical/app/doctor');
  await page.getByRole('button',{name:'查看预警'}).click();
  const alertDetail = page.getByRole('dialog');
  assert.match(await alertDetail.innerText(), /123 bpm/);
  assert.equal(await alertDetail.getByRole('link',{name:'打开患者监测'}).getAttribute('href'), '/medical/app/doctor/monitoring/patient-a');
  await alertDetail.getByRole('button',{name:'关闭'}).click();
  await page.getByRole('link',{name:'核验',exact:true}).click();
  await page.getByText('模拟训练自述').waitFor();
  assert.equal(focusedFeedback,'feedback-a');
  assert.equal(await page.getByLabel('本次核验意见').isVisible(),true);
  await page.getByRole('button',{name:'查看此方案全部训练反馈'}).click();
  await page.waitForFunction(() => !new URL(location.href).searchParams.has('feedbackId'));
  await page.goto(origin+'/medical/app/rehab-plans?patientId=patient-a');
  await page.getByRole('button',{name:'管理方案'}).click();
  assert.equal(new URL(page.url()).searchParams.get('planId'),item._id);
  await page.reload();
  await page.getByRole('tab',{name:'编辑草稿'}).click();
  assert.equal(await page.getByLabel('干预名称').inputValue(),'短距离步行');
  await page.getByRole('tab',{name:'确认发布',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'确认并签署发布方案'}).isDisabled(),true);
  await page.getByRole('button',{name:'返回方案列表'}).click();
  await page.getByRole('button',{name:'管理方案'}).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('patientId'),'patient-a');
  assert.equal(new URL(page.url()).searchParams.has('planId'),false);
});
