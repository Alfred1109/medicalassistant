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
  let assignment = null;
  let reviews = [];
  let complete = false;
  const submitted = [];
  let record = null, confirmed = null, owner = null, closure = null;
  const visits = [];

  await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'test-csrf', url: origin, secure: true }]);
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url()).pathname.replace(/^\/medical/, '');
    let json = [];
    if (url === '/api/auth/config') json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
    else if (url === '/api/auth/session') json = { authenticated: true, clinical_access: true, identity_state: 'bound',
      user: { id: 'doctor-a', role: 'doctor', name: '演示医生', is_active: true } };
    else if (url.startsWith("/api/") && url.endsWith('/health-records/patient-a')) json = {...patient,allergies:[],medicalHistory:[],rehabHistory:[],medications:[],vitalSigns:[]};
    else if (url.endsWith('/chart/facts')) {
      assert.equal(request.postDataJSON().revision,2);
      confirmed = {...request.postDataJSON(),version:1,author_name:'演示医生'};
      json = {version:1};
    }
    else if (url.endsWith("/patients/patient-a/chart")) {
      if (request.method() === "PUT") {
        assert.equal(request.headers()["x-csrf-token"], "test-csrf");
        const {request_id,revision,new_encounter,...content} = request.postDataJSON();
        if (revision === 1) assert.equal(new_encounter,true);
        record = {revision:revision+1, content, author_name:"演示医生",role:"doctor",at:start};
        visits.unshift({encounter:revision+1,date:content.visit_date,complaint:content.complaint,author:'演示医生',revisions:[revision+1]});
      }
      json = {patient_id: patient.id, revision:record?.revision || 0, record, timeline:visits, confirmed_facts:confirmed, fact_history:confirmed ? [{...confirmed,at:start}] : []};
    } else if (url.endsWith("/episode-inbox")) json = {items:[{patient_name:patient.name,patient_id:patient.id,plan_id:plan._id,
      owner,digest:'a'.repeat(64),revision:0,name:plan.name,due:"2026-12-01",checked_at:start,tasks:["有已到期的训练周期待验收"]}]};
    else if (url.endsWith('/episode/task')) {
      owner = request.postDataJSON().action === 'claim' ? {mine:true,until:start} : null;
      json = {revision:1};
    } else if (url.endsWith('/episode/agent')) {
      json = {source:'model',run:version,references:[],items:[
        ['执行','自报 12 条 · 已核验 5 条 · 到期未验收 1 个','核验训练反馈和周期，不用自报数量推断疗效'],
        ['随访','未查到患者后续预约','核对复核日和随访安排'],
        ['病历','病历第 2 版 · 确认依据第 2 版','请医生核对本次病历与已确认事实'],
        ['评估','有效随访依据 2 条','核对已审阅的评估版本'],
        ['方案','无当前草稿 · 已有发布版本','核对处方依据及禁忌，正式发布须人工签认'],
        ['质控','尚无疗程结案记录','核对证据版本、末次复评及结案条件'],
      ].map(([title,evidence,action],i) => ({title,code:String(i),attention:i<2,evidence,action}))};
    } else if (url.endsWith('/episode/agent/decision')) {
      assert.equal(request.postDataJSON().decision,'use');
      json = {recorded:true,at:'2026-12-01T00:00:00Z'};
    } else if (url.endsWith('/episode/conclude')) {
      closure = {...request.postDataJSON(),at:start};
      json = closure;
    }
    else if (url.endsWith('/doctors/patients')) json = [patient];
    else if (url === '/api/rehabilitation/plans') json = [{ ...plan, status: complete ? 'completed' : 'active' }];
    else if (url === '/api/rehabilitation/plans/plan-a') json = plan;
    else if (url.endsWith('/plans/plan-a/episode')) {
      if (request.method() === 'PUT') {
        assert.equal(request.headers()['x-csrf-token'], 'test-csrf');
        assignment = { ...request.postDataJSON(), revision: 1, episode_id: version };
        assert.deepEqual(assignment.evidence, [{id: reassessment,version:3}]);
      }
      json = { plan_id: plan._id, context: {patient_id: patient.id,latest_vital_at:start},
        closed:complete, course:assignment ? {ready:complete && !closure,closure,digest:'b'.repeat(64),
          members:[{name:plan.name,target:assignment.goal.target,plan_id:plan._id,
            reassessment:complete ? {version:3,id:reassessment} : null,completed_at:start}]} : null,
        requires_binding: !assignment, assignment, reviews, courses: assignment ? [{id:version,title:assignment.goal.target,created_at:start}] : [],
        facts: assignment ? {assessments:2, report_windows:[4,8],reports:12,verified:5,expired_cycles:1} : null,
        visits:[{id:reassessment,version:3,title:'阶段性活动能力与日常生活参与度复评',reviewed_at:start}] };
    } else if (url.endsWith('/episode/brief/review')) {
      const {digest,note} = request.postDataJSON();
      assert.equal(digest,'a'.repeat(64));
      reviews = [{at:start,note,current:true}];
      json = {reviewed:true};
    } else if (url.endsWith('/episode/brief')) json = {digest:'a'.repeat(64),source:'fallback',items:[{code:'cycle',text:'有已到期的训练周期待验收'}]};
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

  const errors = []; page.on("pageerror", e => errors.push(e.message));
  await page.goto(origin + '/medical/app/doctor/health-records/patient-a');
  await page.getByRole('link',{name:'病历录入与查阅'}).click();
  await page.getByText('首次录入').waitFor();
  await capture('chart1280');
  await page.setViewportSize({width:390,height:900});
  await page.getByRole('combobox',{name:/资料来源/}).click();
  await page.getByRole('option',{name:'医生本人接诊'}).click();
  await page.getByRole('textbox',{name:/主诉/}).fill('模拟患者：活动后疲劳，持续三周。');
  await page.getByRole('button',{name:'保存病历'}).click();
  await page.getByText('修订病历').waitFor();
  await page.getByText('新增一次就诊').click();
  await page.getByRole('combobox',{name:/资料来源/}).click();
  await page.getByRole('option',{name:'医生本人接诊'}).click();
  await page.getByRole('textbox',{name:/主诉/}).fill('第二次就诊：复核近期训练记录');
  await page.getByText('保存本次就诊').click();
  await page.getByText(/就诊时间轴 · 2/).click();
  await page.getByText('核对临床事实').click();
  await page.getByLabel('确认诊断').fill('合成诊断');
  await page.getByLabel('核对依据或更正原因').fill('已核对原始报告');
  page.once('dialog',d=>d.accept());
  await page.getByText('确认用于规则检查').click();
  await page.getByText(/依据病历第 2 版 · 事实第 1 版/).waitFor();
  await page.getByText('查看历次确认与更正').click();
  await page.getByText('核对病历第 2 版').waitFor();
  await page.getByText(/就诊时间轴 · 2/).click();
  await page.getByText(/就诊时间轴 · 2/).scrollIntoViewIfNeeded();
  await capture('chart390');
  await page.goto(origin + '/medical/app/rehab-plans');
  await page.getByText('查看跨患者随访待办').click();
  await page.getByText('打开方案',{exact:true}).waitFor();
  await page.getByText('领取 30 分钟').click();
  await page.getByText('释放待办').waitFor();
  await capture('inbox390');
  await page.getByText('释放待办').click();
  await page.getByText('领取 30 分钟').waitFor();
  await page.getByRole('link',{name:'打开方案',exact:true}).click();
  await page.getByRole('button',{name:'疗程目标与随访准备'}).waitFor();
  assert.match(page.url(),/patientId=patient-a&planId=plan-a/);
  await page.setViewportSize({width:1280,height:900});
  await page.goto(origin + '/medical/app/rehab-plans?patientId=patient-a');
  await page.getByRole('button', { name: '管理内容、发布与患者反馈' }).click();
  const episode = page.getByRole('button', {name:'疗程目标与随访准备'});
  async function capture(name) {
    if (!process.env.REHAB_EPISODE_SHOTS) return;
    await page.waitForTimeout(400);
    await page.screenshot({path:path.join(process.env.REHAB_EPISODE_SHOTS, name + '.png')});
  }
  await capture('after1280');
  await page.setViewportSize({width:390,height:900});
  await capture('after390');
  await episode.focus();
  await page.keyboard.press('Enter');
  await page.getByText(/存在其他方案/).waitFor();
  await page.getByLabel(/本方案的康复目标/).fill('改善日常活动能力');
  await page.getByLabel(/评价依据与达标条件/).fill('按照已确认的复评项目逐项记录变化');
  await page.getByLabel(/目标复核日期/).fill('2026-12-20');
  await page.getByRole('checkbox',{name:/阶段性活动能力/}).check();
  await capture('edit390');
  await page.getByRole('button',{name:'确认保存疗程'}).click();
  await page.getByText(/已保存疗程/).waitFor();
  await page.getByText('分析全程依据').click();
  await page.getByText('执行 · 需关注').waitFor();
  await capture('agent390');
  await page.getByLabel('协作意见与理由').fill('待医护复核');
  await page.getByText('采纳为参考').click();
  await page.getByText(/协作意见已留痕/).waitFor();
  await page.getByText('我的近期协作记录').click();
  await page.getByText(/采纳为参考：待医护复核/).waitFor();
  await page.getByRole('button',{name:'准备随访清单'}).click();
  await page.getByText('有已到期的训练周期待验收').waitFor();
  for (const width of [390,1280]) {
    await page.setViewportSize({width,height:900});
    await capture('brief'+width);
    assert.ok(await page.getByRole('dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  await page.getByLabel('随访准备记录（仅医护）').fill('下次随访时核对记录');
  await page.getByRole('button',{name:/记录清单核对/}).click();
  await page.getByText(/当前依据 · 下次随访时核对记录/).waitFor();
  const reviewedDialog = page.getByRole('dialog', { name: '疗程目标与随访准备' });
  assert.ok(await reviewedDialog.getByRole('button', { name: '关闭', exact: true }).evaluate(el => el === document.activeElement));
  await capture('review-focus');
  await page.keyboard.press('Escape');
  await reviewedDialog.waitFor({ state: 'hidden' });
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
  await episode.click();
  await page.getByRole('combobox',{name:'疗程最终评价'}).click();
  await page.getByRole('option',{name:'无法评价'}).click();
  await page.getByLabel('疗程结局与后续安排').fill('已核对末次复评，后续定期随访');
  page.once('dialog', d=>d.accept());
  await page.getByText('签认疗程结局').click();
  await page.getByText(/疗程已结案/).waitFor();
  await capture('concluded1280');
  assert.deepEqual(errors, []);
});
