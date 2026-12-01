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
    navigateTo({ url }) { calls.push({ navigationUrl: url }); },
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
      if (name === '../../../services/api') return api;
      if (name === '../../../services/navigation') return { openCapture: (patientId, intent) => calls.push({ capturePatientId: patientId, intent }) };
      if (name === '../../../utils/reviewEvidence') return require('../miniprogram/utils/reviewEvidence');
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
  return { page, api, calls };
}

const patient = (id) => ({ id, name: `患者${id}`, diagnosis: '膝关节康复' });
const workbenchPage = (items = [], total = items.length, skip = 0, limit = 50) => ({ items, total, skip, limit, status_counts: {} });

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
  page.backToPatients();
  assert.equal(page.data.viewMode, 'followups');
  assert.equal(page.data.overviewItems[0].id, 'f1');
  assert.equal(page.data.selectedPatientId, '');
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
    selectedPatientName: '患者 patient-7', scheduledDate: '2026-11-17', scheduledTime: '09:30',
    description: '电话核对康复训练执行情况', typeIndex: 0, createOpen: true };

  await page.createFollowup();
  const post = calls.find((call) => call.method === 'POST');
  assert.ok(post);
  assert.deepEqual(JSON.parse(JSON.stringify(post.data)), {
    patient_id: 'patient-7', follow_up_type: 'phone',
    scheduled_date: new Date('2026-11-17T09:30:00').toISOString(),
    provider_id: 'doctor-1', description: '电话核对康复训练执行情况', questions: [],
  });
  assert.equal(page.data.message, '随访计划已保存。');
  assert.match(calls.find((call) => call.url.includes('/followup-workbench')).url, /patient_id=patient-7&skip=0&limit=50$/);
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
  while (!releaseOldHealth || !releaseOldFollowups) await new Promise((resolve) => setImmediate(resolve));

  api.setSession({ id: 'doctor-new', role: 'doctor' });
  releaseOldHealth({ id: 'old-patient', allergies: ['旧账号敏感资料'] });
  releaseOldFollowups(workbenchPage([{ id: 'old-followup', patient_id: 'old-patient', status: 'scheduled' }], 1));
  await oldRead;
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
    if (request.url.includes('/health-records/followup-workbench')) return workbenchPage();
    if (request.url.includes('/health-records/patient-1')) return { name: '示例患者' };
    throw new Error(`Unexpected API call: ${request.url}`);
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page.onLoad({ view: 'workbench' });
  await new Promise(setImmediate);
  assert.equal(page.data.trainingQueue[0].id, feedbackId);
  assert.equal(page.data.healthAlerts[0].id, 'alert-1');
  page.openTrainingFromQueue({ currentTarget: { dataset: { id: feedbackId } } });
  assert.equal(calls.at(-1).navigationUrl,
    `/pages/clinical/training/index?patientId=patient-1&patientName=${encodeURIComponent('示例患者')}&planId=${planId}&feedbackId=${feedbackId}&section=home`);
  await page.openAlert({ currentTarget: { dataset: { id: 'alert-1' } } });
  assert.equal(page.data.selectedPatientName, '示例患者');
  assert.equal(page.data.selectedAlert.id, 'alert-1');
  page.backToPatients();
  assert.equal(page.data.viewMode, 'workbench');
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
    return { name: '示例患者' };
  });
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page.onLoad({ view: 'workbench' });
  await new Promise(setImmediate);
  assert.equal(page.data.trainingHasMore, true);
  assert.equal(page.data.alertsHasMore, true);
  await Promise.all([page.loadMoreTraining(), page.loadMoreAlerts()]);
  assert.equal(page.data.trainingQueue.length, 5);
  assert.equal(page.data.trainingHasMore, false);
  assert.equal(page.data.healthAlerts.length, 5);
  assert.equal(page.data.alertsHasMore, false);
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
    return { name: '示例患者' };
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

test('a receipt showing a later disposition displays its history without claiming this write succeeded', async () => {
  const id = 'd'.repeat(24);
  const alert = { id, patient_id: 'patient-1', value: 12, status: 'active', version: 2 };
  const { page, api } = harness(request => {
    if (request.method === 'PUT') return { ...alert, version: 4, status: 'ignored', resolution_notes: '其他处置意见' };
    if (request.url.includes('/health/alerts/alerts?')) return page.data.selectedAlert?.status === 'ignored' ? [] : [alert];
    if (request.url.includes('training-review')) return { items: [], total: 0 };
    if (request.url.includes('followup-workbench')) return workbenchPage();
    return { name: '示例患者' };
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
    return { name: '示例患者' };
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
