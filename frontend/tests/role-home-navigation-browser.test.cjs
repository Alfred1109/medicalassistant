const assert = require('node:assert/strict');
const { existsSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const origin = 'https://rehab.test';
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const roles = {
  admin: { home: 'admin', heading: '管理工作台', name: '示例管理员' },
  doctor: { home: 'doctor', heading: '患者工作', name: '示例医生',
    tabs: [['工作台','doctor'],['患者','doctor/patients'],['发现','doctor/discover'],['我的','profile']] },
  health_manager: { home: 'health-manager', heading: '患者工作', name: '示例健管师',
    tabs: [['工作台','health-manager'],['患者','health-manager/patients'],['发现','health-manager/discover'],['我的','profile']] },
  patient: { home: 'patient/main-dashboard', heading: '待办', name: '示例患者',
    tabs: [['康复','patient/main-dashboard'],['联系','patient/communications'],['发现','patient/discover'],['我的','profile']] },
};

async function checkWorkspaceFrame(page, role) {
  const limit = 1280;
  const sizes = await page.evaluate(() => {
    const main = document.querySelector('main');
    const bar = document.querySelector('header .MuiToolbar-root');
    const root = main.lastElementChild;
    const content = root.hasAttribute('data-role-outlet') ? root.firstElementChild : root;
    return [bar, main, ...main.querySelectorAll(':scope > nav'), content].map(el => {
      const rect = el.getBoundingClientRect();
      const padding = el === bar || el === main ? parseFloat(getComputedStyle(el).paddingLeft) : 0;
      return [rect.x + padding, rect.width - 2 * padding];
    });
  });
  const viewport = await page.evaluate(() => document.documentElement.clientWidth);
  const expected = Math.min(limit, viewport - (viewport >= 900 ? 48 : 32));
  for (const [left, width] of sizes) {
    assert.ok(Math.abs(width - expected) < 1 && Math.abs(left - (viewport - expected) / 2) < 1,
      JSON.stringify({role, route: new URL(page.url()).pathname, viewport, expected, sizes}));
  }
}

async function checkMobileDirectoryColumns(page) {
  const { widths, starts } = await page.evaluate(() => ({
    widths: [...document.querySelectorAll('[data-role-dock] a')].map(el => el.getBoundingClientRect().width),
    starts: [...document.querySelectorAll('main nav section')]
      .map(group => group.querySelector('[data-tool-tile] > span[aria-hidden=true]'))
      .filter(Boolean).map(icon => icon.getBoundingClientRect().left),
  }));
  assert.ok(widths.length > 1 && Math.max(...widths) - Math.min(...widths) < 1, 'equal width mobile navigation');
  assert.ok(starts.length > 1 && Math.max(...starts) - Math.min(...starts) < 1, 'all groups share the first icon column');
}

const roleWorkers = process.env.REHAB_SERIAL_BROWSER_SCENARIOS === '1' ? 1 : 4;
test('shared Web entry opens the correct workspace and responsive navigation for each role', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), concurrency: roleWorkers, timeout: 45000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', headless: true });
  t.after(() => browser.close());
  const screenshots = process.env.REHAB_HOME_EVIDENCE;
  if (screenshots) mkdirSync(screenshots, { recursive: true });
  await Promise.all(Object.entries(roles).map(([role, { home, heading, name, tabs }]) => t.test(role, async roleTest => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    roleTest.after(() => page.close());
    page.setDefaultTimeout(7000);
    await page.context().addCookies([{name:'__Host-rehab_csrf',value:'test-csrf',url:origin,secure:true}]);
    const errors = [];
    let inboxFails = true;
    const binding = 'c'.repeat(24);
    const assessmentForm = { binding_id: binding, form_id:4, version:1, purpose:'initial_assessment', title:'步行能力评估' };
    const assessmentReads = [];
    const nativeUrl = 'https://medvault.test/questionnaire/projects/1/questionnaires/4/fill';
    let badEntry = true, needsReview = false, emptyCatalog = false;
    const taskId = 'f'.repeat(24);
    let submitted;

    let claimed = false, claimRevision = 0, colleague = false;
    page.on('pageerror', error => errors.push(error.message));
    let display;
    const respond = async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const pathname = url.pathname.replace(/^\/medical/, '');
      if (pathname.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, pathname) });
      if (!pathname.startsWith('/api/')) return route.fulfill({ path: path.join(dist, 'index.html') });
      let json = [];
      if (pathname.endsWith('/users/me')) json = {id:'layout-'+role,role,name,is_active:true};
      if (display && pathname === '/api/settings/me') json = {
        ui_revision: 1, ui: display,
        platform: { revision: 0, role_palette: role === 'patient' ? 'peach' : 'professional',
          ui: { palette: 'role', theme: 'light', language: 'zh-CN', compactMode: false, enableAnimations: true } },
      };
      if (pathname.endsWith('/auth/config')) json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
      if (pathname.endsWith('/auth/session')) json = { authenticated: true, identity_state: 'bound', clinical_access: true,
        user: { id: 'layout-' + role, role, name, is_active: true } };
      if (pathname.endsWith('/assessment-entry')) {
        if (emptyCatalog) {
          assert.equal(url.search, '?binding_id=directory');
          return route.fulfill({json:{binding_id:'directory',url:'https://medvault.test/questionnaire/list'}});
        }
        assert.equal(url.search, '?binding_id=' + binding);
        json = {...assessmentForm,url:badEntry ? nativeUrl + '?response_id=123' : nativeUrl};
        badEntry = false;
      }
      if (pathname.endsWith('/fill-tasks/' + taskId)) {
        json = {id:taskId, patientId:'p-1234', assessment:{...assessmentForm,needsReview}, status:'confirmed', confirmedAt:'2026-12-29T01:00:00Z',confirmation:{response_id:987,submitted_at:'2026-12-29T00:59:00Z'},
          remoteRefs:{project_id:1, center_id:2, subject_id:3, questionnaire_id:4}};
      }
      if (pathname.endsWith('/fill-candidates')) {
        const selection = url.searchParams.get('assessment');
        assessmentReads.push(selection);
        const ref = { project_id:1, center_id:2, subject_id:3, forms:[assessmentForm] };
        if (selection === 'forms' && emptyCatalog) return route.fulfill({json:{forms:[],total:0}});
        if (selection === 'forms') json = { forms:[{ ...assessmentForm, project_id:1 }], total:1 };
        if (selection === binding) json = { patients:[
          {patient_id:'p-1234', name:'示例患者', references:[ref]},
          {patient_id:'p-4321', name:'示例患者', references:[ref,{...ref,subject_id:6}]},
        ], total:2 };
      }
      if (pathname.endsWith('/fill-tasks') && route.request().method() === 'POST') {
        submitted = route.request().postDataJSON();
        json = {id:'f'.repeat(24),patientId:'p-1234',remoteRefs:{project_id:1, center_id:2, subject_id:3, questionnaire_id:4}};
      }
      if (pathname.endsWith('/followup-workbench')) json = { items: [], total: 0, skip: 0, limit: Number(url.searchParams.get('limit')) };
      if (['/api/doctors/statistics', '/api/health-managers/statistics'].includes(pathname)) json = { patientCount: 2 };
      if (pathname.endsWith('/training-review-queue')) json = { items: [{ id: 'review', patient_id: 'patient', patient_name: '示例患者',
        plan_id: 'plan', plan_name: '步行训练', performed_at: '2026-12-01T08:00:00Z' }], total: 1 };
      if (pathname.endsWith('/episode-inbox')) {
        if (inboxFails) return route.fulfill({status:503,json:{detail:'unavailable'}});
        json = {items:[{patient_name:'示例患者',patient_id:'patient-a',plan_id:'plan-a',
          name:'步行耐力与日常活动能力训练 · 第二阶段',due:'2026-12-01',checked_at:'2026-12-01T08:00:00Z',
          stages:['progress','followup'],tasks:['有训练反馈待核验','已到目标复核日期，请准备随访'],digest:'a'.repeat(64),revision:claimRevision,
          owner:colleague ? {mine:false,name:'演示同事',until:'2026-12-01T08:30:00Z'} : claimed?{mine:true,until:'2026-12-01T08:30:00Z'}:null}],after:null};
      }
      if (pathname.endsWith('/plans/plan-a/episode/task')) {
        assert.equal(route.request().headers()['x-csrf-token'],'test-csrf');
        assert.equal(route.request().postDataJSON().action,claimed?'release':'claim');
        assert.equal(route.request().postDataJSON().revision,claimRevision);
        claimRevision++;
        if (claimRevision===3) {
          colleague=true;
          return route.fulfill({status:409,json:{detail:'TASK_BUSY'}});
        }
        claimed=!claimed; json={revision:claimRevision};
      }
      if (pathname.endsWith('/todo-center')) json = { items: [{ id: 'task', type: 'questionnaire', title: '本周康复自评',
        status: 'pending', href: '/app/patient/questionnaires' }], source_errors: [] };
      if (pathname.endsWith('/patient-context')) json = { patient_id: 'sample-patient' };
      if (pathname.endsWith('/my-plans')) json = { items: [], total: 0, skip: 0, limit: 5, status_counts: { active: 0, completed: 0 } };
      if (pathname.endsWith('/clinical/education')) json = { courses: [], materials: role === 'patient' ? [{
        id: 'material', title: '开始康复训练前的准备', status: 'assigned' }] : [] };
      if (pathname.endsWith('/patient-assistant/conversation')) json = { messages: [], next_before: null };
      if (pathname.endsWith('/integrations/forms/patient-self/tasks')) json = {
        items:[{ id:'a'.repeat(24), status:'assigned', remoteRefs:{questionnaire_id:1}, questionnaireTitle:'本周康复自评' }],
        total:1, skip:0, limit:Number(url.searchParams.get('limit')),
      };
      if (pathname.endsWith('/consent/documents')) json = { documents: [
        {id:'first', title:'康复训练知情同意书', status:'pending'},
        {id:'second', title:'健康随访知情同意书', status:'signed'},
      ] };
      if (pathname.endsWith('/communications/contacts')) json = [{ id: 'doctor', role: 'doctor', name: '示例医生' }];
      return route.fulfill({ json });
    };
    await page.route('**/*', respond);
    const deferredAssets = [];
    const recordDeferred = request => {
      const filename = new URL(request.url()).pathname.split('/').pop();
      if (/^(MarkdownRenderer|AppPickerProvider)-.*\.js$/.test(filename)) deferredAssets.push(filename);
    };
    page.on('request', recordDeferred);
    await page.goto(origin + '/medical/app');
    await page.waitForURL('**/medical/app/' + home);
    await page.getByRole('main').getByRole('heading', { name: heading, exact: true }).waitFor({ timeout: 8000 });
    page.off('request', recordDeferred);
    assert.deepEqual(deferredAssets, [], 'home should not preload AI markdown or calendar controls');
    await page.setViewportSize({ width:1920, height:1080 });
    await checkWorkspaceFrame(page, role);
    if (role === 'patient') {
      await page.locator('main').getByText('日常记录', { exact:true }).click();
      await page.getByRole('dialog').getByText('添加新记录').waitFor();
      await page.getByRole('button',{name:'取消',exact:true}).click();
      await page.getByRole('heading', { name:'日常康复记录' }).waitFor();
      for (const width of [1920, 1440, 1366, 1280, 1024, 820, 390]) {
        await page.setViewportSize({ width, height:900 });
        await checkWorkspaceFrame(page, role);
      }
    } else {
      await page.goto(origin + '/medical/app/' + home + (role === 'admin' ? '/patients' : '/clinical'));
      await page.locator('main h1').first().waitFor();
      await checkWorkspaceFrame(page, role);
    }
    await page.goto(origin + '/medical/app/' + home);
    await page.getByRole('main').getByRole('heading', { name: heading, exact:true }).waitFor();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
      const nav = page.getByRole('navigation', { name: '角色导航', exact: true });
      if (tabs) {
        await nav.waitFor();
        await page.waitForFunction(mobile => {
          const element = document.querySelector('nav[aria-label="角色导航"]');
          return element && (getComputedStyle(element).position === 'fixed') === mobile;
        }, width === 390);
        const expected = tabs;
        assert.deepEqual(await nav.getByRole('link').allTextContents(), expected.map(([title]) => title));
        for (const [title, route] of expected) {
          assert.equal(await nav.getByRole('link', { name: title, exact: true }).getAttribute('href'), '/medical/app/' + route);
        }
        assert.equal(await nav.locator('[aria-current=page]').textContent(), expected[0][0]);
        const rect = await nav.boundingBox();
        assert.ok(width === 390 ? rect.y > 700 && rect.y + rect.height <= 845 : rect.y < 100, JSON.stringify({ role, width, rect }));
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), role + ' overflow at ' + width);
      if (role === 'patient' && width === 390) {
        const lines = await page.locator('[data-workspace-lead="patient"]').evaluate(lead => {
          function lineCount(element, part) {
            if (!element) return 0;
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode()) && !node.textContent?.includes(part)) {}
            const offset = node?.textContent?.indexOf(part) ?? -1;
            if (!node || offset < 0) return 0;
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + part.length);
            return range.getClientRects().length;
          }
          return [lineCount(lead.querySelector('h1'), '示例患者'), lineCount(lead.querySelector('p'), '健康任务')];
        });
        assert.deepEqual(lines, [1, 1], '患者姓名与健康任务在窄屏中保持完整');
      }
      if (screenshots) {
        await page.waitForLoadState('networkidle');
        await page.screenshot({ path: path.join(screenshots, role + '-' + width + '.png'), animations: 'disabled' });
      }
    }
    if (role === 'doctor' || role === 'health_manager') {
      await page.setViewportSize({width:320,height:844});
      await page.getByRole('link',{name:'开始评估',exact:true}).press('Enter');
      const pick = page.getByRole('button',{name:/步行能力评估/});
      await pick.waitFor();
      assert.deepEqual(assessmentReads,['forms']);
      await pick.click();
      await page.getByText(/档案关联不唯一/).waitFor();
      assert.deepEqual(assessmentReads,['forms',binding]);
      await page.getByRole('button',{name:/尚未关联康复档案/}).press('Enter');
      await page.getByText(/暂时无法核实入口/).waitFor();
      await page.getByRole('button',{name:'重试',exact:true}).click();
      const native = page.getByRole('link',{name:/在 MedVault 填表/});
      await native.waitFor();
      assert.equal(await native.getAttribute('href'),nativeUrl);
      assert.match(await native.getAttribute('rel'),/noreferrer/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (screenshots) await page.screenshot({path:path.join(screenshots,role+'-patients.png'),fullPage:true});
      await page.setViewportSize({width:1280,height:850});
      if (screenshots) await page.screenshot({path:path.join(screenshots,role+'-patients-wide.png')});
      await page.setViewportSize({width:320,height:844});
      assert.equal(await page.getByRole('button',{name:/4321/}).count(),0);
      await page.getByRole('button',{name:/尾号 1234/}).press('Enter');
      await page.getByText(/受试者 3/).waitFor();
      if (screenshots) await page.screenshot({path:path.join(screenshots,role+'-assess-confirm.png')});
      await page.getByRole('button',{name:'换表'}).click();
      await pick.waitFor();
      assert.equal(await page.getByText(/尾号 1234/).count(),0);
      assert.equal(submitted,undefined);
      await pick.click();
      await page.getByRole('button',{name:/尾号 1234/}).click();
      await page.getByRole('button',{name:'确认并填写'}).click();
      await page.waitForURL('**/form-fill/' + 'f'.repeat(24));
      assert.equal(submitted.patient_id,'p-1234');
      assert.equal(submitted.form_binding_id,binding);
      assert.equal(submitted.remote_subject_id,3);
      assert.equal(submitted.form_purpose,'initial_assessment');
      await page.getByText(/患者编号尾号 1234/).waitFor();
      await page.getByText(/答卷标识 987/).waitFor();
      await page.getByText(/提交时间/).waitFor();
      await page.getByText(/核实时间/).waitFor();
      assert.equal(await page.getByText(/等待医护审阅/).count(),0);
      if (screenshots) await page.screenshot({path:path.join(screenshots,role+'-receipt.png')});
      await page.getByRole('button',{name:'继续评估下一位'}).press('Enter');
      await pick.waitFor();
      assert.equal(await page.getByText(/尾号 1234/).count(),0);
      assert.equal(await native.count(),0);
      needsReview = true;
      await page.goto(origin + '/medical/app/' + home + '/form-fill/' + taskId);
      await page.getByText(/评估回执待复核/).waitFor();
      assert.equal(await page.getByRole('button',{name:'继续评估下一位'}).count(),0);
      assert.equal(await page.getByText(/答卷已核实提交/).count(),0);
      if (screenshots) await page.screenshot({path:path.join(screenshots,role+'-receipt-review.png')});
      emptyCatalog = true;
      await page.goto(origin + '/medical/app/' + home + '/form-fill?start=assessment');
      await page.getByRole('button',{name:/尚未关联康复档案/}).click();
      assert.equal(await page.getByRole('link',{name:/前往 MedVault 选表/}).getAttribute('href'),
        'https://medvault.test/questionnaire/list');
      if (screenshots) await page.screenshot({path:path.join(screenshots,role+'-first.png')});
      await page.goto(origin + '/medical/app/' + home);
      await page.getByText('示例患者 · 步行训练').waitFor();
      await page.setViewportSize({width:390,height:844});
    }
    if (role === 'health_manager') await checkTherapistShortcuts(page, screenshots);
    if (tabs) {
      const nav = page.getByRole('navigation', { name: '角色导航' });
      const clinical = role === 'doctor' || role === 'health_manager';
      if (clinical) {
        await page.setViewportSize({width:320,height:844});
        await page.goto(origin + '/medical/app/' + home + '/communications');
        const communicationTitle = page.getByRole('main').getByRole('heading',{name:'医患沟通',exact:true});
        await communicationTitle.waitFor();
        assert.equal(await communicationTitle.evaluate(el => getComputedStyle(el).position), 'absolute');
        assert.equal(await page.getByRole('navigation',{name:'患者导航'}).getByRole('link',{name:'患者工作区'}).count(),1);
        await page.goto(origin + '/medical/app/rehab-progress');
        const reportTitle = page.getByRole('main').getByRole('heading',{name:'康复报告',exact:true});
        await reportTitle.waitFor();
        assert.equal(await reportTitle.evaluate(el => getComputedStyle(el).position), 'absolute');
        await page.setViewportSize({width:390,height:844});
        await nav.getByRole('link',{name:'工作台',exact:true}).click();
        await page.getByText('示例患者 · 步行训练').waitFor();
        const row = await page.getByText('示例患者 · 步行训练').boundingBox();
        assert.ok(row && row.y+row.height < 785, 'training row above bottom navigation');
        assert.equal(await page.getByRole('region',{name:'常用业务'}).count(),0);
        assert.equal(await page.getByRole('main').getByRole('link',{name:'全部功能',exact:true}).count(),0);
        await nav.getByRole('link',{name:'发现',exact:true}).press('Enter');
        const tools = page.getByRole('navigation',{name:'发现',exact:true});
        await tools.waitFor();
        assert.equal(await nav.locator('[aria-current=page]').textContent(),'发现');
        assert.equal(new URL(page.url()).pathname, '/medical/app/'+home+'/discover');
        assert.equal(await tools.locator('a[aria-label$="快捷入口"]').count(),0);
        assert.deepEqual(await tools.locator('section h2').allTextContents(),['专业资源','科研与质控']);
        const finder = page.getByRole('searchbox',{name:'搜索菜单'});
        for (const [term,target] of [['ICF',home+'/icf'],['病历',home+'/health-records?entry=chart'],
          ['数据监测',home+'/monitoring'],['患者设备',home+'/devices'],['患者操作台',home+'/clinical'],
          ['医患沟通',home+'/communications'],['方案','rehab-plans'],['训练推荐','exercise-recommendations'],
          ['随访管理',home+'/follow-ups'],['问卷填报',home+'/form-fill'],['训练核验',home+'/tasks?queue=training']]) {
          await finder.fill(term);
          await page.locator('nav[aria-label="菜单搜索结果"] a[href="/medical/app/'+target+'"]').waitFor();
        }
        await page.getByRole('navigation',{name:'菜单搜索结果'}).getByRole('link',{name:'训练核验'}).press('Enter');
        await page.getByRole('navigation',{name:'任务分类'}).getByRole('link',{name:'训练核验',current:'page'}).waitFor();
        assert.equal(await nav.locator('[aria-current=page]').textContent(),'工作台');
        await page.goBack();
        await finder.waitFor();
        assert.equal(await finder.inputValue(),'训练核验');
        for (const term of ['定时报表','知情同意','知识中心','医学内容审核']) {
          await finder.fill(term);
          assert.equal(await page.getByRole('navigation',{name:'菜单搜索结果'}).getByRole('link').count(),role==='doctor'?1:0);
        }
        await nav.getByRole('link',{name:'患者',exact:true}).click();
        const lists = page.getByRole('navigation',{name:'跨患者管理'});
        await lists.waitFor();
        assert.deepEqual(await lists.getByRole('link').allTextContents(),role==='doctor'?['随访管理','问卷填报','文档与知情同意']:['随访管理','问卷填报']);
        for (const [name, target] of [['医患沟通','communications'],['患者工作区','clinical']]) {
          const link = page.getByRole('main').getByRole('link',{name, exact:true});
          assert.equal(await link.getAttribute('href'), '/medical/app/'+home+'/'+target);
        }
        if (screenshots) await page.screenshot({path:path.join(screenshots,role+'-directory-390.png')});
        const messages = origin + '/medical/app/' + home + '/communications';
        const sent = [];
        await page.route('**/api/communications/contacts', r => r.fulfill({json:[
          {id:'entity', patient_id:'other', name:'其他患者', role:'patient'},
          {id:'account', patient_id:'entity', name:'目标患者', role:'patient'},
        ]}));
        await page.route('**/api/communications/authorized-conversations', r => {
          sent.push(r.request().postDataJSON().participant_id);
          return r.fulfill({json:{id:'a'.repeat(24)}});
        });
        await page.goto(messages + '/unknown?conversation=' + 'b'.repeat(24));
        const dialog = page.getByRole('dialog');
        await dialog.getByText('该患者暂无可用的授权联系账号。').waitFor();
        await page.keyboard.press('Escape');
        await page.waitForURL(messages);
        await page.goto(messages + '/entity');
        await dialog.getByText('目标患者').waitFor();
        assert.equal(await dialog.getByText('其他患者').count(), 0);
        assert.deepEqual(sent, []);
        if (screenshots) await page.screenshot({path:path.join(screenshots,role+'-contact-390.png')});
        await dialog.getByText('目标患者').click();
        await page.waitForURL('**/*?conversation=' + 'a'.repeat(24));
        assert.deepEqual(sent,['account']);
        const workspace = page.getByRole('navigation',{name:'患者导航'}).getByRole('link',{name:'患者工作区'});
        assert.equal(await workspace.getAttribute('href'), '/medical/app/'+home+'/clinical?patientId=entity');
        if (role === 'doctor') {
          await page.setViewportSize({width:1440,height:960});
          await page.goto(origin + '/medical/app/doctor/knowledge');
          const row = page.getByRole('navigation',{name:'当前位置'}).locator('..');
          const title = page.getByRole('heading',{name:'知识中心',exact:true});
          await title.waitFor();
          assert.ok(Math.abs((await row.boundingBox()).x - (await title.boundingBox()).x) < 2,
            'knowledge breadcrumb follows the reading frame');
          await page.setViewportSize({width:390,height:844});
        }
        await nav.getByRole('link',{name:'工作台'}).click();
      }
      const route = clinical ? home + '/tasks' : 'patient/todos';
      if (!clinical) {
        const knee = {_id:'e'.repeat(24), name:'坐位伸膝', created_at:'2026-01-02', description:'伸膝动作示范', instructions:['查看示范'],
          body_part:'knee', difficulty:'Easy', video_url:'/api/rehabilitation/exercises/media/'+'e'.repeat(32)+'.mp4', sets:1, repetitions:3, duration_minutes:2};
        const shoulder = {...knee, _id:'f'.repeat(24),name:'肩部绕环',created_at:'2026-02-02',body_part:'shoulder',difficulty:'medium',video_url:null};
        let unavailable = true, clinic = [];
        await page.route('**/api/rehabilitation/exercises/list', r => unavailable
          ? r.fulfill({status:503,json:{}}) : r.fulfill({json:clinic}));
        await page.route('**/api/rehabilitation/exercises/'+knee._id, r => r.fulfill({json:knee}));
        await nav.getByRole('link',{name:'发现'}).click();
        const library = page.getByRole('navigation',{name:'发现',exact:true});
        await library.getByText('练习库暂时无法读取').waitFor();
        const seated = library.getByRole('button',{name:/坐姿转头/});
        await seated.waitFor();
        unavailable = false;
        await library.getByRole('button',{name:'重试'}).press('Enter');
        await library.getByText('正在读取院内练习…').waitFor({state:'hidden'});
        await library.getByText('8 个动作').waitFor();
        assert.equal(await library.getByRole('link').count(), 0);
        assert.equal(await library.getByRole('button',{name:'只看视频'}).count(), 0);
        for (const width of [320,1440,390]) {
          await page.setViewportSize({width,height:844});
          await page.locator(width === 1440 ? 'header nav' : '[data-role-dock]').first().waitFor();
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          if (screenshots) await page.screenshot({path:path.join(screenshots,'discover-public-'+width+'.png'),animations:'disabled'});
        }
        await seated.press('Enter');
        const guide = page.getByRole('dialog',{name:'坐姿转头'});
        assert.equal(await guide.getByRole('link',{name:/NHS/}).getAttribute('href'),'https://www.nhs.uk/live-well/exercise/sitting-exercises/');
        assert.equal(await guide.locator('video').count(),0);
        await guide.evaluate(el=>Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished)));
        if (screenshots) await page.screenshot({path:path.join(screenshots,'discover-guide.png'),animations:'disabled'});
        await page.keyboard.press('Escape');
        await guide.waitFor({state:'hidden'});
        assert.ok(await seated.evaluate(el=>el===document.activeElement));
        await library.getByRole('button',{name:'平衡',exact:true}).press('Enter');
        await library.getByText('侧向并步').waitFor();
        assert.equal(await seated.count(),0);
        await library.getByRole('button',{name:'清除筛选'}).press('Enter');
        clinic = [knee, shoulder];
        await nav.getByRole('link',{name:'我的',exact:true}).click();
        await page.getByRole('navigation',{name:'个人健康与服务'}).waitFor();
        await nav.getByRole('link',{name:'发现'}).click();
        const firstExercise = library.getByRole('link',{name:/坐位伸膝/});
        await firstExercise.waitFor();
        for (const width of [320,390,1440]) {
          await page.setViewportSize({width,height:844});
          await page.locator(width === 1440 ? 'header nav' : '[data-role-dock]').first().waitFor();
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          if (screenshots) await page.screenshot({path:path.join(screenshots,'discover-'+width+'.png'),animations:'disabled'});
        }
        await page.setViewportSize({width:390,height:844});
        await library.getByRole('region', { name: '按部位浏览' }).waitFor();
        await library.getByRole('button',{name:'最新优先'}).press('Enter');
        assert.match(await library.getByRole('link').first().innerText(), /肩部绕环/);
        await library.getByRole('button',{name:'最新优先'}).press('Enter');
        await library.getByRole('button',{name:'只看视频'}).press('Enter');
        assert.equal(await library.getByRole('link').count(),1);
        assert.equal(await seated.count(),0);
        await library.getByRole('button',{name:'清除筛选'}).press('Enter');
        await library.getByRole('combobox',{name:/身体部位/}).click();
        await page.getByRole('option',{name:'膝盖'}).click();
        await library.getByRole('combobox',{name:/难度/}).click();
        await page.getByRole('option',{name:'简单'}).click();
        assert.equal(await library.getByRole('link').count(),1);
        await firstExercise.press('Enter');
        await page.getByRole('heading',{name:knee.name}).waitFor();
        await page.getByRole('button',{name:'观看演示视频'}).click();
        assert.equal(await page.getByRole('dialog').locator('video').getAttribute('src'),'/medical'+knee.video_url);
        await page.keyboard.press('Escape');
        await page.getByRole('dialog').waitFor({state:'hidden'});
        await page.getByRole('button',{name:'返回练习列表'}).press('Enter');
        await firstExercise.waitFor();
        assert.equal(await library.getByRole('combobox',{name:/身体部位/}).textContent(),'膝盖');
        await page.waitForFunction(()=>document.activeElement?.matches('main a[href*="/exercises/"]'));
        const finder = page.getByRole('searchbox',{name:'搜索菜单'});
        await finder.fill('设备');
        await page.getByRole('link',{name:/我的设备/}).waitFor();
        if (screenshots) await page.screenshot({path:path.join(screenshots,'discover-tools.png')});
        await finder.press('Escape');
        assert.equal(await library.getByRole('combobox',{name:/身体部位/}).textContent(),'膝盖');
        await finder.fill('肩部');
        await page.getByRole('button',{name:'清除筛选'}).click();
        assert.equal(await finder.inputValue(),'肩部');
        await page.getByRole('link',{name:/肩部绕环/}).waitFor();
        await finder.fill('康复历程');
        await page.getByRole('link',{name:/健康档案/}).press('Enter');
        await page.getByRole('navigation',{name:'个人资料与报告'}).waitFor();
        if (screenshots) await page.screenshot({path:path.join(screenshots,'files-390.png')});
        await page.getByRole('button',{name:'返回上一页'}).press('Enter');
        await finder.waitFor();
        assert.equal(await finder.inputValue(),'康复历程');
        await finder.press('Escape');
        await page.getByRole('heading',{name:'康复练习库'}).waitFor();
        await page.getByRole('button',{name:'通知中心'}).waitFor();
        assert.equal(await page.locator('main a[href$="/patient/clinical"]').count(),0);
        await nav.getByRole('link',{name:'我的'}).click();
        await page.getByRole('navigation',{name:'个人健康与服务'}).waitFor();
        await checkMobileDirectoryColumns(page);
        if (screenshots) await page.screenshot({path:path.join(screenshots,'my-390.png')});
        await page.getByRole('link',{name:'知情同意文档',exact:true}).press('Enter');
        await page.getByText('待签署',{exact:true}).waitFor();
        assert.equal(await nav.locator('[aria-current=page]').textContent(),'我的');
        assert.equal(await page.getByRole('link',{name:/康复训练知情同意书/}).getAttribute('href'),'/medical/app/patient/documents/first');
        if (screenshots) await page.screenshot({path:path.join(screenshots,'documents-390.png')});
        await nav.getByRole('link',{name:'我的'}).click();
        await page.getByRole('link',{name:'我的问卷',exact:true}).click();
        await page.getByRole('heading',{name:'我的问卷',exact:true}).waitFor();
        await page.getByRole('link',{name:'查看任务',exact:true}).waitFor();
        assert.equal(await page.locator('header').getByText('我的问卷',{exact:true}).count(),1);
        assert.equal(await page.getByRole('heading',{name:'我的问卷',exact:true}).evaluate(el => getComputedStyle(el).position),'absolute',
          'the duplicate mobile title is still available to assistive technology');
        if (screenshots) await page.screenshot({path:path.join(screenshots,'questionnaires-390.png')});
        await page.setViewportSize({width:1440,height:960});
        const row = page.getByRole('navigation',{name:'当前位置'}).locator('..');
        const title = page.getByRole('heading',{name:'我的问卷',exact:true});
        await row.waitFor();
        assert.ok(Math.abs((await row.boundingBox()).x - (await title.boundingBox()).x) < 2,
          'questionnaire breadcrumb follows the page frame');
        for (const [route, frameSelector] of [
          ['patient/follow-ups', 'main > .MuiBox-root > .MuiPaper-root'],
          ['patient/education', 'main > .MuiBox-root > .MuiPaper-root'],
          ['patient/todos', 'main > .MuiBox-root > .MuiPaper-root'],
          ['patient/health-status', 'main > .MuiBox-root > .MuiPaper-root'],
          ['patient/assistant', 'main > [data-role-outlet] > .MuiBox-root'],
          ['exercise-recommendations', 'main > .MuiStack-root'],
        ]) {
          await page.goto(origin + '/medical/app/' + route);
          const frame = page.locator(frameSelector).first();
          await frame.waitFor();
          const current = page.getByRole('navigation',{name:'当前位置'}).locator('..');
          assert.ok(Math.abs((await current.boundingBox()).x - (await frame.boundingBox()).x) < 2,
            route + ' breadcrumb follows the outer frame');
        }
        await page.setViewportSize({width:390,height:844});
        await nav.getByRole('link',{name:'康复'}).click();
        await page.getByRole('heading',{name:'患者首页'}).waitFor();
        await page.getByRole('button',{name:'通知中心'}).waitFor();
        assert.equal(await page.getByRole('main').getByRole('link',{name:'通知',exact:true}).count(),0);
      }
      await page.getByRole('main').getByRole('link',{name:clinical ? '全部任务' : '全部待办', exact:true}).click();
      await page.waitForURL('**/medical/app/' + route);
      assert.equal(await nav.locator('[aria-current=page]').textContent(), clinical ? '工作台' : '康复');
      if (clinical) {
        await page.getByText('待办加载失败，请刷新重试。').waitFor();
        inboxFails=false;
        await page.getByRole('button',{name:'刷新待办'}).press('Enter');
        await page.getByText('领取 30 分钟').waitFor();
        assert.equal(await page.getByText('打开方案',{exact:true}).getAttribute('href'),'/medical/app/rehab-plans?patientId=patient-a&planId=plan-a');
        const stages = page.getByRole('group', { name: '待核对环节' });
        assert.equal(await stages.getByRole('link',{name:'训练执行'}).getAttribute('href'), '/medical/app/rehab-plans?patientId=patient-a&planId=plan-a&stage=progress');
        assert.equal(await stages.getByRole('link',{name:'随访安排'}).getAttribute('href'), '/medical/app/rehab-plans?patientId=patient-a&planId=plan-a&stage=followup');
        for (const width of [1440,390,320]) {
          await page.setViewportSize({width,height:width===1440?960:844});
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          if (width === 1440) {
            const crumb = page.getByRole('main').getByRole('button',{name:'返回上一页'}).first();
            const frame = page.locator('main > .MuiBox-root > .MuiStack-root');
            assert.ok(Math.abs((await crumb.boundingBox()).x - (await frame.boundingBox()).x) < 2,
              'task back/breadcrumb row follows the outer frame');
          }
          if (screenshots) await page.screenshot({path:path.join(screenshots, role+'-tasks-'+width+'.png'),animations:'disabled'});
        }
        await page.getByRole('button', {name:'查看全部分类'}).press('Enter');
        const allCategories = page.getByRole('navigation',{name:'任务分类'});
        assert.equal(await allCategories.getByRole('link').count(),7);
        assert.ok(await allCategories.evaluate(el => el.scrollWidth <= el.clientWidth));
        assert.equal(await allCategories.locator('[aria-current="page"]').textContent(), '疗程跟踪');
        await page.getByRole('button', {name:'收起分类'}).press('Enter');
        await page.getByText('领取 30 分钟').press('Enter');
        await page.getByText('释放待办').waitFor();
        assert.equal(await page.evaluate(()=>document.activeElement.textContent), '释放待办');
        await page.keyboard.press('Enter');
        await page.getByText('领取 30 分钟').waitFor();
        await page.getByText('领取 30 分钟').press('Enter');
        await page.getByText(/领取状态或依据可能已变化/).waitFor();
        await page.getByText(/领取人：演示同事/).waitFor();
        assert.equal(await page.getByRole('button',{name:/领取 30 分钟|释放待办/}).count(),0);
        colleague=false;
        const categories=page.getByRole('navigation',{name:'任务分类'});
        await categories.getByText('随访处理').click();
        assert.equal(await page.getByRole('link',{name:'随访准备助手'}).getAttribute('href'),'/medical/app/agents/builtin-followup');
        await page.getByText('暂无待审阅或逾期随访。').waitFor();
        await categories.getByRole('link',{name:'随访审阅'}).click();
        await categories.getByRole('link',{name:'随访审阅',current:'page'}).waitFor();
        assert.equal(new URL(page.url()).search,'?queue=in_review');
        assert.equal(await categories.getByRole('link').count(),7);
        await page.getByText('暂无待审阅随访。').waitFor();
        await categories.getByRole('link',{name:'逾期跟进'}).click();
        await categories.getByRole('link',{name:'逾期跟进',current:'page'}).waitFor();
        assert.equal(new URL(page.url()).search,'?queue=overdue');
        assert.equal(await categories.getByRole('link').count(),7);
        await page.getByText('暂无逾期随访。').waitFor();
        await categories.getByText('监测预警').click();
        await page.getByText('暂无待处置预警。').waitFor();
        await categories.getByText('疗程跟踪').click();
        await page.getByText('领取 30 分钟').waitFor();
        await categories.getByText('训练核验').click();
        assert.equal(await page.getByRole('link',{name:'训练反馈助手'}).getAttribute('href'),'/medical/app/agents/builtin-training');
        await page.getByText('示例患者 · 步行训练').waitFor();
        await page.reload();
        await page.getByText('示例患者 · 步行训练').waitFor();
        await page.goBack();
        await page.getByText('领取 30 分钟').waitFor();
      }
      await nav.getByRole('link', { name: clinical ? '工作台' : '康复', exact: true }).click();
      await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    }
    const mobile = await browser.newPage({ isMobile: true, hasTouch: true, viewport: {width: 390, height: 844} });
    roleTest.after(() => mobile.close());
    mobile.on('pageerror', error => errors.push(error.message));
    await mobile.route('**/*', respond);
    await page.setViewportSize({width: 1440, height: 960});
    await Promise.all([page, mobile].map(p => p.emulateMedia({reducedMotion:'reduce'})));
    const typeBaseline = new Map();
    for (const theme of ['light', 'dark']) {
      for (const palette of ['professional', 'peach', 'candy']) {
        display = { theme, palette };
        await Promise.all([page, mobile].map(async p => {
          const label = [role, theme, palette, p.viewportSize().width].join('-');
          await p.goto(origin + '/medical/app/' + home);
          await p.waitForSelector('html[data-theme="' + theme + '"][data-palette="' + palette + '"]');
          await p.getByRole('main').getByRole('heading', {name:heading,exact:true}).waitFor();
          await p.evaluate(() => document.fonts.ready);
          const scene = p.locator('[data-workspace-lead="' + role + '"] img');
          const loaded = await scene.evaluate(async img => {
            await img.decode();
            const title = img.parentElement.querySelector('h1').getBoundingClientRect();
            const art = img.getBoundingClientRect();
            return img.alt === '' && img.naturalWidth > 0 && art.width > 0 && title.right <= art.left + 1;
          });
          assert.ok(loaded,label+' decorative scene fits beside title');
          const control = p.locator('main .MuiButton-containedPrimary').first();
          if (tabs && p === page) await control.hover();
          if (tabs && p === mobile) {
            await p.locator('nav [aria-current=page]').tap();
            assert.ok((await control.boundingBox()).height >= 44, label + ' touch height');
          }
          // Sample the final palette, not an intermediate CSS transition frame.
          if (!tabs && p === page) await p.locator('header nav a[aria-current=page]').evaluate(
            el => Promise.allSettled(el.getAnimations().map(animation => animation.finished)));
          const state = await p.evaluate(() => {
            const css = selector => {
              const el = document.querySelector(selector);
              if (!el) return null;
              const style = getComputedStyle(el);
              return [style.color, style.backgroundColor];
            };
            return {
              typography: ['main h1','main h2','main .MuiTypography-body2','main .MuiButton-containedPrimary'].map(selector => {
                const el = document.querySelector(selector);
                if (!el) return null;
                const {fontSize,fontWeight,lineHeight} = getComputedStyle(el);
                return [fontSize,fontWeight,lineHeight];
              }),
              overflow: document.documentElement.scrollWidth - innerWidth,
              primary: css('main .MuiButton-containedPrimary'),
              selected: css('header nav a[aria-current=page]'),
              accent: getComputedStyle(document.documentElement).getPropertyValue('--rehab-nav-ink').trim(),
            };
          });
          assert.equal(state.overflow, 0, label);
          assert.deepEqual(state.typography[0].slice(0,2), [p===mobile?'28px':'32px','700'],label);
          if (typeBaseline.has(p)) assert.deepEqual(state.typography,typeBaseline.get(p),label+' must not resize text');
          else typeBaseline.set(p,state.typography);
          if (tabs) assert.ok(contrast(...state.primary) >= 4.5, label + ': ' + state.primary);
          else if (p === page) {
            assert.ok(state.accent.startsWith('#'));
            assert.equal(state.selected[0], 'rgb(' + state.accent.slice(1).match(/../g).map(n=>parseInt(n,16)).join(', ') + ')');
            assert.ok(contrast(...state.selected) >= 4.5);
          }
          if (process.env.REHAB_DESIGN_SHOTS) await p.screenshot({
            path: path.join(process.env.REHAB_DESIGN_SHOTS, label + '.png'), animations:'disabled',
          });
        }));
      }
    }
    await mobile.evaluate(()=>document.documentElement.style.fontSize='200%');
    await mobile.waitForFunction(()=>getComputedStyle(document.querySelector('main h1')).fontSize==='56px');
    await mobile.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const zoom = await mobile.evaluate(()=>({
      overflow:document.documentElement.scrollWidth-innerWidth,
      header:document.querySelector('header.MuiAppBar-root').getBoundingClientRect().bottom,
      title:document.querySelector('main h1').getBoundingClientRect().top,
    }));
    assert.equal(zoom.overflow,0,role);
    assert.ok(zoom.title >= zoom.header, role+' title under header');
    if (tabs) {
      await mobile.setViewportSize({width:320,height:844});
      const lines = await mobile.locator('[data-role-dock] a > span').evaluateAll(items =>
        items.map(item => item.getBoundingClientRect().height / parseFloat(getComputedStyle(item).lineHeight)));
      assert.ok(lines.length === tabs.length && lines.every(count => count <= 1.05), role+' single-line dock at 200%');
      await mobile.setViewportSize({width:390,height:844});
    }
    await mobile.evaluate(()=>document.documentElement.style.removeProperty('font-size'));
    if (role === 'patient') {
      await checkPlanEntry(mobile, home);
    } else {
      if (role === 'doctor') {
        const review = mobile.getByRole('navigation', {name:'临床核对'});
        await review.getByRole('link', {name:'训练核验'}).tap();
        await mobile.waitForURL('**/doctor/tasks?queue=training');
        await checkAssessmentEntry(mobile);
      }
      if (role === 'health_manager') {
        const day = await mobile.evaluate(() => new Date().toLocaleDateString('sv-SE'));
        await mobile.getByRole('link', {name:'今日随访'}).tap();
        await mobile.waitForURL('**/health-manager/follow-ups?start=' + day + '&end=' + day);
      }
      await checkDirectoryEntry(mobile, role, home);
    }
    await page.goto(origin + '/medical/app/' + home);
    const back = page.getByRole('button', {name:'返回上一页', exact:true});
    if (role === 'doctor' || role === 'health_manager') {
      const dock = page.getByRole('navigation',{name:'角色导航'});
      await dock.getByRole('link',{name:'发现'}).press('Enter');
      const directory = page.getByRole('navigation',{name:'发现',exact:true});
      const targetPath = '/medical/app/exercises';
      const shortcut = directory.getByRole('link',{name:'练习库'});
      await shortcut.press('Enter');
      await page.waitForURL(origin + targetPath);
      assert.equal(await dock.locator('[aria-current=page]').textContent(),'发现');
      await back.press('Enter');
      await page.waitForURL(origin + '/medical/app/' + home + '/discover');
      await shortcut.waitFor();
      await page.waitForFunction(path => document.activeElement?.getAttribute('href') === path, targetPath);
      await dock.getByRole('link',{name:'工作台'}).click();
      // While queues load, temporary "view all" links share these totals' URLs.
      const total = page.getByRole('link',{name:/随访待审/});
      await total.click();
      await back.click();
      await page.waitForFunction(() => document.activeElement?.matches('a') && document.activeElement.textContent.includes('随访待审'));
      const reviewLink = page.locator('main a[href*="feedbackId=review"]');
      await reviewLink.click();
      await page.route('**/training-review-queue**', async route => {
        await new Promise(resolve => setTimeout(resolve, 150));
        await route.fallback();
      }, {times:1});
      await back.click();
      await reviewLink.waitFor();
      await page.waitForFunction(() => document.activeElement?.matches('main a[href*="feedbackId=review"]'));
      // The last business shortcut must remain above the dock after queues settle.
      await page.setViewportSize({width:390,height:844});
      await dock.getByRole('link',{name:'发现'}).click();
      const last = directory.locator('section a[href$="/quality-control"]').last();
      await last.waitFor();
      for (const width of [320,390]) {
        await page.setViewportSize({width,height:844});
        const dimensions = await directory.locator('[data-tool-tile] > span[aria-hidden=true]').evaluateAll(nodes =>
          nodes.map(node => [node.offsetWidth,node.offsetHeight,getComputedStyle(node).borderRadius]));
        assert.ok(dimensions.length && dimensions.every(([w,h,r]) => w === 52 && h === 52 && r === '15px'));
        await checkMobileDirectoryColumns(page);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),width);
        if (screenshots) await page.screenshot({path:path.join(screenshots,role+'-discover-'+width+'.png')});
      }
      await last.click();
      await back.click();
      await last.waitFor();
      await page.waitForFunction(() => {
        const el = document.activeElement;
        const dock = document.querySelector('[data-role-dock]');
        return dock && el?.matches('a[href$="/quality-control"]') &&
          el.getBoundingClientRect().bottom <= dock.getBoundingClientRect().top;
      });
      await page.setViewportSize({width:1440,height:960});
      // Wait for the desktop navigation to replace the mobile dock before pressing Enter.
      await page.locator('header').getByRole('link',{name:'我的',exact:true}).waitFor();
    }
    await page.getByRole('link', {name:role === 'patient' ? '发现' : '我的',exact:true}).press('Enter');
    const staff = role === 'doctor' || role === 'health_manager';
    const openTools = async () => {
      if (staff) await page.getByRole('navigation',{name:'角色导航'}).getByRole('link',{name:'发现'}).press('Enter');
    };
    if (staff) {
      await page.getByRole('button',{name:'个人资料'}).waitFor();
      const work = page.getByRole('navigation',{name:'我的工作'});
      assert.deepEqual(await work.getByRole('link').allTextContents(),role==='doctor'?['数据统计','定时报表']:['数据统计']);
      assert.equal(await page.locator('main a[href$="/discover"]').count(),0);
      await work.getByRole('link',{name:'数据统计'}).press('Enter');
      await page.waitForURL('**/'+home+'/statistics');
      assert.equal(await page.locator('nav[aria-label="角色导航"] [aria-current]').innerText(),'我的');
      await back.press('Enter');
      await work.waitFor();
      if (screenshots) await page.screenshot({path:path.join(screenshots,role+'-profile.png')});
    }
    await openTools();
    const hub = page.getByRole('navigation', {name:role === 'admin'?'全部功能':'发现',exact:true});
    const collections = page.getByRole('navigation',{name:'个人健康与服务'});
    await hub.waitFor();
    if (role === 'patient') {
      await page.setViewportSize({width:390,height:844});
      await page.getByRole('link',{name:'我的',exact:true}).click();
      const consent = collections.getByRole('link',{name:'知情同意文档',exact:true});
      const lines = await consent.getByText("知情同意文档",{exact:true}).evaluate(element => {
        const node = Array.from(element.childNodes).find(item => item.nodeType === Node.TEXT_NODE && item.textContent.includes('知情同意文档'));
        if (!node) return 0;
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getClientRects().length;
      });
      assert.equal(lines, 1, '知情同意文档在常用手机宽度下完整展示');
    }
    assert.equal(await page.locator('.MuiDrawer-root').count(), 0);
    const tiles = (role === 'patient' ? collections : hub).locator('section a');
    const links = await tiles.evaluateAll(nodes => nodes.map(a => ({
      path:a.pathname, icon:!!a.querySelector('svg'), title:a.textContent.trim(),
    })));
    assert.equal(new Set(links.map(item=>item.path)).size,links.length);
    assert.equal(links.some(item=>item.path.endsWith('/knowledge')), role === 'doctor');
    if (staff) assert.deepEqual(links.map(item=>item.title),role === 'doctor'
      ? ['练习库','智能问答','知识中心','质量监管','联邦研究','医学内容审核登记']
      : ['练习库','智能问答','质量监管','联邦研究']);
    if (screenshots) await page.screenshot({path:path.join(screenshots,role+'-tools.png')});
    assert.ok(links.every(item => item.icon && item.title));
    if (role === 'patient') {
      assert.deepEqual(links.map(item=>item.title),['健康档案','健康指标与预警','日常记录','数据统计','我的设备',
        '康复方案','康复报告','我的随访','健康教育','我的问卷','知情同意文档','机构服务包']);
      await page.getByRole('link',{name:'康复',exact:true}).waitFor();
    } else if (!staff) assert.ok(links.some(item => item.path === '/medical/app/' + home));
    for (const [other, {home:root}] of Object.entries(roles)) {
      const prefix = '/medical/app/' + root.split('/')[0] + '/';
      assert.equal(links.some(item => item.path.startsWith(prefix)), role === other && role !== 'health_manager', role + ' sees ' + prefix);
    }
    if (role === 'admin') {
      // The admin desk also opens a tab with the same href as this tile.
      const tile = hub.locator('section a[href="/medical/app/admin/patient-links"]');
      await tile.click();
      await back.click();
      await tile.waitFor();
      await page.waitForFunction(() => document.activeElement?.matches('main section a[href="/medical/app/admin/patient-links"]'));
    }
    await page.setViewportSize({width:320,height:850});
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (role === 'patient') await page.getByRole('link',{name:'发现',exact:true}).click();
    const search = page.getByRole('searchbox',{name:'搜索菜单'});
    const [term,target] = role === 'patient' ? ['打卡','/rehab-plans?action=training'] :
      role === 'admin' ? ['关联账号','/admin/patient-links'] : ['复评','/rehab-assessment'];
    const directoryUrl = page.url();
    const result = page.locator('nav[aria-label="菜单搜索结果"] a[href="/medical/app'+target+'"]');
    await search.fill(term);
    await result.press('Enter');
    await back.press('Enter');
    await page.waitForURL(directoryUrl);
    await result.waitFor();
    assert.equal(await search.inputValue(),term);
    await page.waitForFunction(() => document.activeElement?.matches('nav[aria-label="菜单搜索结果"] a'));
    await page.goForward();
    await back.click();
    await result.waitFor();
    if (staff) {
      assert.equal(await back.count(),0);
      await page.getByRole('link',{name:'我的',exact:true}).click();
      await page.waitForURL(origin + '/medical/app/profile');
      await openTools();
      await hub.waitFor();
      assert.equal(await search.inputValue(),'');
      await search.fill(term);
    }
    await search.press('Escape');
    await hub.waitFor();
    await search.fill('不存在的菜单项');
    await page.getByText('没有匹配的功能').waitFor();
    await page.getByRole('button',{name:'清除搜索'}).press('Enter');
    await hub.waitFor();
    // A workspace icon is not a dock change, even if both link to the same tab.
    const icon = role === 'patient' ? 'patient/communications' : home;
    if (tabs) {
      await search.fill(staff ? '工作台' : '医患沟通');
      await page.locator('main a[href="/medical/app/'+icon+'"]').click();
    } else await hub.locator('section a[href="/medical/app/'+icon+'"]').click();
    await page.waitForURL(origin+'/medical/app/'+icon);
    await back.click();
    if (tabs) {
      await search.waitFor();
      assert.equal(await search.inputValue(),staff ? '工作台' : '医患沟通');
      await search.press('Escape');
    }
    await hub.waitFor();
    if (role === 'patient') {
      const nav = page.getByRole('navigation',{name:'角色导航'});
      await nav.getByRole('link',{name:'联系'}).click();
      await page.waitForURL(origin+'/medical/app/'+icon);
      assert.equal(await back.count(),0);
    }
    if (role !== 'admin') await page.getByRole('link',{name:'我的',exact:true}).click();
    await page.getByRole('button',{name:'个人资料',exact:true}).press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'profile-details');
    assert.equal(await hub.count(), 0);
    await page.getByRole('button', {name: tabs ? '返回上一页' : '我的', exact: true}).press('Enter');
    if (role === 'patient') await page.getByRole('link',{name:'发现',exact:true}).click();
    await openTools();
    if (tabs) {
      await search.fill('首页');
      await page.locator('main a[href="/medical/app/'+home+'"]').click();
    } else await hub.locator('section a[href="/medical/app/' + home + '"]').click();
    await page.waitForURL('**/medical/app/' + home);
    await page.waitForFunction(() => window.scrollY === 0, null, {timeout:2000});
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.getByRole('link',{name:role === 'patient' ? '发现' : '我的',exact:true}).click();
    await openTools();
    await hub.waitFor();
    await page.waitForFunction(() => window.scrollY === 0, null, {timeout:2000});
    // The account actions move to Profile below md; desktop keeps a keyboard menu.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin + '/medical/app/profile');
    const header = page.locator('header.MuiAppBar-root');
    await header.getByRole('button', { name: '通知中心' }).waitFor();
    assert.equal(await header.locator('[aria-controls="account-menu"]').count(), 0);
    const profile = page.getByRole('main');
    await profile.getByRole('button', { name: '切换至英文' }).waitFor();
    await profile.getByRole('button', { name: '退出登录' }).waitFor();
    if (tabs) {
      await page.setViewportSize({width:320,height:730});
      await page.evaluate(()=>document.documentElement.style.fontSize='125%');
      const logout = profile.getByRole('button',{name:'退出登录'});
      await page.evaluate(()=>document.fonts.ready);
      await page.evaluate(async () => {
        await new Promise(requestAnimationFrame);
        await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getTiming().iterations)).map(a => a.finished));
      });
      await logout.focus();
      await page.evaluate(()=>window.scrollTo({top:document.body.scrollHeight,behavior:'instant'}));
      await page.waitForFunction(()=>document.activeElement.textContent.includes('退出登录') &&
        document.activeElement.getBoundingClientRect().bottom <= document.querySelector('[data-role-dock]').getBoundingClientRect().top);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      if (screenshots) await page.screenshot({path:path.join(screenshots,role+'-my-zoom-320.png')});
      const bottom = await logout.boundingBox();
      assert.ok(bottom.y + bottom.height <= (await page.locator('[data-role-dock]').boundingBox()).y);
      await page.evaluate(()=>document.documentElement.style.fontSize='');
      await page.setViewportSize({width:390,height:844});
    }
    if (tabs) {
      await profile.getByRole('button', { name: '个人资料' }).click();
      await header.getByRole('button', { name: '返回上一页' }).press('Enter');
      await profile.getByRole('button', { name: '个人资料' }).waitFor();
    }
    if (staff) {
      // A fresh deep link must not take Back across the page-load boundary.
      await page.goto(origin + '/medical/app/' + home + '?view=tools');
      await header.getByRole('link',{name:'返回工作台'}).click();
      await page.waitForURL(origin + '/medical/app/' + home);
    }
    display = { theme: 'light', language: 'en-US' };
    await page.goto(origin + '/medical/app/' + home);
    await header.getByRole('button', { name: 'Notifications' }).waitFor();
    for (const width of [360, 600, 899, 900, 960]) {
      await page.setViewportSize({ width, height: 390 });
      await page.waitForFunction(desktop =>
        !!document.querySelector('header [aria-controls="account-menu"]') === desktop, width >= 900);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const bar = await header.evaluate(el => ({
        height: el.offsetHeight, excess: el.scrollWidth - el.clientWidth,
        inset: parseFloat(getComputedStyle(document.querySelector('main')).paddingTop),
      }));
      assert.ok(bar.height <= 65 && bar.excess <= 0 && bar.inset >= bar.height,
        JSON.stringify({ role, width, bar }));
    }
    assert.deepEqual(errors, []);
  })));
});

