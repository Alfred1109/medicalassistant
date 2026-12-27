const {test} = require('node:test');
const assert = require('node:assert/strict');
const {existsSync} = require('node:fs');
const path = require('node:path');
let chromium;
try { ({chromium} = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://workspace-title.test';
const patientId = 'a'.repeat(24);
const person = {id:patientId,name:'示例患者',age:48,gender:'女',diagnosis:'术后康复',status:'active'};
const stamp = new Date().toISOString();
const healthData = Array.from({length:18}, (_, i) => ({
  id:String(i+1).padStart(24,'0'),patient_id:patientId,data_type:'heart_rate',
  data_content:{value:70+i,unit:'bpm',notes:'合成记录'},recorded_at:stamp,created_at:stamp,updated_at:stamp,
}));

async function openPage(t, role) {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome',args:['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:390,height:844},locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
  page.setDefaultTimeout(10000);
  await page.context().addCookies([{name:'__Host-rehab_csrf',value:'test-csrf',url:origin,secure:true}]);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname.replace(/^\/medical/, '');
    if (p.startsWith('/assets/')) return route.fulfill({path:path.join(dist,p)});
    if (!p.startsWith('/api/')) return route.fulfill({path:path.join(dist,'index.html')});
    let json = [];
    if (p.endsWith('/auth/session')) json = {authenticated:true,identity_state:'bound',clinical_access:true,user:{id:'clinician',role,name:'示例医护',is_active:true}};
    else if (p.endsWith('/users/me')) json = {id:'clinician',role,name:'示例医护',is_active:true};
    else if (p.endsWith('/auth/config')) json = {mode:'oidc',login_url:origin+'/medical/api/auth/oidc/start'};
    else if (/\/(doctors|health-managers)\/(clinical-patients|patients)$/.test(p)) json = [person];
    else if (p.endsWith('/patients/'+patientId)) json = person;
    else if (p.endsWith('/portrait')) json = {patient:{id:patientId,name:person.name},recorded_at:stamp,followups:[],plans:[],timeline:[],missing_followup_time:0,overdue_followups:0};
    else if (p.endsWith('/health-records/'+patientId)) json = {id:patientId,name:person.name,allergies:[],medicalHistory:[],rehabHistory:[],medications:[],vitalSigns:[]};
    else if (p.endsWith('/health-records/health-data')) json = healthData;
    else if (p.endsWith('/followup-workbench')) json = {items:[],total:0,skip:Number(url.searchParams.get('skip') || 0),limit:Number(url.searchParams.get('limit') || 10)};
    else if (p.endsWith('/episode-inbox')) json = {items:[],after:null};
    else if (p.endsWith('/training-review-queue')) json = {items:[],total:0};
    const headers = Array.isArray(json) ? {'x-total-count':String(json.length)} : {};
    return route.fulfill({json,headers});
  });
  return page;
}
const options = {skip:!chromium || !existsSync(path.join(dist,'index.html')),timeout:90000};

test('health record returns to the same patient and provides explicit directory navigation', options, async t => {
  const page = await openPage(t,'doctor');
  const main = page.getByRole('main');
  await page.goto(origin+'/medical/app/doctor/patients');
  await main.getByRole('button',{name:'打开患者工作区',exact:true}).click();
  await page.waitForURL(url => url.pathname.endsWith('/doctor/clinical') && url.searchParams.get('patientId') === patientId);
  await main.getByRole('button',{name:'更多患者工具',exact:true}).click();
  await main.getByRole('link',{name:'健康档案',exact:true}).click();
  await page.waitForURL('**/doctor/health-records/'+patientId);
  await main.getByText('病历录入与查阅',{exact:true}).waitFor();
  await main.getByText(person.name,{exact:true}).first().waitFor();
  const header = page.locator('header').first();
  const back = header.getByRole('button',{name:'返回上一页',exact:true});
  assert.equal(await back.count(),1, 'the header has a single previous-page control');
  assert.equal(await main.getByRole('button',{name:'返回患者列表',exact:true}).count(),0, 'no second unlabeled-direction arrow in the content');
  assert.equal(await main.getByRole('link',{name:/患者列表/}).count(),1, 'the directory destination remains explicit');
  assert.equal(await main.getByRole('link',{name:'返回患者工作区',exact:true}).count(),0, 'the previous page already is this workspace');
  await back.click();
  await page.waitForURL(url => url.pathname.endsWith('/doctor/clinical') && url.searchParams.get('patientId') === patientId);
  await main.getByRole('button',{name:'更多患者工具',exact:true}).waitFor();
  await main.getByText(person.name,{exact:true}).first().waitFor();

  // A direct entry has no workspace in its history and must offer that destination explicitly.
  await page.goto(origin+'/medical/app/doctor/health-records/'+patientId);
  await main.getByText('病历录入与查阅',{exact:true}).waitFor();
  const workspace = main.getByRole('link',{name:'返回患者工作区',exact:true});
  assert.equal(await workspace.count(),1);
  assert.ok(await workspace.isVisible());
  await workspace.click();
  await page.waitForURL(url => url.pathname.endsWith('/doctor/clinical') && url.searchParams.get('patientId') === patientId);
});

// A title can stay mounted while hidden; include inherited visibility/opacity and viewport geometry.
function headerTitleVisibility(expected) {
  const title = '健康数据时间线';
  const header = document.querySelector('header');
  if (!header) return !expected;
  const visible = [...header.querySelectorAll('*')].some(el => {
    if (el.textContent.trim() !== title || [...el.children].some(child => child.textContent.trim() === title)) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= 0 || rect.top >= innerHeight) return false;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) return false;
    }
    return true;
  });
  return visible === expected;
}

