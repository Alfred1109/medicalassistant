const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {existsSync} = require('node:fs');
let chromium;
try { ({chromium} = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://rehab.test';
const patient='a'.repeat(24), id='b'.repeat(24);
const record={_id:id,patient_id:patient,assessment_type:'follow_up',created_at:'2026-12-21T01:00:00Z',
  pain_level:{活动时:3},range_of_motion:{左肩前屈:110,左肩外展:95},muscle_strength:{左肩外展:4},scores:{overall:76}};
test('clinical report stays scoped and separates drafts from source data',{skip:!chromium||!existsSync(path.join(dist,'index.html')),timeout:40000},async t=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome'});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1440,height:960}});
 page.setDefaultTimeout(6000);
 await page.context().addCookies([{name:'__Host-rehab_csrf',value:'fixture',url:origin,secure:true}]);
 let calls=0;
 await page.route('**/*',async route=>{
   const url=new URL(route.request().url());
   const p=url.pathname.replace(/^\/medical/,'');
   if(p.startsWith('/assets/'))return route.fulfill({path:path.join(dist,p)});
   if(!p.startsWith('/api/'))return route.fulfill({path:path.join(dist,'index.html')});
   let json=[];
   if(p.endsWith('/auth/session'))json={authenticated:true,clinical_access:true,identity_state:'bound',user:{id:'demo',role:'doctor',name:'陈医生',is_active:true}};
   if(p.endsWith('/auth/config'))json={mode:'oidc',login_url:origin+'/medical/api/auth/oidc/start'};
   if(p.endsWith('/health-records/'+patient))json={name:'林女士（合成病例）'};
   if(p.endsWith('/assessments'))json=[record];
   if(p.endsWith('/assessments/'+id))json=record;
   if(p.endsWith('/report-draft')){
     calls++;
     assert.equal(url.searchParams.get('patient_id'),patient);
     json={id,patient_id:patient,date:record.created_at,previous_date:'2026-12-01T01:00:00Z',baseline_status:'matched',source:'rules',rows:[{title:'疼痛指数',label:'活动时',prior:5,value:3,change:'-2'},
       {title:'功能状态',label:'穿衣',prior:0,value:null,change:null}],
       highlights:['疼痛指数 · 活动时：由 5 变为 3（-2）。'],questions:['两次测量条件是否相同？'],missing:['功能状态']};
     if(process.env.REHAB_REPORT_SAMPLE)json=JSON.parse(require('node:fs').readFileSync(process.env.REHAB_REPORT_SAMPLE,'utf8'));
     if(calls===2)json={...json,patient_id:'other'};
   }
   return route.fulfill({json});
 });
 async function shot(name,width){
   await page.setViewportSize({width,height:width>900?1000:844});await page.waitForTimeout(350);
   assert.ok(await page.evaluate(()=>Array.from(document.querySelectorAll('[role=dialog],.MuiDialogContent-root')).every(e=>e.scrollWidth<=e.clientWidth+1)));
   if(process.env.REHAB_REVIEW_SHOTS)await page.screenshot({path:path.join(process.env.REHAB_REVIEW_SHOTS,name+width+'.png')});
 }
 await page.goto(origin+'/medical/app/rehab-assessment?patientId='+patient);
 await page.getByText('查看详情',{exact:true}).click();
 await page.getByText(/左肩前屈/).waitFor();
 assert.equal(calls,0);
 const generate=page.getByRole('button',{name:'AI 生成报告'});
 await generate.press('Enter');
 await page.getByRole('table',{name:'指标对照'}).waitFor();
 if(!process.env.REHAB_REPORT_SAMPLE) await page.getByText(/前次有记录、本次无有效数值：功能状态 · 穿衣/).waitFor();
 assert.equal(calls,1);
 for(const w of [1440,390,320])await shot('report',w);
 await page.emulateMedia({media:'print'});
 await page.getByText('评估摘要').waitFor();
 if(process.env.REHAB_REVIEW_SHOTS)await page.pdf({path:path.join(process.env.REHAB_REVIEW_SHOTS,'draft.pdf'),preferCSSPageSize:true});
 await page.emulateMedia({media:'screen'});
 await page.getByRole('button',{name:'原始记录'}).click();
 await generate.click();
 await page.getByRole('alert').waitFor();
 assert.equal(await page.getByRole('table').count(),0);
 await page.keyboard.press('Escape');
 await page.getByRole('dialog').waitFor({state:'hidden'});
});
