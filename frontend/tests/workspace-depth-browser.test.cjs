const assert = require('node:assert/strict');
const { existsSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
let chromium;
try { ({chromium} = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const origin = 'https://workspace.test';
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const version = 'd'.repeat(24);
const agent = 'a'.repeat(24);
const alertId = 'e'.repeat(24);

test('role workflows: scope, explicit handoff, mobile records and exercise targets', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45000,
}, async t => {
  const browser = await chromium.launch({executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome'});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:320,height:844},isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});
  page.setDefaultTimeout(5000);
  const errors = [], writes = [];
  page.on('pageerror', e => errors.push(e.message));
  let role = 'admin';
  const open = route => page.goto(origin + '/medical/app/' + route);
  const show = async name => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
    const dir = process.env.REHAB_DEPTH_SHOTS;
    if (dir) {
      mkdirSync(dir, {recursive:true});
      await page.screenshot({path:path.join(dir,name+'.png'),animations:'disabled'});
    }
  };
  const button = name => page.getByRole('button',{name, exact:true});
  await page.context().addCookies([{name:'__Host-rehab_csrf',value:'test',url:origin,secure:true}]);
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname.replace(/^\/medical/,'');
    if (!p.startsWith('/api/')) return route.fulfill({path:path.join(dist,p.startsWith('/assets/') ? p : 'index.html')});
    if (req.method() !== 'GET') writes.push([p,req.postDataJSON()]);
    let json = [];
    if (p.endsWith('/auth/session')) json = {authenticated:true,identity_state:'bound',clinical_access:true,
      user:{id:'private-user', name:'示例账号', role, is_active:true}};
    if (p.endsWith('/auth/config')) json = {mode:'oidc', login_url:origin+'/medical/api/auth/oidc/start'};
    if (p.endsWith('/access-applications/summary')) json = {pending_count:7};
    if (p.endsWith('/content-register')) json = {items:[],total:0};
    if (p.endsWith('/change-sync')) json = {initialized:true,automatic:{status:'attention_required'}};
    if (p.endsWith('/reconciliation')) json = null;
    if (p.endsWith('/visualization/overview')) json = {data:{patientCount:35,doctorCount:3,totalDevices:5}};
    if (p.endsWith('/agents/')) json = [{_id:agent,name:'示例助手'}];
    if (p.endsWith('/query')) json = {response:'请核对接入申请。',metadata:{agent_id:writes.length === 1 ? 'another' : agent}};
    if (p.endsWith('/admin/organizations')) json = [{name:'甲医院',type:'hospital'},{name:'乙诊所',type:'clinic'}];
    if (p.endsWith('/admin/health-managers')) json = [{name:'甲人员',department:'甲科',patients:2},{name:'乙人员',department:'乙科',patients:8}];
    if (p.endsWith('/devices/')) json = [{id:'1',name:'一号手环',status:'online'},{id:'2',name:'二号手环',status:'maintenance'}];
    if (p.endsWith('/alerts/alerts')) json = [{id:alertId,patient_id:'private-patient',alert_level:'warning',data_type:'heart_rate',value:100,unit:'bpm'}];
    if (p.endsWith('/followup-workbench')) json = {items:[],total:0,skip:0,limit:Number(url.searchParams.get('limit'))};
    if (p.endsWith('/alerts/thresholds')) json = [{id:'1',name:'演示指标',data_type:'lab_results',test_name:'样例',is_active:true,unit:'合成单位'}];
    if (p.endsWith('/quality/issues')) json = {items:[{id:'issue1',patient_id:'p1',status:'pending_review',title:'待核实的记录',updated_at:'2026-12-01T10:00:00Z'}],total:1,limit:20,skip:0};
    if (p.endsWith('/patient-assistant/conversation')) json = {messages:[],next_before:null};
    if (p.endsWith('/my-plans/' + version)) json = {id:version,version_id:version,publication_revision:1,published_at:'2026-11-01T08:00:00Z',content:{name:'演示方案'},
      items:['第一项','第二项'].map((name,i)=>({name,item_id:String(i+1).repeat(24),intervention_type:'exercise'})).concat({name:'随访问卷',item_id:'3'.repeat(24),intervention_type:'questionnaire',questionnaire_task_id:'4'.repeat(24),questionnaire_status:'assigned'})};
    if (/patient-feedback|training-cycles/.test(p)) json = {items:[],total:0};
    return route.fulfill({json});
  });

  await open('admin');
  await button('AI 交接摘要').tap();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox').tap();
  await page.getByRole('option',{name:'示例助手'}).tap();
  assert.equal(writes.length,0);
  await show('handoff');
  await button('确认发送').tap();
  await dialog.getByText(/未能确认生成结果/).waitFor();
  assert.equal(writes.length,1);
  assert.equal(writes[0][0],'/api/agents/'+agent+'/query');
  assert.match(writes[0][1].query,/待审接入申请: 7/);
  assert.doesNotMatch(JSON.stringify(writes),/private-|示例账号/);
  await button('重新发送').tap();
  await dialog.getByText('请核对接入申请。',{exact:true}).waitFor();
  await button('返回工作台').tap();

  await open('admin/organizations');
  await page.getByRole('button',{name:/诊所.*1/}).tap();
  assert.equal(await page.getByText('甲医院').count(),0);
  await page.getByText('乙诊所').waitFor();
  // Every directory must distinguish a malformed reply from an empty list and allow a retry.
  for (const [route, resource, label] of [
    ['admin/doctors', 'admin/doctors', '医生'],
    ['admin/health-managers', 'admin/health-managers', '康复治疗师'],
    ['admin/devices', 'devices/', '设备'],
  ]) {
    await page.route('**/api/' + resource, r => r.fulfill({json:{items:[]}}), {times:1});
    await open(route);
    const failure = page.getByText(new RegExp('获取' + label + '数据失败'));
    await failure.waitFor();
    await button('重试').tap();
    await failure.waitFor({state:'hidden'});
    await page.getByRole('group',{name:/当前列表/}).waitFor();
  }
  await open('admin/health-managers');
  await button('管理人数从多到少').tap();
  await page.getByText('乙人员',{exact:true}).first().waitFor();
  assert.ok(await page.getByText('乙人员',{exact:true}).first().evaluate(el => el.getBoundingClientRect().top <
    [...document.querySelectorAll('main *')].find(e=>e.textContent==='甲人员').getBoundingClientRect().top));
  await open('admin/devices');
  await page.getByRole('button',{name:/维修中.*1/}).tap();
  await page.getByText('二号手环').waitFor();
  assert.equal(await page.getByText('一号手环').count(),0);
  const record = await button('查看采集记录').boundingBox();
  assert.ok(record.x + record.width <= 320);
  await show('inventory-filter');

  role='doctor';
  await open('doctor/monitoring');
  await button('查看预警').tap();
  await page.getByRole('link',{name:'查看关联随访'}).tap();
  await page.getByRole('link',{name:'返回监测队列'}).click();
  await page.waitForURL('**/app/doctor/monitoring');
  await open('quality-control');
  await page.getByText('待核实的记录').waitFor();
  await show('quality');

  role='health_manager';
  await open('health-manager/follow-ups?status=overdue&start=2026-12-31&end=2026-12-31');
  await button('下周').tap();
  await page.waitForURL(u => u.searchParams.get('start')==='2027-01-07');
  assert.equal(new URL(page.url()).searchParams.get('status'),'overdue');
  await button('待填写').tap();
  await page.waitForURL(u => u.searchParams.get('status')==='awaiting_fill');
  assert.equal(new URL(page.url()).searchParams.get('end'),'2027-01-07');
  await show('week');
  await button('清除日期').tap();
  assert.ok(!new URL(page.url()).searchParams.has('start'));
  await open('health-manager/thresholds');
  await button('编辑 · 演示指标').waitFor();
  await show('threshold');

  role='patient';
  await open('rehab-plans/' + version);
  const secondDrawer = page.getByRole('button',{name:/第二项/});
  await page.getByRole('button',{name:/随访问卷/}).tap();
  const task = page.getByRole('link',{name:'打开问卷'});
  await task.waitFor();
  assert.ok((await task.getAttribute('href')).endsWith('/patient/questionnaires/' + '4'.repeat(24)));
  assert.equal(await page.getByRole('button',{name:'提交反馈'}).count(),0);
  assert.equal(await page.getByRole('combobox',{name:'执行情况'}).count(),0);
  await show('questionnaire');
  await secondDrawer.tap();
  assert.equal(await secondDrawer.getAttribute('aria-expanded'),'true');
  assert.equal(await page.locator('[aria-expanded=true][aria-controls^=panel-]').count(),1);
  await page.getByRole('link',{name:'执行记录'}).tap();
  await page.waitForFunction(() => document.activeElement.id==='execution-history');
  await page.getByRole('heading',{name:'执行记录'}).waitFor();
  assert.equal(await secondDrawer.isVisible(),false);
  await button('返回方案').tap();
  await page.getByRole('link',{name:'问康复助手'}).tap();
  assert.match(await page.getByRole('textbox',{name:'向康复助手提问'}).inputValue(),/第二项/);
  await page.getByText(/仅引用方案日期、项目类别与日程，不含完整病历/).waitFor();
  await show('question-boundary');
  await page.goBack();
  await page.waitForFunction(()=>document.activeElement?.id.endsWith('2'.repeat(24)));
  assert.equal(await secondDrawer.getAttribute('aria-expanded'),'true');
  await page.getByRole('link',{name:'问问助手'}).tap();
  await button('下次随访时，有哪些安排需要向医护确认？').tap();
  const draft = page.getByRole('textbox',{name:'向康复助手提问'});
  assert.match(await draft.inputValue(),/下次随访/);
  await draft.fill('保留我的问题');
  await show('draft');
  assert.equal(writes.length,2);
  const conversation = {id:'c'.repeat(24),other_user:{id:'doc',role:'doctor',name:'演示医生'},can_send:true,unread_count:0};
  await page.route('**/api/communications/contacts',r=>r.fulfill({json:[conversation.other_user]}));
  await page.route('**/api/communications/authorized-conversations',r=>{
    assert.deepEqual(r.request().postDataJSON(),{participant_id:'doc',type:'chat'});
    return r.fulfill({json:conversation});
  });
  await page.route('**/api/communications/conversations',r=>r.fulfill({json:[conversation]}));
  await page.route('**/api/communications/conversations/'+conversation.id,r=>r.fulfill({json:conversation}));
  await page.goBack();
  await button('联系医护').tap();
  await button('打开会话 · 演示医生').tap();
  const prompt = button('提问时带上动作名称 · 第二项');
  await prompt.waitFor();
  const input = page.getByPlaceholder('输入消息...');
  assert.equal(await input.inputValue(),'');
  await show('exercise-question');
  await prompt.tap();
  assert.match(await input.inputValue(),/第二项/);
  assert.equal(await prompt.count(),0);
  assert.ok(!writes.some(([url])=>url.endsWith('/messages')));
  await input.fill('');
  await page.goBack();
  await page.waitForFunction(()=>document.activeElement?.id.endsWith('2'.repeat(24)));
  assert.equal(await secondDrawer.getAttribute('aria-expanded'),'true');
  assert.deepEqual(errors,[]);
});
