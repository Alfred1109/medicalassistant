const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, mkdirSync } = require('node:fs');
const path = require('node:path');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://plan-draft.test';
const options = { skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 60000 };
const routeBase = origin + '/medical/app/';
const plans = '/api/rehabilitation/plans';
const patients = ['000001', '000002'].map(suffix => ({id:'a'.repeat(18) + suffix, name:'同名患者'}));

async function setup(t, role, api) {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome', args:['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:390,height:844},timezoneId:'Asia/Shanghai'});
  page.setDefaultTimeout(6500);
  await page.context().addCookies([{name:'__Host-rehab_csrf',value:'test-csrf',url:origin,secure:true}]);
  const user = {id:role+'-a',role,name:'合成账号',is_active:true};
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname.replace(/^\/medical/, '');
    if (p.startsWith('/assets/')) return route.fulfill({path:path.join(dist, p)});
    if (!p.startsWith('/api/')) return route.fulfill({path:path.join(dist,'index.html')});
    if (p === '/api/auth/config') return route.fulfill({json:{mode:'oidc',login_url:origin+'/medical/api/auth/oidc/start'}});
    if (p === '/api/auth/session') return route.fulfill({json:{authenticated:true,clinical_access:true,identity_state:'bound',user}});
    if (p === '/api/users/me') return route.fulfill({json:user});
    return route.fulfill(api(p,request,url) || {json:[]}).catch(() => {});
  });
  return page;
}

async function shot(page, name) {
  for (const width of [1440, 320, 390]) {
    await page.setViewportSize({width,height:width===1440 ? 960 : 844});
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(140);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name+' '+width);
    const folder = process.env.REHAB_CONVERGENCE_SHOTS;
    if (folder) {
      mkdirSync(folder,{recursive:true});
      await page.screenshot({path:path.join(folder,name+'-'+width+'.png'),animations:'disabled',fullPage:true});
    }
  }
}

test('admin reads signed items apart from an unpublished revision and rejects stale snapshots', options, async t => {
  const id = 'd'.repeat(24), patient = patients[0];
  let attempts = 0;
  const page = await setup(t, 'admin', p => {
    if (p === '/api/admin/clinical-patients') return {json:[patient]};
    if (p === plans+'/'+id) return {json:{_id:id, patient_id:patient.id, name:'基础方案', status:'active',
      exercises:[], published_version_id:'published', active_draft_version_id:'draft'}};
    if (p === '/api/rehabilitation/publications/plans/'+id+'/draft') return {json:{
      plan_id:id, published_version_id:'published',
      published:{id, version_id:++attempts === 1 ? 'stale' : 'published', content:{name:'患者正在执行'},
        items:[{item_id:'one', intervention_type:'exercise', name:'步行训练'}]},
      draft:{id:'draft',content:{name:'下一阶段'},items:[{item_id:'two', intervention_type:'diet', name:'记录饮食'}]},
    }};
  });
  await page.goto(routeBase+'rehab-plans/'+id);
  await page.getByText(/处方已变更或暂不可用/).waitFor();
  assert.equal(await page.getByText('步行训练').count(), 0);
  await page.getByRole('button',{name:'重试'}).press('Enter');
  await page.getByRole('heading',{name:'已发布处方 · 患者正在执行'}).waitFor();
  await page.getByRole('heading',{name:'处方草稿 · 未发布 · 下一阶段'}).waitFor();
  await page.getByText('步行训练').waitFor();
  await page.getByText('记录饮食').waitFor();
  assert.equal(await page.getByText(/暂无训练内容|尚未发布处方/).count(), 0);
  await shot(page, 'published');
});

