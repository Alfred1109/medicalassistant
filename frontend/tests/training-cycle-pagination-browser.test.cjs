const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://cycle-pagination.example.test';

test('clinician and patient can reach the 201st training cycle', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 90000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  t.after(() => browser.close());
  for (const role of ['health_manager', 'patient']) {
    const page = await browser.newPage({ viewport: { width: role === 'patient' ? 390 : 1280, height: 844 } });
    page.setDefaultTimeout(8000);
    const id = role === 'patient' ? 'a'.repeat(24) : 'plan-a';
    const version = 'b'.repeat(24);
    const date = '2026-12-01T08:00:00+08:00';
    const plan = { _id: id, patient_id: 'patient-a', name: '演示计划', published_version_id: version, start_date: date };
    const published = { id, version_id: version, publication_revision: 1, published_at: date, content: plan, items: [] };
    const cycle = { id:'cycle-201', plan_id:id, title:'后续训练周期', revision:1,
      start_date:'2025-01-01', end_date:'2025-01-31', status:'open', pending_reviews_count:0 };
    const history = Array.from({length:200}, (_, i) => ({ ...cycle, id:'old-'+i,
      title:'历史训练周期 '+(i+1), status:'accepted', acceptance:{note:'核验完成', accepted_at:date} }));
    if (role !== 'patient') {
      history[0] = { ...cycle, id:'future', title:'下阶段训练', start_date:'2099-01-01', end_date:'2099-01-31', feedback_count:0 };
    }
    let unavailable = role === 'patient';
    let changed = role === 'patient';
    await page.context().addCookies([{ name:'__Host-rehab_csrf', value:'test', url:origin, secure:true }]);
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const endpoint = url.pathname.replace(/^\/medical/, '');
      let json = [];
      if (endpoint === '/api/auth/config') json = {mode:'oidc', login_url:origin+'/medical/api/auth/oidc/start'};
      else if (endpoint === '/api/auth/session') json = {authenticated:true, clinical_access:true, identity_state:'bound',
        user:{id:role, role, name:'演示用户', is_active:true}};
      else if (endpoint.endsWith('/health-records/patient-a')) json = {id:'patient-a',name:'演示患者',allergies:[],medicalHistory:[],rehabHistory:[],medications:[],vitalSigns:[]};
      else if (endpoint === '/api/rehabilitation/plans/'+id) json = plan;
      else if (endpoint.endsWith('/plans/'+id+'/draft')) json = {plan_id:id, publication_revision:1,
        has_publication_history:true, draft:null, published_version_id:version, published, completion_reassessment_id:null};
      else if (endpoint.endsWith('/publications/my-plans/'+id)) json = published;
      else if (endpoint.endsWith('/patient-feedback')) json = {items:[],total:0};
      else if (endpoint.endsWith('/training-cycles')) {
        const skip = Number(url.searchParams.get('skip') || 0);
        if (unavailable) return route.fulfill({status:503,json:{detail:'temporary failure'}});
        if (skip && changed) return route.fulfill({json:{items:[cycle],total:202,skip,limit:200}});
        json = {items:[...history,cycle].slice(skip,skip+200),total:201,skip,limit:200};
      } else if (endpoint.endsWith('/training-cycles/cycle-201/acceptance')) {
        assert.equal(route.request().postDataJSON().note, '周期核验完成');
        cycle.status = 'accepted';
        cycle.revision++;
        cycle.acceptance = {status:'accepted',note:'周期核验完成',accepted_at:date};
        json = {cycle,created:true};
      } else if (endpoint.startsWith('/assets/')) return route.fulfill({path:path.join(dist,endpoint)});
      else if (!endpoint.startsWith('/api/')) return route.fulfill({path:path.join(dist,'index.html')});
      return route.fulfill({json});
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const route = role === 'patient' ? '/medical/app/rehab-plans/'+id :
      '/medical/app/rehab-plans?patientId=patient-a&planId=plan-a&stage=progress';
    await page.goto(origin+route);
    await page.getByText(role === 'patient' ? '训练周期与验收' : '训练周期与统一验收', {exact:true}).waitFor();
    const retry = page.getByRole('button',{name:'重新读取训练周期'});
    const captureRetry = async name => {
      if (!process.env.REHAB_EPISODE_SHOTS) return;
      await retry.evaluate(el => el.scrollIntoView({block:'center'}));
      await page.screenshot({path:path.join(process.env.REHAB_EPISODE_SHOTS,name+'.png'),animations:'disabled'});
    };
    if (role === 'patient') {
      await page.getByRole('alert').filter({hasText:'暂时无法读取训练周期。'}).waitFor();
      await captureRetry('cycles-offline');
      unavailable = false;
      await retry.press('Enter');
    }
    const more = page.getByRole('button',{name:/加载更多周期/});
    assert.match(await more.textContent(), /200 \/ 201/);
    if (role !== 'patient') {
      const future = page.getByText('下阶段训练', {exact:true});
      await future.scrollIntoViewIfNeeded();
      if (process.env.REHAB_EPISODE_SHOTS) await page.screenshot({
        path:path.join(process.env.REHAB_EPISODE_SHOTS, 'cycle-future.png'),animations:'disabled',
      });
      assert.match(await future.locator('..').innerText(), /尚未开始/);
      assert.equal(await page.getByLabel('周期验收记录').isDisabled(), true);
    }
    if (role === 'patient') {
      await more.press('Enter');
      await retry.waitFor();
      await captureRetry('cycles-changed');
      assert.equal(await page.getByText(/^历史训练周期 200 ·/).count(),1);
      assert.equal(await page.getByText(/^后续训练周期 ·/).count(),0);
      changed = false;
      await retry.press('Enter');
    }
    if (role === 'patient') await more.press('Enter'); else await more.click();
    await page.getByText(role === 'patient' ? /^后续训练周期 ·/ : '后续训练周期', {exact:role !== 'patient'}).waitFor();
    assert.equal(await more.count(),0);
    if (role !== 'patient') {
      await page.getByRole('textbox',{name:'周期验收记录',disabled:false}).fill('周期核验完成');
      await Promise.all([
        page.waitForResponse(response => response.url().endsWith('/training-cycles/cycle-201/acceptance')),
        page.getByRole('button',{name:'完成本周期验收',disabled:false}).click(),
      ]);
      assert.equal(cycle.status,'accepted');
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
});
