const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname,'../dist');
const origin = 'https://rehab.test', id = 'a'.repeat(24);
for (const role of ['patient','doctor']) test('project consent '+role, {
  skip: !chromium || !existsSync(path.join(dist,'index.html')), timeout: 45000,
}, async t => {
  const browser = await chromium.launch({executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',args:['--no-sandbox']});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(10000);
  await page.context().addCookies([{name:'__Host-rehab_csrf',value:'demo',url:origin,secure:true}]);
  const row = {id,title:'康复随访知情同意书',project_name:'康复随访项目',version:'2026.12',
    body:'请在充分了解随访安排后自主决定是否参加。如有疑问，请先联系项目医生。',status:'pending',signed_name:''};
  let submitted = 0, retry = 0, denied = false;
  await page.route('**/*', async route=>{
    const url = new URL(route.request().url());
    if(url.origin!==origin) return route.abort();
    const api=url.pathname.slice('/medical'.length);
    let json=[];
    if(api==='/api/auth/config')json={mode:'oidc',login_url:origin+'/medical/api/auth/oidc/start'};
    else if(api==='/api/auth/session')json={authenticated:true,identity_state:'bound',clinical_access:true,user:{id:'demo',role,name:'演示用户',is_active:true}};
    else if(api==='/api/consent/templates')json={templates:[row]};
    else if(api==='/api/consent/documents/'+id){
      if(denied)return route.fulfill({status:404,json:{}});
      json=row;
    }
    else if(api.endsWith('/signature')){
      const body=route.request().postDataJSON();
      assert.ok(body.strokes.flat().length>2);
      assert.equal(body.version,row.version);
      submitted++;
      Object.assign(row,{signed_name:body.signed_name,status:'signed',sync_status:'pending'});
      return route.abort();
    } else if(api.endsWith('/sync')){
      if(denied)return route.fulfill({status:404,json:{}});
      retry++;
      json={...row,sync_status:'synced',version:retry===1?'other':row.version,receipt_id:retry===2?'':'demo-receipt'};
    }
    else if(api.startsWith('/assets/'))return route.fulfill({path:path.join(dist,api)});
    else if(!api.startsWith('/api/'))return route.fulfill({path:path.join(dist,'index.html')});
    return route.fulfill({json});
  });
  const shot=async name=>{
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if(process.env.CONSENT_SHOTS)await page.screenshot({path:path.join(process.env.CONSENT_SHOTS,role+'-'+name+'.png'),fullPage:true,animations:'disabled'});
  };
  await page.goto(origin+'/medical/app/'+(role==='doctor'?'doctor/informed-consent':'patient/documents/'+id));
  if(role==='doctor'){
    const picker=page.getByRole('combobox',{name:/选择模板/});
    await picker.press('Enter');
    await page.getByRole('option',{name:/康复随访知情同意书/}).press('Enter');
  } else await page.getByText(row.body).waitFor();
  for(const width of [1280,320,390]){
    await page.setViewportSize({width,height:844});
    await shot(width);
  }
  if(process.env.CONSENT_BASELINE)return;
  await page.getByText(/康复随访项目/).first().waitFor();
  if(role==='doctor')return;
  await page.getByRole('textbox',{name:'签署姓名'}).fill('演示用户');
  const sign=page.getByRole('button',{name:'签署',exact:true});
  const draw=async()=>{
    const canvas=page.locator('canvas');
    await canvas.scrollIntoViewIfNeeded();
    assert.deepEqual(await canvas.evaluate(c=>[c.width,c.height]),[1000,500]);
    const {x,y,width,height}=await canvas.boundingBox();
    await page.mouse.move(x+14,y+24);await page.mouse.down();
    await page.mouse.move(x+width*.85,y+height*.85,{steps:10});await page.mouse.up();
    assert.ok(await canvas.evaluate(c=>c.getContext('2d').getImageData(700,300,250,190).data.some(x=>x)));
  };
  assert.ok(await sign.isDisabled());
  await draw();
  await page.getByRole('button',{name:'清除重签'}).press('Enter');
  assert.ok(await sign.isDisabled());
  assert.ok(await page.locator('canvas').evaluate(c=>!c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(x=>x)));
  await draw();
  await sign.press('Enter');
  await page.getByText(/待同步/).first().waitFor();
  await shot('pending');
  for(let i=0;i<2;i++){
    await page.getByRole('button',{name:'重试同步'}).press('Enter');
    await page.getByText(/尚未确认回执/).waitFor();
    assert.equal(await page.getByText(/已同步/).count(),0);
  }
  await page.getByRole('button',{name:'重试同步'}).press('Enter');
  await page.getByText(/已同步/).first().waitFor();
  await shot('synced');
  await page.reload();
  await page.getByRole('button',{name:'重试同步'}).waitFor();
  denied=true;
  await page.getByRole('button',{name:'重试同步'}).press('Enter');
  await page.getByText(/无法读取该文档/).waitFor();
  assert.equal(await page.getByText(row.body).count(),0);
  assert.equal(submitted,1);
});
