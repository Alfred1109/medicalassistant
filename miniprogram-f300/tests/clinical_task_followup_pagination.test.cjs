const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

function harness(handler) {
  let page;
  let session = { identityConfirmed: true, role: 'doctor', sessionId: 1, user: { id: 'doctor-1' } };
  const calls = [];
  const api = {
    getSession: () => session,
    setSession(value) { session = value; },
    async request(url, options = {}) {
      calls.push({ url, options });
      return handler(url, options, calls.length - 1);
    },
  };
  const context = {
    URL, Promise, Number, String, Array, Math, encodeURIComponent,
    wx: {stopPullDownRefresh() {}, redirectTo({url}) { calls.push({redirect:url}); }, navigateTo({url}) { calls.push({ navigation:url }); }}, Page(definition) { page = definition; },
    require(name) {
      if (name === '../../../utils/decision') return require('../miniprogram/utils/decision');
      if (name === '../../../services/api') return api;
      if (name === '../../../services/formWebview') return require('../miniprogram/services/formWebview');
      if (name === '../../../utils/formTasks') return require('../miniprogram/utils/formTasks');
      if (name === '../../../config') return { apiBaseUrl: 'https://care.example/api' };
      throw new Error(`Unexpected require: ${name}`);
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/clinical/tasks/index.js'), 'utf8'), context);
  page.data = { ...page.data, createOpen: true, candidates: [
    { patient_id: 'patient-a', references: [] },
    { patient_id: 'patient-b', references: [] },
  ] };
  page.setData = (values) => Object.assign(page.data, values);
  page._identityKey = 'doctor:doctor-1:1';
  page._generation = 0;
  page._candidateGeneration = 0;
  page._followupGeneration = 0;
  page._followupPatientId = '';
  page._followupRetryReset = true;
  return { page, api, calls };
}

const makeRows = (start, count, status = 'scheduled') => Array.from({ length: count }, (_, index) => ({
  id: `followup-${start + index}`, description: `随访 ${start + index}`, status,
}));

test('关联随访分页覆盖第 50 条之后，并可在失败后重试当前页', async () => {
  let secondPageAttempts = 0;
  const { page, calls } = harness(async (url) => {
    const query = new URL(`https://care.example${url}`).searchParams;
    const skip = Number(query.get('skip'));
    if (skip === 0) return { items: [...makeRows(0, 49), ...makeRows(49, 1, 'completed')], total: 51, skip, limit: 50 };
    secondPageAttempts += 1;
    if (secondPageAttempts === 1) throw Object.assign(new Error('随访服务暂不可用'), { statusCode: 503 });
    return { items: makeRows(50, 1), total: 51, skip, limit: 50 };
  });

  await page.onPatientChange({ detail: { value: '0' } });
  assert.equal(page.data.followupSkip, 50);
  assert.equal(page.data.followupHasMore, true);
  assert.equal(page.data.followups.length, 49);
  assert.equal(page.data.followupOptions[0].id, '');

  await page.loadMorePatientFollowups();
  assert.match(page.data.followupError, /随访服务暂不可用/);
  assert.equal(page.data.followupSkip, 50);
  assert.equal(page.data.followupHasMore, true);

  await page.retryPatientFollowups();
  assert.equal(page.data.followupError, '');
  assert.equal(page.data.followupSkip, 51);
  assert.equal(page.data.followupHasMore, false);
  assert.equal(page.data.followups.length, 50);
  assert.equal(page.data.followupOptions.length, 51);
  assert.deepEqual(calls.map(({ url }) => new URL(`https://care.example${url}`).searchParams.get('skip')), ['0', '50', '50']);
});

test('切换患者后丢弃旧患者尚未返回的关联随访', async () => {
  const pending = new Map();
  const { page } = harness((url) => new Promise((resolve) => {
    const patientId = new URL(`https://care.example${url}`).searchParams.get('patient_id');
    pending.set(patientId, resolve);
  }));

  page.onPatientChange({ detail: { value: '0' } });
  page.onPatientChange({ detail: { value: '1' } });
  pending.get('patient-b')({ items: makeRows(100, 1), total: 1, skip: 0, limit: 50 });
  await new Promise((resolve) => setImmediate(resolve));
  pending.get('patient-a')({ items: makeRows(0, 1), total: 1, skip: 0, limit: 50 });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(page.data.followupOptions[1].id, 'followup-100');
  assert.equal(page.data.followups.length, 1);
});

test('账号切换时清空关联随访并丢弃旧账号请求', async () => {
  let releaseFollowups;
  const { page, api } = harness((url) => {
    if (url.startsWith('/health-records/followup-workbench')) return new Promise((resolve) => { releaseFollowups = resolve; });
    return { items: [], total: 0 };
  });

  page.onPatientChange({ detail: { value: '0' } });
  api.setSession({ identityConfirmed: true, role: 'doctor', sessionId: 2, user: { id: 'doctor-2' } });
  page.syncIdentity();
  releaseFollowups({ items: makeRows(0, 1), total: 1, skip: 0, limit: 50 });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(page.data.actorId, 'doctor-2');
  assert.equal(page.data.followups.length, 0);
  assert.deepEqual(Array.from(page.data.followupOptions, (item) => item.id), ['']);
  assert.equal(page.data.followupError, '');
  assert.equal(page.data.followupLoading, false);
});

for (const mismatch of [false, true]) {
  test('assessment checks patient receipt and clears stale selections, mismatch=' + mismatch, async () => {
    const binding = 'c'.repeat(24);
    const taskId = 'f'.repeat(24);
    const form = {binding_id:binding, title:'步态量表', purpose:'initial_assessment', form_id:4, project_id:1, version:1};
    const ref = {project_id:1, center_id:2, subject_id:3, forms:[form]};
    let revoked = false;
    const {page,calls} = harness((url, options) => {
      if (url.includes('assessment=forms')) return {forms:[form],total:1};
      if (url.includes('assessment=' + binding)) return revoked ? {patients:[],total:0} : {patients:[
        {patient_id:'p-1234',name:'患者',references:[ref]},
        {patient_id:'p-4567',name:'患者',references:[ref,{...ref,subject_id:6}]},
      ],total:2};
      if (url.endsWith('/fill-tasks') && options.method === 'POST') return {
        id:taskId, patientId:mismatch ? 'p-4567' : 'p-1234',
        remoteRefs:{project_id:1,center_id:2,subject_id:3,questionnaire_id:4},
      };
      if (url.endsWith('/launch')) return {taskId, webviewUrl:'https://care.example/api/integrations/forms/fill-tasks/launch-bridge/abc'};
      if (url.includes('/fill-tasks?')) return {items:[],total:0};
      throw Error('Unexpected request');
    });
    const tap = (index) => ({currentTarget:{dataset:{index}}});
    page.onLoad({start:'assessment'});
    await new Promise(setImmediate);
    assert.equal(calls.length,1);
    assert.match(calls[0].url,/assessment=forms/);
    await page.selectAssessment(tap(0));
    page.toggleNativeInfo();
    page.openNativeAssessment();
    assert.equal(calls.pop().navigation, '/pages/clinical/tasks/webview/index?binding=' + binding +
      '&project=1&form=4&version=1&purpose=initial_assessment');
    page.selectAssessmentPatient(tap(1));
    assert.equal(page.data.patientIndex,-1);
    page.selectAssessmentPatient(tap(0));
    assert.equal(page.data.patientIndex,0);
    revoked = true;
    await page.onPullDownRefresh();
    assert.equal(page.data.patientIndex,-1);
    assert.equal(page.data.candidates.length,0);
    assert.match(calls.at(-1).url, /assessment=cccc/);
    revoked = false;
    await page.onPullDownRefresh();
    page.selectAssessmentPatient(tap(0));
    await page.selectAssessment(tap());
    assert.equal(page.data.candidates.length,0);
    await page.selectAssessment(tap(0));
    page.selectAssessmentPatient(tap(0));
    await Promise.all([page.createTask(),page.createTask()]);
    const posts = calls.filter(c => c.url?.endsWith('/fill-tasks'));
    assert.equal(posts.length,1);
    assert.equal(posts[0].options.data.form_binding_id,binding);
    assert.equal(posts[0].options.data.patient_id,'p-1234');
    assert.equal(calls.filter(c => c.navigation).length, mismatch ? 0 : 1);
    if (mismatch) assert.match(page.data.error,/核对问卷任务/);
    else assert.ok(calls.at(-1).navigation.endsWith('taskId=' + taskId));
  });
}

test('empty catalog uses only MedVault staff directory without patient identifiers', async () => {
  const {page,calls} = harness(() => ({forms:[],total:0}));
  page.onLoad({start:'assessment'});
  await new Promise(setImmediate);
  page.toggleNativeInfo();
  page.openNativeAssessment();
  assert.equal(calls.at(-1).navigation, '/pages/clinical/tasks/webview/index?binding=directory');
});
test('assessment receipts require matching task and patient, no pending review, and a fresh account', async () => {
  const task = {id:'a'.repeat(24),patientId:'p-1234',status:'confirmed',
    assessment:{purpose:'initial_assessment',title:'步行能力评估',needsReview:false},
    remoteRefs:{project_id:1,subject_id:5},confirmation:{response_id:987,submitted_at:'2026-12-29T00:59:00Z'},
    confirmedAt:'2026-12-29T01:00:00Z'};
  let result = {...task,id:'wrong'};
  const {page,calls,api} = harness(url => url.includes('fill-tasks?') ? {items:[result],total:1} : result);
  page._assessmentTask = {id:task.id,patientId:task.patientId};
  await page.confirmStaffTask(task.id);
  assert.match(page.data.error,/无法确认/);
  result = {...task,patientId:'another'};
  await page.refreshReturnedStaffTask(task.id);
  assert.equal(page.data.assessmentReceipt,null);
  result = {...task,assessment:{...task.assessment,needsReview:true}};
  await page.refreshReturnedStaffTask(task.id);
  assert.match(page.data.error,/待复核/);
  assert.equal(page.data.assessmentReceipt,null);
  result = task;
  await page.refreshReturnedStaffTask(task.id);
  assert.equal(page.data.assessmentReceipt.tail,'1234');
  assert.equal(page.data.assessmentReceipt.response,987);
  assert.ok(page.data.assessmentReceipt.submittedAt);
  assert.ok(page.data.assessmentReceipt.confirmedAt);
  page.nextAssessment();
  assert.equal(calls.at(-1).redirect,'/pages/clinical/tasks/index?start=assessment');
  api.setSession(null);
  page.onShow();
  assert.equal(page.data.assessmentReceipt,null);
});
