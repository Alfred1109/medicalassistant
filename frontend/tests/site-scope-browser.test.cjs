const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, mkdirSync, readFileSync } = require('node:fs');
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
const published = {id:plan,version_id:plan,publication_revision:1,published_at:stamp,
  content:{name:'步行耐力训练',goal:'逐步恢复日常活动'},items:[]};
const visits = ['canceled', ...Array(49).fill('scheduled'), ...Array(49).fill('completed'), 'done', 'pending']
  .map((status,i) => ({ id: (i+1).toString(16).padStart(24,'0'), patient_id:patient, status,
    scheduled_date:stamp, follow_up_type:'phone', description:'恢复训练随访 · '+(i+1) }));

test('statistics, monitoring and report scopes recover independently', {
  skip: !chromium || !existsSync(path.join(dist,'index.html')), timeout: 60000,
}, async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome',args:['--no-sandbox']});
  t.after(() => browser.close());
  for (const role of ['patient','doctor','health_manager','admin']) await t.test(role, async sub => {
    const page = await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
    sub.after(() => page.close());
    page.setDefaultTimeout(5500);
    const errors = [];
    let fail = true, failFeedback = false, invalidPlan = false, singleReport = false;
    let unavailable = false, failCharts = false;
    page.on('pageerror', e => errors.push(e.message));
    const capture = async label => {
      const dir = process.env.REHAB_SCOPE_SHOTS;
      for (const width of [1280,320,390]) {
        await page.setViewportSize({width,height:844});
        await page.mouse.move(1,1);
        await page.evaluate(() => document.fonts.ready);
        // ResizeObserver updates the chart after the layout breakpoint has changed.
        await page.waitForFunction(() => [...document.querySelectorAll('.recharts-responsive-container')].every(container => {
          const chart = container.querySelector('.recharts-wrapper');
          // Recharts lays out its legend one frame after the plot.
          const legend = container.querySelector('.recharts-legend-wrapper');
          return (!chart || Math.abs(chart.clientWidth - container.clientWidth) <= 1) &&
            (!legend || legend.clientWidth <= container.clientWidth);
        }));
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
      else if (p.endsWith('/health-records/followups')) {
        if (url.searchParams.get('patient_id') !== patient) return route.fulfill({status:403,json:{detail:'档案不匹配'}});
        if (fail) return route.fulfill({status:503,json:{detail:'暂不可用'}});
        json = visits.slice(Number(url.searchParams.get('skip')),Number(url.searchParams.get('skip')) + 100);
      } else if (p.endsWith('/publications/my-plans')) {
        json = {items:[published],total:1,skip:0,limit:20,status_counts:{active:1,completed:0}};
      } else if (p.endsWith('/my-plans/'+plan)) json = published;
      else if (p.endsWith('/patient-feedback')) {
        if (url.searchParams.has('review_status')) return route.fulfill({json:{items:[],total:0}});
        const skip = Number(url.searchParams.get('skip'));
        const limit = Number(url.searchParams.get('limit'));
        const total = singleReport ? 1 : 101;
        json = {items:Array.from({length:total},(_,i)=>({
          id:i.toString(16).padStart(24,'0'), version_id:plan, prescription_item_id:patient, plan_id:plan,
          recorded_by: failFeedback && i === 100 ? 'another-user' : 'test-patient', performed_at:stamp,
          intervention_type:i === 0 ? 'diet' : 'exercise', feelings:'', execution_status:i === 100 ? 'partial' : 'completed',
        })).slice(skip,skip+limit),total};
      } else if (p.endsWith('/health-records/'+patient)) json = {id:patient,name,medications:[]};
      else if (p.endsWith('/rehabilitation/plans')) json = [
        {_id:plan,patient_id:invalidPlan ? 'other' : patient,name:'步行耐力训练',status:'active',start_date:'2026-11-01'},
        {_id:'d'.repeat(24),patient_id:patient,name:'已结束的训练',status:'completed',start_date:'2026-11-02'},
      ];
      else if (p.endsWith('/visualization/overview')) {
        if (fail) return route.fulfill({status:503,json:{}});
        json = {data:{patientCount:unavailable ? null : 5,weekPatientChange:null,weekPatientDelta:unavailable ? null : 5,doctorCount:2,totalDevices:0,activeDeviceRate:null,
          dataAvailable:{patientCount:!unavailable,weekPatientChange:!unavailable}}};
      } else if (p.endsWith('/analytics/clinical-operations')) {
        if (fail) return route.fulfill({status:503,json:{}});
        json = {data:{followUps:[{key:'completed',count:2},{key:'awaiting',count:1}],selfReportsByWeek:[],plans:[],deviceUploadsByWeek:[],notes:{},
          followUpCompletion:{completed:2,total:3,excluded:1}}};
      } else if (p.includes('/analytics/')) {
        if (failCharts) return route.fulfill({status:503,json:{}});
        json = {data:p.endsWith('/trend') ? [{timestamp:stamp,value:3}] : p.endsWith('/comparison') ? [{
          category:'新增患者',currentValue:5,compareValue:0,currentStart:'2026-12-01T00:00:00+08:00',
          currentEnd:'2026-12-26T12:00:00+08:00',compareStart:'2026-11-01T00:00:00+08:00',
          compareEnd:'2026-11-26T12:00:00+08:00',timeZone:'Asia/Shanghai',
        }] : []};
      }
      else if (p.endsWith('/report-schedules/catalog')) json = {items:[]};
      else if (p.endsWith('/report-schedules/runs')) json = {items:[],total:0};
      else if (p.endsWith('/report-schedules') && fail) return route.fulfill({status:503,json:{detail:'报表暂不可用'}});
      return route.fulfill({json});
    });
    if (role === 'patient') {
      await page.goto(base+'patient/statistics');
      await page.getByText('重试随访').waitFor();
      await page.getByText(/已完成 100 \/ 共 101/).waitFor();
      await capture('stats');
      fail = false;
      await page.getByText('重试随访').press('Enter');
      await page.getByText(/50 \/ 100，作废 1/).waitFor();
      failFeedback = true;
      await page.reload();
      await page.getByText('重试反馈').waitFor();
      await page.getByText(/50 \/ 100，作废 1/).waitFor();
      assert.equal(await page.getByText(/已完成 0 \/ 共 0/).count(),0);
      failFeedback = false;
      await page.getByText('重试反馈').click();
      await page.getByText(/已完成 100 \/ 共 101/).waitFor();
      await page.getByText('饮食 1 次 · 运动 100 次', {exact:true}).waitFor();
      await capture('recovered');
      singleReport = true;
      await page.reload();
      await page.getByText('执行自报', {exact:true}).waitFor();
      await page.getByText('饮食 · 已完成', {exact:true}).waitFor();
      assert.equal(await page.getByText('训练自报', {exact:true}).count(), 0);
      await capture('diet');
      await page.getByRole('link',{name:'查看方案与我的执行反馈'}).click();
      await page.getByText('问问助手').waitFor();
      await page.getByText('返回我的康复数据').click();
      await page.locator('#plan-'+plan+':focus').waitFor();
    } else if (role === 'admin') {
      await page.goto(base+'report-schedules');
      await page.getByText('重试',{exact:true}).waitFor();
      await capture('reports');
      fail = false;
      await page.getByText('重试',{exact:true}).click();
      await page.getByText('暂无报表计划。').waitFor();
      fail = true;
      await page.goto(base+'admin/visualization');
      await page.getByText('重试概览').waitFor();
      const download = page.getByRole('button',{name:'导出当前图表'});
      assert.ok(await download.isDisabled());
      assert.equal(await page.getByText('总患者数').count(),0);
      await capture('analytics');
      fail = false;
      await page.getByText('重试概览').press('Enter');
      await page.getByText('近 7 天新增 5 人，较早档案为 0，比例不可计算',{exact:true}).waitFor();
      await page.getByText('活跃率 —',{exact:true}).waitFor();
      await page.getByText(/趋势与对比使用北京时间的自然周期/).waitFor();
      await page.getByText(/本期 2026-12-01 00:00:00\+08:00/).waitFor();
      await page.getByText('重试',{exact:true}).click();
      await page.getByText(/完成 2 \/ 3，作废 1/).waitFor();
      await page.locator('button:enabled').filter({hasText:'导出当前图表'}).waitFor();
      const [report] = await Promise.all([page.waitForEvent('download'), download.click()]);
      const csv = readFileSync(await report.path(), 'utf8');
      assert.match(csv, /本期开始/);
      assert.match(csv, /2026-12-01T00:00:00\+08:00/);
      assert.match(csv, /本期与上期相同已过时长/);
      failCharts = true;
      await page.getByRole('combobox',{name:'时间范围'}).click();
      await page.getByRole('option',{name:'本周'}).click();
      await page.getByText('重试图表').waitFor();
      assert.ok(await download.isDisabled());
      failCharts = false;
      await page.getByText('重试图表').click();
      await page.locator('button:enabled').filter({hasText:'导出当前图表'}).waitFor();
      unavailable = true;
      await page.reload();
      await page.getByText('暂不可用',{exact:true}).waitFor();
      assert.equal(await page.getByText('0% 较上周').count(),0);
      assert.ok(await download.isDisabled());
      await capture('unavailable');
      // A sparse distribution needs no large chart. The exact zeros remain inspectable.
      await page.route('**/analytics/clinical-operations*', route => route.fulfill({json:{data:{
        followUps:[{key:'awaiting',count:1},{key:'completed',count:0}],
        followUpCompletion:{completed:0,total:1,excluded:0},
        plans:[{key:'in_progress',count:5},{key:'draft',count:2}],
        selfReportsByWeek:[2,4,1,3,5,0,4,6].map((completed,i)=>({
          weekStart:new Date(Date.UTC(2026,10,2+7*i)).toISOString().slice(0,10),
          completed, partial:i%3, not_done:1, medicationTaken:0, medicationSkipped:0,
        })),
        deviceUploadsByWeek:[{weekStart:'2026-12-07',count:0},{weekStart:'2026-12-14',count:0}],
        notes:{},
      }}}));
      await page.reload();
      await page.getByText('各项计数均为 0').waitFor();
      const values = page.locator('summary').filter({hasText:'查看数据'}).first();
      await values.press('Enter');
      const table = values.locator('..').getByRole('table');
      await table.getByRole('row',{name:/待填写.*1/}).waitFor();
      await table.getByRole('row',{name:/已完成.*0/}).waitFor();
      await values.press('Space');
      assert.equal(await table.isVisible(), false);
      await page.locator('.recharts-pie-sector').first().waitFor();
      await page.locator('.recharts-bar-rectangle').first().waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
      await capture('breakdown');
    } else {
      const url = base+role.replace('_','-')+'/monitoring/'+patient;
      await page.goto(url);
      const tab = page.getByRole('tab',{name:'康复进度'});
      await tab.waitFor();
      assert.ok(await tab.evaluate(el=>el.getBoundingClientRect().right <= innerWidth));
      await tab.click();
      await page.getByText(/有多份方案/).waitFor();
      const action = page.getByRole('link',{name:'查看训练反馈与周期'});
      assert.equal(await action.count(),0);
      await page.getByRole('combobox',{name:'选择康复方案'}).press('ArrowDown');
      await page.getByRole('option',{name:/步行耐力训练/}).press('Enter');
      await action.waitFor();
      await page.reload();
      await action.waitFor();
      assert.equal(await action.getAttribute('href'),'/medical/app/rehab-progress?patientId='+patient+'&planId='+plan);
      await capture('monitor');
      await page.setViewportSize({width:320,height:844});
      await action.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
      await action.click({trial:true});
      assert.ok(await action.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return [rect.top+2,rect.bottom-2].every(y => el.contains(document.elementFromPoint(rect.x+rect.width/2,y)));
      }), 'the entire feedback action must be reachable above the bottom navigation');
      if (process.env.REHAB_SCOPE_SHOTS) await page.screenshot({
        path:path.join(process.env.REHAB_SCOPE_SHOTS,role+'-action320.png'),animations:'disabled',
      });
      await page.goto(url+'?view=rehab&planId=missing');
      await page.getByText(/原方案不在当前列表/).waitFor();
      assert.equal(await action.count(),0);
      invalidPlan = true;
      await page.reload();
      await page.getByText('无法确认患者方案').waitFor();
      invalidPlan = false;
      await page.getByText('重试',{exact:true}).click();
      await page.getByText(/原方案不在当前列表/).waitFor();
    }
    assert.deepEqual(errors,[]);
  });
});
