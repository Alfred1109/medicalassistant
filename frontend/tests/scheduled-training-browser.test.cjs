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
test('scheduled training keeps separate drafts, retries the selected video and reads only the requested review', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 30000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'training-fixture', url: origin, secure: true }]);

  const slots = ['2026-11-03T09:00','2026-11-03T15:00'];
  const item = { ...plan.items[0], training_slots: slots };
  const submitted = [], read = [];
  let uploads = 0, withdrawn = false, uncertain;
  const row = { ...feedback, intervention_type:'exercise', training_slot: slots[1],
    clinical_review:{revision:3, status:'verified', note:'第二次指导'},
    review_history:[{revision:1,status:'return_for_supplement',note:'首次指导意见'}] };
  const detail = () => ({ ...plan, items:[item], training_today:{ date:'2026-11-03', total:2, submitted:submitted.length,
    items:slots.map((slot,i) => ({item_id:item.item_id,name:item.name,slot,
      ...(i && submitted.length ? {status:'submitted',feedback_id:row.id} : {status:'pending'})})) } });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const api = url.pathname.slice(prefix.length);
    let json = [];
    if (api === '/api/auth/config') json = {mode:'oidc', login_url:origin+prefix+'/api/auth/oidc/start'};
    else if (api === '/api/auth/session') json = {authenticated:true, identity_state:'bound', clinical_access:true,
      user:{id:'patient-fixture',role:'patient',name:'演示患者',is_active:true}};
    else if (api === '/api/notifications/' || api === '/api/notifications') {
      json = [{id:'9'.repeat(24),read:false,notification_type:'task',related_entity_type:'training_feedback',
        related_entity_id:plan.id+':'+row.id+':3',title:'训练反馈',content:'你有一条新的训练反馈。',
        sender_id:'system:training-review',sender_name:'康复团队',time:'2026-11-03T12:00:00Z'}];
    } else if (api.endsWith('/my-plans/'+plan.id)) {
      if (withdrawn) return route.fulfill({status:404,json:{}});
      json = detail();
    }
    else if (api.endsWith('/patient-feedback/media')) {
      if (++uploads === 1) return route.fulfill({status:422,json:{}});
      json = feedback.attachments[0];
    } else if (api.endsWith('/patient-feedback')) {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON();
        if (!uncertain) { uncertain = body; return route.fulfill({ json: {} }); }
        submitted.push(body);
        json = { feedback:{ ...row, event_id:body.event_id } };
      }
      else json = url.searchParams.has('feedback_id') ? {items:[row],total:1} : {items:[],total:0};
    } else if (api.endsWith('/read')) { read.push(api); json = {read:true}; }
    else if (api.endsWith('/training-cycles')) json = {items:[],total:0};
    else if (api.startsWith('/assets/')) return route.fulfill({path:path.join(dist,api)});
    else if (!api.startsWith('/api/')) return route.fulfill({path:path.join(dist,'index.html')});
    return route.fulfill({json});
  });
  const shot = async name => {
    if (process.env.REHAB_TRAINING_SHOTS) await page.screenshot({path:path.join(process.env.REHAB_TRAINING_SHOTS,name+'.png'),animations:'disabled'});
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  };
  const url = origin+prefix+'/app/rehab-plans/'+plan.id;
  await page.goto(url);
  await page.getByText(plan.content.name,{exact:true}).first().waitFor();
  await shot('patient');
  if (process.env.REHAB_TRAINING_BASELINE) return;
  await page.getByRole('link',{name:/15:00.*去训练/}).press('Enter');
  const picker = page.getByRole('combobox',{name:/训练场次/});
  await picker.waitFor();
  assert.match(await picker.innerText(), /15:00/);
  const feelings = page.getByRole('textbox',{name:'您的感受或遇到的问题'});
  await feelings.fill('下午');
  await picker.click();
  await page.getByRole('option',{name:/09:00/}).click();
  assert.equal(await feelings.inputValue(),'');
  await feelings.fill('上午');
  await picker.click();
  await page.getByRole('option',{name:/15:00/}).click();
  assert.equal(await feelings.inputValue(),'下午');
  await page.getByRole('combobox',{name:'执行情况'}).click();
  await page.getByRole('option',{name:'已执行',exact:true}).click();
  await page.getByLabel('执行时间').filter({visible:true}).fill('2026-11-03T15:00');
  await feelings.locator('xpath=ancestor::*[.//input[@type="file"]][1]').locator('input[type=file]').first()
    .setInputFiles({name:'training.mp4',mimeType:'video/mp4',buffer:Buffer.from('fixture')});
  const submit = page.getByRole('button',{name:'提交反馈',exact:true});
  await submit.click();
  await page.getByText('反馈内容或执行时间不符合要求，请检查后重试。').waitFor();
  assert.equal(submitted.length,0);
  await submit.click();
  await page.getByText(/未收到匹配的训练回执/).waitFor();
  await submit.click();
  await page.getByText(/今日训练 · 已提交 1\/2/).waitFor();
  assert.equal(submitted[0].training_slot,slots[1]);
  assert.deepEqual(submitted[0],uncertain);
  assert.equal(uploads,2);
  await page.evaluate(() => scrollTo(0,0));
  await shot('progress');
  for (const [revision, note] of [[1,'首次指导意见'],[3,'第二次指导']]) {
    const path = '/api/rehabilitation/plans/'+plan.id+'/patient-feedback/'+row.id+'/reviews/'+revision+'/read';
    const request = page.waitForRequest(r => r.url().endsWith(path),{timeout:6000});
    if (revision === 3) {
      await page.goto(origin+prefix+'/app/notifications');
      await page.getByText('你有一条新的训练反馈。',{exact:true}).click();
    } else await page.goto(url+'?revision='+revision+'#feedback-'+row.id);
    await page.locator('#feedback-'+row.id).getByText(new RegExp(note)).waitFor();
    await request;
    assert.equal(read.at(-1),path);
    await shot('review-'+revision);
  }
  assert.equal(read.length,2);
  withdrawn = true;
  const historyRead = page.waitForRequest(r => r.url().endsWith('/reviews/3/read'),{timeout:6000});
  await page.reload();
  await page.getByText(/历史训练 · 仅供查看/).waitFor();
  await historyRead;
  assert.equal(await page.getByRole('link',{name:/去训练/}).count(),0);
});