async function checkTherapistShortcuts(page, screenshots) {
  const grid = page.getByRole('navigation', { name: '治疗师常用功能' });
  const links = grid.getByRole('link');
  assert.deepEqual(await links.allTextContents(), ['管理患者', '随访', '指导训练', '患教资料']);
  for (const width of [1440, 320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const boxes = await links.evaluateAll(items => items.map(el => ({
      y: el.querySelector('svg').getBoundingClientRect().top,
      fits: el.scrollWidth <= el.clientWidth && el.clientWidth >= 44 && el.clientHeight >= 44,
    })));
    assert.ok(boxes.every(box => box.fits && box.y === boxes[0].y));
    if (screenshots && width === 320) await page.screenshot({path:path.join(screenshots,'health_manager-320.png')});
  }
  const patients = '**/api/health-managers/patients?*';
  const education = '**/api/clinical/education';
  const plans = '**/api/rehabilitation/plans?*';
  const id = 'a'.repeat(24);
  await page.route(patients, route => route.fulfill({json:[{id, name:'训练示例患者'}]}));
  await page.route(plans, route => route.fulfill({json:[{_id:'plan', patient_id:id, name:'步行训练示例'}]}));
  let failed = false;
  await page.route(education, route => {
    if (!failed) {
      failed = true;
      return route.fulfill({status:503, json:{}});
    }
    return route.fulfill({json:{courses:[], materials:[{id:'example',title:'训练记录表',body:'记录训练时间'}]}});
  });
  const titles = ['患者列表', '随访管理', '指导训练', '患教资料'];
  const pendingVisits = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith('/followup-workbench') && url.searchParams.getAll('status').length > 1) pendingVisits.push(url.searchParams);
  });
  await links.first().focus();
  for (const [i, name] of titles.entries()) {
    if (i) await page.keyboard.press('Tab');
    assert.ok(await links.nth(i).evaluate(el => el.matches(':focus-visible')));
    await page.keyboard.press('Enter');
    await page.getByRole('main').getByRole('heading', {name, exact:true}).waitFor();
    if (i === 1) {
      await page.getByRole('button', {name:'随访待办', pressed:true}).waitFor();
      await page.waitForFunction(() => performance.getEntriesByType('resource').some(r => r.name.includes('include_appointment_requests=true')));
      assert.deepEqual(pendingVisits.at(-1).getAll('status'), ['awaiting_fill', 'in_review', 'overdue']);
      assert.equal(pendingVisits.at(-1).get('sort_order'), 'asc');
      await page.getByRole('button', {name:'全部随访', exact:true}).click();
      await page.getByRole('button', {name:'全部随访', pressed:true}).waitFor();
      await page.goBack();
    }
    if (i === 2) {
      await page.getByRole('region',{name:'待核验训练'}).getByText('示例患者').first().waitFor();
      await page.getByRole('link',{name:'按患者查找'}).click();
      await page.locator('header.MuiAppBar-root').getByText(name, {exact:true}).waitFor();
      await page.getByRole('region',{name:'授权患者目录'}).getByText('训练示例患者').click();
      await page.getByRole('button',{name:'查看训练反馈与周期'}).waitFor();
      assert.equal(new URL(page.url()).searchParams.get('patientId'), id);
      await page.goBack();
      await page.getByRole('region',{name:'授权患者目录'}).waitFor();
      await page.goBack();
      await page.getByRole('link',{name:'按患者查找'}).waitFor();
    }
    if (i === 3) {
      const library = page.getByRole('region',{name:'宣教资料库'});
      await library.getByRole('button',{name:'重试'}).click();
      await library.getByRole('button',{name:'查看正文'}).click();
      await library.getByText('记录训练时间').waitFor();
      assert.equal(await library.getByRole('button',{name:'分配给当前患者'}).count(), 0);
    }
    if (screenshots) await page.screenshot({path:path.join(screenshots,'therapist-'+i+'.png'),animations:'disabled'});
    await page.goBack();
    await grid.locator('a:focus').waitFor();
    assert.ok(await links.nth(i).evaluate(el => el === document.activeElement));
  }
  for (const pattern of [patients, plans, education]) await page.unroute(pattern);
}

