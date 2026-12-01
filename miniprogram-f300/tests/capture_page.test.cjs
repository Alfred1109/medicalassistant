const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createClient } = require('../miniprogram/services/api');

async function createPage(actor, query, responseForRequest) {
  const requests = [];
  const navigations = [];
  const wx = {
    getStorageSync() { return ''; },
    removeStorageSync() {},
    request(options) {
      requests.push(options.url);
      let data = [];
      if (options.url.endsWith('/users/me')) data = { id: actor.id, name: '本人' };
      if (options.url.includes('/doctors/patients')) data = [
        { id: 'patient-1', name: '患者一' },
        { id: 'patient-2', name: '患者二' },
      ];
      if (options.url.includes('/admin/clinical-patients?q=admin-outside-list')) data = [{ id: 'admin-outside-list', name: '列表外授权患者' }];
      else if (options.url.includes('/admin/clinical-patients?q=')) data = [];
      else if (options.url.includes('/admin/clinical-patients')) data = [{ id: 'admin-patient', name: '管理员可见患者' }];
      if (options.url.includes('/doctors/health-records/patient-3')) data = { id: 'record-3', name: '目录外授权患者' };
      if (options.url.includes('/devices/')) data = [{ id: 'f300-1', model: 'Veepoo F300', name: 'F300' }];
      if (options.url.includes('/data?data_type=heart_rate')) data = [];
      if (responseForRequest) data = responseForRequest(options, data);
      options.success({ statusCode: 200, data });
    },
    navigateBack() {},
    navigateTo({ url }) { navigations.push(url); },
    reLaunch() {},
  };
  const api = createClient('https://test.invalid/api', () => wx);
  api.setSession(actor);
  let definition;
  const ble = {
    veepooWeiXinSDKStopSearchBleManager(callback) { callback(); },
    veepooWeiXinSDKloseBluetoothAdapterManager(callback) { callback(); },
  };
  const feature = {};
  const context = {
    wx,
    Page(value) { definition = value; },
    getCurrentPages() { return [{ route: 'pages/index/index' }, { route: 'pages/patient/home/index' }]; },
    Date, Promise, Number, String, Array, Math, Object, JSON,
    setTimeout() { return 1; },
    clearTimeout() {},
    require(name) {
      const paths = {
        '../../../config': { apiBaseUrl: 'https://test.invalid/api' },
        '../../../libs/veepoo/index': { veepooBle: ble, veepooFeature: feature },
        '../../../utils/readings': require('../miniprogram/utils/readings'),
        '../../../utils/veepooMeasurements': require('../miniprogram/utils/veepooMeasurements'),
        '../../../utils/veepooEcg': require('../miniprogram/utils/veepooEcg'),
        '../../../utils/veepooHistory': require('../miniprogram/utils/veepooHistory'),
        '../../../services/api': api,
        '../../../services/captureDraft': require('../miniprogram/services/captureDraft'),
        '../../../services/navigation': {
          getRoleHome() { return '/pages/patient/home/index'; },
        },
      };
      if (!paths[name]) throw new Error('Unexpected require: ' + name);
      return paths[name];
    },
  };
  const pagePath = path.join(__dirname, '../miniprogram/pages/capture/index/index.js');
  vm.runInNewContext(fs.readFileSync(pagePath, 'utf8'), context);
  definition.data = { ...definition.data };
  definition.setData = values => Object.assign(definition.data, values);
  await definition.onLoad(query);
  return { page: definition, requests, navigations };
}

