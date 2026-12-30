const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
let chromium;
try {
  ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright'));
} catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://panorama.example.test';
const patient = 'a'.repeat(24),
  first = '1'.repeat(24),
  second = '2'.repeat(24);
const other = 'b'.repeat(24);
const name = '林女士（合成病例）';
const stamp = '2026-12-08T07:30:00Z';
const appointmentDay = (new Date().getUTCFullYear()+1) + '-06-18';

test(
  'patient panorama keeps clinical evidence and decisions in the selected plan',
  {
    skip: !chromium || !existsSync(path.join(dist, 'index.html')),
    timeout: 60000,
  },
  async (t) => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome' });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors = [],
      requests = [];
    let therapist = false;
    let singlePlan = false;
    let showProgress = false;
    let aiFailed = true;
    let readinessFailed = true;
    let outcomeDraft;
    let invalidPlan = false;
    let invalidEpisode = false;
    let generatedDraft;
    let ended = false;
    let reviewed = false;
    let wrongVisit = false;
    let failScope = false;
    let assessmentWrite;
    const planTitle = '日常生活活动与上肢功能训练';
    const planRecord = { _id: second, patient_id: patient, name: planTitle, status: 'draft' };
    let failChart = false;
    page.on('pageerror', (e) => errors.push(e.message));
    await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'proof', url: origin, secure: true }]);
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const p = url.pathname.replace(/^\/medical/, '');
      if (p.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, p) });
      if (!p.startsWith('/api/')) return route.fulfill({ path: path.join(dist, 'index.html') });
      requests.push(p);
      let json = [];
      if (singlePlan && p.endsWith('/settings/me')) json = {
        ui:{theme:'dark',reading:'large'},ui_revision:1,
        platform:{revision:1,role_palette:'professional',ui:{palette:'role',theme:'light',language:'zh-CN',compactMode:false,enableAnimations:false}},
      };
      if (p.endsWith('/auth/config')) json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
      if (p.endsWith('/auth/session'))
        json = {
          authenticated: true,
          identity_state: 'bound',
          clinical_access: true,
          user: therapist ? {id:'therapist-a',role:'health_manager',name:'示例康复治疗师',is_active:true} : { id: 'doctor-a', role: 'doctor', name: '示例医生', is_active: true },
        };
      if (p.endsWith('/doctors/patients') || p.endsWith('/health-managers/patients'))
        json = [
          { id: patient, name },
          { id: other, name: '王先生（合成病例）' },
        ];
      if (p.endsWith('/fill-tasks') && url.searchParams.get('assessment_history') === 'true') {
        json = { patientId:url.searchParams.get('patient_id'), items:[{id:'a1', purpose:'initial_assessment', title:'步态量表',
          projectId:1, formId:4, confirmedAt:stamp, needsReview:true}], total:1 };
      }
      if (p.endsWith('/health-records/' + other)) json = { id: other, name: '王先生（合成病例）', vitalSigns: [] };
      if (p.endsWith('/icf/categories')) json = { categories: [{id:'walk',code:'d450',name:'步行',domain:'activity',enabled:true}] };
      if (p.endsWith('/assessments')) {
        if (route.request().method() === 'POST') {
          assessmentWrite = route.request().postDataJSON();
          json = {id: 'mismatch', patient_id: other};
        } else json = { assessments: [] };
      }
      if (p.endsWith('/rehabilitation/plans/' + second))
        json = invalidPlan ? {...planRecord,patient_id:other,name:'不属于本人的方案'} : planRecord;
      if (p.endsWith('/plans/' + second + '/draft'))
        json = {plan_id:second, publication_revision:0, draft:null, published:null, published_version_id:null};
    if (p.endsWith('/draft/generate')) {
      generatedDraft = route.request().postDataJSON();
      return route.fulfill({status:503,json:{detail:'候选暂不可用'}});
    }
      if (p.endsWith('/draft/generation-basis')) json={visit_name:'合成随访',basis:{followup_id:'f'.repeat(24),version:1,review_id:'r',source:'manual_entry'}};
      if (p.endsWith('/generation-rules')) json={items:[],total:0};
      if (p.endsWith('/patient-feedback') || p.endsWith('/training-cycles')) json = {items:[],total:0};
      if (p.endsWith('/rehabilitation/reports')) json = {items:[],has_more:false};
      if (p.endsWith('/rehabilitation/reports/patients/'+patient+'/readiness')) {
        if (readinessFailed) return route.fulfill({status:503,json:{message:'取数暂不可用'}});
        json={comparison_count:1,training_count:2,verified_training_count:2,diet_count:1,diary_days:1,
          followup_count:1,questionnaire_count:2,accepted_cycle_count:1};
      }
      if (p.endsWith('/rehabilitation/reports/patients/'+patient)) {
        const period = route.request().postDataJSON();
        assert.equal(period.kind,'outcome');
        outcomeDraft = { ...period,id:'synthetic',plan_name:planTitle,status:'draft',revision:1,
          conclusion:'',next_steps:'',snapshot:{patient_name:name,plan_name:planTitle,goal:'独立完成穿衣',
            measurements:[],followup_count:1,questionnaire_count:2,feedback_count:5,verified_feedback_count:2,
            accepted_cycle_count:1,comparisons:[{source:'plan',title:'疼痛指数',label:'左肩',
              prior:7,value:3,change:'-4',from:period.start_date,to:period.end_date}] }};
        json = outcomeDraft;
      }
      if (p.endsWith('/synthetic/compose')) {
        assert.equal(url.searchParams.get('revision'),'1');
        if (aiFailed) return route.fulfill({status:503,json:{message:'AI 暂不可用，请重试。'}});
        json = {conclusion:'疼痛记录值较前降低。',next_steps:'复核测量条件。'};
      }
      if (p.endsWith('/synthetic/publish')) {
        const review = route.request().postDataJSON();
        assert.equal(review.conclusion,'两次记录采用相同量表，疼痛评分下降。');
        json = {...outcomeDraft,...review,status:'published',revision:2};
      }
      if (showProgress && p.endsWith('/patient-feedback')) {
        const items = ['pending','verified','return_for_supplement','verified'].map((status,i) => ({
          id:'feedback-'+i,plan_id:second,version_id:'published',intervention_type:'exercise',
          execution_status:'completed',performed_at:new Date(Date.parse(stamp)-[0,1,1,4][i]*86400000).toISOString(),
          clinical_review:{status,revision:0},attachments:[],
        }));
        items.push({...items[0],id:'skipped',execution_status:'not_done'});
        json = {items,total:items.length, overview:{
          days: [0,0,1,0,0,2,2].map((count,i) => ({date:`2026-12-${String(i+2).padStart(2,'0')}`,count})),
          review_counts:{pending:1,return_for_supplement:1,verified:2},
        }};
      }
      if (p.endsWith('/followup-workbench')) {
        const items = wrongVisit ? [{id:'f'.repeat(24),patient_id:other,patient_name:'其他患者的随访'}] : [];
        json = {items,total:items.length,skip:0,limit:10};
      }
      if (p.endsWith('/followups/' + 'f'.repeat(24)))
        json = {id:'f'.repeat(24),patient_id:other,patient_name:'不匹配的随访',status:'in_review'};
      if (p.includes('/' + other + '/')) {
        if (p.endsWith('/portrait'))
          return route.fulfill({
            json: {
              patient: { id: other, name: '王先生（合成病例）' },
              recorded_at: stamp,
              plans: [],
              followups: [],
              timeline: [],
              missing_followup_time: 0,
              overdue_followups: 0,
            },
          });
        if (p.endsWith('/chart'))
          return route.fulfill({ json: { patient_id: other, revision: 0, timeline: [], confirmed_facts: null } });
        if (p.endsWith('/qualifier-history')) return route.fulfill({ json: { patient_id: other, series: [] } });
      }
      if (p.endsWith('/journey')) json = {
        linked:true, chart:p.includes(patient), icf:p.includes(patient), intake:null,
        published:url.searchParams.get('plan_id')===first, pending_review:url.searchParams.get('plan_id')===first,
      };
      if (p.endsWith('/clinical/patients/'+patient+'/reports')) json={reports:[]};
      if (p.endsWith('/intake')) return route.fulfill({ contentType: 'application/json', body: 'null' });
      if (p.endsWith('/portrait'))
        json = {
          patient: { id: patient, name, age: 58, gender: 'female', source_project_id: 8 },
          recorded_at: stamp,
          patient_tasks: { review_count: 1, next: { kind: 'review', id: 'f'.repeat(24) } },
          followups: [
            {
              id: 'f'.repeat(24),
              status: 'in_review', responsible: true,
              scheduled_time: 'present',
              actual_time: 'present',
              display_state: 'recorded',
            },
          ],
          plans: [
            { id: first, care_stage: 'active', name: '步行耐力训练', published: true, status: 'active' },
            { id: second, care_stage: 'draft', name: '日常生活活动与上肢功能训练', status: 'draft', published: false },
          ],
          timeline: [
            {kind:'voice', id:'v', state:'manual', created_at:'2026-12-06T09:00:00Z'},
            {kind:'report', id:'r', state:'needs_review', created_at:'2026-12-07T09:00:00Z'},
            {kind:'education', id:'e', state:'assigned'},
          ],
          missing_followup_time: 0,
          overdue_followups: 0,
        };
      if (singlePlan && p.endsWith('/portrait')) {
        json.plans=json.plans.slice(0,1);
        json.followups[0].responsible=false;
        json.patient_tasks.next.kind='review_details';

      }
      if (failScope && p.endsWith('/health-records/' + patient))
        return route.fulfill({ status: 503, json: { detail: 'unavailable' } });
      if (p.endsWith('/health-records/' + patient))
        json = {
          id: patient,
          name,
          allergies: [],
          medicalHistory: [],
          rehabHistory: [],
          medications: [],
          vitalSigns: [
            { patient_id: patient, data_type: 'vital_sign', data_content: { type: 'heart_rate', value: 76, unit: 'bpm' }, recorded_at: stamp },
            { patient_id: patient, data_type: 'vital_sign', data_content: { type: 'heart_rate', value: 80, unit: 'bpm' }, recorded_at: '2025-11-01' },
          ],
        };
      if (p.endsWith('/chart')) {
        if (failChart) return route.fulfill({ status: 503, json: { detail: 'unavailable' } });
        json = {
          patient_id: patient,
          revision: 3,
          timeline: [
            {
              date: '2026-12-08',
              encounter: 3,
              author: '示例医生',
              complaint: '复诊，核对近期活动记录和训练执行情况',
              revisions: [3],
            },
            {
              date: '2026-11-05',
              encounter: 1,
              author: '示例医生',
              complaint: '日常活动受限，初次评估',
              revisions: [2, 1],
            },
          ],
        };
        if (url.searchParams.get('summary') === 'true')
          json.confirmed_facts = {
            revision: 2,
            version: 1,
            author_name: '示例医生',
            diagnoses: ['示例诊断（合成）'],
            allergens: ['示例过敏原'],
            prohibited: ['需复核的训练项目（示例）'],
          };
        else
          json.record = {
            revision: Number(url.searchParams.get('revision')) || 3,
            author_name: '示例医生',
            role: 'doctor',
            at: stamp,
            content: { complaint: '初次就诊记录', visit_date: '2026-11-05', source: 'document', allergies: 'unknown' },
          };
      }
      if (p.endsWith('/qualifier-history'))
        json = {
          patient_id: patient,
          series: [
            {
              code: 'd450',
              name: '步行',
              source: 'manual',
              points: [
                { at: stamp, value: 0 },
                { at: '2026-11-05T07:30:00Z', value: 2 },
              ],
            },
            { code: 'd540', name: '穿衣', source: 'followup', points: [{ at: stamp, value: 1 }] },
            { code: 'd550', name: '进食', source: 'manual', points: [{ at: stamp, value: null }] },
          ],
        };
      if (p.endsWith('/episode')) {
        const plan = p.split('/').at(-2);
        json = {
          plan_id: plan,
          context: { patient_id: invalidPlan || invalidEpisode ? 'another' : patient },
          visits: [],
          courses: [],
          closed: ended,
          course: ended ? {ready:true, members:[]} : undefined,
          assignment: {
            episode_id: 'e'.repeat(24),
            revision: 1,
            evidence: [],
            monitoring: 'active',
            outcome: 'tracking',
            goal: {
              target: plan === first ? '完成步行耐力复评' : '独立完成日常穿衣动作',
              measure: '依据本次随访记录逐项复核',
              due: '2026-12-20',
            },
          },
          facts: { report_windows: [1, 3], verified: 2, reports: 4, expired_cycles: 1, assessments: 2, pending_review: plan === second, stale:ended },
          overview: plan === second ? {
            periods: [{start:'2026-11-10',through:'2026-11-23',count:1},{start:'2026-11-24',through:'2026-12-07',count:3}],
            steps: [{stage:'progress',reasons:[{code:'review',text:'有训练反馈待核验'},{code:'cycle',text:'有已到期的训练周期待验收'}]},
              {stage:'publish',reasons:[{code:'publication',text:'尚无生效的发布版本'}]}],
          } : undefined,
        };
      }
      if (p.endsWith('/episode/agent/followup')) {
        assert.ok(p.includes('/'+second+'/'));
        assert.deepEqual(route.request().postDataJSON(),{run:'f'.repeat(24),scheduled_date:appointmentDay+'T06:30:00.000Z',description:'核对训练安排',...(reviewed ? {reassess_from:'e'.repeat(24)} : {})});
        if(requests.filter(q=>q===p).length===1) return route.fulfill({status:503,json:{}});
        json={patient_id:patient,run:'f'.repeat(24),id:(reviewed ? 'd' : 'e').repeat(24)};
      }
      if (p.endsWith('/episode/agent/decision')) {
        assert.deepEqual(route.request().postDataJSON(),{run:'f'.repeat(24),decision:'use',note:'核对调整依据'});
        json={recorded:true,at:stamp};
      }
      if (p.endsWith('/episode/agent')) {
        assert.ok(p.includes('/' + second + '/'));
        json = {
          source: 'rules',
          run: 'f'.repeat(24),
          periods: [{start:'2026-11-10',through:'2026-11-23',count:1},{start:'2026-11-24',through:'2026-12-07',count:3}],
          ...(reviewed ? {reassessment:true,linked_visit:{id:'e'.repeat(24),status:'completed',date:stamp},visit_draft:'电话核对近期训练情况'} : requests.some(p=>p.endsWith('/agent/followup')) ? {linked_visit:{id:'e'.repeat(24),status:'in_review'}} : {visit_draft:'电话核对训练情况'}),
          references: [],
          items: ['病历', '评估', '方案', '执行', '随访', '质控'].map((title, i) => ({
            title,
            code: ['chart', 'assessment', 'plan', 'execution', 'followup', 'quality'][i],
            attention: i === 0,
            evidence: i === 3 ? '自报 4 条 · 已核验 2 条 · 到期未验收 1 个' : i === 4 ? '未查到患者后续预约' : '示例核对记录',
            action: '核对资料来源',
          })),
        };
      }
      return route.fulfill({ json });
    });
    const open = () => page.goto(origin + '/medical/app/doctor/clinical?patientId=' + patient);
    const capture = async (label, width) => {
      await page.setViewportSize({ width, height: width > 1000 ? 960 : 844 });
      await page.waitForLoadState('networkidle');
      // A viewport change can leave the old navigation and autocomplete widths until ResizeObserver runs.
      await page.evaluate(async () => {
        await document.fonts.ready;
        for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
      });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label);
      if (process.env.REHAB_HOME_EVIDENCE) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({
          path: path.join(process.env.REHAB_HOME_EVIDENCE, label + width + '.png'),
          animations: 'disabled',
        });
        if (label === 'selected') {
          await page
            .getByRole('complementary', { name: '当前疗程' })
            .evaluate((el) => el.scrollIntoView({ block: 'center' }));
          await page.screenshot({
            path: path.join(process.env.REHAB_HOME_EVIDENCE, 'episode' + width + '.png'),
            animations: 'disabled',
          });
        }
      }
    };
    await open();
    await page.getByText('打开随访审阅').waitFor();
    const health = page.getByRole('region',{name:'健康状况'});
    await health.getByText('76 bpm').waitFor();
    assert.equal(await health.getByText('80 bpm').count(), 0);
    await health.getByText('心率', {exact:true}).waitFor();
    assert.ok((await health.getByRole('link',{name:'更多生命体征'}).getAttribute('href')).endsWith(patient + '?entry=vitals'));
    for (const w of [1440, 390, 320]) await capture('overview', w);
    assert.equal(requests.filter(p => p.endsWith('/fill-tasks')).length,0);
    await health.getByRole('button',{name:'评估记录',exact:true}).click();
    await health.getByText('步态量表 · 初评').waitFor();
    await health.getByText('源端记录有变化，需复核').waitFor();
    if (process.env.REHAB_HOME_EVIDENCE) await page.screenshot({path:path.join(process.env.REHAB_HOME_EVIDENCE,'assessment-history.png')});
    await health.getByRole('button',{name:'收起评估记录'}).click();
    assert.equal(requests.filter((p) => p.endsWith('/episode')).length, 0);
    const choose = async (title) => {
      await page.getByRole('combobox', { name: '选择康复方案' }).click();
      await page.getByRole('option', { name: title }).click();
    };
    await page.getByText('步行 d450 · 手工').waitFor();
    await page.getByText('限定值变化',{exact:true}).waitFor();
    await page.getByText('暂无可比记录',{exact:true}).waitFor();
    await page.getByText('同一时间记录不一致',{exact:true}).waitFor();
    await page.getByText('示例过敏原').waitFor();
    await page.getByText('病历已更新，原确认仍有效，请医生复核。').waitFor();
    const patientTask = page.getByRole('region', { name: '患者康复进度' });
    const stage = page.getByRole('complementary', { name: '当前疗程' });
    assert.match(await patientTask.innerText(), /我负责 1/);
    assert.equal(await stage.getByRole('combobox').count(), 1);
    assert.equal(await page.getByRole('button',{name:'选择方案',exact:true}).count(),0);
    assert.match(await page.getByRole('main').textContent(), /女 · 58 岁/);
    const careNav = page.getByRole('navigation',{name:'患者康复流程'});
    const taskHref = await patientTask.getByRole('link').getAttribute('href');
    await choose(/步行耐力/);
    assert.match(await stage.innerText(), /执行中/);
    assert.ok((await careNav.getByRole('link',{name:'方案与执行'}).getAttribute('href')).includes('planId=' + first));
    await page.getByText('完成步行耐力复评').waitFor();
    invalidPlan = true;
    await choose(/日常生活活动/);
    assert.match(await stage.innerText(), /未发布/);
    assert.ok((await careNav.getByRole('link',{name:'方案与执行'}).getAttribute('href')).includes('planId=' + second));
    assert.equal(await patientTask.getByRole('link').getAttribute('href'), taskHref);
    assert.doesNotMatch(await patientTask.innerText(), /当前方案|上肢功能/);
    assert.match(await patientTask.innerText(), /患者随访/);
    await page.getByText('疗程未加载，请核对访问权限或重试。').waitFor();
    assert.equal(await page.getByText(/增加 2 条/).count(), 0);
    assert.equal(await page.getByText('完成步行耐力复评').count(), 0);
    assert.ok(await page.getByText('打开协作助手与疗程').isDisabled());
    invalidPlan = false;
    await page.getByRole('complementary', { name: '当前疗程' }).getByText('重试', { exact: true }).press('Enter');
    await page.getByText('独立完成日常穿衣动作').waitFor();
    await page.getByText(/增加 2 条/).waitFor();
    const checks = page.getByRole('region', { name: '本方案核对提示' });
    assert.equal(await checks.getByRole('link').count(), 2);
    assert.equal(await checks.getByRole('link', {name:'训练执行'}).getAttribute('href'),
      '/medical/app/rehab-plans?patientId=' + patient + '&planId=' + second + '&stage=progress');
    assert.ok(
      (await careNav.getByRole('link',{name:'方案与执行',exact:true}).getAttribute('href')).endsWith(
        'patientId=' + patient + '&planId=' + second,
      ),
    );
    for (const w of [1440, 390, 320]) await capture('selected', w);
    const switchPatient = page.getByRole('button',{name:'切换患者'});
    const title = page.getByRole('main').getByRole('heading',{level:1,name});
    assert.ok(await title.evaluate(el => el.scrollWidth <= el.clientWidth));
    await switchPatient.press('Enter');
    const selectedName = page.getByRole('combobox',{name:'选择患者'});
    await page.waitForFunction(n => document.querySelector('[role=dialog] input[role=combobox]')?.value === n, name);
    assert.equal(await selectedName.inputValue(),name);
    assert.ok(await selectedName.evaluate(el => el.scrollWidth <= el.clientWidth), 'patient name fits at 320px');
    await selectedName.fill('');
    assert.ok(await selectedName.isVisible());
    assert.equal(new URL(page.url()).searchParams.get('planId'),second);
    await page.getByRole('dialog').getByRole('button',{name:'取消'}).click();
    await page.getByRole('dialog').waitFor({state:'hidden'});
    assert.ok(await switchPatient.evaluate(el=>el===document.activeElement));
    await page.setViewportSize({width:375,height:667});
    await page.evaluate(()=>window.scrollTo(0,0));
    const task = await page.getByText('打开随访审阅',{exact:true}).boundingBox();
    const dock = await page.locator('[data-role-dock]').boundingBox();
    assert.ok(task.y >= 0 && task.y + task.height < dock.y);
    await page.setViewportSize({width:320,height:844});
    const assistant = stage.getByRole('button',{name:'打开协作助手与疗程'});
    await assistant.focus();
    assert.ok(await assistant.evaluate(el=>el===document.activeElement));
    await checks.getByText('有训练反馈待核验').waitFor();
    await page.getByText('打开协作助手与疗程').press('Enter');
    assert.equal(requests.filter((p) => p.endsWith('/agent')).length, 0);
    await page.getByText('分析全程依据').click();
    await page.getByText('病历 · 需关注').waitFor();
    await page.getByRole('dialog').getByText(/增加 2 条/).waitFor();
    if (process.env.REHAB_HOME_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.REHAB_HOME_EVIDENCE, 'assistant320.png'),
        animations: 'disabled',
      });
    assert.match(await page.evaluate(() => document.activeElement.textContent), /规则核对/);
    await page.getByText('起草电话随访').press('Enter');
    const draft = page.getByRole('dialog', {name:'电话随访草稿'});
    await draft.getByLabel('计划时间（北京时间）').fill(appointmentDay+'T14:30');
    await draft.getByLabel('随访说明').fill('核对训练安排');
    for (const w of [1440,390,320]) await capture('draft',w);
    const confirm = draft.getByRole('button',{name:'确认创建电话随访'});
    assert.equal(requests.filter(p=>p.endsWith('/agent/followup')).length,0);
    await confirm.press('Enter');
    await draft.getByText(/未确认创建结果/).waitFor();
    assert.equal(await draft.getByLabel('随访说明').inputValue(),'核对训练安排');
    await confirm.press('Enter');
    const receipt = page.getByRole('link',{name:'查看随访记录'});
    await receipt.waitFor();
    assert.ok((await receipt.getAttribute('href')).includes('patientId='+patient+'&followUp='+'e'.repeat(24)+'&action=details'));
    await page.getByText('分析全程依据').click();
    await page.getByText(/最近关联随访 · 待医护审阅/).waitFor();
    assert.equal(await page.getByText('起草电话随访').count(),0);
    assert.equal(await page.getByText('基于上次随访起草复评').count(),0);
    reviewed = true;
    await page.getByText('分析全程依据').click();
    await page.getByText('基于上次随访起草复评').press('Enter');
    const next = page.getByRole('dialog',{name:'电话复评草稿'});
    await next.getByLabel('计划时间（北京时间）').fill(appointmentDay+'T14:30');
    await next.getByLabel('随访说明').fill('核对训练安排');
    for (const w of [1440,390,320]) await capture('reassess',w);
    await next.getByRole('button',{name:'确认创建电话复评'}).press('Enter');
    await page.getByText(/电话复评已创建/).waitFor();
    await page.waitForFunction(() => document.activeElement.textContent.includes("电话复评已创建") && document.activeElement.getAttribute("role")==="alert");
    assert.ok((await receipt.getAttribute('href')).includes('followUp='+'d'.repeat(24)));
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    const history = page.getByRole('heading',{name:'诊疗记录'}).locator('..');
    assert.match(await history.innerText(), /2026-12-08[\s\S]*2026-12-07[\s\S]*2026-12-06/);
    assert.match(await history.innerText(), /报告录入 · 需重新审核/);
    await page.getByText('全部记录 · 5').press('Enter');
    await page.getByText('时间未记录').waitFor();
    await page.getByText('病历 v1', { exact: true }).click();
    await page.getByText('历史病历 · 只读').waitFor();
    await page.getByText('下一版').click();
    await page.waitForURL('**&revision=2');
    await page.getByText('返回患者工作区').click();
    await page.getByText('独立完成日常穿衣动作').waitFor();
    failChart = true;
    await page.reload();
    await page.getByText('病历未加载，请核对访问权限或重试。').waitFor();
    await page.getByText('独立完成日常穿衣动作').waitFor();
    assert.equal(await page.getByText('示例过敏原').count(), 0);
    failChart = false;
    await page.getByRole('button', { name: '重试', exact: true }).click();
    await page.getByText('示例过敏原').waitFor();
    await switchPatient.click();
    const picker = page.getByRole('combobox', { name: '选择患者' });
    await picker.click();
    await page.getByRole('option', { name: /王先生/ }).click();
    await page.getByText('暂无已审核的数值记录。').waitFor();
    assert.equal(await page.getByText(/增加 2 条/).count(), 0);
    await page.getByText('暂无就诊记录。').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('planId'), null);
    for (const old of ['示例过敏原', '独立完成日常穿衣动作', '步行 d450 · 手工', '打开协作助手与疗程'])
      assert.equal(await page.getByText(old).count(), 0);
    await page.getByRole('dialog').waitFor({state:'detached'});
    assert.equal(await page.locator('main h1').count(),1);
    assert.equal(await page.locator('main h1').innerText(),'王先生（合成病例）');
    assert.equal(await page.getByText(name,{exact:true}).count(),0);
    await capture('empty', 390);
    assert.equal(await patientTask.count(),0);
    await page.getByRole('link',{name:'录入病历',exact:true}).waitFor();

    // Launch via the actual multi-plan selector, not a synthetic history entry.
    const journey = page.getByRole('navigation', { name:'患者康复流程' });
    const step = title => journey.getByRole('link', { name:title, exact:true });
    const act = title => page.getByRole('button', { name:title, exact:true });
    const assertPatientTabs = async current => {
      await step(current).waitFor();
      assert.equal(await journey.locator(':scope > div > div > a[aria-current="page"]').count(), 1);
      assert.equal(await step(current).getAttribute('aria-current'), 'page');
      for (const name of ['总览', '病历档案', '评估', '方案与执行', '随访', '监测']) {
        const link = step(name);
        const href = new URL(await link.getAttribute('href'), origin);
        assert.equal(name === '病历档案' || name === '监测' ? href.pathname.split('/').pop() : href.searchParams.get('patientId'), patient);
        const box = await link.boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= page.viewportSize().width && box.height >= 44, name);
      }
    };

    await open();
    await choose(/日常生活活动/);
    await page.getByText('独立完成日常穿衣动作').waitFor();
    await step('评估').press('Enter');
    await journey.getByText('参考方案：' + planTitle).waitFor();
    await page.reload();
    await step('返回康复方案').waitFor();
    await assertPatientTabs('评估');
    for (const width of [1280,390,320]) await capture('assessment',width);
    const score = page.getByLabel('d450 步行');
    await score.fill('2');
    await act('保存评估').click();
    await page.getByText(/保存结果与当前患者不符/).waitFor();
    assert.deepEqual(assessmentWrite, {items:[{code:'d450',qualifier:2,note:''}],source:'manual'});
    assert.equal(await score.inputValue(),'2');
    await page.getByRole('tab',{name:'患者评估报告'}).click();
    await act('继续填写').click();
    await step('方案与执行').click();
    await act('继续填写').click();
    assert.equal(await score.inputValue(),'2');
    await step('返回康复方案').click();
    await act('放弃填写').click();
    await page.waitForURL('**/rehab-plans?patientId=' + patient + '&planId=' + second + '&stage=basis');
    await assertPatientTabs('康复方案');
    invalidEpisode = true;
    await act('按已审阅依据生成草稿').press('Enter');
    await page.getByText(/合成随访/).waitFor();
    await act('重试读取疗程').waitFor();
    assert.equal(await act('填入草稿康复目标').count(),0);
    invalidEpisode = false;
    await act('重试读取疗程').press('Enter');
    await page.getByText('核对训练反馈与评估').press('Enter');
    await page.getByText(/增加 2 条/).waitFor();
    await page.getByText(/本方案自报 4 条，其中已核验 2 条/).waitFor();
    if (process.env.REHAB_HOME_EVIDENCE) for (const width of [1280,390,320]) {
      await page.setViewportSize({width,height:844});
      await act('收起生成设置').evaluate(el=>el.scrollIntoView({block:'start'}));
      await page.screenshot({path:path.join(process.env.REHAB_HOME_EVIDENCE,'generation'+width+'.png'),animations:'disabled'});
    }
    await act('填入草稿康复目标').press('Enter');
    await page.getByText('草稿目标与疗程一致').waitFor();
    assert.equal(await act('填入草稿康复目标').count(),0);
    assert.ok(!requests.some(p => p.includes('/draft/generate')));
    await page.getByText(/请填写方案说明、开始时间/).waitFor();
    await page.getByRole('combobox',{name:/生成方式/}).click();
    await page.getByRole('option',{name:'AI 辅助运动候选'}).click();
    const summary = page.getByRole('textbox',{name:/去标识摘要/});
    assert.equal(await summary.inputValue(),'');
    await summary.fill('已核对训练反馈');
    assert.ok(await act('生成待审核候选').isDisabled());
    await act('开始编辑草稿').click();
    const goal = page.getByRole('textbox',{name:/康复目标/});
    assert.equal(await goal.inputValue(),'独立完成日常穿衣动作');
    await goal.fill('医生手填目标');
    await page.getByRole('textbox',{name:/方案说明/}).fill('合成说明');
    await page.getByLabel(/开始时间/).fill('2026-12-01T08:00');
    await page.getByRole('tab',{name:'核对依据'}).click();
    await page.getByText(/草稿目标不同/).waitFor();
    assert.equal(await act('填入草稿康复目标').count(),0);
    assert.equal(await summary.inputValue(),'已核对训练反馈');
    assert.ok(await act('生成待审核候选').isEnabled());
    await Promise.all([page.waitForResponse(r => r.url().endsWith('/draft/generate')), act('生成待审核候选').click()]);
    assert.equal(generatedDraft.content.goal,'医生手填目标');
    assert.equal(generatedDraft.reviewed_summary,'已核对训练反馈');
    assert.doesNotMatch(JSON.stringify(generatedDraft),/独立完成日常穿衣动作|依据本次随访记录逐项复核|report_windows/);
    assert.equal(await summary.inputValue(),'已核对训练反馈');
    assert.equal(await act('填入草稿康复目标').count(),0);
    await act('收起生成设置').click();
    await page.getByRole('link',{name:'查看患者 ICF 评估'}).click();
    await act('放弃修改').click();
    await step('方案与执行').click();
    await page.getByRole('navigation', { name: '当前模块子项' }).getByRole('link', { name: '训练进度', exact: true }).click();
    await page.waitForURL('**/rehab-progress?patientId=' + patient + '&planId=' + second);
    await page.getByRole('link',{name:'查看患者随访',exact:true}).waitFor();
    for (const width of [1280,390,320]) await capture('execution',width);
    await page.getByText('等待首次执行反馈').waitFor();
    showProgress = true;
    await act('刷新反馈').click();
    await page.getByText('训练记录审核状态（含历史，不代表当前待办）',{exact:true}).waitFor();
    await page.getByLabel('2026-12-08，2条反馈').waitFor();
    for (const width of [1280,390,320]) await capture('feedback',width);
    await page.getByRole('button',{name:/历史方案干预反馈.*待核验/}).press('Enter');
    await page.getByLabel('本次核验意见').fill('请补充');
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:/历史方案干预反馈.*继续核验/}).click();
    assert.equal(await page.getByLabel('本次核验意见').inputValue(),'请补充');
    await page.getByLabel('本次核验意见').fill('');
    await page.keyboard.press('Escape');
    await page.getByRole('tab',{name:'周期验收'}).click();
    await act('设置训练周期').click();
    await page.getByLabel('周期名称').fill('第二期');
    await page.keyboard.press('Escape');
    await act('继续编辑周期').click();
    assert.equal(await page.getByLabel('周期名称').inputValue(),'第二期');
    await page.getByLabel('周期名称').fill('');
    await page.keyboard.press('Escape');
    await page.getByRole('tab',{name:'康复报告'}).click();
    await page.getByText('该患者暂无康复报告。').waitFor();
    await act('康复效果').click();
    const retryReadiness = page.getByRole('dialog').getByRole('button',{name:'重试',exact:true});
    await retryReadiness.waitFor();
    assert.equal(await act('AI 生成效果报告').isDisabled(),true);
    assert.equal(outcomeDraft,undefined);
    readinessFailed = false;
    await retryReadiness.click();
    await page.getByText(/可起草 · 1 项前后对照/).waitFor();
    await act('AI 生成效果报告').click();
    await page.getByText('AI 暂不可用，请重试。').waitFor();
    aiFailed = false;
    await act('AI 重新起草').press('Enter');
    await page.getByText(/AI 草稿尚未保存/).waitFor();
    const conclusion = page.getByRole('textbox',{name:'本期结论'});
    assert.equal(await conclusion.inputValue(),'疼痛记录值较前降低。');
    for (const width of [1280,390,320]) {
      await page.getByText("本期前后对照").evaluate(el => el.closest(".MuiDialogContent-root").scrollTop=0);
      await capture('outcome',width);
      assert.ok(await page.locator('[role=dialog]').evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    await conclusion.fill('两次记录采用相同量表，疼痛评分下降。');
    await act('复核发布').click();
    await act('确认发布').click();
    await act('下载 PDF').waitFor();
    await act('关闭').click();
    await page.getByRole('tab',{name:'执行反馈'}).click();
    showProgress = false;
    await act('AI 协作 · 分析训练执行').press('Enter');
    await page.getByLabel('协作意见与理由').fill('核对调整依据');
    await act('采纳为参考').click();
    await act('核对调整草稿').press('Enter');
    await page.waitForURL('**/rehab-plans?patientId=' + patient + '&planId=' + second + '&stage=edit');
    await page.getByRole('textbox',{name:/康复目标/}).waitFor();
    await page.goBack();
    await page.getByRole('link',{name:'查看患者随访',exact:true}).click();
    await step('返回康复方案').waitFor();
    await act('已逾期').click();
    await page.reload();
    await step('返回康复方案').waitFor();
    for (const width of [1280,390,320]) await capture('visits',width);
    await act('新建随访').click();
    const create = page.getByRole('dialog', {name:'新建随访'});
    const note = create.getByRole('textbox', {name:'随访说明'});
    const target = create.getByRole('combobox', {name:'患者'});
    await note.fill('下周核对日常生活活动记录');
    for (const w of [1280,390,320]) await capture('new-visit',w);
    const changeTarget = async () => {
      await target.click();
      await page.getByRole('option',{name:/王先生/}).click();
    };
    await changeTarget();
    await act('继续填写').click();
    assert.equal(await note.inputValue(),'下周核对日常生活活动记录');
    assert.match(await target.inputValue(),/林女士/);
    await changeTarget();
    await act('放弃填写').click();
    await create.getByText(new RegExp(other)).waitFor();
    assert.equal(await note.inputValue(),'');
    assert.match(await target.inputValue(),/王先生/);
    await create.getByRole('button',{name:'取消'}).click();
    await act('放弃填写').click();
    await step('返回该患者工作区').click();
    await page.getByText('独立完成日常穿衣动作').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('planId'),second);
    await step('方案与执行').click();
    await page.getByRole('tab',{name:'患者随访'}).click();
    await page.getByRole('link',{name:'安排或审阅随访'}).click();
    await step('返回康复方案').waitFor();
    await step('返回该患者工作区').click();
    await step('方案与执行').click();
    await page.waitForURL('**/rehab-plans?patientId=' + patient + '&planId=' + second + '&stage=followup');
    await page.getByRole('link',{name:'返回患者工作区'}).click();
    await page.getByText('独立完成日常穿衣动作').waitFor();
    assert.match(await step('方案与执行').getAttribute('href'), /&stage=followup$/);
    await choose(/步行耐力/);
    await page.getByText('完成步行耐力复评').waitFor();
    assert.ok((await step('方案与执行').getAttribute('href')).endsWith('&planId='+first));
    await choose(/日常生活活动/);
    await page.getByText('独立完成日常穿衣动作').waitFor();
    assert.ok((await step('方案与执行').getAttribute('href')).endsWith('&planId='+second));
    invalidPlan = true;
    await step('随访').click();
    await journey.getByText(/原方案未核实/).waitFor();
    assert.equal(await page.getByText('不属于本人的方案').count(),0);
    assert.equal(await step('返回康复方案').count(),0);
    assert.ok(!(await step('方案与执行').getAttribute('href')).includes('planId'));
    invalidPlan = false;
    await journey.getByText('重试').click();
    await step('返回康复方案').waitFor();
    await step('评估').click();
    const copiedAssessment = page.url();
    assert.equal(new URL(copiedAssessment).search, '?patientId=' + patient);
    await score.fill('1');
    await picker.click();
    await page.getByRole('option',{name:/王先生/}).click();
    await act('继续填写').click();
    assert.equal(await score.inputValue(),'1');
    await picker.click();
    await page.getByRole('option',{name:/王先生/}).click();
    await act('放弃填写').click();
    const patientHeading = page.locator('[data-patient-heading]');
    await patientHeading.getByText(/王先生/).waitFor();
    assert.equal(await score.inputValue(),'');
    assert.equal(await step('返回康复方案').count(),0);
    assert.ok((await step('方案与执行').getAttribute('href')).endsWith('?patientId='+other));
    await step('随访').click();
    await patientHeading.getByText(/王先生/).waitFor();
    await page.getByRole('combobox',{name:/患者范围/}).click();
    await page.getByRole('option',{name:/林女士/}).click();
    await patientHeading.getByText(/林女士/).waitFor();
    assert.equal(await step('返回康复方案').count(),0);
    failScope = true;
    await page.reload();
    await page.getByText(/无法核对当前患者/).waitFor();
    assert.ok(await act('新建随访').isDisabled());
    await assertPatientTabs('随访');
    failScope = false;
    await act('重试').click();
    await patientHeading.getByText(/林女士/).waitFor();
    assert.ok(await act('新建随访').isEnabled());
    await page.goto(copiedAssessment);
    await patientHeading.getByText(/林女士/).waitFor();
    assert.equal(await step('返回康复方案').count(), 0);
    assert.ok((await step('方案与执行').getAttribute('href')).endsWith('?patientId=' + patient));
    wrongVisit = true;
    await page.goto(origin + '/medical/app/doctor/clinical?patientId=' + patient + '&planId=' + second);
    await page.getByText('独立完成日常穿衣动作').waitFor();
    await patientTask.getByRole('link').click();
    await page.getByText(/随访与当前患者或记录不符/).waitFor();
    await page.getByRole('dialog').getByRole('button',{ name:'关闭',exact:true }).click();
    await step('返回该患者工作区').waitFor();
    await assertPatientTabs('随访');
    assert.equal(await journey.getByText(/参考方案/).count(), 0);
    assert.ok(!(await step('方案与执行').getAttribute('href')).includes('planId'));
    // The review is patient-wide. Only returning to the record restores the selected plan.
    const overview = '/medical/app/doctor/clinical?patientId=' + patient + '&planId=' + second;
    assert.equal(await step('总览').getAttribute('href'), overview);
    await step('随访').press('ArrowRight');
    assert.ok(await step('监测').evaluate(node => node === document.activeElement));
    await step('监测').press('Home');
    assert.ok(await step('总览').evaluate(node => node === document.activeElement));
    await page.keyboard.press('Enter');
    await page.getByText('独立完成日常穿衣动作').waitFor();
    await assertPatientTabs('总览');
    await page.goto(origin + overview + '&tab=reports');
    await page.getByRole('heading', { name: '检查报告', exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: '康复阶段与效果报告' }).count(), 0);
    await assertPatientTabs('病历档案');
    const subNav = page.getByRole('navigation', { name: '当前模块子项' });
    assert.equal(await subNav.getByRole('link', { name: '检查报告', exact: true }).getAttribute('aria-current'), 'page');
    await step('病历档案').click();
    await page.getByText('修订病历', {exact:true}).waitFor();
    await assertPatientTabs('病历档案');
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    assert.ok(await step('总览').evaluate(node => {
      const rect = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }), 'long chart keeps the overview target visible above the form');
    await step('方案与执行').click();
    await page.getByRole('link', { name: '训练进度', exact: true }).click();
    await page.getByRole('tab',{name:'执行反馈'}).waitFor();
    await assertPatientTabs('方案与执行');
    await step('总览').click();
    await page.getByText('独立完成日常穿衣动作').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('planId'), second);
    await checks.getByRole('link', {name:'训练执行'}).press('Enter');
    await page.waitForURL('**/rehab-plans?patientId=' + patient + '&planId=' + second + '&stage=progress');
    await act('AI 协作 · 分析训练执行').waitFor();
    await page.goBack();
    await checks.getByRole('link', {name:'发布依据'}).waitFor();
    assert.equal(await page.getByRole('link',{name:'患者相关功能'}).count(),0);
    await step('方案与执行').click();
    await page.getByRole('navigation', { name: '当前模块子项' }).waitFor();
    for (const width of [1440,390,320]) await capture('scoped-tools',width);
    const planSub = page.getByRole('navigation', { name: '当前模块子项' });
    const progressLink = planSub.getByRole('link', { name: '训练进度', exact: true });
    assert.equal(await progressLink.getAttribute('href'), '/medical/app/rehab-progress?patientId='+patient+'&planId='+second);
    assert.equal(await planSub.getByRole('link',{name:'训练推荐'}).getAttribute('href'),'/medical/app/exercise-recommendations?patientId='+patient);
    await progressLink.click();
    await page.waitForURL('**/rehab-progress?patientId='+patient+'&planId='+second);
    const back = page.locator('header.MuiAppBar-root').getByRole('button',{name:'返回上一页'});
    await back.press('Enter');
    await page.waitForURL('**/rehab-plans?patientId='+patient+'&planId='+second+'*');
    await page.getByRole('tab', { name: '核对依据' }).waitFor();
    assert.equal(await progressLink.getAttribute('href'), '/medical/app/rehab-progress?patientId='+patient+'&planId='+second);
    assert.equal(new URL(page.url()).searchParams.get('patientId'),patient);
    assert.equal(new URL(page.url()).searchParams.get('planId'),second);
    await step('总览').click();
    await checks.getByRole('link', {name:'发布依据'}).waitFor();
    await page.getByRole('navigation',{name:'角色导航'}).getByRole('link',{name:'发现'}).click();
    const search = page.getByRole('searchbox',{name:'搜索菜单'});
    await search.fill('进度');
    assert.equal(await page.getByRole('navigation',{name:'菜单搜索结果'}).getByRole('link',{name:'康复报告'}).getAttribute('href'),'/medical/app/rehab-progress');
    await page.goBack();
    await checks.getByRole('link', {name:'发布依据'}).waitFor();
    ended = true;
    await page.reload();
    await page.getByText(/各方案已结束，医生可在下方疗程中核对/).waitFor();
    await page.getByText('评估依据已变化，请重新核对。').waitFor();
    assert.equal(await checks.count(), 0);
    ended = false;
    for (const action of ['details','review']) {
      await page.goto(origin+'/medical/app/doctor/follow-ups?patientId='+patient+'&followUp='+'f'.repeat(24)+'&action='+action);
      await page.getByText(/随访与当前患者或记录不符/).waitFor();
      await page.getByText(/随访记录与当前患者不符/).waitFor();
      assert.equal(await page.getByText(/不匹配的随访|其他患者的随访/).count(),0);
    }
    therapist = true;
    await page.goto(origin+'/medical/app/health-manager/clinical?patientId='+patient);
    await page.getByText('示例过敏原').waitFor();
    for (const w of [1440,390]) await capture('therapistOverview',w);
    await choose(/步行耐力/);
    await page.getByText('完成步行耐力复评').waitFor();
    for (const w of [1440,390,320]) await capture('therapistSelected',w);
    await page.getByRole('link',{name:'核验训练反馈'}).waitFor();
    await page.getByRole('navigation', { name: '患者康复流程' }).getByRole('link', { name: '监测', exact: true }).click();
    const monitorSub = page.getByRole('navigation', { name: '当前模块子项' });
    await monitorSub.getByRole('link', { name: '阈值', exact: true }).waitFor();
    await monitorSub.getByRole('link', { name: '时间线', exact: true }).waitFor();
    await page.getByRole('navigation', { name: '患者康复流程' }).getByRole('link', { name: '病历档案', exact: true }).click();
    assert.equal(await page.getByRole('navigation', { name: '当前模块子项' }).getByRole('link', { name: '知情同意与文档' }).count(), 0);
    await page.goto(origin+'/medical/app/health-manager/clinical?patientId='+patient+'&planId='+first+'&tab=outcomes');
    await page.getByRole('heading',{name:'康复阶段与效果报告'}).waitFor();
    assert.equal(await page.getByRole('heading',{name:'检查报告',exact:true}).count(),0);
    await page.getByRole('link',{name:'康复评估报告',exact:true}).waitFor();
    await page.goto(origin+'/medical/app/health-manager/clinical?patientId='+patient+'&planId='+first+'&tab=reports');
    await page.getByRole('heading',{name:'检查报告',exact:true}).waitFor();
    assert.equal(await page.getByRole('heading',{name:'康复阶段与效果报告'}).count(),0);
    await page.getByRole('link',{name:'查看阶段与效果报告',exact:true}).waitFor();
    await careNav.getByRole('link',{name:'总览',exact:true}).click();
    await page.getByText('完成步行耐力复评').waitFor();
    showProgress = true;
    await page.goto(origin+'/medical/app/rehab-progress?patientId='+patient+'&planId='+second);
    await page.getByText('训练记录审核状态（含历史，不代表当前待办）',{exact:true}).waitFor();
    await capture('therapist',1280);
    const account = page.getByRole('button', { name: '个人中心', exact: true });
    await account.press('Enter');
    await page.getByRole('menu').getByText('康复治疗师', {exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'hidden' });
    assert.ok(await account.evaluate(button => button === document.activeElement));
    await capture('therapist',390);
    await page.getByRole('tab',{name:'康复报告'}).click();
    await act('生成阶段报告').click();
    await page.getByRole('dialog',{name:'生成阶段报告'}).waitFor();
    await page.keyboard.press('Escape');
    singlePlan=true;
    await page.goto(origin+'/medical/app/health-manager/clinical?patientId='+patient);
    await page.waitForSelector('html[data-theme=dark][data-reading=large]');
    await page.getByText('完成步行耐力复评').waitFor();
    assert.equal(await stage.getByRole('combobox').count(),0);
    assert.match(await patientTask.innerText(), /我负责 0/);
    assert.equal(await patientTask.getByRole('link',{name:'打开随访审阅'}).count(),0);
    await patientTask.getByRole('link',{name:'查看随访记录'}).waitFor();
    for(const w of [320,390,1440]) await capture('singleDark',w);
    assert.deepEqual(errors, []);
  },
);