async function checkDirectoryEntry(page, role, home) {
  const directory = {admin:'admin/clinical-patients', doctor:'doctors/patients', health_manager:'health-managers/patients'}[role];
  const route = origin + '/medical/app/' + home + '/clinical';
  let unavailable = true;
  const ids = Array.from({length:7}, (_,i) => String(i + 1).repeat(24));
  await page.route('**/api/' + directory + '?*', request => {
    if (unavailable) return request.fulfill({status:503, json:{}});
    const params = new URL(request.request().url()).searchParams;
    return request.fulfill({json:ids.slice(Number(params.get('skip'))).map(id => ({id,name:'同名患者'}))});
  });
  await page.goto(route);
  const list = page.getByRole('region', {name:'授权患者目录'});
  await list.getByText(/目录暂时无法加载/).waitFor();
  unavailable = false;
  await list.getByRole('button', {name:'重试'}).tap();
  await list.getByText('编号尾号 111111').waitFor();
  assert.equal(await list.getByText('同名患者').count(), 6);
  assert.equal(new URL(page.url()).searchParams.has('patientId'), false);
  await list.getByRole('button', {name:'显示完整编号'}).tap();
  await list.getByText('编号 ' + ids[1]).waitFor();
  await list.getByRole('button', {name:'下一页'}).press('Enter');
  await list.getByText('编号 ' + ids[6]).tap();
  await page.waitForURL('**/clinical?patientId=' + ids[6]);
  await page.goBack();
  await list.getByText('编号尾号 777777').waitFor();
  await list.getByRole('button', {name:'上一页'}).tap();
  await list.getByText('编号尾号 111111').waitFor();
  await list.getByRole('button', {name:'下一页'}).tap();
  await list.getByText('编号尾号 777777').waitFor();
  // The same history entry is reopened by a different account of the same role.
  await page.route('**/api/auth/session', r => r.fulfill({json:{
    authenticated:true, identity_state:'bound', clinical_access:true,
    user:{id:'second-' + role, role, name:'另一账号', is_active:true},
  }}));
  await page.route('**/api/' + directory + '?*', r => {
    const skip = new URL(r.request().url()).searchParams.get('skip');
    return r.fulfill({json:skip === '0' ? [{id:'abcd', name:'另一目录患者'}] : []});
  });
  await page.reload();
  await list.getByText('另一目录患者').waitFor();
  assert.equal(await list.getByText('同名患者').count(), 0);
}

