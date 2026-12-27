const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, mkdirSync } = require('node:fs');
const path = require('node:path');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://continuity.example.test';
const base = origin + '/medical/app/';
const patient = 'a'.repeat(24);
const plan = 'b'.repeat(24);
const name = '陈女士（合成案例）';
const stamp = '2026-12-11T07:00:00Z';
const visits = ['canceled', ...Array(19).fill('scheduled'), ...Array(20).fill('completed'), 'done', 'pending']
  .map((status,i) => ({ id: (i+1).toString(16).padStart(24,'0'), patient_id:patient, status,
    scheduled_date:stamp, follow_up_type:'phone', description:'恢复训练随访 · '+(i+1) }));

test('role journeys preserve only the intended patient, plan and follow-up scope', {
  skip: !chromium || !existsSync(path.join(dist,'index.html')), timeout: 60000,
}, async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome',args:['--no-sandbox']});
  t.after(() => browser.close());
  for (const role of ['patient','doctor','health_manager','admin']) await t.test(role, async sub => {
    const page = await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
    await page.context().addCookies([{name:'__Host-rehab_csrf',value:'fixture',url:origin,secure:true}]);
    sub.after(() => page.close());
    page.setDefaultTimeout(5500);
    const errors = [];
    let wrongVisit = false, contactFailure = true;
    const conversationId = 'f'.repeat(24);
    page.on('pageerror', e => errors.push(e.message));
    const capture = async label => {
      const dir = process.env.REHAB_HOME_EVIDENCE;
      for (const width of [1280,320,390]) {
        await page.setViewportSize({width,height:844});
        await page.evaluate(() => document.fonts.ready);
        // Let the responsive drawer switch between permanent and temporary before measuring.
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        if (dir) {
          mkdirSync(dir,{recursive:true});
          await page.screenshot({path:path.join(dir,role+'-'+label+width+'.png'),animations:'disabled'});
        }
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth), label+' '+width);
      }
    };
    await page.route('**/*',async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const p = url.pathname.replace(/^\/medical/,'');
      if (p.startsWith('/assets/')) return route.fulfill({path:path.join(dist,p)});
      if (!p.startsWith('/api/')) return route.fulfill({path:path.join(dist,'index.html')});
      let json = [];
      if (p.endsWith('/auth/config')) json = {mode:'oidc',login_url:origin+'/medical/api/auth/oidc/start'};
      else if (p.endsWith('/auth/session')) json = {authenticated:true,identity_state:'bound',clinical_access:true,
        user:{id:'test-'+role,name:'演示账号',role,is_active:true}};
      else if (p.endsWith('/patient-context')) json = {patient_id:patient};
      else if (p.endsWith('/communications/contacts')) {
        if (contactFailure) return route.fulfill({status:503,json:{}});
        json = [{id:'doctor-account',name:'示例医生',role:'doctor'}];
      }
      else if (p.endsWith('/communications/authorized-conversations')) {
        assert.equal(route.request().headers()['x-csrf-token'], 'fixture');
        assert.equal(route.request().postDataJSON().participant_id, 'doctor-account');
        json = {id:conversationId};
      }
      else if (p.endsWith('/communications/conversations')) json = [{id:conversationId,other_user:{id:'doctor-account',name:'示例医生',role:'doctor'},can_send:true,unread_count:0}];
      else if (p.endsWith('/communications/conversations/'+conversationId)) json = {id:conversationId,other_user:{id:'doctor-account',name:'示例医生',role:'doctor'},can_send:true};
      else if (p.endsWith('/communications/unread-count')) json = {count:0};
      else if (p.endsWith('/health-records/followups')) {
        const statuses = url.searchParams.getAll('status');
        const offset = Number(url.searchParams.get('skip'));
        json = visits.filter(v => !statuses.length || statuses.includes(v.status)).slice(offset,offset+21);
      } else if (p.includes('/health-records/followups/')) json = wrongVisit ? visits[0] : visits.find(v => p.endsWith(v.id));
      else if (p.endsWith('/health-records/'+patient)) json = {id:patient,name,allergies:[],medicalHistory:[],rehabHistory:[],medications:[],vitalSigns:[]};
      else if (p.endsWith('/chart')) json = {patient_id:patient,revision:0,record:null,timeline:[]};
      else if (p.endsWith('/plans/'+plan)) json = {_id:plan,patient_id:patient,name:'日常活动能力训练'};
      else if (p.endsWith('/plans/'+plan+'/draft')) json = {plan_id:plan,publication_revision:0,has_publication_history:false,draft:null};
      else if (p.endsWith('/intake')) return route.fulfill({contentType:'application/json',body:'null'});
      else if (p.endsWith('/portrait')) json = {patient:{id:patient,name},recorded_at:stamp,followups:[],plans:[],timeline:[],missing_followup_time:0,overdue_followups:0};
      else if (p.endsWith('/service-packages/organizations')) json = {items:[]};
      return route.fulfill({json});
    });
    const button = name => page.getByRole('button',{name,exact:true});
    if (role === 'patient') {
      await page.goto(base+'patient/follow-ups');
      await page.getByText(/恢复训练随访 · 1$/).waitFor();
      await page.getByRole('tab',{name:'待随访'}).click();
      await page.getByText(/恢复训练随访 · 42$/).waitFor();
      await capture('pending');
      assert.equal(await page.getByText('已取消').count(),0);
      assert.equal(await page.getByText(/恢复训练随访 · 21$/).count(),0);
      await page.getByRole('tab',{name:'已完成'}).click();
      await page.getByText(/恢复训练随访 · 21$/).waitFor();
      await button('下一页').scrollIntoViewIfNeeded();
      const next = await button('下一页').boundingBox();
      const nav = await page.getByRole('navigation',{name:'角色导航'}).boundingBox();
      if (process.env.REHAB_HOME_EVIDENCE) await page.screenshot({
        path:path.join(process.env.REHAB_HOME_EVIDENCE,'bottom.png'), animations:'disabled',
      });
      assert.ok(next && nav && next.y + next.height <= nav.y);
      await button('下一页').click();
      await page.getByText(/恢复训练随访 · 41$/).waitFor();
      wrongVisit = true;
      await button('查看详情').first().click();
      await page.getByText('随访记录不匹配，请重新加载。').waitFor();
      assert.equal(await page.getByText(/恢复训练随访 · 1$/).count(),0);
      wrongVisit = false;
      await button('重新加载').click();
      await page.getByText(/随访说明：恢复训练随访 · 41$/).waitFor();
      await capture('detail');
      await button('联系医护').click();
      await page.getByRole('dialog').getByRole('button',{name:'重试'}).waitFor();
      contactFailure = false;
      await page.getByRole('dialog').getByRole('button',{name:'重试'}).click();
      await page.getByRole('dialog').getByText('示例医生').waitFor();
      await page.getByRole('dialog').getByRole('button',{name:'打开会话 · 示例医生',exact:true}).click();
      await page.waitForURL('**/patient/communications?conversation='+conversationId);
      await button('返回随访安排').click();
      await page.getByText(/随访说明：恢复训练随访 · 41$/).waitFor();
      await button('返回我的随访').press('Enter');
      await page.waitForURL('**/patient/follow-ups?status=completed&page=1');
      await page.getByText(/恢复训练随访 · 41$/).waitFor();
      assert.equal(await page.getByRole('tab',{name:'已完成'}).getAttribute('aria-selected'),'true');
      await page.waitForFunction(() => document.activeElement.textContent === '查看详情');
      await page.reload();
      await page.getByText(/恢复训练随访 · 41$/).waitFor();
      await page.getByRole('tab',{name:'全部'}).click();
      await page.getByText(/恢复训练随访 · 1$/).waitFor();
      assert.equal(new URL(page.url()).search,'');
    } else if (role === 'admin') {
      await page.goto(base+'admin/clinical?patientId='+patient);
      const packages = page.getByRole('link',{name:'管理此患者的机构服务包'});
      await packages.waitFor();
      assert.equal(await page.getByText('病历录入与查阅').count(),0);
      await capture('record');
      await packages.click();
      await page.getByText(/当前账号没有服务包管理机构/).waitFor();
      await capture('packages');
      await page.getByRole('link',{name:'返回患者记录'}).press('Enter');
      await page.waitForURL('**/admin/clinical?patientId='+patient);
      await packages.waitFor();
    } else {
      await page.goto(base+'rehab-plans?patientId='+patient+'&planId='+plan);
      await page.getByRole('link',{name:'核对患者病历'}).press('Enter');
      await page.getByText('首次录入').waitFor();
      await capture('chart');
      const field = page.getByRole('textbox',{name:/主诉/});
      await field.fill('合成病历修改');
      await button('返回康复方案').click();
      await page.getByRole('dialog').getByRole('button',{name:'返回', exact:true}).click();
      assert.equal(await field.inputValue(),'合成病历修改');
      await button('返回康复方案').click();
      await page.getByRole('dialog').getByRole('button',{name:'放弃修改', exact:true}).click();
      await page.waitForURL('**/rehab-plans?patientId='+patient+'&planId='+plan+'&stage=basis');
      await page.getByRole('link',{name:'核对患者病历'}).waitFor();
    }
    assert.deepEqual(errors,[]);
  });
});
