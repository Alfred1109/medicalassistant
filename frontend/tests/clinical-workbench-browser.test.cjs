// Real Chromium with the actual clinical workbench and an isolated synthetic API.
// Run with Playwright installed, or REHAB_PLAYWRIGHT_MODULE=/path/to/playwright.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { build } = require('esbuild');
const reviewFollowupId = 'c'.repeat(24);
const educationCourse = {
  id: 'a'.repeat(24), title: '日常监测课程', summary: '测量记录的准备', author_id: 'operator',
  lessons: [
    { id: 'lesson-a', title: '第一节', body: '先检查设备电量', media: [] },
    { id: 'lesson-b', title: '第二节', body: '按说明留存记录', media: [] },
  ],
};
const educationMaterial = {
  id: 'b'.repeat(24), title: '复诊准备材料', body: '携带测量记录和预约信息', author_id: 'operator',
};

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); }
catch { /* Optional browser dependency; report skipped instead of faking acceptance. */ }
const chrome = process.env.CHROME_BIN || ['google-chrome', 'chromium', 'chromium-browser']
  .map(name => spawnSync('which', [name], { encoding: 'utf8' }).stdout.trim()).find(Boolean);

async function applicationBundle() {
  return (await build({
    stdin: { resolveDir: path.resolve(__dirname, '../src'), loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { configureStore } from '@reduxjs/toolkit';
      import { Provider } from 'react-redux';
      import { createBrowserRouter, RouterProvider } from 'react-router-dom';
      import ClinicalWorkbench from './pages/Clinical/ClinicalWorkbench';
      import Education from './pages/Patient/Education';
      const role = new URLSearchParams(location.search).get('role') || 'admin';
      const store = configureStore({ reducer: { auth: (state = { user: { id: 'operator', role } }) => state } });
      localStorage.setItem('token', 'synthetic-clinical-token');
      const router = createBrowserRouter([{ path: '/app/:workspace/clinical', element: <ClinicalWorkbench /> }, {path:'/app/patient/education', element:<Education/>}],
        { basename: '/medical' });
      createRoot(document.getElementById('root')).render(<Provider store={store}><RouterProvider router={router} /></Provider>);
    ` },
    bundle: true, platform: 'browser', format: 'iife', write: false, logLevel: 'silent',
    plugins: [{ name: 'mui-icon-esm', setup(build) {
      build.onResolve({ filter: /^@mui\/icons-material\/[^/]+$/ }, args => ({
        path: path.join(path.dirname(require.resolve('@mui/icons-material/package.json')),
          'esm', `${args.path.split('/').at(-1)}.js`),
      }));
    } }],
    define: { 'import.meta.env.VITE_API_URL': 'undefined', 'import.meta.env.VITE_API_PREFIX': '"/medical"',
      'process.env.NODE_ENV': '"development"' },
  })).outputFiles[0].text;
}

function syntheticServer(bundle) {
  const calls = [];
  const educationAssignments = [];
  let releaseSlow;
  const json = (res, status, payload) => {
    if (res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(payload));
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/medical/api/auth/config') return json(res, 200, { mode: 'legacy' });
    if (url.pathname === '/medical/api/health-records/patient-context') {
      calls.push({ resource: 'patient-context' }); return json(res, 200, { patient_id: 'canonical-patient' });
    }
    if (url.pathname === '/medical/api/clinical/education') {
      const patient = url.searchParams.get('patient_id');
      if (!patient) return json(res, 200, { courses: [educationCourse], materials: [educationMaterial] });
      if (patient !== 'patient-a') return json(res, 200, { courses: [], materials: [] });
      const materials = educationAssignments.length ? [{ ...educationMaterial, assignment_id: 'material-assignment', status: 'assigned' }] : [];
      return json(res, 200, { materials, courses: [{ ...educationCourse, assignment_id: 'course-assignment', status: 'in_progress',
        completed_count: 1, lesson_count: 2, lessons: educationCourse.lessons.map((lesson, index) => ({ ...lesson, done: index === 0 })) }] });
    }
    if (url.pathname === '/medical/api/clinical/education/assignments' && req.method === 'POST') {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        educationAssignments.push(JSON.parse(body));
        json(res, 201, { id: 'material-assignment', status: 'assigned' });
      });
      return;
    }
    const portrait = url.pathname.match(/^\/medical\/api\/clinical\/patients\/([^/]+)\/portrait$/);
    if (portrait) {
      const id = decodeURIComponent(portrait[1]); calls.push({ resource: 'portrait', id });
      if (id === 'patient-slow') return new Promise(resolve => { releaseSlow = () => { json(res, 200, {
        patient: { id, name: '迟到患者不得显示' }, recorded_at: 'now', followups: [], plans: [], timeline: [],
        missing_followup_time: 0, overdue_followups: 0,
      }); resolve(); }; });
      const followups = ['patient-a','handoff','mixed'].includes(id) ? [{ id: reviewFollowupId, status: 'in_review', scheduled_time: 'present',
        actual_time: 'present', void: false, display_state: 'recorded' }] : [];
      if (id === 'mixed') {
        followups[0].responsible = true;
        followups.push({ ...followups[0], id: 'd'.repeat(24), responsible: false });
        for (const key of ['e','f']) followups.push({id:key.repeat(24),status:'scheduled',void:false,
          scheduled_time:'present',actual_time:'missing',display_state:'overdue',responsible:true});
      }
      return json(res, 200, { patient: { id, name: `合成患者 ${id}` }, recorded_at: 'now', followups, plans: [], timeline: [],
        patient_tasks: { review_count: followups.filter(f=>f.status==='in_review').length, next: followups.length ? {kind:id === 'handoff' ? 'review_details' : 'review',id:reviewFollowupId} : null },
        missing_followup_time: 0, overdue_followups: followups.filter(f=>f.display_state==='overdue').length });
    }
    if (/^\/medical\/api\/clinical\/patients\/[^/]+\/voice$/.test(url.pathname)) {
      calls.push({ resource: 'voice' }); return json(res, 503, { detail: 'synthetic voice failure' });
    }
    if (/^\/medical\/api\/clinical\/patients\/[^/]+\/reports$/.test(url.pathname)) {
      calls.push({ resource: 'reports' }); return json(res, 200, { reports: [] });
    }
    if (url.pathname.endsWith('/scope')) {
      calls.push({ resource: 'scope' });
      return json(res, 200, { clinical_access: false, share_granted: false, message: '需要跨中心授权' });
    }
    if (url.pathname.endsWith('/shares')) {
      calls.push({ resource: 'shares' }); return json(res, 403, {});
    }
    if (url.pathname === '/medical/harness.js') { res.writeHead(200, { 'Content-Type': 'application/javascript' }); return res.end(bundle); }
    if (/^\/medical\/app\/(admin|doctor|patient)\/clinical$/.test(url.pathname)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/medical/harness.js"></script>');
    }
    if (url.pathname.endsWith('favicon.ico')) { res.writeHead(204); return res.end(); }
    res.writeHead(404); res.end();
  });
  return { server, calls, educationAssignments, releaseSlow: () => releaseSlow?.() };
}

test('admin clinical workbench loads tabs independently and ignores stale patient responses in Chromium',
  { skip: !chromium || !chrome ? 'Playwright module and Chromium are required for real browser acceptance' : false,
    timeout: 45000 }, async t => {
    const app = syntheticServer(await applicationBundle());
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${app.server.address().port}`;
    const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
    t.after(async () => {
      app.releaseSlow(); await browser.close();
      app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve));
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${origin}/medical/app/admin/clinical?role=admin&patientId=patient-a`);
    await page.getByText(/合成患者 patient-a/).waitFor().catch(async error => {
      t.diagnostic(JSON.stringify({ calls: app.calls, errors, body: await page.locator('body').innerText() })); throw error;
    });
    assert.deepEqual(app.calls, [{ resource: 'portrait', id: 'patient-a' }], 'only the visible overview is requested initially');
    await page.getByRole('heading', { name: '随访待审阅' }).waitFor();
    const overview = page.getByRole('region', { name: '患者康复进度' });
    const awaitingReview = overview.locator('dt').filter({ hasText: '待审阅随访' });
    assert.equal(await awaitingReview.evaluate(element => element.nextElementSibling.textContent), '1');
    assert.equal(await page.getByRole('link', { name: '打开随访审阅' }).count(), 0, 'admin can inspect the stage without a clinician action');

    await page.getByRole('tab', { name: '报告', exact: true }).click();
    await page.getByLabel('报告日期').waitFor();
    assert.equal(app.calls.filter(call => call.resource === 'reports').length, 1);
    await page.getByRole('tab', { name: '语音', exact: true }).click();
    await page.getByText(/这份患者资料暂时无法打开/).waitFor();
    await page.getByRole('tab', { name: '报告', exact: true }).click();
    await page.getByLabel('报告日期').waitFor();
    assert.equal(await page.getByText(/这份患者资料暂时无法打开/).count(), 0, 'voice failure does not hide the healthy reports tab');
    await page.getByRole('tab', { name: '语音', exact: true }).click();
    await page.getByRole('button', { name: '重试' }).click();
    await page.getByRole('tab', { name: '画像', exact: true }).click();

    const patientInput = page.getByRole('textbox', { name: '患者编号' });
    const slowRequest = page.waitForRequest(request => request.url().includes('/clinical/patients/patient-slow/portrait'));
    await patientInput.fill('patient-slow');
    await page.waitForFunction(() => new URLSearchParams(location.search).get('patientId') === 'patient-slow');
    await slowRequest;
    await page.waitForFunction(() => document.body.innerText.includes('正在加载所选患者资料'));
    await patientInput.fill('patient-b');
    await page.getByText(/合成患者 patient-b/).waitFor();
    app.releaseSlow();
    await page.waitForTimeout(100);
    assert.equal(await page.getByText('迟到患者不得显示', { exact: true }).count(), 0);
    assert.equal(new URL(page.url()).searchParams.get('patientId'), 'patient-b');
    await page.getByRole('tab', { name: '项目范围', exact: true }).click();
    await page.getByText('需要跨中心授权').waitFor();
    assert.ok(!app.calls.some(call => call.resource === 'shares'), 'a denied scope stays visible without fetching protected shares');
    assert.deepEqual(errors, []);

    const selfPage = await browser.newPage();
    selfPage.setDefaultTimeout(8000);
    await selfPage.goto(`${origin}/medical/app/patient/clinical?role=patient&tab=portrait&patientId=untrusted-query-id`);
    await selfPage.getByText(/合成患者 canonical-patient/).waitFor();
    assert.ok(app.calls.some(call => call.resource === 'patient-context'));
    assert.ok(app.calls.some(call => call.resource === 'portrait' && call.id === 'canonical-patient'));
    assert.ok(!app.calls.some(call => call.resource === 'portrait' && call.id === 'untrusted-query-id'));
    assert.equal(await selfPage.getByRole('tab').count(),0);
    await selfPage.goto(origin+'/medical/app/patient/clinical?role=patient&tab=education');
    await selfPage.getByRole('heading',{name:'我的宣教课程'}).waitFor();
    await selfPage.waitForFunction(() => !document.body.innerText.includes('正在加载所选患者资料'));
    assert.equal(await selfPage.getByRole('textbox', { name: '搜索宣教资料' }).count(), 0);
    await selfPage.close();

    const doctorPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
    doctorPage.setDefaultTimeout(8000);
    await doctorPage.goto(`${origin}/medical/app/doctor/clinical?role=doctor&patientId=patient-a`);
    const handedOff = await browser.newPage();
    await handedOff.goto(`${origin}/medical/app/doctor/clinical?role=doctor&patientId=handoff`);
    const details = handedOff.getByRole('region',{name:'患者康复进度'}).getByRole('link');
    assert.equal(await details.getAttribute('href'), `/medical/app/doctor/follow-ups?patientId=handoff&followUp=${reviewFollowupId}&action=details`);
    await handedOff.setViewportSize({width:320,height:844});
    await handedOff.goto(`${origin}/medical/app/doctor/clinical?role=doctor&patientId=mixed`);
    const mixed = handedOff.getByRole('region',{name:'患者康复进度'});
    assert.match(await mixed.innerText(), /待审阅 2\s+我负责 1\s+逾期未完成 2/);
    assert.equal(await mixed.getByRole('link').getAttribute('href'), `/medical/app/doctor/follow-ups?patientId=mixed&followUp=${reviewFollowupId}&action=review`);
    assert.ok(await mixed.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await handedOff.close();
    const review = doctorPage.getByRole('link', { name: '打开随访审阅' });
    await review.waitFor();
    assert.equal(await review.getAttribute('href'), `/medical/app/doctor/follow-ups?patientId=patient-a&followUp=${reviewFollowupId}&action=review`);
    assert.ok(await doctorPage.getByRole('region', { name: '患者康复进度' }).evaluate(
      element => element.scrollWidth <= element.clientWidth), 'the case status fits the mobile layout');
    const steps = doctorPage.getByRole('navigation',{name:'患者康复流程'});
    assert.equal(await steps.getByRole('link',{name:'病历档案',exact:true}).getAttribute('href'),'/medical/app/doctor/health-records/patient-a?entry=chart');
    assert.equal(await steps.getByRole('link',{name:'方案与执行',exact:true}).getAttribute('href'),'/medical/app/rehab-plans?patientId=patient-a');
    if (process.env.REHAB_HOME_EVIDENCE) {
      for (const width of [1440, 390]) {
        await doctorPage.setViewportSize({width, height: width === 390 ? 844 : 960});
        await doctorPage.screenshot({path:path.join(process.env.REHAB_HOME_EVIDENCE,'patient-context-'+width+'.png'),animations:'disabled'});
      }
    }
    await doctorPage.goto(origin + '/medical/app/doctor/clinical?role=doctor&patientId=patient-a&tab=reports');
    assert.equal(await doctorPage.getByRole('navigation', { name: '患者康复流程' }).getByRole('link', { name: '病历档案', exact: true }).getAttribute('aria-current'), 'page');
    assert.equal(await doctorPage.getByRole('navigation', { name: '当前模块子项' }).getByRole('link', { name: '检查报告', exact: true }).getAttribute('aria-current'), 'page');
    await doctorPage.goto(origin + '/medical/app/doctor/clinical?role=doctor&patientId=patient-a&tab=education');
    assert.equal(await doctorPage.getByRole('navigation', { name: '患者康复流程' }).getByRole('link', { name: '方案与执行', exact: true }).getAttribute('aria-current'), 'page');
    assert.equal(await doctorPage.getByRole('navigation', { name: '当前模块子项' }).getByRole('link', { name: '训练推荐', exact: true }).getAttribute('href'), '/medical/app/exercise-recommendations?patientId=patient-a');
    const finder = doctorPage.getByRole('region', { name: '宣教资料库' });
    const search = finder.getByRole('textbox', { name: '搜索宣教资料' });
    await finder.getByText('已分配 · 学习中 · 1/2 节', { exact: true }).waitFor();
    await doctorPage.getByText('本节已完成', { exact: true }).waitFor();
    await search.fill('电量');
    await finder.getByText('1 门课程 · 0 份材料', { exact: true }).waitFor();
    await finder.getByRole('button', { name: '查看课时' }).click();
    await finder.getByText('先检查设备电量', { exact: true }).waitFor();
    await search.fill('预约信息');
    await finder.getByText('0 门课程 · 1 份材料', { exact: true }).waitFor();
    await finder.getByRole('button', { name: '查看正文' }).click();
    await finder.getByText(educationMaterial.body, { exact: true }).waitFor();
    await finder.getByRole('button', { name: '分配给当前患者' }).click();
    await finder.getByText('已分配 · 患者尚未阅读', { exact: true }).waitFor();
    assert.equal(await finder.getByRole('button', { name: '分配给当前患者' }).count(), 0, 'receipt prevents duplicate assignment');
    await doctorPage.getByText('进度：已分配，尚未阅读', { exact: true }).waitFor();
    assert.deepEqual(app.educationAssignments, [{ material_id: educationMaterial.id, patient_id: 'patient-a' }]);
    await doctorPage.close();
  });