async function checkPlanEntry(page, home) {
  const version = 'a'.repeat(24);
  let completed = false;
  await page.route('**/api/**/todo-center*', r => r.fulfill({json:{items:[], source_errors:[]}}));
  await page.route('**/api/**/my-plans?*', r => r.fulfill({json:{
    items:[{id:'plan',version_id:version,content:{name:'步行耐力训练'},items:[{intervention_type:'exercise'}],
      completion:completed ? {completed_at:'2026-12-01'} : null}],
    status_counts:{active:completed ? 0 : 1,completed:completed ? 1 : 0},total:1,
  }}));
  await page.goto(origin + '/medical/app/' + home);
  const training = page.getByRole('link', {name:'开始训练'});
  await training.waitFor();
  assert.equal(await training.getAttribute('href'), '/medical/app/rehab-plans/plan#patient-feedback');
  assert.equal(await page.getByRole('link',{name:'就此方案提问'}).getAttribute('href'),
    '/medical/app/patient/assistant?version=' + version);
  await page.getByText('暂无待办', { exact: true }).waitFor();
  assert.equal(await page.locator('main section h2').first().innerText(), '当前方案');
  await page.route('**/api/**/todo-center*', r => r.fulfill({json:{
    items:[{type:'questionnaire',status:'pending'}],source_errors:['consent'],
  }}),{times:1});
  await page.reload();
  const retry = page.getByRole('button',{name:'重新读取待办'});
  await retry.waitFor();
  assert.equal(await page.getByText(/你有 1 项健康任务/).count(),0);
  await retry.press('Enter');
  await retry.waitFor({state:'hidden'});
  await page.locator('a[href$="/plan#patient-feedback"]').waitFor();
  assert.equal(await page.getByRole('link',{name:'执行记录',exact:true}).getAttribute('href'),'/medical/app/rehab-plans/plan#execution-history');
  await page.getByRole('link',{name:'发现',exact:true}).click();
  await page.getByRole('searchbox').fill('打卡');
  await page.locator('main a[href$="/plan#patient-feedback"]').waitFor();
  completed = true;
  await page.goto(origin + '/medical/app/' + home);
  await page.getByRole('link', {name:'回看已完成方案'}).waitFor();
  assert.equal(await training.count(), 0);
}

