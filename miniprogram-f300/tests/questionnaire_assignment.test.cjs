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
    if (name === '../../../services/api') return api;
    if (name === '../../../services/formWebview') return require('../miniprogram/services/formWebview');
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
    if (name === '../../../services/api') return api;
    if (name === '../../../services/formWebview') return require('../miniprogram/services/formWebview');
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

test('both questionnaire WebViews remove the native layer on errors or session replacement', () => {
  let session;
  let page;
  const calls = [];
  const mini = path.join(__dirname, '../miniprogram');
  const baseUrl = 'https://care.example/medical/api';
  const context = {
    module: { exports: {} },
    wx: { navigateBack() { calls.push('back'); } },
    Page(definition) { page = { ...definition, data: { ...definition.data }, setData(update) { Object.assign(this.data, update); } }; },
    require(name) {
      if (name === '../config') return { apiBaseUrl: baseUrl };
      if (name === './api') return { getSession: () => session };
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
    const options = { taskId: 'task', url: encodeURIComponent(launch) };
    session = null;
    evalFile(file);
    page.onLoad(options);
    assert.match(page.data.error, /登录已失效/);
    assert.equal(page.data.url, '');

    session = { role, identityConfirmed: true, sessionId: 1 };
    evalFile(file);
    page.onLoad(options);
    assert.equal(page.data.url, launch);
    page.onWebviewError({ detail: { errMsg: launch } });
    assert.match(page.data.error, /微信业务域名/);
    assert.doesNotMatch(page.data.error, /test-ticket/);
    assert.equal(page.data.url, '');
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
