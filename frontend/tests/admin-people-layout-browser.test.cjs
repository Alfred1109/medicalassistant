const assert = require('node:assert/strict');
const { existsSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://people.example.test';
const id = 'b'.repeat(24), admin = 'a'.repeat(24);
const doctor = {id, name:'张医生', department:'康复医学科', title:'主任医师', specialty:'运动与步态康复',
  phone:'13800000000', email:'doctor@example.test', patients:12, status:'在职', is_active:true};
const therapist = {...doctor, id:'c'.repeat(24), name:'李治疗师', title:'治疗师', patients:6};
const patient = {id, name:'林女士', age:48, gender:'女', diagnosis:'术后康复', doctor_assigned:'张医生',
  treatment_plan:'步态训练', contact_number:'13900000000', status:'正常'};

test('person directories retain readable empty and populated views on a narrow screen', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 60000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{width:320,height:844}, reducedMotion:'reduce' });
  let populated = false, queries = [];
  await page.context().addCookies([{name:'__Host-rehab_csrf',value:'demo',url:origin,secure:true}]);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const endpoint = url.pathname.replace(/^\/medical/, '');
    if (endpoint.startsWith('/assets/')) return route.fulfill({path:path.join(dist,endpoint)});
    if (!endpoint.startsWith('/api/')) return route.fulfill({path:path.join(dist,'index.html')});
    const user = {id:admin,role:'admin',name:'示例管理员',is_active:true};
    let json = [];
    if (endpoint.endsWith('/auth/config')) json = {mode:'oidc',login_url:origin+'/medical/api/auth/oidc/start'};
    else if (endpoint.endsWith('/auth/session')) json = {authenticated:true,identity_state:'bound',clinical_access:true,user};
    else if (endpoint.endsWith('/users/me')) json = user;
    else if (endpoint === '/api/admin/doctors') json = populated ? [doctor] : [];
    else if (endpoint === '/api/admin/health-managers') json = populated ? [therapist,{...therapist,id:'d'.repeat(24),name:'王治疗师',patients:2}] : [];
    else if (endpoint === '/api/admin/patients') {
      const query = url.searchParams.get('q');
      queries.push(query);
      json = populated && query !== '无匹配' ? [patient] : [];
      return route.fulfill({json,headers:{'x-total-count':String(json.length)}});
    } else if (/(unread|unread-count)$/.test(endpoint)) json = {count:0};
    return route.fulfill({json});
  });
  const screenshot = async name => {
    const directory = process.env.REHAB_PEOPLE_EVIDENCE;
    if (directory) { mkdirSync(directory,{recursive:true}); await page.screenshot({path:path.join(directory,name+'.png'),animations:'disabled'}); }
  };
  const open = async name => { await page.goto(origin+'/medical/app/admin/'+name); };
  await open('health-managers');
  await page.getByText('暂无康复治疗师数据').waitFor();
  assert.equal(await page.locator('main table').count(),0);
  await screenshot('empty-therapists-320');
  populated = true;
  await open('doctors');
  await page.getByText('张医生').first().waitFor();
  const search = page.getByRole('textbox',{name:'查找医生'});
  const searchField = search.locator('xpath=ancestor::div[contains(@class,"MuiFormControl-root")][1]');
  assert.ok((await searchField.boundingBox()).width > 250);
  await search.fill('张医生');
  await page.getByRole('tab',{name:'列表视图'}).click();
  assert.equal(await page.getByRole('columnheader').count(),8);
  const detail = page.getByRole('button',{name:/查看医生详情/}).first();
  await detail.focus(); await page.keyboard.press('Enter');
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape'); await page.getByRole('dialog').waitFor({state:'hidden'});
  await screenshot('doctor-list-320');
  await open('health-managers');
  await page.getByText('李治疗师').first().waitFor();
  const sort = page.getByRole('button',{name:'管理人数从多到少'});
  await sort.click(); assert.equal(await sort.getAttribute('aria-pressed'),'true');
  await page.getByRole('textbox',{name:'查找康复治疗师'}).fill('李治疗师');
  assert.equal(await page.getByText('王治疗师',{exact:true}).count(),0);
  await page.getByRole('button',{name:'停用账号'}).first().click();
  await page.getByRole('dialog').waitFor();
  assert.ok(await page.getByRole('dialog').getByText(/李治疗师/).isVisible());
  await page.getByRole('button',{name:'取消'}).click();
  await page.setViewportSize({width:1280,height:844});
  const row = page.getByRole('row').filter({hasText:'李治疗师'});
  const status = row.getByRole('cell',{name:'在职',exact:true});
  const action = row.getByRole('cell',{name:'停用账号',exact:true});
  assert.ok(await status.isVisible() && await action.isVisible(), 'account status and action have separate columns');
  await screenshot('therapists-1280');
  await page.setViewportSize({width:320,height:844});
  await open('patients');
  await page.getByText('林女士',{exact:true}).first().waitFor();
  const chip = page.locator('.MuiChip-label').filter({hasText:'正常'}).first();
  assert.ok((await chip.boundingBox()).height < 26, 'status should stay on one line');
  await screenshot('patients-320');
  await page.getByRole('textbox',{name:'搜索患者'}).fill('无匹配');
  await page.getByText('没有符合搜索条件的患者').waitFor();
  assert.ok(queries.includes('无匹配'));
  await page.getByRole('button',{name:'清除搜索'}).click();
  await page.getByText('林女士',{exact:true}).first().waitFor();
  for (const width of [320,390,1280]) {
    await page.setViewportSize({width,height:844});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth-innerWidth),0);
  }
});
