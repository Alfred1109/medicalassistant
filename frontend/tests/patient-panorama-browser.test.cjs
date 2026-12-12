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

test(
  'patient panorama keeps clinical evidence and decisions in the selected plan',
  {
    skip: !chromium || !existsSync(path.join(dist, 'index.html')),
    timeout: 40000,
  },
  async (t) => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome' });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors = [],
      requests = [];
    let invalidPlan = false;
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
      if (p.endsWith('/auth/config')) json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
      if (p.endsWith('/auth/session'))
        json = {
          authenticated: true,
          identity_state: 'bound',
          clinical_access: true,
          user: { id: 'doctor-a', role: 'doctor', name: '示例医生', is_active: true },
        };
      if (p.endsWith('/doctors/patients'))
        json = [
          { id: patient, name },
          { id: other, name: '王先生（合成病例）' },
        ];
      if (p.endsWith('/health-records/' + other)) json = { id: other, name: '王先生（合成病例）' };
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
      if (p.endsWith('/patient-feedback') || p.endsWith('/training-cycles')) json = {items:[],total:0};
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
      if (p.endsWith('/intake')) return route.fulfill({ contentType: 'application/json', body: 'null' });
      if (p.endsWith('/portrait'))
        json = {
          patient: { id: patient, name, source_project_id: 8 },
          recorded_at: stamp,
          followups: [
            {
              id: 'f'.repeat(24),
              status: 'in_review',
              scheduled_time: 'present',
              actual_time: 'present',
              display_state: 'recorded',
            },
          ],
          plans: [
            { id: first, name: '步行耐力训练', published: true, status: 'active' },
            { id: second, name: '日常生活活动与上肢功能训练', status: 'draft', published: false },
          ],
          timeline: [],
          missing_followup_time: 0,
          overdue_followups: 0,
        };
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
          vitalSigns: [],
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
          ],
        };
      if (p.endsWith('/episode')) {
        const plan = p.split('/').at(-2);
        json = {
          plan_id: plan,
          context: { patient_id: invalidPlan ? 'another' : patient },
          visits: [],
          courses: [],
          closed: false,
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
          facts: { report_windows: [1, 3], verified: 2, reports: 4, expired_cycles: 1, assessments: 2 },
        };
      }
      if (p.endsWith('/episode/agent')) {
        assert.ok(p.includes('/' + second + '/'));
        json = {
          source: 'rules',
          run: 'f'.repeat(24),
          references: [],
          items: ['病历', '评估', '方案', '执行', '随访', '质控'].map((title, i) => ({
            title,
            code: ['chart', 'assessment', 'plan', 'execution', 'followup', 'quality'][i],
            attention: i === 0,
            evidence: '示例核对记录',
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
    for (const w of [1440, 390]) await capture('overview', w);
    assert.equal(requests.filter((p) => p.endsWith('/episode')).length, 0);
    const choose = async (title) => {
      await page.getByRole('combobox', { name: '选择康复方案' }).click();
      await page.getByRole('option', { name: title }).click();
    };
    await page.getByText('步行 d450 · 手工').waitFor();
    await page.getByText('示例过敏原').waitFor();
    await page.getByText('病历已更新，原确认仍有效，请医生复核。').waitFor();
    await choose(/步行耐力/);
    await page.getByText('完成步行耐力复评').waitFor();
    invalidPlan = true;
    await choose(/日常生活活动/);
    await page.getByText('疗程未加载，请核对访问权限或重试。').waitFor();
    assert.equal(await page.getByText('完成步行耐力复评').count(), 0);
    assert.ok(await page.getByText('打开协作助手与疗程').isDisabled());
    invalidPlan = false;
    await page.getByRole('complementary', { name: '当前疗程' }).getByText('重试', { exact: true }).press('Enter');
    await page.getByText('独立完成日常穿衣动作').waitFor();
    assert.ok(
      (await page.getByText('打开方案', { exact: true }).getAttribute('href')).endsWith(
        'patientId=' + patient + '&planId=' + second,
      ),
    );
    for (const w of [1440, 390, 320]) await capture('selected', w);
    await page.getByText('打开协作助手与疗程').press('Enter');
    assert.equal(requests.filter((p) => p.endsWith('/agent')).length, 0);
    await page.getByText('分析全程依据').click();
    await page.getByText('病历 · 需关注').waitFor();
    if (process.env.REHAB_HOME_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.REHAB_HOME_EVIDENCE, 'assistant320.png'),
        animations: 'disabled',
      });
    assert.match(await page.evaluate(() => document.activeElement.textContent), /规则核对/);
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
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
    const picker = page.getByRole('combobox', { name: '选择患者' });
    await picker.click();
    await page.getByRole('option', { name: /王先生/ }).click();
    await page.getByText('暂无已审核的数值记录。').waitFor();
    await page.getByText('暂无就诊记录。').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('planId'), null);
    for (const old of ['示例过敏原', '独立完成日常穿衣动作', '步行 d450 · 手工', '打开协作助手与疗程'])
      assert.equal(await page.getByText(old).count(), 0);
    await capture('empty', 390);

    // Launch via the actual multi-plan selector, not a synthetic history entry.
    const journey = page.getByRole('navigation', { name:'患者康复流程' });
    const step = title => journey.getByRole('link', { name:title, exact:true });
    const act = title => page.getByRole('button', { name:title, exact:true });
    await open();
    await choose(/日常生活活动/);
    await page.getByText('独立完成日常穿衣动作').waitFor();
    await step('ICF 评估').press('Enter');
    await journey.getByText('参考方案：' + planTitle).waitFor();
    await page.reload();
    await step('返回康复方案').waitFor();
    for (const width of [1280,390,320]) await capture('assessment',width);
    const score = page.getByLabel('d450 步行');
    await score.fill('2');
    await act('保存评估').click();
    await page.getByText(/保存结果与当前患者不符/).waitFor();
    assert.deepEqual(assessmentWrite, {items:[{code:'d450',qualifier:2,note:''}],source:'manual'});
    assert.equal(await score.inputValue(),'2');
    await page.getByRole('tab',{name:'患者评估报告'}).click();
    await act('继续填写').click();
    await step('训练进度').click();
    await act('继续填写').click();
    assert.equal(await score.inputValue(),'2');
    await step('返回康复方案').click();
    await act('放弃填写').click();
    await page.waitForURL('**/rehab-plans?patientId=' + patient + '&planId=' + second + '&stage=basis');
    await page.getByRole('link',{name:'查看患者 ICF 评估'}).click();
    await step('训练进度').click();
    await page.waitForURL('**/rehab-progress?patientId=' + patient + '&planId=' + second);
    await page.getByRole('link',{name:'查看患者随访',exact:true}).waitFor();
    for (const width of [1280,390,320]) await capture('execution',width);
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
    await page.getByRole('link',{name:'打开方案', exact:true}).click();
    await page.getByRole('tab',{name:'患者随访'}).click();
    await page.getByRole('link',{name:'安排或审阅随访'}).click();
    await step('返回康复方案').waitFor();
    await step('返回该患者工作区').click();
    await page.getByRole('link',{name:'打开方案', exact:true}).click();
    await page.waitForURL('**/rehab-plans?patientId=' + patient + '&planId=' + second + '&stage=followup');
    await page.getByRole('link',{name:'返回患者工作区'}).click();
    await page.getByText('独立完成日常穿衣动作').waitFor();
    assert.match(await step('康复训练方案').getAttribute('href'), /&stage=followup$/);
    await choose(/步行耐力/);
    await page.getByText('完成步行耐力复评').waitFor();
    assert.ok((await step('康复训练方案').getAttribute('href')).endsWith('&planId='+first));
    await choose(/日常生活活动/);
    await page.getByText('独立完成日常穿衣动作').waitFor();
    assert.ok((await step('康复训练方案').getAttribute('href')).endsWith('&planId='+second));
    invalidPlan = true;
    await step('患者随访').click();
    await journey.getByText(/原方案未核实/).waitFor();
    assert.equal(await page.getByText('不属于本人的方案').count(),0);
    assert.equal(await step('返回康复方案').count(),0);
    assert.ok(!(await step('训练进度').getAttribute('href')).includes('planId'));
    invalidPlan = false;
    await journey.getByText('重试').click();
    await step('返回康复方案').waitFor();
    await step('ICF 评估').click();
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
    await journey.getByText(/王先生/).waitFor();
    assert.equal(await score.inputValue(),'');
    assert.equal(await step('返回康复方案').count(),0);
    assert.ok((await step('康复训练方案').getAttribute('href')).endsWith('?patientId='+other));
    await step('患者随访').click();
    await journey.getByText(/王先生/).waitFor();
    await page.getByRole('combobox',{name:/患者范围/}).click();
    await page.getByRole('option',{name:/林女士/}).click();
    await journey.getByText(/林女士/).waitFor();
    assert.equal(await step('返回康复方案').count(),0);
    failScope = true;
    await page.reload();
    await page.getByText(/无法核对当前患者/).waitFor();
    assert.ok(await act('新建随访').isDisabled());
    failScope = false;
    await act('重试').click();
    await journey.getByText(/林女士/).waitFor();
    assert.ok(await act('新建随访').isEnabled());
    await page.goto(copiedAssessment);
    await journey.getByText(/林女士/).waitFor();
    assert.equal(await step('返回康复方案').count(), 0);
    assert.ok((await step('训练进度').getAttribute('href')).endsWith('?patientId=' + patient));
    wrongVisit = true;
    for (const action of ['details','review']) {
      await page.goto(origin+'/medical/app/doctor/follow-ups?patientId='+patient+'&followUp='+'f'.repeat(24)+'&action='+action);
      await page.getByText(/随访与当前患者或记录不符/).waitFor();
      await page.getByText(/随访记录与当前患者不符/).waitFor();
      assert.equal(await page.getByText(/不匹配的随访|其他患者的随访/).count(),0);
    }
    assert.deepEqual(errors, []);
  },
);