async function run() {
  const doctor = await createPage({ id: 'doctor-1', role: 'doctor', identityConfirmed: true, user: { id: 'doctor-1', role: 'doctor' } },
    { patientId: 'patient-2', view: 'saved' });
  assert.equal(doctor.page.data.loggedIn, true);
  assert.equal(doctor.page.data.selectedPatientName, '患者二');
  assert.equal(doctor.page.data.captureTab, 'saved');
  assert.ok(doctor.requests.some(url => url.endsWith('/devices/?patient_id=patient-2')));

  const patientEcg = await createPage({ id: 'self', role: 'patient', identityConfirmed: true, user: { id: 'self', role: 'patient' } },
    { intent: 'ecg-history' }, (options, fallback) => options.url.endsWith('/f300-1/data?limit=20')
      ? [{ id: 'record-1', data_type: 'veepoo_history', metadata: { kind: 'ecgRecord' }, value: [{ wavefrom: [1, 2] }] }]
      : fallback);
  assert.equal(patientEcg.page.data.captureTab, 'ecg');
  assert.equal(patientEcg.page.data.authenticated, false);
  assert.equal(patientEcg.page.data.recentReadings[0].data_type, '心电（ECG）');
  assert.equal(patientEcg.page.data.recentReadings[0].value, '已保存');
  const countBeforeSavedTab = patientEcg.requests.filter(url => url.endsWith('/data?limit=20')).length;
  patientEcg.page.data.message = '已有上传回执';
  await patientEcg.page.setCaptureTab({ currentTarget: { dataset: { tab: 'saved' } } });
  assert.equal(patientEcg.requests.filter(url => url.endsWith('/data?limit=20')).length, countBeforeSavedTab + 1);
  assert.equal(patientEcg.page.data.message, '已有上传回执');

  const scopedDoctor = await createPage({ id: 'doctor-1', role: 'doctor', identityConfirmed: true, user: { id: 'doctor-1', role: 'doctor' } },
    { patientId: 'patient-3' });
  assert.equal(scopedDoctor.page.data.selectedPatientName, '目录外授权患者');
  assert.ok(scopedDoctor.requests.some(url => url.includes('/doctors/health-records/patient-3')));
  assert.ok(scopedDoctor.requests.some(url => url.endsWith('/devices/?patient_id=patient-3')));

  const admin = await createPage({ id: 'admin-1', role: 'admin', identityConfirmed: true, user: { id: 'admin-1', role: 'admin' } },
    { patientId: 'patient-outside-scope' });
  assert.equal(admin.page.data.patientIndex, -1);
  assert.equal(admin.page.data.selectedPatientName, '请选择患者');
  assert.match(admin.page.data.message, /无权访问该患者/);
  assert.equal(admin.requests.some(url => url.includes('/devices/')), false);

  const directAdmin = await createPage({ id: 'admin-1', role: 'admin', identityConfirmed: true, user: { id: 'admin-1', role: 'admin' } },
    { patientId: 'admin-outside-list' });
  assert.equal(directAdmin.page.data.selectedPatientName, '列表外授权患者');
  assert.ok(directAdmin.requests.some(url => url.includes('/admin/clinical-patients?q=admin-outside-list')));
  assert.ok(directAdmin.requests.some(url => url.endsWith('/devices/?patient_id=admin-outside-list')));

  const capturedUploads = [];
  const firstReceipt = {
    success: true, accepted_count: 1, duplicate_count: 0, rejected_count: 1,
    device_status_updated: false,
    readings: [
      { frame_index: 0, action: 'written' },
      { frame_index: 1, action: 'rejected', reason: 'timestamp' },
    ],
    rejected: [{ frame_index: 1, error: 'timestamp invalid' }],
  };
  const duplicateReceipt = {
    success: true, accepted_count: 0, duplicate_count: 1, rejected_count: 0,
    readings: [{ frame_index: 0, action: 'duplicate' }], rejected: [],
  };
  const capture = await createPage(
    { id: 'doctor-1', role: 'doctor', identityConfirmed: true, user: { id: 'doctor-1', role: 'doctor' } },
    { patientId: 'patient-2' },
    (options, fallback) => {
      if (!options.url.endsWith('/veepoo/readings')) return fallback;
      capturedUploads.push(options.data.readings);
      return capturedUploads.length === 1 ? firstReceipt : duplicateReceipt;
    });
  const firstReading = { data_type: 'heart_rate', value: 80, unit: 'bpm', measured_at: '2026-11-30T00:00:00Z' };
  const rejectedReading = { data_type: 'spo2', value: 98, unit: '%', measured_at: '2026-11-30T00:00:01Z' };
  capture.page.data.authenticated = true;
  capture.page.data.hardwareId = 'F3:00:11:22:33:44';
  capture.page.data.selectedDeviceId = 'f300-1';
  capture.page.data.confirmUpload = true;
  capture.page.data.pendingReading = { ...firstReading, readings: [firstReading, rejectedReading], captureHardwareId: 'F3:00:11:22:33:44' };
  await capture.page.uploadReading();
  assert.equal(capturedUploads[0].length, 2);
  assert.equal(capture.page.data.pendingReading.readings.length, 1);
  assert.equal(capture.page.data.pendingReading.readings[0].data_type, 'spo2');
  assert.match(capture.page.data.message, /只会重试这些记录/);
  assert.match(capture.page.data.message, /设备连接状态未刷新/);
  capture.page.data.confirmUpload = true;
  await capture.page.uploadReading();
  assert.equal(capturedUploads[1].length, 1);
  assert.equal(capturedUploads[1][0].data_type, 'spo2');
  assert.equal(capture.page.data.pendingReading, null);

  const ambiguous = await createPage(
    { id: 'doctor-1', role: 'doctor', identityConfirmed: true, user: { id: 'doctor-1', role: 'doctor' } },
    { patientId: 'patient-2' },
    (options, fallback) => options.url.endsWith('/veepoo/readings')
      ? { success: true, accepted_count: 1, duplicate_count: 0, rejected_count: 0, readings: [], rejected: [] }
      : fallback);
  ambiguous.page.data.authenticated = true;
  ambiguous.page.data.hardwareId = 'F3:00:11:22:33:44';
  ambiguous.page.data.selectedDeviceId = 'f300-1';
  ambiguous.page.data.confirmUpload = true;
  ambiguous.page.data.pendingReading = { ...firstReading, readings: [firstReading], captureHardwareId: 'F3:00:11:22:33:44' };
  await ambiguous.page.uploadReading();
  assert.equal(ambiguous.page.data.pendingReading.readings.length, 1);
  assert.match(ambiguous.page.data.message, /无法与本次读数可靠对应/);
  let rawReceipt;
  const raw = await createPage(
    { id: 'doctor-1', role: 'doctor', identityConfirmed: true, user: { id: 'doctor-1', role: 'doctor' } },
    { patientId: 'patient-2' },
    (options, fallback) => options.url.endsWith('/veepoo/ecg') ? rawReceipt : fallback);
  Object.assign(raw.page.data, { authenticated: true, hardwareId: 'F3:00:11:22:33:44', selectedDeviceId: 'f300-1' });
  raw.page._captureStartedAt = Date.now();
  raw.page.prepareRawUpload('ecg', 'ecg', 42, [{ samples: [1, 2] }], 'ECG 原始波形');
  const { capture_id, measured_at } = raw.page._rawCapture.payload;
  raw.page.data.confirmUpload = true;
  rawReceipt = { action: 'stored', capture_id: 'unrelated' };
  await raw.page.uploadReading();
  assert.equal(raw.page._rawCapture.payload.capture_id, capture_id);
  assert.ok(raw.page.data.pendingRaw);
  rawReceipt = { action: 'duplicate', capture_id };
  await raw.page.uploadReading();
  assert.equal(raw.page.data.pendingRaw, null);
  assert.ok(raw.page.data.message.includes(capture_id));
  assert.ok(raw.page.data.message.includes(measured_at));
  assert.match(raw.page.data.message, /此前已保存/);
  raw.page.openEcgArchive({ currentTarget: { dataset: { receipt: true } } });
  assert.equal(raw.navigations.at(-1), '/pages/capture/ecg/index?deviceId=f300-1&captureId=' + capture_id);
  console.log('PASS: capture route loads the selected authorized patient, saved view, and rejects an out-of-scope patient.');
  console.log('PASS: F300 uses readings/rejected receipts, retries only mapped failures, and retains ambiguous batches.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