async function checkAssessmentEntry(page) {
  let reads = 0;
  await page.route('**/api/doctors/patients?*', r => r.fulfill({json:[{id:'demo',name:'示例甲'}]}));
  await page.route('**/api/doctors/health-records/demo', r => r.fulfill({json:{id:'demo',name:'示例甲'}}));
  await page.route('**/api/icf/categories', r => r.fulfill({json:++reads === 1 ? [] : {
    categories:[{id:'one',code:'b1',domain:'body',name:'示例类目',enabled:true}],
  }}));
  await page.route('**/api/icf/patients/demo/assessments', r => r.fulfill({json:{
    assessments:[{id:'prior',patient_id:'demo',review_status:'reviewed',items:[],content_revision:2}],
  }}));
  await page.goto(origin + '/medical/app/doctor/icf');
  const directory = page.getByRole('region', {name:'授权患者目录'});
  await directory.waitFor();
  assert.equal(reads, 0);
  await directory.getByText('示例甲').tap();
  const unavailable = page.getByRole('alert').filter({hasText:'评估类目暂不可用'});
  await unavailable.waitFor();
  await page.getByText('已审核',{exact:true}).waitFor();
  assert.equal(await page.getByText('新增评估',{exact:true}).count(), 0);
  await unavailable.getByRole('button',{name:'重试'}).tap();
  await page.getByRole('textbox',{name:'b1 示例类目'}).waitFor();
  assert.equal(reads, 2);
}

function contrast(foreground, background) {
  const luminance = rgb => rgb.match(/\d+/g).slice(0,3).map(n=>Number(n)/255)
    .map(c=>c<=0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4)
    .reduce((sum, c, i)=>sum+c*[0.2126,0.7152,0.0722][i],0);
  const [a,b] = [foreground,background].map(luminance);
  return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
}