test('timeline has one content title and reveals the header title only after scrolling', options, async t => {
  const page = await openPage(t,'health_manager');
  await page.goto(origin+'/medical/app/health-manager/health-data-timeline/'+patientId);
  const main = page.getByRole('main');
  const title = main.getByRole('heading',{name:'健康数据时间线',exact:true});
  await title.waitFor();
  await main.getByText('心率监测',{exact:true}).first().waitFor();
  await main.getByText('70 bpm',{exact:true}).first().waitFor();
  assert.equal(await main.getByText('健康数据时间线',{exact:true}).count(),1, 'the content presents the title once');
  for (const [width,height,large] of [[390,844,false],[320,568,true]]) {
    await page.setViewportSize({width,height});
    if (large) await page.addStyleTag({content:'html { font-size: 150% !important; }'});
    await page.evaluate(() => window.scrollTo(0,0));
    await page.waitForFunction(headerTitleVisibility,false);
    const maxScroll = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    assert.ok(maxScroll > 150, `fixture has enough page content to scroll at ${width}px`);
    await page.evaluate(() => window.scrollTo(0,document.documentElement.scrollHeight));
    await page.waitForFunction(() => {
      const heading = [...document.querySelectorAll('main h1')].find(el => el.textContent.trim() === '健康数据时间线');
      const header = document.querySelector('header');
      return heading && header && heading.getBoundingClientRect().bottom <= header.getBoundingClientRect().bottom;
    });
    await page.waitForFunction(headerTitleVisibility,true);
    await page.evaluate(() => window.scrollTo(0,0));
    await page.waitForFunction(headerTitleVisibility,false);
    assert.equal(await title.count(),1);
  }
});


test('follow-up calendar keeps dates intact and supports keyboard filters at large text sizes', options, async t => {
  const page = await openPage(t,'doctor');
  const cases = [[390,844,100],[320,568,150],[390,844,200]];
  for (const [width,height,scale] of cases) {
    await page.setViewportSize({width,height});
    await page.goto(origin+'/medical/app/doctor/follow-ups');
    await page.addStyleTag({content:`html { font-size: ${scale}% !important; }`});
    const main = page.getByRole('main');
    await main.getByRole('heading',{name:'随访管理',exact:true}).waitFor();
    const calendar = main.getByRole('navigation',{name:'随访日历'});
    const status = main.getByRole('group',{name:'随访状态筛选'});
    await calendar.waitFor();
    for (const name of ['全部随访','待填写','待医护审阅','已逾期','已失访']) {
      const item = status.getByRole('button',{name,exact:true});
      await item.scrollIntoViewIfNeeded();
      assert.ok(await item.isVisible(), `${name} remains available at ${width}px / ${scale}%`);
      const fits = await item.evaluate(el => {
        const rect=el.getBoundingClientRect();
        return rect.left >= -1 && rect.right <= innerWidth+1 && el.scrollWidth <= el.clientWidth+1;
      });
      assert.ok(fits, `${name} is not clipped at ${width}px / ${scale}%`);
    }
    // At the start of a month the visible week may contain only single-digit days.
    let day;
    for (let week=0; week<2; week++) {
      const days = calendar.locator('button[aria-label*="星期"]');
      const count = await days.count();
      assert.equal(count,7);
      for (let i=0; i<count; i++) {
        const candidate = days.nth(i);
        if (/^\d{2}$/.test((await candidate.locator('span').last().innerText()).trim())) { day=candidate; break; }
      }
      if (day) break;
      await calendar.getByRole('button',{name:'下周',exact:true}).click();
    }
    assert.ok(day, 'a two-digit date is available in the current or following week');
    await day.scrollIntoViewIfNeeded();
    const dateGeometry = await day.locator('span').last().evaluate(el => {
      const text=el.firstChild, outer=el.closest('button').getBoundingClientRect();
      const rects=Array.from({length:text.length},(_,i) => {
        const range=document.createRange(); range.setStart(text,i); range.setEnd(text,i+1);
        const r=range.getBoundingClientRect(); return {top:r.top,left:r.left,right:r.right,height:r.height};
      });
      return {rects,outer:{left:outer.left,right:outer.right}};
    });
    assert.equal(dateGeometry.rects.length,2);
    assert.ok(Math.abs(dateGeometry.rects[0].top-dateGeometry.rects[1].top)<1, `two-digit day stays on one line at ${width}px / ${scale}%`);
    assert.ok(dateGeometry.rects.every(r => r.height>0 && r.left>=dateGeometry.outer.left-1 && r.right<=dateGeometry.outer.right+1), 'both digits fit inside the date control');
    await day.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => { const q=new URLSearchParams(location.search); return q.get('start') && q.get('start')===q.get('end'); });
    assert.equal(await day.getAttribute('aria-pressed'),'true');
    const selectedDate = new URL(page.url()).searchParams.get('start');
    const review = status.getByRole('button',{name:'待医护审阅',exact:true});
    await review.focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(url => url.searchParams.get('status')==='in_review');
    assert.equal(await review.getAttribute('aria-pressed'),'true');
    assert.equal(new URL(page.url()).searchParams.get('start'),selectedDate);
    const clearDate = main.getByRole('button',{name:'清除日期',exact:true});
    await clearDate.focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(url => !url.searchParams.has('start') && !url.searchParams.has('end') && url.searchParams.get('status')==='in_review');
    const clearStatus = main.getByRole('button',{name:'清除状态 · 待医护审阅',exact:true});
    await clearStatus.focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(url => !url.searchParams.has('status'));
    assert.equal(await status.getByRole('button',{name:'全部随访',exact:true}).getAttribute('aria-pressed'),'true');
  }
});