test('admin creates a scoped draft, preserves dirty and conflicted edits, and returns to the same list', options, async t => {
  const id = 'b'.repeat(24), creates = [], edits = [];
  let plan;
  const page = await setup(t,'admin',(p,request,url) => {
    if (p === '/api/admin/clinical-patients') {
      const q = url.searchParams.get('q');
      return {json:patients.filter(row => !q || q===row.id || row.name.includes(q))};
    }
    if (p === plans+'/page') return {json:{items:plan?[{...plan,exercise_count:0}]:[],total:plan?1:0,skip:0,limit:20}};
    if (p === plans && request.method()==='POST') {
      creates.push(request.postDataJSON());
      if (creates.length===1) return {status:422,json:{detail:'请核实填写内容'}};
      if (creates.length>2) return {status:503,json:{detail:'unavailable'}};
      plan = {...creates.at(-1),_id:id,content_revision:3,created_at:'2026-12-01T01:00:00'};
      return {json:plan};
    }
    if (p === plans+'/'+id) {
      if (request.method()==='DELETE') return {status:409,json:{message:'已有发布记录的方案不能删除'}};
      if (request.method()==='PUT') {
        const {expected_content_revision,...fields} = request.postDataJSON();
        edits.push({expected_content_revision,...fields});
        if (edits.length===1) return {status:409,json:{message:'已变更'}};
        plan = {...plan,...fields,content_revision:4};
      }
      return {json:plan};
    }
  });
  const button = name => page.getByRole('button',{name,exact:true});
  const field = name => page.getByRole('textbox',{name});
  const save = button('保存草稿');
  const fill = async () => {
    const patient = page.getByRole('combobox',{name:/患者/});
    await patient.fill('同名');
    await page.getByRole('option',{name:/000002/}).waitFor();
    await patient.press('End');
    await patient.press('Enter');
    assert.equal(await patient.inputValue(), '同名患者');
    await page.getByText('档案尾号 000002',{exact:true}).waitFor();
    await save.click();
    await page.getByText(/请填写方案名称/).waitFor();
    await field(/方案名称/).fill('步行康复方案');
    await field(/方案说明/).fill('按阶段记录活动');
    await field(/康复目标/).fill('记录日常步行情况');
    await page.locator('input[type=datetime-local]').first().fill('2026-12-01T09:00');
    await field(/病症/).fill('步行训练');
  };
  await page.goto(routeBase+'rehab-plans?q=步行');
  await page.getByRole('link',{name:'新建方案'}).click();
  await save.click();
  await page.getByText('请从目录选择患者。').waitFor();
  await fill();
  assert.equal(creates.length,0);
  await page.goBack();
  await button('继续填写').click();
  await save.click();
  await page.getByText('请核实填写内容').waitFor();
  assert.equal(await field(/康复目标/).inputValue(),'记录日常步行情况');
  await shot(page,'create');
  await save.click();
  await page.getByText(/同名患者.*000002/).waitFor();
  assert.deepEqual(creates[1],{patient_id:patients[1].id,name:'步行康复方案',description:'按阶段记录活动',
    goal:'记录日常步行情况',condition:'步行训练',start_date:'2026-12-01T01:00:00.000Z',end_date:null,frequency:null,status:'draft',exercises:[]});
  await page.getByText('草稿',{exact:true}).waitFor();
  await page.getByText('记录日常步行情况').waitFor();
  await shot(page,'detail');
  await page.getByRole('link',{name:'查看训练推荐'}).click();
  await page.waitForURL(routeBase+'exercise-recommendations?patientId='+patients[1].id);
  await page.waitForFunction(() => document.querySelector('[role=combobox]')?.value === '同名患者');
  await page.goBack();
  await button('编辑康复方案').click();
  await field(/康复目标/).fill('补充阶段记录');
  assert.equal(await page.locator('input[type=datetime-local]').first().isDisabled(),true);
  await button('保存修改').click();
  await page.getByText(/方案已更新或本次操作发生冲突/).waitFor();
  assert.equal(await field(/康复目标/).inputValue(),'补充阶段记录');
  assert.deepEqual(edits[0],{name:'步行康复方案',description:'按阶段记录活动',goal:'补充阶段记录',
    condition:'步行训练',frequency:null,end_date:null,expected_content_revision:3});
  await button('保存修改').click();
  await page.getByText('补充阶段记录').waitFor();
  await page.waitForURL(routeBase+'rehab-plans/'+id);
  await page.reload();
  await page.getByRole('heading',{name:'步行康复方案'}).waitFor();
  await page.getByText('补充阶段记录').waitFor();
  await button('删除康复方案').click();
  await page.getByRole('dialog').getByRole('button',{name:'删除'}).click();
  await page.getByText('已有发布记录的方案不能删除').waitFor();
  await button('返回康复方案列表').click();
  await page.getByText('共 1 个康复方案').waitFor();
  assert.equal(await field('搜索康复方案').inputValue(),'步行');
  await shot(page,'list');
  await page.getByRole('link',{name:'新建方案'}).click();
  await fill();
  await save.click();
  await button('核对方案列表').waitFor();
  assert.equal(await save.count(),0);
  await button('核对方案列表').click();
  await page.getByText('共 1 个康复方案').waitFor();
  assert.equal(creates.length,3);
});

for (const [role,home,scope,endpoint] of [
  ['doctor','doctor','我负责的方案','doctors'],
  ['health_manager','health-manager','所管患者的方案','health-managers'],
]) test(role+' statistics use the scoped count and no patient list',options,async t=>{
  const requests = [];
  let attempts = 0;
  const page = await setup(t,role,p=>{
    requests.push(p);
    if (p === '/api/'+endpoint+'/statistics') {
      attempts++;
      if (attempts===1) return {json:{patientCount:110}};
      return {json:{patientCount:110,rehabPlans:{total:attempts===2 ? 2 : 4,active:2,completed:1},
        patientSelfReportsThisMonth:{total:11,completed:10,partial:0,not_done:1,
          periodStart:'2026-11-30T16:00:00Z',periodEnd:'2026-12-26T02:10:00Z'},followUps:{total:2,pending:1,completed:1}}};
    }
  });
  await page.goto(routeBase+home+'/statistics');
  await page.getByRole('button',{name:'重试'}).click();
  // Bad subtotals must leave a retryable error, not a chart with a false denominator.
  await page.getByRole('button',{name:'重试'}).waitFor();
  assert.equal(attempts,2);
  await page.getByRole('button',{name:'重试'}).click();
  await page.getByText(/110 位/).waitFor();
  const card = page.getByText(scope,{exact:true}).locator('..');
  assert.match(await card.innerText(),/其他状态\s+1\s+合计 4/);
  const proportions = await card.locator('div[aria-hidden="true"] > div').evaluateAll(segments =>
    segments.map(el => Math.round(100 * el.getBoundingClientRect().width / el.parentElement.getBoundingClientRect().width)));
  assert.deepEqual(proportions,[50,25,25]);
  assert.equal(await page.getByText('其他状态',{exact:true}).count(),1);
  assert.equal(attempts,3);
  assert.deepEqual(requests.filter(p=>p.endsWith('/patients')),[]);
});
