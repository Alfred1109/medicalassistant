const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const apiFactory = require('../miniprogram/services/api').createClient;
const { patientSelfSnapshotDigest } = require('../miniprogram/utils/reviewEvidence');

function harness(handler) {
  let page;
  const calls = [];
  const wx = {
    getStorageSync() { return ''; }, removeStorageSync() {}, stopPullDownRefresh() {},
    showModal(options) { options.success({ confirm: true }); },
    showToast(options) { calls.push({ toast: options.title }); },
    setClipboardData(options) { calls.push({ clipboard: options.data }); options.success?.(); },
    navigateTo({ url }) { calls.push({ navigationUrl: url }); },
    navigateBack() { calls.push({ wentBack: true }); },
    pageScrollTo(options) { if (options.selector) calls.push({ selector: options.selector }); },
    request(options) {
      calls.push({ url: options.url, method: options.method || 'GET', data: options.data });
      Promise.resolve(handler(options, calls.length - 1)).then(
        (data) => options.success({ statusCode: 200, data }),
        (error) => options.success({ statusCode: error.statusCode || 500, data: { detail: error.message } }),
      );
    },
  };
  const api = apiFactory('https://rehab.example/api', () => wx);
  const context = {
    wx, Page(definition) { page = definition; }, Date, Promise, Number, String, Array, Math,
    encodeURIComponent, JSON,
    require(name) {
      if (name === '../../../utils/recordTime') return require('../miniprogram/utils/recordTime');
      if (name === '../../../utils/decision') return require('../miniprogram/utils/decision');
      if (name === '../../../services/api') return api;
      if (name === '../../../services/navigation') return { openCapture: (patientId, intent) => calls.push({ capturePatientId: patientId, intent }) };
      if (name === '../../../services/webNavigation') return require('../miniprogram/services/webNavigation');
      if (name === '../../../config') return { apiBaseUrl: 'https://rehab.example/api' };
      if (name === '../../../utils/reviewEvidence') return require('../miniprogram/utils/reviewEvidence');
      if (name === '../../../shared/contracts') return require('../miniprogram/shared/contracts');
      throw new Error(`Unexpected require: ${name}`);
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/clinical/index/index.js'), 'utf8'), context);
  page.data = { ...page.data };
  page._patientsGeneration = 0;
  page._patientGeneration = 0;
  page._overviewGeneration = 0;
  page._reviewGeneration = 0;
  page.setData = (values) => {
    for (const [key, value] of Object.entries(values)) {
      const parts = key.split('.');
      let target = page.data;
      while (parts.length > 1) target = target[parts.shift()];
      target[parts[0]] = value;
    }
  };
  return { page, api, calls, wx };
}

const patient = (id) => ({ id, name: `患者${id}`, diagnosis: '膝关节康复' });
const workbenchPage = (items = [], total = items.length, skip = 0, limit = 50) => ({ items, total, skip, limit, status_counts: {} });

test('clinician sees schedule requests in their queue and submits the decision against the displayed version', async () => {
  const id = 'a'.repeat(24);
  const original = '2999-03-01T01:00:00Z';
  const proposed = '2999-03-02T01:00:00Z';
  const pending = { id, status: 'scheduled', scheduled_date: original, patient_id: 'p1', mutation_version: 8,
    appointment_response: { state: 'reschedule_requested', original_date: original, proposed_date: proposed, reason: '原时间不方便' } };
  const { page, api, calls } = harness(({ url }) => {
    if (url.includes('/followup-workbench')) return workbenchPage([pending]);
    if (url.endsWith('/appointment-decision')) return { ...pending, scheduled_date: proposed,
      appointment_response: { ...pending.appointment_response, state: 'reschedule_accepted' } };
    throw new Error('unexpected request ' + url);
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1';
  page.setData({ sessionRole: 'doctor', viewMode: 'workbench' });
  await page.loadFollowupOverview(true);
  assert.match(calls[0].url, /include_appointment_requests=true/);
  page.openAppointmentDecision({ currentTarget: { dataset: { id } } });
  assert.equal(page.data.appointmentTarget.scheduled_date, original);
  page.onAppointmentNote({ detail: { value: '已确认' } });
  page.refreshFollowups = async () => {};
  await page.submitAppointmentDecision({ currentTarget: { dataset: { decision: 'reschedule_accepted' } } });
  assert.equal(calls.at(-1).data.expected_version, 8);
  assert.equal(calls.at(-1).data.decision, 'reschedule_accepted');
  assert.equal(page.data.appointmentTarget, null);
  assert.match(page.data.message, /改期已确认/);
});

test('the full followup directory filters by state and manages lost followups through to restoration', async () => {
  const id = 'a'.repeat(24);
  let item = { id, patient_id: 'p1', patient_name: '患者甲', follow_up_type: 'phone',
    status: 'scheduled', scheduled_date: '2025-01-01T10:00:00Z', mutation_version: 4 };
  const actions = { overdue: 'overdue', lost: 'lost', restore: 'awaiting_fill' };
  const { page, api, calls } = harness(({ url, method, data }) => {
    if (method === 'POST') {
      const action = url.split('/').at(-1);
      item = { ...item, status: actions[action], mutation_version: data.expected_version + 1 };
      return item;
    }
    if (url.includes('/followup-workbench')) {
      const status = new URL(url).searchParams.get('status');
      return workbenchPage(!status || status === item.status ? [item] : []);
    }
    throw new Error('unexpected request ' + url);
  });
  api.setSession({ id: 'manager-1', role: 'health_manager' });
  page._identityKey = 'health_manager:manager-1:1';
  page.setData({ sessionRole: 'health_manager', viewMode: 'followups' });
  await page.chooseQueueStatus({ currentTarget: { dataset: { status: 'lost' } } });
  assert.match(calls[0].url, /&status=lost$/);
  assert.equal(page.data.overviewItems.length, 0);
  await page.selectFollowupStatus({ detail: { value: '0' } });

  for (const [step, action] of Object.keys(actions).entries()) {
    page.openFollowupManagement({ currentTarget: { dataset: { id } } });
    assert.equal(page.data.managementTarget.patientName, '患者甲');
    page.selectManagementAction({ currentTarget: { dataset: { action } } });
    await page.submitFollowupManagement();
    assert.match(page.data.managementError, /请填写操作原因/);
    assert.equal(calls.filter(call => call.method === 'POST').length, step);
    page.onManagementReason({ detail: { value: '  确认患者情况  ' } });
    await page.submitFollowupManagement();
    const sent = calls.filter(call => call.method === 'POST').at(-1);
    assert.equal(sent.url.endsWith('/followups/' + id + '/' + action), true);
    assert.deepEqual({ ...sent.data }, { expected_version: 4 + step, reason: '确认患者情况' });
    assert.equal(page.data.managementTarget, null);
    assert.equal(page.data.overviewItems[0].status, actions[action]);
  }
  assert.match(page.data.message, /恢复为待填写/);
});

test('management uses a versioned reschedule and refreshes the patient list when another clinician changed it', async () => {
  const id = 'a'.repeat(24);
  let item = { id, patient_id: 'p1', follow_up_type: 'phone',
    status: 'scheduled', scheduled_date: '2998-01-01T01:00:00Z', mutation_version: 4 };
  const { page, api, calls } = harness(({ url, method }) => {
    if (method === 'POST' && url.endsWith('/reschedule')) {
      item = { ...item, status: 'rescheduled', mutation_version: 5 };
      return Promise.reject(Object.assign(new Error('随访状态已变更'), { statusCode: 409 }));
    }
    if (url.includes('/followup-workbench')) return workbenchPage([item]);
    return { name: '患者甲' };
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1';
  page.setData({ sessionRole: 'doctor', selectedPatientId: item.patient_id, selectedPatientName: '患者甲', detailTab: 'followups' });
  await page.loadPatientDetail(true);
  page.openFollowupManagement({ currentTarget: { dataset: { id } } });
  page.selectManagementAction({ currentTarget: { dataset: { action: 'overdue' } } });
  assert.equal(page.data.managementAction, '', 'future appointments do not offer an overdue action');
  page.selectManagementAction({ currentTarget: { dataset: { action: 'reschedule' } } });
  page.onManagementReason({ detail: { value: '患者需调整时间' } });
  await page.submitFollowupManagement();
  assert.match(page.data.managementError, /请选择未来/);
  page.onManagementDate({ detail: { value: '2999-01-05' } });
  page.onManagementTime({ detail: { value: '10:30' } });
  await page.submitFollowupManagement();
  const sent = calls.find(call => call.method === 'POST');
  assert.deepEqual({ ...sent.data }, { expected_version: 4, new_date: '2999-01-05T02:30:00.000Z', reason: '患者需调整时间' });
  assert.equal(page.data.managementStale, true);
  assert.equal(page.data.managementReason, '患者需调整时间');
  assert.match(page.data.managementError, /状态已变更/);
  assert.equal(page.data.followups[0].mutation_version, 5);
  assert.equal(page.data.message, '');
  await page.submitFollowupManagement();
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});

test('a management receipt for a previous account is ignored', async () => {
  const id = 'b'.repeat(24);
  const item = { id, patient_id: 'p1', patient_name: '患者甲', status: 'rescheduled', mutation_version: 2,
    scheduled_date: '2998-01-01T00:00:00Z' };
  let finish;
  const { page, api, calls } = harness(({ url, method }) => {
    if (method === 'POST') return new Promise(resolve => { finish = resolve; });
    if (url.includes('/followup-workbench')) return workbenchPage([item]);
    return {};
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1';
  page.setData({ sessionRole: 'doctor', viewMode: 'followups' });
  await page.loadFollowupOverview(true);
  page.openFollowupManagement({ currentTarget: { dataset: { id } } });
  page.selectManagementAction({ currentTarget: { dataset: { action: 'cancel' } } });
  page.onManagementReason({ detail: { value: '需要取消' } });
  const saving = page.submitFollowupManagement();
  assert.deepEqual({ ...calls.at(-1).data }, { expected_version: 2, cancel_reason: '需要取消' });
  api.setSession({ id: 'patient-2', role: 'patient' });
  page.onShow();
  finish({ ...item, status: 'canceled', mutation_version: 3 });
  await saving;
  assert.equal(page.data.managementTarget, null);
  assert.equal(page.data.overviewItems.length, 0);
  assert.equal(page.data.message, '');
});

test('patient selection from a followup retains the queue and patient context on capture', async () => {
  const { page, api, calls } = harness((request) => request.url.includes('/followup-workbench') ? workbenchPage() : {});
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1';
  page.data.sessionRole = 'doctor';
  page.data.viewMode = 'followups';
  page.data.overviewItems = [{ id: 'f1' }];
  await page.viewPatientFromFollowup({ currentTarget: { dataset: { patientId: 'p1', patientName: '示例患者' } } });
  assert.equal(page.data.detailTab, 'followups');
  page.openPatientCapture();
  assert.equal(calls.at(-1).capturePatientId, 'p1');
  page.openPatientCapture({ currentTarget: { dataset: { intent: 'ecg-history' } } });
  assert.equal(calls.at(-1).intent, 'ecg-history');
  page.openSavedEcg();
  assert.equal(calls.at(-1).navigationUrl, '/pages/capture/ecg/index?patientId=p1');
  page.backToPatients();
  assert.equal(page.data.viewMode, 'followups');
  assert.equal(page.data.overviewItems[0].id, 'f1');
  assert.equal(page.data.selectedPatientId, '');
});

test('notification opens the exact authorized health alert and can return to the message page', async () => {
  const alertId = '1'.repeat(24);
  const patientId = '2'.repeat(24);
  const { page, api, calls } = harness(({ url }) => {
    if (url.endsWith('/health/alerts/alerts/' + alertId)) return { id: alertId, patient_id: patientId, status: 'active' };
    if (url.includes('/followup-workbench')) return workbenchPage();
    if (url.endsWith('/doctors/health-records/' + patientId)) return { name: '示例患者', vitalSigns: [] };
    throw new Error('unexpected request ' + url);
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  await page.onLoad({ alertId });
  assert.equal(page.data.selectedAlert.id, alertId);
  assert.equal(page.data.selectedPatientName, '示例患者');
  assert.equal(calls.length, 2);
  assert.ok(!calls.some(call => call.url?.includes('followup-workbench')));
  await page.setDetailTab({currentTarget:{dataset:{tab:'followups'}}});
  assert.match(calls[2].url, /followup-workbench/);
  page.backToPatients();
  assert.equal(calls.at(-1).wentBack, true);
});

test('notification alert access denial leaves patient details empty and shows the server error', async () => {
  const { page, api, calls } = harness(() => {
    throw Object.assign(new Error('无权查看此预警'), { statusCode: 403 });
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  await page.onLoad({ alertId: '1'.repeat(24) });
  assert.equal(calls.length, 1);
  assert.equal(page.data.selectedAlert, null);
  assert.equal(page.data.selectedPatientId, '');
  assert.match(page.data.error, /无权查看此预警/);
});

test('device shortcut preselects capture mode and requires a listed patient', async () => {
  const { page, api, calls } = harness(() => [patient('p1')]);
  api.setSession({ id: 'manager-1', role: 'health_manager' });
  page.onLoad({ view: 'patients', intent: 'device' });
  await new Promise(setImmediate);
  assert.equal(page.data.chooseForCapture, true);
  assert.match(calls[0].url, /\/health-managers\/patients\?/);
  await page.selectPatient({ currentTarget: { dataset: { id: 'unlisted' } } });
  assert.equal(calls.length, 1);
  await page.selectPatient({ currentTarget: { dataset: { id: 'p1' } } });
  assert.equal(calls.at(-1).capturePatientId, 'p1');
  page.openDirectory({ currentTarget: { dataset: { view: 'patients', intent: 'device' } } });
  assert.equal(calls.at(-1).navigationUrl, '/pages/clinical/index/index?view=patients&intent=device');
});

test('care directories search the authorized result set before pagination', async () => {
  for (const [role, prefix] of [['doctor', '/doctors'], ['health_manager', '/health-managers']]) {
    const all = Array.from({ length: 101 }, (_, i) => patient(`p${i}`));
    const { page, api, calls } = harness(request => {
      const url = new URL(request.url, 'https://test.invalid');
      const query = url.searchParams.get('q');
      const rows = query ? all.filter(row => row.id === query) : all;
      const skip = Number(url.searchParams.get('skip'));
      return rows.slice(skip, skip + Number(url.searchParams.get('limit')));
    });
    api.setSession({ id: 'staff-1', role });
    page._identityKey = `${role}:staff-1:1`;
    page.data.sessionRole = role;

    await page.loadPatients(true);
    assert.equal(page.data.patients.length, 100);
    assert.equal(page.data.patientHasMore, true);
    page.onPatientSearch({ detail: { value: 'p100' } });
    assert.equal(page.data.patients.length, 0);
    await page.loadMorePatients();
    assert.equal(calls.length, 1, 'draft search does not paginate an unrelated result');
    await page.searchPatients();
    assert.equal(page.data.patients[0].id, 'p100');
    assert.equal(page.data.patientHasMore, false);
    assert.equal(calls[0].url, `https://rehab.example/api${prefix}/patients?skip=0&limit=100`);
    assert.equal(calls[1].url, `https://rehab.example/api${prefix}/patients?skip=0&limit=100&q=p100`);
  }
});

test('followup creation follows FollowUpRecordCreate and refreshes the workbench response shape', async () => {
  const { page, api, calls } = harness((request) => {
    if (request.method === 'POST' && request.url.endsWith('/health-records/followups')) return { id: 'f1', status: 'scheduled' };
    if (request.url.includes('/doctors/health-records/')) return { allergies: [], medicalHistory: [], rehabHistory: [], medications: [], vitalSigns: [] };
    if (request.url.includes('/health-records/followup-workbench')) return workbenchPage([], 0, 0, 50);
    throw new Error(`Unexpected API call ${request.method} ${request.url}`);
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1';
  page.data = { ...page.data, sessionRole: 'doctor', actorId: 'doctor-1', selectedPatientId: 'patient-7',
    selectedPatientName: '患者 patient-7', detailTab: 'followups', scheduledDate: '2026-11-17', scheduledTime: '09:30',
    description: '电话核对康复训练执行情况', typeIndex: 0, createOpen: true };

  await page.createFollowup();
  const post = calls.find((call) => call.method === 'POST');
  assert.ok(post);
  assert.deepEqual(JSON.parse(JSON.stringify(post.data)), {
    patient_id: 'patient-7', follow_up_type: 'phone',
    scheduled_date: new Date('2026-11-17T09:30:00').toISOString(),
    provider_id: 'doctor-1', description: '电话核对康复训练执行情况', questions: [], request_id: post.data.request_id,
  });
  assert.match(post.data.request_id, /^[A-Za-z0-9_-]{8,96}$/);
  assert.equal(page.data.message, '随访计划已保存。');
  assert.match(calls.find((call) => call.url.includes('/followup-workbench')).url, /patient_id=patient-7&skip=0&limit=50$/);
});

test('followup retries preserve the operation identity until success and a new appointment uses a new identity', async () => {
  let attempts = 0;
  const { page, api, calls } = harness(request => {
    if (request.method === 'POST' && request.url.endsWith('/health-records/followups')) {
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error('回执未收到，请重试'), { statusCode: 503 });
      return { id: 'f1', status: 'scheduled' };
    }
    return workbenchPage();
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1';
  page.data = { ...page.data, sessionRole: 'doctor', actorId: 'doctor-1', selectedPatientId: 'patient-7',
    scheduledDate: '2026-11-17', scheduledTime: '09:30', description: '电话核对', typeIndex: 0, createOpen: true };
  page.refreshFollowups = async () => {};

  await page.createFollowup();
  assert.equal(page.data.createOpen, true);
  assert.match(page.data.error, /保存结果未确认/);
  await page.createFollowup();
  assert.equal(page.data.createOpen, false);
  const submitted = calls.filter(call => call.method === 'POST');
  assert.equal(submitted.length, 2);
  assert.equal(submitted[0].data.request_id, submitted[1].data.request_id);
  assert.match(submitted[0].data.request_id, /^[A-Za-z0-9_-]{8,96}$/);

  page.setData({ createOpen: true });
  await page.createFollowup();
  assert.notEqual(calls.filter(call => call.method === 'POST')[2].data.request_id, submitted[0].data.request_id);
});

test('a malformed receipt is retried with the same identity and a later list failure does not undo a confirmed save', async () => {
  let attempt = 0;
  const { page, api, calls } = harness(request => {
    if (request.method === 'POST') return ++attempt === 1 ? {} : { id: 'f1' };
    return workbenchPage();
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1';
  page.setData({ sessionRole: 'doctor', actorId: 'doctor-1', selectedPatientId: 'p1',
    scheduledDate: '2026-11-17', scheduledTime: '09:30', description: '电话核对', typeIndex: 0, createOpen: true });
  page.refreshFollowups = async () => { throw new Error('列表加载失败'); };
  await page.createFollowup();
  assert.equal(page.data.createOpen, true);
  assert.match(page.data.error, /保存结果未确认/);
  await page.createFollowup();
  const posted = calls.filter(call => call.method === 'POST');
  assert.equal(posted[0].data.request_id, posted[1].data.request_id);
  assert.equal(page.data.createOpen, false);
  assert.match(page.data.message, /已保存/);
  assert.match(page.data.error, /已保存，列表暂未更新/);
});

test('closing a followup draft asks before discarding and warns if its receipt is uncertain', async () => {
  const { page, api, wx } = harness(request => {
    if (request.method === 'POST') throw Object.assign(new Error('网络中断'), { statusCode: 503 });
    return workbenchPage();
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1';
  page.setData({ sessionRole: 'doctor', actorId: 'doctor-1', selectedPatientId: 'p1',
    scheduledDate: '2026-11-17', scheduledTime: '09:30', typeIndex: 0, createOpen: true });
  let modal;
  let enabled = 0;
  let disabled = 0;
  wx.showModal = options => { modal = options; };
  wx.enableAlertBeforeUnload = () => { enabled += 1; };
  wx.disableAlertBeforeUnload = () => { disabled += 1; };
  page.onDescriptionInput({ detail: { value: '电话核对' } });
  assert.equal(page.navigationState(), 'draft');
  assert.equal(enabled, 1);
  await page.createFollowup();
  page.closeCreate();
  assert.match(modal.content, /结果未确认/);
  modal.success({ confirm: false });
  assert.equal(page.data.createOpen, true);
  assert.equal(page.data.description, '电话核对');
  page.closeCreate();
  modal.success({ confirm: true });
  assert.equal(page.data.createOpen, false);
  assert.equal(disabled, 1);
});

test('a followup attempt cannot be submitted for a different patient', async () => {
  const { page, api, calls } = harness(request => {
    if (request.method === 'POST') throw Object.assign(new Error('网络中断'), { statusCode: 503 });
    return workbenchPage();
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1';
  page.setData({ sessionRole: 'doctor', actorId: 'doctor-1', selectedPatientId: 'patient-7',
    scheduledDate: '2026-11-17', scheduledTime: '09:30', description: '电话核对', typeIndex: 0, createOpen: true });
  await page.createFollowup();
  page.setData({ selectedPatientId: 'patient-8' });
  await page.createFollowup();
  assert.match(page.data.error, /患者或登录状态已变化/);
  page.setData({ selectedPatientId: 'patient-7' });
  await page.createFollowup();
  const posted = calls.filter(call => call.method === 'POST');
  assert.equal(posted.length, 2);
  assert.equal(posted[0].data.request_id, posted[1].data.request_id);
});

test('editing an unconfirmed followup reuses its identity and displays a conflict until explicitly abandoned', async () => {
  let attempts = 0;
  const { page, api, wx, calls } = harness(request => {
    if (request.method === 'POST') {
      attempts++;
      throw Object.assign(new Error(attempts === 1 ? '网络中断' : '操作内容冲突'), { statusCode: attempts === 1 ? 503 : 409 });
    }
    return workbenchPage();
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1';
  page.setData({ sessionRole: 'doctor', actorId: 'doctor-1', selectedPatientId: 'p1',
    scheduledDate: '2026-11-17', scheduledTime: '09:30', description: '原说明', typeIndex: 0, createOpen: true });
  await page.createFollowup();
  page.setData({ description: '修改后的说明' });
  await page.createFollowup();
  const first = calls.filter(call => call.method === 'POST');
  assert.equal(first[0].data.request_id, first[1].data.request_id);
  assert.match(page.data.error, /先查看随访列表核对/);
  let modal;
  wx.showModal = options => { modal = options; };
  page.closeCreate();
  assert.match(modal.content, /结果未确认/);
  modal.success({ confirm: true });
  page.openCreate();
  page.setData({ scheduledDate: '2026-11-17', scheduledTime: '09:30', description: '修改后的说明' });
  await page.createFollowup();
  assert.notEqual(calls.filter(call => call.method === 'POST')[2].data.request_id, first[0].data.request_id);
});

test('manual followup submission sends the optimistic version and real completion payload', async () => {
  const { page, api, calls } = harness((request) => {
    if (request.method === 'POST' && request.url.endsWith('/followups/f1/complete')) return { id: 'f1', status: 'in_review' };
    if (request.url.includes('/doctors/health-records/patient-7')) return { allergies: [], medicalHistory: [], rehabHistory: [], medications: [], vitalSigns: [] };
    if (request.url.includes('/health-records/followup-workbench')) return workbenchPage([], 0, 0, 50);
    throw new Error(`Unexpected API call ${request.method} ${request.url}`);
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1';
  page.data = { ...page.data, sessionRole: 'doctor', actorId: 'doctor-1', selectedPatientId: 'patient-7',
    completionTarget: { id: 'f1', mutation_version: 3, questions: [{ question_id: 'pain', required: true }] },
    completionAnswers: [{ question_id: 'pain', answer_value: '2', answer_text: '2' }],
    completionResult: '按计划完成训练', completionNotes: '无明显不适' };

  await page.submitCompletion();
  const post = calls.find((call) => call.method === 'POST');
  assert.match(post.url, /\/health-records\/followups\/f1\/complete$/);
  assert.equal(post.data.expected_version, 3);
  assert.equal(post.data.follow_up_result, '按计划完成训练');
  assert.deepEqual(JSON.parse(JSON.stringify(post.data.answers[0])), {
    question_id: 'pain', answer_value: '2', answer_text: '2', answered_at: post.data.answers[0].answered_at,
  });
  assert.ok(Number.isFinite(Date.parse(post.data.actual_date)));
  assert.equal(page.data.completionTarget, null);
  assert.match(page.data.message, /待医护审阅/);
});

test('external review loads the exact confirmed answer snapshot before approval', async () => {
  const record = { id: 'f1', patient_id: 'p1', provider_id: 'doctor-1', status: 'in_review', mutation_version: 4,
    current_evidence: { source: 'external_form' }, effective_response: { task_id: 't1', response_id: 7 } };
  const task = { id: 't1', patientId: 'p1', followupVisitId: 'f1', status: 'confirmed', remoteStatus: 'submitted',
    confirmation: { response_id: 7, remote_status: 'submitted', answers: [{ question_id: 2, answer_text: '已改善' }] } };
  const { page, api, calls } = harness(request => {
    if (request.url.endsWith('/health-records/followups/f1')) return record;
    if (request.url.endsWith('/integrations/forms/fill-tasks/t1')) return task;
    if (request.url.endsWith('/followups/f1/review')) return {};
    return workbenchPage();
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1'; page.data.actorId = 'doctor-1'; page.data.sessionRole = 'doctor';
  page.data.overviewItems = [{ ...record, canReview: true }];
  await page.openReview({ currentTarget: { dataset: { id: 'f1' } } });
  assert.equal(page.data.reviewTarget.canApprove, true);
  assert.equal(page.data.reviewEvidenceRows[0].answer, '已改善');
  await page.submitReview({ currentTarget: { dataset: { decision: 'approved' } } });
  const submitted = calls.find(call => call.url.endsWith('/followups/f1/review'));
  assert.equal(submitted.data.expected_version, 4);
  assert.equal(submitted.data.evidence.response_id, 7);
  task.sourceAttention = { status: 'pending_review' };
  page.data.overviewItems = [{ ...record, canReview: true }];
  await page.openReview({ currentTarget: { dataset: { id: 'f1' } } });
  assert.equal(page.data.reviewTarget.canReview, true);
  assert.equal(page.data.reviewTarget.canApprove, false);
  assert.match(page.data.reviewEvidenceError, /来源答卷已变更/);
});

test('mismatched external evidence remains reviewable for return but cannot be approved', async () => {
  const record = { id: 'f1', patient_id: 'p1', provider_id: 'doctor-1', status: 'in_review', mutation_version: 4,
    current_evidence: { source: 'external_form' }, effective_response: { task_id: 't1', response_id: 7 } };
  const { page, api } = harness(request => request.url.includes('fill-tasks')
    ? { id: 't1', patientId: 'other', followupVisitId: 'f1', status: 'confirmed', confirmation: { response_id: 7, remote_status: 'submitted', answers: [{ question_id: 2, answer_text: 'x' }] } }
    : record);
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1'; page.data.actorId = 'doctor-1'; page.data.sessionRole = 'doctor';
  page.data.overviewItems = [{ ...record, canReview: true }];
  await page.openReview({ currentTarget: { dataset: { id: 'f1' } } });
  assert.equal(page.data.reviewTarget.canApprove, false);
  assert.match(page.data.reviewEvidenceError, /无法核实/);
});

test('patient self-filled evidence is separately loaded and labelled for review', async () => {
  const record = { id: 'f1', patient_id: 'p1', provider_id: 'doctor-1', status: 'in_review', mutation_version: 4,
    current_evidence: { source: 'external_form' }, effective_response: { task_id: 't1', response_id: 7 } };
  const evidence = { fill_mode: 'patient_self', response_id: 7, remote_status: 'submitted', session_uuid: 's1',
    is_voided: false, user_id: null, verified_at: '2026-11-17T00:00:00Z',
    questionnaire_version_ref: { form_id: 10, family_id: 1, version: 1, definition_sha256: 'b'.repeat(64) },
    answers: [{ question_id: 9, answer_text: '患者回答' }] };
  evidence.snapshot_sha256 = patientSelfSnapshotDigest(evidence);
  const { page, api } = harness(request => {
    if (request.url.endsWith('/health-records/followups/f1')) return record;
    if (request.url.includes('/fill-tasks/')) throw Object.assign(new Error('not found'), { statusCode: 404 });
    return { id: 't1', patientId: 'p1', followupVisitId: 'f1', status: 'confirmed',
      remoteRefs: { questionnaire_id: 10 }, session: { status: 'submitted', sessionId: 's1' },
      verifiedEvidence: evidence };
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1'; page.data.actorId = 'doctor-1'; page.data.sessionRole = 'doctor';
  page.data.overviewItems = [{ ...record, canReview: true }];
  await page.openReview({ currentTarget: { dataset: { id: 'f1' } } });
  assert.equal(page.data.reviewTarget.canApprove, true);
  assert.equal(page.data.reviewTarget.evidenceLabel, '患者本人填写的问卷');
  assert.equal(page.data.reviewEvidenceRows[0].answer, '患者回答');
});

test('patient self-filled answer tampering invalidates its review digest', () => {
  const crypto = require('node:crypto');
  const evidence = { fill_mode: 'patient_self', session_uuid: 's1', response_id: 1, remote_status: 'submitted',
    submitted_at: '2026-11-17T00:00:00Z', updated_at: '2026-11-17T00:00:00Z',
    questionnaire_version_ref: { form_id: 1, family_id: 2, version: 3, definition_sha256: 'f'.repeat(64) },
    visit_code: null, answers: [{ question_id: 1, answer_text: '康复 🙂' }] };
  const canonical = value => Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
    : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
      : JSON.stringify(value);
  assert.equal(patientSelfSnapshotDigest(evidence), crypto.createHash('sha256').update(canonical(evidence)).digest('hex'));
  assert.equal(patientSelfSnapshotDigest(evidence), 'd66a0a4cbb91c1a047c2da37e99217671e0ac172f3babf98d9c82f241b368328');
  const digest = patientSelfSnapshotDigest(evidence);
  evidence.answers[0].answer_text = 'changed';
  assert.notEqual(patientSelfSnapshotDigest(evidence), digest);
});

test('a patient detail response from a prior login cannot repopulate the new account page', async () => {
  let releaseOldHealth;
  let releaseOldFollowups;
  const { page, api } = harness((request) => {
    if (request.url.includes('/doctors/health-records/old-patient')) return new Promise((resolve) => { releaseOldHealth = resolve; });
    if (request.url.includes('patient_id=old-patient')) return new Promise((resolve) => { releaseOldFollowups = resolve; });
    if (request.url.includes('/doctors/patients')) return [patient('new-patient')];
    return workbenchPage([], 0, 0, 50);
  });
  api.setSession({ id: 'doctor-old', role: 'doctor' });
  page._identityKey = 'doctor:doctor-old:1';
  page.data = { ...page.data, sessionRole: 'doctor', actorId: 'doctor-old', selectedPatientId: 'old-patient',
    selectedPatientName: '旧患者', detailLoading: false };
  const oldRead = page.loadPatientDetail(true);
  assert.equal(typeof releaseOldHealth, 'function');
  assert.equal(releaseOldFollowups, undefined);
  const readingVisits = page.setDetailTab({currentTarget:{dataset:{tab:'followups'}}});
  assert.equal(typeof releaseOldFollowups, 'function');

  api.setSession({ id: 'doctor-new', role: 'doctor' });
  releaseOldHealth({ id: 'old-patient', allergies: ['旧账号敏感资料'] });
  releaseOldFollowups(workbenchPage([{ id: 'old-followup', patient_id: 'old-patient', status: 'scheduled' }], 1));
  await Promise.all([oldRead, readingVisits]);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(page.data.selectedPatientId, '');
  assert.equal(page.data.healthRecord, null);
  assert.equal(page.data.followups.length, 0);
  assert.deepEqual(page.data.patients.map((item) => item.id), ['new-patient']);
  assert.equal(page.data.actorId, 'doctor-new');
});

test('care workbench opens the exact scoped training task and patient alert, and retains its queue on return', async () => {
  const planId = 'b'.repeat(24);
  const feedbackId = 'c'.repeat(24);
  const { page, api, calls } = harness(request => {
    if (request.url.includes('training-review-queue')) return {
      items: [{ id: feedbackId, plan_id: planId, patient_id: 'patient-1', patient_name: '示例患者' }], total: 1,
    };
    if (request.url.includes('/health/alerts/alerts')) return [{ id: 'alert-1', patient_id: 'patient-1', value: 12 }];
    if (new URL(request.url).pathname.endsWith('/doctors/patients')) {
      assert.equal(new URL(request.url).searchParams.get('q'), 'patient-1');
      return [{ id: 'other', name: '别的患者' }, { id: 'patient-1', name: '示例患者' }];
    }
    if (request.url.includes('/health-records/followup-workbench')) return workbenchPage();
    if (request.url.includes('/health-records/patient-1')) return { name: '示例患者', vitalSigns: [] };
    throw new Error(`Unexpected API call: ${request.url}`);
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page.onLoad({ view: 'workbench' });
  await new Promise(setImmediate);
  assert.equal(page.data.trainingQueue[0].id, feedbackId);
  assert.equal(page.data.healthAlerts[0].id, 'alert-1');
  assert.equal(page.data.healthAlerts[0].patientName, '示例患者');
  assert.equal(page.data.alertStatus, 'active');
  assert.equal(page.data.healthAlerts.length, 1);
  assert.equal(page.data.trainingQueue.length, 1);
  assert.equal(page.data.overviewTotal, 0);
  const locate = panel => page.locateQueue({ currentTarget: { dataset: { panel } } });
  locate('training');
  assert.equal(calls.at(-1).selector, '#queue-training');
  page.openTrainingFromQueue({ currentTarget: { dataset: { id: feedbackId } } });
  assert.equal(calls.at(-1).navigationUrl,
    `/pages/clinical/training/index?patientId=patient-1&patientName=${encodeURIComponent('示例患者')}&planId=${planId}&feedbackId=${feedbackId}&section=home`);
  locate('alerts');
  assert.equal(calls.at(-1).selector, '#queue-alerts');
  await page.openAlert({ currentTarget: { dataset: { id: 'alert-1' } } });
  assert.equal(page.data.selectedPatientName, '示例患者');
  assert.equal(page.data.selectedAlert.id, 'alert-1');
  page.backToPatients();
  assert.equal(page.data.viewMode, 'workbench');
  assert.equal(page.data.alertStatus, 'active');
  assert.equal(page.data.selectedAlert, null);
  assert.equal(page.data.healthAlerts[0].id, 'alert-1');
});

test('care workbench paginates training and alerts, records a disposition once, and can reopen it from history', async () => {
  const targetId = 'a'.repeat(24);
  const target = { id: targetId, patient_id: 'patient-1', value: 120, status: 'active', version: 1 };
  const otherAlerts = [1, 2, 3, 4].map(number => ({ ...target, id: String(number).repeat(24) }));
  const training = Array.from({ length: 5 }, (_, index) => ({ id: 'feedback-' + index }));
  let receipt;
  const { page, api, calls } = harness(request => {
    const url = new URL(request.url);
    const skip = Number(url.searchParams.get('skip'));
    const limit = Number(url.searchParams.get('limit'));
    if (url.pathname.endsWith('/training-review-queue')) {
      return { items: training.slice(skip, skip + limit), total: training.length };
    }
    if (url.pathname.endsWith('/health/alerts/alerts/' + targetId) && request.method === 'PUT') {
      if (!receipt) {
        receipt = { ...target, status: request.data.status, resolution_notes: request.data.resolution_notes,
          resolved_at: '2026-12-01T10:00:00Z', version: 2 };
        throw new Error('连接中断，请重试');
      }
      return receipt;
    }
    if (url.pathname.endsWith('/health/alerts/alerts')) {
      const status = url.searchParams.get('status');
      if (status === 'ignored') return receipt ? [receipt] : [];
      if (status === 'resolved') return [];
      const active = receipt ? otherAlerts : [...otherAlerts.slice(0, 3), target, otherAlerts[3]];
      return active.slice(skip, skip + limit);
    }
    if (url.pathname.endsWith('/followup-workbench')) return workbenchPage();
    return { name: '示例患者', vitalSigns: [] };
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page.onLoad({ view: 'workbench' });
  await new Promise(setImmediate);
  assert.equal(page.data.trainingHasMore, true);
  assert.equal(page.data.alertsHasMore, true);
  assert.equal(page.data.healthAlerts.length, 3);
  assert.equal(page.data.alertsSkip, 3);
  await Promise.all([page.loadMoreTraining(), page.loadMoreAlerts()]);
  assert.equal(page.data.trainingQueue.length, 5);
  assert.equal(page.data.trainingHasMore, false);
  assert.equal(page.data.healthAlerts.length, 5);
  assert.equal(page.data.alertsHasMore, false);
  assert.equal(page.data.alertsSkip, 5);
  await page.openAlert({ currentTarget: { dataset: { id: targetId } } });
  const ignore = { currentTarget: { dataset: { status: 'ignored' } } };
  await page.disposeAlert(ignore);
  assert.match(page.data.alertDispositionError, /填写处置意见/);
  page.onAlertNote({ detail: { value: ' 记录了处置意见 ' } });
  await page.disposeAlert(ignore);
  assert.equal(page.data.selectedAlert.status, 'active');
  assert.match(page.data.alertDispositionError, /连接中断/);
  await page.disposeAlert(ignore);
  assert.equal(page.data.selectedAlert.status, 'ignored');
  assert.equal(page.data.selectedAlert.resolution_notes, '记录了处置意见');
  assert.equal(page.data.healthAlerts.some(alert => alert.id === targetId), false);
  const writes = calls.filter(call => call.method === 'PUT');
  assert.equal(writes.length, 2);
  assert.deepEqual({ ...writes[0].data }, { ...writes[1].data });
  assert.equal(writes[0].data.expected_version, 1);
  assert.equal(new URL(writes[0].url).search, '');
  await page.disposeAlert(ignore);
  assert.equal(calls.filter(call => call.method === 'PUT').length, 2);

  page.backToPatients();
  await page.selectAlertStatus({ currentTarget: { dataset: { status: 'ignored' } } });
  await page.openAlert({ currentTarget: { dataset: { id: targetId } } });
  assert.equal(page.data.selectedAlert.status, 'ignored');
  assert.equal(page.data.selectedAlert.resolution_notes, '记录了处置意见');
});

test('stale alert dispositions reload the current record without dropping the note', async () => {
  const id = 'b'.repeat(24);
  const alert = { id, patient_id: 'patient-1', value: 12, status: 'active', version: 2 };
  const { page, api } = harness(request => {
    if (request.url.endsWith('/health/alerts/alerts/' + id)) {
      if (request.method === 'PUT') throw Object.assign(new Error('版本变化'), { statusCode: 409 });
      return { ...alert, version: 3 };
    }
    if (request.url.includes('/health/alerts/alerts?')) return [alert];
    if (request.url.includes('training-review')) return { items: [], total: 0 };
    if (request.url.includes('followup-workbench')) return workbenchPage();
    return { name: '示例患者', vitalSigns: [] };
  });
  api.setSession({ id: 'health-1', role: 'health_manager' });
  page.onLoad({ view: 'workbench' });
  await new Promise(setImmediate);
  await page.openAlert({ currentTarget: { dataset: { id } } });
  page.onAlertNote({ detail: { value: '复核后记录' } });
  await page.disposeAlert({ currentTarget: { dataset: { status: 'resolved' } } });
  assert.match(page.data.alertDispositionError, /已被更新/);
  await page.refreshSelectedAlert();
  assert.equal(page.data.selectedAlert.version, 3);
  assert.equal(page.data.alertNote, '复核后记录');
  assert.equal(page.data.alertDispositionError, '');
});

test('alert draft stays on cancel and is discarded only after confirmation for the same alert', () => {
  const { page, api, wx, calls } = harness(() => ({}));
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1';
  const alert = { id: 'a'.repeat(24), patient_id: 'patient-1', status: 'active' };
  page.setData({ viewMode: 'patients', returnView: 'workbench', selectedPatientId: 'patient-1', selectedAlert: alert });
  let modal;
  let enabled = 0;
  let disabled = 0;
  wx.showModal = options => { modal = options; };
  wx.enableAlertBeforeUnload = () => { enabled += 1; };
  wx.disableAlertBeforeUnload = () => { disabled += 1; };

  page.onAlertNote({ detail: { value: '已联系患者' } });
  page.onAlertNote({ detail: { value: '已联系患者并核实' } });
  assert.equal(enabled, 1);
  assert.equal(page.navigationState(), 'draft');
  page.backToPatients();
  assert.match(modal.title, /放弃未保存/);
  modal.success({ confirm: false });
  assert.equal(page.data.selectedAlert.id, alert.id);
  assert.equal(page.data.alertNote, '已联系患者并核实');
  assert.equal(disabled, 0);
  page.backToPatients();
  modal.success({ confirm: true });
  assert.equal(page.data.selectedAlert, null);
  assert.equal(page.data.alertNote, '');
  assert.equal(page.data.viewMode, 'workbench');
  assert.equal(disabled, 1);
  assert.equal(calls.some(call => call.method === 'PUT'), false);
});

test('a stale leave confirmation cannot clear another alert or a changed draft', () => {
  const { page, api, wx } = harness(() => ({}));
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1';
  page.setData({ viewMode: 'patients', returnView: 'workbench', selectedPatientId: 'p1',
    selectedAlert: { id: 'alert-1', patient_id: 'p1' }, alertNote: '第一份意见' });
  let modal;
  wx.showModal = options => { modal = options; };
  page.backToPatients();
  page.setData({ selectedPatientId: 'p2', selectedAlert: { id: 'alert-2', patient_id: 'p2' }, alertNote: '第二份意见' });
  modal.success({ confirm: true });
  assert.equal(page.data.selectedPatientId, 'p2');
  assert.equal(page.data.alertNote, '第二份意见');

  page.backToPatients();
  page.setData({ alertNote: '修改后的意见' });
  modal.success({ confirm: true });
  assert.equal(page.data.selectedPatientId, 'p2');
  assert.equal(page.data.alertNote, '修改后的意见');
});

test('alert link prompts before navigating back, and submitting blocks return', () => {
  const { page, api, wx, calls } = harness(() => ({}));
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identityKey = 'doctor:doctor-1:1';
  page.setData({ viewMode: 'alert', selectedPatientId: 'p1', selectedAlert: { id: 'alert-1' }, alertNote: '处置意见' });
  let modal;
  wx.showModal = options => { modal = options; };
  page.setData({ alertSaving: true });
  page.backToPatients();
  assert.equal(modal, undefined);
  assert.equal(page.navigationState(), 'pending');
  page.setData({ alertSaving: false });
  page.backToPatients();
  modal.success({ confirm: false });
  assert.equal(calls.some(call => call.wentBack), false);
  page.backToPatients();
  modal.success({ confirm: true });
  assert.equal(calls.filter(call => call.wentBack).length, 1);
});

test('a receipt showing a later disposition displays its history without claiming this write succeeded', async () => {
  const id = 'd'.repeat(24);
  const alert = { id, patient_id: 'patient-1', value: 12, status: 'active', version: 2 };
  const { page, api } = harness(request => {
    if (request.method === 'PUT') return { ...alert, version: 4, status: 'ignored', resolution_notes: '其他处置意见' };
    if (request.url.includes('/health/alerts/alerts?')) return page.data.selectedAlert?.status === 'ignored' ? [] : [alert];
    if (request.url.includes('training-review')) return { items: [], total: 0 };
    if (request.url.includes('followup-workbench')) return workbenchPage();
    return { name: '示例患者', vitalSigns: [] };
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page.onLoad({ view: 'workbench' });
  await new Promise(setImmediate);
  await page.openAlert({ currentTarget: { dataset: { id } } });
  page.onAlertNote({ detail: { value: '标记已处理' } });
  await page.disposeAlert({ currentTarget: { dataset: { status: 'resolved' } } });
  assert.equal(page.data.selectedAlert.status, 'ignored');
  assert.equal(page.data.selectedAlert.resolution_notes, '其他处置意见');
  assert.equal(page.data.message, '');
  assert.match(page.data.alertDispositionError, /状态已经变化/);
  page.backToPatients();
  assert.equal(page.data.selectedAlert, null);
  assert.equal(page.data.alertSaving, false);
});

test('a pending alert page cannot reinsert a disposed alert after the queue refreshes', async () => {
  const id = 'e'.repeat(24);
  const alert = { id, patient_id: 'patient-1', value: 12, status: 'active', version: 0 };
  const otherAlerts = [1, 2, 3].map(number => ({ ...alert, id: String(number).repeat(24) }));
  let releaseOldPage;
  let saved = false;
  const { page, api } = harness(request => {
    if (request.method === 'PUT') {
      saved = true;
      return { ...alert, version: 1, status: 'resolved', resolution_notes: request.data.resolution_notes };
    }
    if (request.url.includes('/health/alerts/alerts?')) {
      if (request.url.includes('skip=3')) return new Promise(resolve => { releaseOldPage = resolve; });
      return saved ? otherAlerts : [alert, ...otherAlerts];
    }
    if (request.url.includes('training-review')) return { items: [], total: 0 };
    if (request.url.includes('followup-workbench')) return workbenchPage();
    return { name: '示例患者', vitalSigns: [] };
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page.onLoad({ view: 'workbench' });
  await new Promise(setImmediate);
  const oldPage = page.loadMoreAlerts();
  await page.openAlert({ currentTarget: { dataset: { id } } });
  page.onAlertNote({ detail: { value: '已复核' } });
  await page.disposeAlert({ currentTarget: { dataset: { status: 'resolved' } } });
  releaseOldPage([alert]);
  await oldPage;
  assert.equal(page.data.healthAlerts.some(row => row.id === id), false);
  assert.equal(page.data.alertsLoading, false);
});

const tap = dataset => ({ currentTarget: { dataset } });
const pendingReview = { id: 'f1', patient_id: 'p1', provider_id: 'staff', status: 'in_review',
  mutation_version: 4, current_evidence: { source: 'manual_entry' }, canReview: true };
function reviewPage(handler, role = 'doctor') {
  const scope = harness(handler);
  scope.api.setSession({ id: 'staff', role });
  scope.page._identityKey = role + ':staff:1';
  scope.page.setData({ sessionRole: role, actorId: 'staff', patients: [patient('p1'), patient('p2')],
    overviewItems: [pendingReview] });
  return scope;
}

for (const role of ['doctor', 'health_manager']) {
  for (const stage of ['detail', 'evidence']) {
    test(role + ' discards late review ' + stage + ' across A → B → A', async () => {
      let finish;
      const slow = new Promise(resolve => { finish = resolve; });
      const { page, calls } = reviewPage(({url}) => {
        if (url.endsWith('/followups/f1')) return stage === 'detail' ? slow : {
          ...pendingReview, current_evidence: {source:'external_form'}, effective_response:{task_id:'t1',response_id:7} };
        if (url.endsWith('/fill-tasks/t1')) return slow;
        if (url.includes('followup-workbench')) return workbenchPage(url.includes('patient_id=p1') ? [pendingReview] : []);
        return { vitalSigns: [] };
      }, role);
      await page.selectPatient(tap({id:'p1'}));
      await page.setDetailTab(tap({tab:'followups'}));
      const loading = page.openReview(tap({id:'f1'}));
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(page.data.reviewLoading, true);
      for (const id of ['p2','p1']) {
        page.backToPatients();
        await page.selectPatient(tap({id}));
        assert.equal(page.data.reviewLoading, false);
      }
      finish(pendingReview);
      await loading;
      assert.equal(page.data.reviewTarget, null);
      assert.equal(page.data.error, '');
      await page.submitReview(tap({decision:'approved'}));
      assert.ok(!calls.some(call => call.method === 'POST'));
    });
  }
}
test('queue checks review patient, record and server receipt before confirming', async () => {
  let record = pendingReview, receipt = {};
  const {page,calls} = reviewPage(({url}) => url.endsWith('/review') ? receipt : record);
  for (const change of [{id:'other'}, {patient_id:'p2'}]) {
    record = {...pendingReview, ...change};
    await page.openReview(tap({id:'f1'}));
    assert.equal(page.data.reviewTarget, null);
  }
  record = pendingReview;
  const valid = {...record, mutation_version:5, status:'completed', review:{decision:'approved',reviewer_id:'staff'}};
  for (const change of [{id:'other'}, {patient_id:'p2'}, {mutation_version:4}, {review:{}}, {status:'in_review'}]) {
    receipt = {...valid,...change};
    await page.openReview(tap({id:'f1'}));
    page.onReviewComment({detail:{value:'核实意见'}});
    await page.submitReview(tap({decision:'approved'}));
    assert.match(page.data.error, /核实/);
    assert.equal(page.data.reviewComment,'核实意见');
    assert.equal(page.data.message,'');
    const count = calls.length;
    await page.submitReview(tap({decision:'approved'}));
    assert.equal(calls.length,count);
    await page.reloadReview();
    assert.equal(page.data.reviewComment,'核实意见');
    assert.equal(page.data.reviewUncertain,false);
  }
  receipt = valid;
  await page.openReview(tap({id:'f1'}));
  await page.submitReview(tap({decision:'approved'}));
  assert.match(page.data.message,/已通过/);
});

test('workbench shortcuts scroll only to supported queues in the current session', () => {
  const { page, api, calls } = harness(() => workbenchPage());
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page.onLoad({ view: 'workbench' });
  const locate = panel => page.locateQueue({ currentTarget: { dataset: { panel } } });
  locate('training');
  locate('alerts');
  locate('other');
  api.setSession({ id: 'doctor-2', role: 'doctor' });
  locate('alerts');
  assert.deepEqual(calls.filter(call => call.selector).map(call => call.selector), ['#queue-training', '#queue-alerts']);
});

test('follow-up calendar combines clinic days with status and clears them independently', async () => {
  const { page, api, calls } = harness(() => workbenchPage());
  api.setSession({ id: 'manager-1', role: 'health_manager' });
  page._identityKey = 'health_manager:manager-1:1';
  page.setData({ sessionRole:'health_manager', viewMode:'followups' });
  const select = (value, action) => page.chooseVisitDay({ detail:{value}, currentTarget:{dataset:{action}} });
  await select('2026-02-30');
  assert.equal(calls.length,0);
  await select('2026-12-31');
  await page.chooseQueueStatus({currentTarget:{dataset:{status:'in_review'}}});
  const date = new URL(calls.at(-1).url).searchParams;
  assert.equal(date.get('status'),'in_review');
  assert.equal(date.get('start_date'),'2026-12-30T16:00:00.000Z');
  assert.equal(date.get('end_date'),'2026-12-31T16:00:00.000Z');
  assert.equal(date.get('sort_order'),'asc');
  await select(null,'clear');
  const cleared = new URL(calls.at(-1).url).searchParams;
  assert.equal(cleared.get('status'),'in_review');
  assert.equal(cleared.has('start_date'),false);
});

test('follow-up responsibility uses server reviewer scope and does not confuse author with handed-off owner', () => {
  const { page } = harness(() => []);
  page.setData({ actorId: 'staff-a' });
  const base = { status:'in_review', provider_id:'staff-b', created_by:'staff-a', current_evidence:{source:'manual_entry'} };
  const handed = page.formatFollowup({...base, provider_handed_off:true, review_responsible_ids:['staff-b']});
  assert.equal(handed.canReview, false);
  assert.equal(handed.responsibilityLabel, '当前负责人：其他医护');
  assert.equal(handed.reviewResponsibilityLabel, '需责任医护审阅');
  const shared = page.formatFollowup({...base, review_responsible_ids:['staff-a','staff-b']});
  assert.equal(shared.canReview, true);
  assert.equal(shared.reviewResponsibilityLabel, '本人可审阅');
  assert.equal(page.formatFollowup({...base, review_responsible_ids:[]}).canReview, false);
  assert.equal(page.formatFollowup({...base, provider_id:'staff-a'}).responsibilityLabel, '当前负责人：本人');
});

test('preparation loads only on request, paginates, and copies scoped computer links', async () => {
  const items = [
    { patient_id:'p1', patient_name:'患者甲', step:'intake' },
    { patient_id:'p2', patient_name:'患者乙', step:'chart' },
    { patient_id:'p3', patient_name:'患者丙', step:'assess' },
    { patient_id:'p4', patient_name:'患者丁', step:'create' },
    { patient_id:'p5', patient_name:'患者戊', step:'draft', plan_id:'plan5' },
  ];
  const { page, api, calls } = harness(({ url }) => {
    if (!url.includes('/preparation?')) throw new Error('unexpected request');
    const query = new URL(url).searchParams;
    const skip = Number(query.get('skip'));
    return { items:items.slice(skip, skip + 3), total:items.length };
  });
  api.setSession({ id:'doctor-1', role:'doctor' });
  page._identityKey = 'doctor:doctor-1:1'; page._careWorkGeneration = 0;
  page.setData({ actorId:'doctor-1', sessionRole:'doctor', viewMode:'workbench' });
  assert.equal(calls.length, 0, 'preparation is not preloaded');
  await page.togglePreparation();
  assert.equal(page.data.preparationItems.length, 3);
  assert.equal(page.data.preparationHasMore, true);
  await page.loadMorePreparation();
  assert.equal(page.data.preparationItems.length, 5);
  assert.equal(page.data.preparationHasMore, false);
  page.copyPreparationLink({currentTarget:{dataset:{index:0}}});
  page.copyPreparationLink({currentTarget:{dataset:{index:3}}});
  page.copyPreparationLink({currentTarget:{dataset:{index:4}}});
  assert.deepEqual(calls.filter(call => call.clipboard).map(call => call.clipboard), [
    'https://rehab.example/app/doctor/clinical?patientId=p1&action=intake',
    'https://rehab.example/app/rehab-plans?patientId=p4&create=1',
    'https://rehab.example/app/rehab-plans?patientId=p5&planId=plan5',
  ]);
  api.setSession({id:'another',role:'doctor'});
  page.copyPreparationLink({currentTarget:{dataset:{index:0}}});
  assert.equal(calls.filter(call => call.clipboard).length, 3, 'another identity cannot copy prior account data');
});

test('therapist cannot follow a doctor-only intake link from preparation', async () => {
  const { page, api, calls } = harness(() => ({items:[{patient_id:'p1',patient_name:'示例',step:'intake'}],total:1}));
  api.setSession({id:'staff',role:'health_manager'});
  page._identityKey = 'health_manager:staff:1'; page._careWorkGeneration = 0;
  page.setData({actorId:'staff',sessionRole:'health_manager',viewMode:'workbench'});
  await page.togglePreparation();
  assert.match(page.data.preparationError,/格式异常/);
  assert.equal(page.data.preparationItems.length,0);
  page.copyPreparationLink({currentTarget:{dataset:{index:0}}});
  assert.equal(calls.filter(call => call.clipboard).length,0);
});

test('preparation rejects incomplete pages and discards results after identity change', async () => {
  let finish;
  const { page, api } = harness(() => new Promise(resolve => { finish = resolve; }));
  api.setSession({id:'doctor-1',role:'doctor'});
  page._identityKey = 'doctor:doctor-1:1'; page._careWorkGeneration = 0;
  page.setData({actorId:'doctor-1',sessionRole:'doctor',viewMode:'workbench'});
  const pending = page.togglePreparation();
  api.clearSession();
  finish({items:[{patient_id:'p1',patient_name:'示例',step:'intake'}],total:1});
  await pending;
  assert.equal(page.data.preparationItems.length,0);
  assert.equal(page.data.preparationOpen,false);
  api.setSession({id:'doctor-1',role:'doctor'});
  page._identityKey = page.identityFrom(api.getSession()).key;
  page.setData({actorId:'doctor-1',sessionRole:'doctor',viewMode:'workbench'});
  const invalid = page.togglePreparation();
  finish({items:[],total:2});
  await invalid;
  assert.match(page.data.preparationError,/格式异常/);
  assert.equal(page.data.preparationTotal,null);
});

test('patient messages remain available to both clinical roles; only knowledge stays doctor scoped', () => {
  for (const role of ['doctor', 'health_manager']) {
    const { page, api, calls } = harness(() => []);
    api.setSession({ id: 'staff', role });
    page._identityKey = role + ':staff:1';
    page.setData({ sessionRole: role });
    const open = tool => page.openClinicalTool({ currentTarget: { dataset: { tool } } });
    page.openMessages();
    page.setData({selectedPatientId:'entity'});
    page.openMessages();
    open('assistant');
    open('knowledge');
    open('../admin');
    api.setSession({id:'different', role});
    open('assistant');
    page.openMessages();
    assert.deepEqual(calls.map(call => call.navigationUrl), ['/pages/messages/index/index', '/pages/messages/index/index?patientId=entity',
      '/pages/clinical/assistant/index', ...(role === 'doctor' ? ['/pages/clinical/knowledge/index'] : [])]);
  }
});

test('clinical native title follows the visible view, never a patient name or a hidden page', () => {
  const { page, wx } = harness(() => []);
  const titles = [];
  wx.setNavigationBarTitle = ({ title }) => titles.push(title);
  page.onShow();
  page.setView({ viewMode: 'workbench' });
  page.setView({ viewMode: 'followups' });
  page.setView({ selectedPatientId: 'demo', selectedPatientName: '示例' });
  page.setView({ selectedPatientId: '', viewMode: 'patients' });
  page.setView({ viewMode: 'alert' });
  page.onHide();
  page.setView({ viewMode: 'workbench' });
  assert.deepEqual(titles.slice(-5), ['工作台', '随访记录', '患者详情', '患者', '健康预警']);
});

test('clinical discovery opens role tools without loading the workbench or a patient list', async () => {
  for (const role of ['doctor', 'health_manager']) {
    const { page, api, calls, wx } = harness(() => []);
    const titles = [];
    wx.setNavigationBarTitle = ({ title }) => titles.push(title);
    api.setSession({ id: role + '-1', role });
    page.onLoad({ view: 'discover' });
    page.onShow();
    await page.refresh();
    assert.equal(page.data.viewMode, 'discover');
    assert.equal(titles.at(-1), '发现');
    assert.equal(calls.length, 0);
    page.openTasks();
    page.openClinicalTool({ currentTarget: { dataset: { tool: 'assistant' } } });
    page.openClinicalTool({ currentTarget: { dataset: { tool: 'knowledge' } } });
    assert.deepEqual(calls.map(call => call.navigationUrl), [
      '/pages/clinical/tasks/index?section=discover',
      '/pages/clinical/assistant/index',
      ...(role === 'doctor' ? ['/pages/clinical/knowledge/index'] : []),
    ]);
    page.choosePatientForNewFollowup();
    assert.equal(page.data.chooseForSchedule, true);
    page.backToPatients();
    assert.equal(page.data.viewMode, 'discover');
  }
});

test('therapist shortcuts keep training selection separate from normal patient and follow-up browsing', async () => {
  const { page, api, calls } = harness(() => [patient('abc')]);
  api.setSession({ id: 'therapist', role: 'health_manager' });
  page.onLoad({ view: 'discover' });
  const tap = dataset => ({ currentTarget: { dataset } });
  page.openDirectory(tap({ view: 'patients' }));
  page.openDirectory(tap({ view: 'followups' }));
  page.openDirectory(tap({ view: 'patients', intent: 'training' }));
  page.openClinicalTool(tap({ tool: 'education' }));
  assert.deepEqual(calls.map(row => row.navigationUrl), [
    '/pages/clinical/index/index?view=patients', '/pages/clinical/index/index?view=followups',
    '/pages/clinical/index/index?view=patients&intent=training', '/pages/clinical/education/index',
  ]);
  const picker = harness(() => [patient('abc')]);
  picker.api.setSession({ id: 'therapist', role: 'health_manager' });
  picker.page.onLoad({ view: 'patients', intent: 'training' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(picker.page.data.chooseForTraining, true);
  await picker.page.selectPatient(tap({ id: 'missing' }));
  assert.equal(picker.calls.length, 1);
  await picker.page.selectPatient(tap({ id: 'abc' }));
  assert.equal(picker.calls[1].navigationUrl, '/pages/clinical/training/index?patientId=abc&patientName=' +
    encodeURIComponent('患者abc') + '&section=home');
  assert.equal(picker.page.data.selectedPatientId, '');
  picker.api.setSession({ id: 'other', role: 'doctor' });
  await picker.page.selectPatient(tap({ id: 'abc' }));
  assert.equal(picker.page.data.chooseForTraining, false);
  picker.page.openClinicalTool(tap({tool:'education'}));
  assert.equal(picker.calls.filter(row => row.navigationUrl).length, 1);
});

test('provider checks every measurement before displaying a compact summary and can retry', async () => {
  const fact = { patient_id:'p1', recorded_at:'2026-12-28T00:00:00Z',
    data_content:{ type:'heart_rate', value:76, unit:'bpm' }, metadata:{quality_flags:['待复核']} };
  let response = {};
  const {page,calls} = reviewPage(() => response, 'health_manager');
  await page.selectPatient(tap({id:'p1'}));
  assert.match(page.data.error, /生命体征/);
  for (const patient_id of ['p2', undefined]) {
    response = { vitalSigns:[fact, {...fact, patient_id}] };
    await page.retryDetail();
    assert.equal(page.data.healthRecord, null);
    assert.match(page.data.error, /所属患者/);
  }
  response = { vitalSigns:[fact, {...fact, recorded_at:'2026-12-28T00:00:00'}] };
  await page.retryDetail();
  assert.equal(page.data.error, '');
  const { vitalRows } = page.data.healthRecord;
  assert.equal(vitalRows[0].display, '心率 76 bpm');
  assert.equal(vitalRows[0].quality, '待复核');
  assert.equal(vitalRows[0].date, vitalRows[1].date);
  assert.equal(vitalRows[0].latest, true);
  assert.equal(vitalRows[1].latest, false);
  page.toggleVitals();
  assert.equal(page.data.showMoreVitals, true);
  assert.ok(calls.every(call => call.url.endsWith('/health-managers/health-records/p1')));
});

test('cancel after selecting a visit patient restores existing visits without fetching unrelated records', async () => {
  const {page,calls} = reviewPage(() => workbenchPage([pendingReview]));
  page.setData({viewMode:'followups'});
  page.choosePatientForNewFollowup();
  await page.selectPatient(tap({id:'p1'}));
  assert.equal(page.data.createOpen, true);
  page.closeCreate();
  assert.equal(page.data.detailTab, 'followups');
  assert.equal(page.data.followups[0].id, 'f1');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /followup-workbench\?patient_id=p1/);
});

test('pending visit shortcut includes appointment requests and can return to all statuses', async () => {
  const {page,api,calls} = harness(() => workbenchPage());
  api.setSession({role:'health_manager', id:'staff'});
  page.onLoad({view:'followups',queue:'pending'});
  await new Promise(setImmediate);
  const query = new URL(calls[0].url).searchParams;
  assert.deepEqual(query.getAll('status'), ['awaiting_fill','in_review','overdue']);
  assert.equal(query.get('include_appointment_requests'), 'true');
  await page.selectFollowupStatus({detail:{value:0}});
  assert.equal(new URL(calls.at(-1).url).searchParams.has('status'), false);
});

for (const role of ['doctor','health_manager']) {
  test(role + ' can open training directly even when there are no pending reviews', async () => {
    const {page,api,calls} = harness(() => ({items:[],total:0}));
    api.setSession({role,id:'staff'});
    page.onLoad({view:'training'});
    await page.onShow();
    assert.equal(calls.length,1);
    assert.match(calls[0].url,/training-review-queue/);
    page.openDirectory(tap({view:'training'}));
    assert.equal(calls.at(-1).navigationUrl,'/pages/clinical/index/index?view=training');
  });
}

test('verified assessment history is requested on demand and rejects another patient', async () => {
  let id = 'p2';
  const {page,calls} = reviewPage(({url}) => url.includes('assessment_history=true')
    ? {patientId:id,items:[{id:'r1',title:'示例初评',purpose:'initial_assessment',
      confirmedAt:'2026-12-28T00:00:00Z',needsReview:true}],total:1} : {vitalSigns:[]});
  await page.selectPatient(tap({id:'p1'}));
  assert.equal(calls.length,1);
  await page.setDetailTab(tap({tab:'assessments'}));
  assert.match(page.data.error,/核对评估记录/);
  assert.equal(page.data.assessmentRows.length,0);
  id = 'p1';
  await page.retryDetail();
  assert.match(calls.at(-1).url,/patient_id=p1/);
  assert.equal(page.data.assessmentRows[0].needsReview,true);
  page.backToPatients();
  assert.equal(page.data.assessmentRows.length,0);
});

test('assessment history drops previous pages after revocation and retries from the beginning', async () => {
  let denied = false;
  const {page,calls} = reviewPage(async () => {
    if (denied) throw Object.assign(new Error('授权已失效'), {statusCode:403});
    return {patientId:'p1',items:[{id:'first',title:'示例初评',purpose:'initial_assessment',
      confirmedAt:'2026-12-28T00:00:00Z'}],total:2};
  });
  page.setView({selectedPatientId:'p1',detailTab:'assessments'});
  await page.loadPatientDetail(true);
  assert.equal(page.data.assessmentRows.length,1);
  assert.equal(page.data.hasMore,true);
  denied = true;
  await page.loadMore();
  assert.ok(page.data.error);
  assert.equal(page.data.assessmentRows.length,0);
  assert.equal(page.data.hasMore,false);
  assert.equal(page.data.skip,0);
  denied = false;
  await page.retryDetail();
  assert.match(calls.at(-1).url,/skip=0/);
  assert.equal(page.data.assessmentRows.length,1);
});
