const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('staff explicitly assigns a patient self-fill task using reviewed selectors', async () => {
  let page;
  const calls = [];
  const session = { identityConfirmed: true, role: 'doctor', sessionId: 1, user: { id: 'doctor' } };
  const api = { getSession: () => session, request: async (url, options = {}) => {
    calls.push({ url, options });
    return options.method === 'POST' ? { id: 'task' } : { items: [], total: 0 };
  } };
  const context = { URL, wx: {}, Page(value) { page = value; }, require(name) {
      if (name === '../../../utils/decision') return require('../miniprogram/utils/decision');
    if (name === '../../../services/api') return api;
    if (name === '../../../services/formWebview') return require('../miniprogram/services/formWebview');
    if (name === '../../../utils/formTasks') return require('../miniprogram/utils/formTasks');
    if (name === '../../../config') return { apiBaseUrl: 'https://care.example/api' };
    throw Error(name);
  } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/clinical/tasks/index.js'), 'utf8'), context);
  page.data = { ...page.data, taskMode: 'patient', patientIndex: 0, referenceIndex: 0, formIndex: 0,
    candidates: [{ patient_id: 'patient', references: [{ project_id: 1, center_id: 2, subject_id: 3,
      forms: [{ form_id: 4, binding_id: 'binding', purpose: 'followup' }] }] }],
    followupOptions: [{ id: '' }], followupIndex: 0 };
  page.setData = update => Object.assign(page.data, update);
  page._identityKey = 'doctor:doctor:1'; page._generation = 0;
  await page.createTask();
  assert.equal(calls[0].url, '/integrations/forms/patient-self/tasks');
  assert.equal(calls[0].options.data.patient_id, 'patient');
  assert.equal(calls[0].options.data.remote_subject_id, 3);
  assert.equal(calls[0].options.data.remote_questionnaire_id, 4);
  assert.equal(calls[0].options.data.form_binding_id, 'binding');
  assert.equal(calls[0].options.data.subject_id, undefined);
});

test('admin can manage staff fill tasks and cannot switch into patient self-fill mode', async () => {
  let page;
  const calls = [];
  const session = { identityConfirmed: true, role: 'admin', sessionId: 1, user: { id: 'admin' } };
  const api = { getSession: () => session, request: async (url, options = {}) => {
    calls.push({ url, options });
    return options.method === 'POST' ? { id: 'staff-task' } : { items: [], total: 0 };
  } };
  const context = { URL, Promise, wx: {}, Page(value) { page = value; }, require(name) {
      if (name === '../../../utils/decision') return require('../miniprogram/utils/decision');
    if (name === '../../../services/api') return api;
    if (name === '../../../services/formWebview') return require('../miniprogram/services/formWebview');
    if (name === '../../../utils/formTasks') return require('../miniprogram/utils/formTasks');
    if (name === '../../../config') return { apiBaseUrl: 'https://care.example/api' };
    throw Error(name);
  } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/clinical/tasks/index.js'), 'utf8'), context);
  page.data = { ...page.data, isAdmin: true, role: 'admin', taskMode: 'staff', patientIndex: 0, referenceIndex: 0, formIndex: 0,
    candidates: [{ patient_id: 'patient', references: [{ project_id: 1, center_id: 2, subject_id: 3,
      forms: [{ form_id: 4, binding_id: 'binding', purpose: 'followup' }] }] }],
    followupOptions: [{ id: '' }], followupIndex: 0 };
  page.setData = update => Object.assign(page.data, update);
  page._identityKey = 'admin:admin:1'; page._generation = 0;
  page.selectMode({ currentTarget: { dataset: { mode: 'patient' } } });
  assert.equal(page.data.taskMode, 'staff');

  await page.createTask();
  assert.equal(calls[0].url, '/integrations/forms/fill-tasks');
  assert.equal(calls.some(({ url }) => url === '/integrations/forms/patient-self/tasks'), false);

  page.data.taskMode = 'patient';
  const before = calls.length;
  await page.createTask();
  assert.equal(calls.length, before);
});

test('staff questionnaire selection uses server patient search and scoped task status with stable filtering', async () => {
  let page;
  const calls = [];
  const session = { identityConfirmed: true, role: 'doctor', sessionId: 1, user: { id: 'doctor' } };
  const taskId = '7'.repeat(24);
  const patient = { id: 'patient-101', name: '同名患者' };
  const api = { getSession: () => session, async request(url, options = {}) {
    calls.push([url, options.method || 'GET']);
    if (url.startsWith('/doctors/patients')) return url.includes('&q=') ? [patient] : [];
    if (url.endsWith(taskId)) return { id: taskId, patientId:patient.id, status: 'waiting_fill', remoteStatus: 'embedded' };
    return { items: [], total: 0 };
  } };
  const context = { URL, wx: {}, Page(value) { page = value; }, require(name) {
      if (name === '../../../utils/decision') return require('../miniprogram/utils/decision');
    if (name === '../../../services/api') return api;
    if (name === '../../../services/formWebview') return require('../miniprogram/services/formWebview');
    if (name === '../../../utils/formTasks') return require('../miniprogram/utils/formTasks');
    if (name === '../../../config') return { apiBaseUrl: 'https://care.example/api' };
    throw Error(name);
  } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/clinical/tasks/index.js'), 'utf8'), context);
  page.setData = patch => Object.assign(page.data, patch);
  page.onLoad();
  await page.openPatientFilter();
  page.onPatientFilterInput({ detail: { value: 'patient-101' } });
  await page.searchPatients();
  await page.selectFilterPatient({ currentTarget: { dataset: { id: patient.id } } });
  await page.selectStatus({ detail: { value: String(page.data.statusOptions.findIndex(option => option.value === 'waiting_fill')) } });
  assert.ok(calls.some(([url]) => url.startsWith('/doctors/patients?') && url.includes('&q=patient-101')));
  assert.match(calls.at(-1)[0], /skip=0&limit=50&patient_id=patient-101&status=waiting_fill$/);
  await page.refreshReturnedStaffTask(taskId);
  assert.deepEqual(calls.slice(-2), [
    [`/integrations/forms/fill-tasks/${taskId}`, 'GET'],
    ['/integrations/forms/fill-tasks?skip=0&limit=50&patient_id=patient-101&status=waiting_fill', 'GET'],
  ]);
});

test('both questionnaire WebViews renew only the original link and stop after submission or session replacement', async () => {
  let session;
  let page;
  const calls = [];
  const requests = [];
  const taskId = '1'.repeat(24);
  let task, newBridge;
  const mini = path.join(__dirname, '../miniprogram');
  const baseUrl = 'https://care.example/medical/api';
  const context = {
    module: { exports: {} },
    wx: { navigateBack() { calls.push('back'); } },
    Page(definition) { page = { ...definition, data: { ...definition.data }, setData(update) { Object.assign(this.data, update); } }; },
    require(name) {
      if (name === '../../../utils/decision') return require('../miniprogram/utils/decision');
      if (name === '../config') return { apiBaseUrl: baseUrl };
      if (name === './api') return {
        getSession: () => session,
        async request(url, options) {
          requests.push([url, options?.method || 'GET']);
          return options ? { taskId, webviewUrl: newBridge } : task;
        },
      };
      if (name === '../utils/formTasks') return require('../miniprogram/utils/formTasks');
      if (name === '../../../../services/formWebview') return context.module.exports;
      throw Error(name);
    },
  };
  const evalFile = filename => vm.runInNewContext('(function () {\n' + fs.readFileSync(path.join(mini, filename), 'utf8') + '\n})();', context);
  evalFile('services/formWebview.js');
  for (const [file, role, route] of [
    ['pages/patient/questionnaires/webview/index.js', 'patient', 'patient-self'],
    ['pages/clinical/tasks/webview/index.js', 'doctor', 'fill-tasks'],
  ]) {
    const launch = `${baseUrl}/integrations/forms/${route}/launch-bridge/test-ticket`;
    const taskRoute = route === 'patient-self' ? 'patient-self/tasks' : 'fill-tasks';
    const options = { taskId, url: encodeURIComponent(launch) };
    session = null;
    evalFile(file);
    page.onLoad(options);
    assert.match(page.data.error, /登录已失效/);
    assert.equal(page.data.url, '');

    session = { role, identityConfirmed: true, sessionId: 1 };
    if (role === 'doctor') {
      const selection = {binding:'b'.repeat(24), project:'1',form:'4',version:'1',purpose:'initial_assessment',
        url:'https://untrusted.example/'};
      const url = 'https://medvault.test/questionnaire/projects/1/questionnaires/4/fill';
      task = {binding_id:selection.binding, purpose:selection.purpose, version:1, url:url + '?response_id=9'};
      evalFile(file);
      await page.onLoad(selection);
      assert.equal(page.data.url,'');
      assert.equal(page.data.canRetry,true);
      task.url = url;
      await page.retryLaunch();
      assert.equal(page.data.url,url);
      session = {...session, sessionId:2};
      page.onShow();
      assert.equal(page.data.url,'');
      evalFile(file);
      task = {binding_id:'directory',url:'https://medvault.test/questionnaire/list'};
      await page.onLoad({binding:'directory'});
      assert.equal(page.data.url, task.url);
      assert.deepEqual(requests.splice(0), [selection.binding,selection.binding,'directory'].map(
        key => ['/integrations/forms/assessment-entry?binding_id=' + key,'GET']));
      session = {...session, sessionId:1};
    }
    evalFile(file);
    page.onLoad(options);
    assert.equal(page.data.url, launch);
    page.onWebviewError({ detail: { errMsg: launch } });
    assert.match(page.data.error, /微信业务域名/);
    assert.doesNotMatch(page.data.error, /test-ticket/);
    assert.equal(page.data.url, '');
    assert.equal(page.data.canRetry, true);

    newBridge = `${baseUrl}/integrations/forms/${route}/launch-bridge/replacement`;
    task = role === 'patient' ? { id: taskId, status: 'active' } : { id: taskId, status: 'waiting_fill', remoteStatus: 'embedded' };
    await Promise.all([page.retryLaunch(), page.retryLaunch()]);
    const endpoint = `/integrations/forms/${taskRoute}/${taskId}`;
    assert.equal(page.data.url, newBridge);
    assert.deepEqual(requests.splice(0), [[endpoint, 'GET'], [endpoint + '/launch', 'POST']]);

    page.onWebviewError();
    task = role === 'patient' ? { id: taskId, status: 'confirmed' } : { id: taskId, status: 'waiting_fill', remoteStatus: 'submitted' };
    await page.retryLaunch();
    assert.deepEqual(requests.splice(0), [[endpoint, 'GET']]);
    assert.equal(page.data.url, '');
    assert.equal(page.data.canRetry, false);
    assert.match(page.data.taskStatus, /问卷已/);
    page.close();

    evalFile(file);
    page.onLoad(options);
    session = { ...session, sessionId: 2 };
    page.onShow();
    assert.equal(page.data.url, '');
    assert.match(page.data.error, /登录状态已变化/);
  }
  assert.deepEqual(calls, ['back', 'back']);
});
