const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createClient } = require('../miniprogram/services/api');
const captureDraft = require('../miniprogram/services/captureDraft');
const captureSave = require('../miniprogram/services/captureSave');

const WATCH_MAC = '02:11:22:33:44:55';
const SAVED_AT = '2026-11-30T00:02:00Z';
const ARCHIVE_QUERY = '/data?summary_only=true&limit=21';
const observationId = i => i.toString(16).padStart(24, '0');
const watchFixture = {
  deviceId: 'F53D082C-E176-4E66-B1A1-44ABA28BD26F', name: 'F300',
  advertisData: Uint8Array.of(0xf8, 0xf8, 0x55, 0x44, 0x33, 0x22, 0x11, 0x02).buffer,
};

async function createPage(actor, query, responseForRequest, shared) {
  const requests = [];
  const navigations = [];
  const redirects = [];
  const previews = [];
  const clipboard = [];
  const radio = {
    scans: 0, attempts: [], discovery: null, connection: null, notifications: null, state: null, closeCalls: 0,
  };
  const deviceFor = (patientId) => ({ id: 'f300-1', model: 'Veepoo F300', name: 'F300', patient_id: patientId,
    settings: { veepoo_hardware_id: WATCH_MAC } });
  const wx = {
    enableAlertBeforeUnload({ message }) { radio.leaveMessage = message; },
    disableAlertBeforeUnload() { radio.leaveMessage = ''; },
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
      if (options.url.includes('/doctors/patients?q=patient-3')) data = [
        { id: 'patient-30', name: '近似编号患者' }, { id: 'patient-3', name: '目录外授权患者' },
      ];
      if (options.url.includes('/devices/')) {
        const url = new URL(options.url);
        data = url.pathname === '/api/devices/' ? [deviceFor(url.searchParams.get('patient_id') || actor.id)] : [];
      }
      if (options.url.includes('/data?data_type=heart_rate')) data = [];
      Promise.resolve().then(() => responseForRequest ? responseForRequest(options, data) : data).then(
        data => options.success({ statusCode: 200, data }),
        error => error.statusCode ? options.success({ statusCode: error.statusCode, data: { detail: error.message } })
          : options.fail({ errMsg: error.message }),
      );
    },
    navigateBack() {},
    navigateTo({ url }) { navigations.push(url); },
    reLaunch({ url }) { redirects.push(url); },
    setClipboardData({ data }) { clipboard.push(data); },
    stopPullDownRefresh() {},
    createSelectorQuery() {
      let target;
      return {
        select(selector) { target = selector; return this; },
        boundingClientRect(callback) {
          assert.equal(target, '#pending-ecg-waveform');
          callback({ width: 280, height: 180 });
          return this;
        },
        exec() {},
      };
    },
    createCanvasContext(canvasId) {
      assert.equal(canvasId, 'pending-ecg-waveform');
      return { setStrokeStyle() {}, setLineWidth() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
        draw() { previews.push(canvasId); } };
    },
  };
  const api = shared?.api || createClient('https://test.invalid/api', () => wx);
  if (!shared?.api) {
    api.setMiniToken('test-session');
    api.setSession(actor);
  }
  if (shared && !shared.api) {
    shared.api = api;
    shared.watchSync = require('../miniprogram/services/watchSync').createWatchSync(api, {
      storage:{ getStorageSync:()=>['daily','stepActivity'] },
    });
  }
  let definition;
  const ble = {
    veepooWeiXinSDKStartScanDeviceAndReceiveScanningDevice(callback) { radio.scans += 1; radio.discovery = callback; },
    veepooWeiXinSDKStopSearchBleManager(callback) { callback(); },
    veepooWeiXinSDKloseBluetoothAdapterManager(callback) { radio.closeCalls += 1; callback(); },
    veepooWeiXinSDKBleConnectionServicesCharacteristicsNotifyManager(row, callback) {
      radio.attempts.push(row.deviceId);
      radio.connection = callback;
    },
    veepooWeiXinSDKNotifyMonitorValueChange(callback) { radio.notifications = callback; },
    veepooWeiXinSDKBLEConnectionStateChangeManager(callback) { radio.state = callback; },
  };
  const feature = {
    ...(shared && { veepooReadStepCalorieDistanceManager() { radio.activity = true; } }),
    veepooBlePasswordCheckManager() {},
    veepooSendECGmeasureStartDataManager() {},
    veepooSendECGmeasureStopDataManager() {},
  };
  const context = {
    wx, getApp() { return shared; },
    Page(value) { definition = value; },
    getCurrentPages() { return [{ route: 'pages/index/index' }, { route: 'pages/patient/home/index' }]; },
    Date, Promise, Number, String, Array, Math, Object, JSON,
    setTimeout() { return 1; },
    clearTimeout() {},
    require(name) {
      if (name === '../../../utils/decision') return require('../miniprogram/utils/decision');
      if (name === '../../../utils/ecgWaveform') return require('../miniprogram/utils/ecgWaveform');
      const paths = {
        '../../../config': { apiBaseUrl: 'https://test.invalid/api' },
        '../../../libs/veepoo/index': { veepooBle: ble, veepooFeature: feature },
        '../../../utils/readings': require('../miniprogram/utils/readings'),
        '../../../utils/veepooMeasurements': require('../miniprogram/utils/veepooMeasurements'),
        '../../../utils/veepooEcg': require('../miniprogram/utils/veepooEcg'),
        '../../../utils/veepooHistory': require('../miniprogram/utils/veepooHistory'),
        '../../../utils/veepooConnection': require('../miniprogram/utils/veepooConnection'),
        '../../../utils/recordTime': require('../miniprogram/utils/recordTime'),
        '../../../services/api': api,
        '../../../services/captureDraft': captureDraft,
        '../../../services/captureSave': captureSave,
        '../../../services/captureArchive': require('../miniprogram/services/captureArchive'),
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
  definition.setData = (values, callback) => { Object.assign(definition.data, values); callback?.(); };
  await definition.onLoad(query);
  return { page: definition, requests, navigations, redirects, previews, clipboard, api, radio };
}

async function run() {
  const app = {};
  const patient = { id: 'owner', role: 'patient' };
  const initial = await createPage(patient, {}, null, app);
  initial.page.beginCapture('心率', 60000);
  assert.match(initial.radio.leaveMessage, /停止本次采集/);
  initial.page.setData({ pendingReading: { heartRate: 72 } });
  initial.page.clearCapture();
  assert.match(initial.radio.leaveMessage, /尚未保存/);
  initial.page.setData({ pendingReading: null });
  initial.page.armLeaveReminder();
  assert.equal(initial.radio.leaveMessage, '');
  initial.radio.discovery([watchFixture]);
  initial.radio.connection({ connection: true });
  assert.equal(initial.page.data.watchSync, null);
  initial.radio.notifications({ type: 1, content: { VPDeviceAck: 'successfulVerification', VPDeviceMAC: WATCH_MAC } });
  assert.equal(initial.page.data.watchSync.running, true);
  initial.page.toggleSync();
  initial.page.onUnload();
  assert.equal(initial.radio.closeCalls, 0);
  const returned = await createPage(patient, {}, null, app);
  assert.equal(returned.radio.scans, 0, 'the original authenticated link survives page navigation');
  assert.equal(returned.page.data.watchSync.paused, true);
  assert.equal(returned.page.data.authenticated, true);
  const activity = returned.page.data.measurementOptions.findIndex(row => row.id === 'activity');
  returned.page.selectMeasurement({ detail: { value: activity } });
  returned.page.startMeasurement();
  assert.equal(returned.radio.activity, true);
  returned.page.endMeasurement();
  assert.equal(app.watchSync.blocked('stepActivity'), true);
  returned.page.startMeasurement();
  assert.match(returned.page.data.message, /重连/);
  initial.radio.notifications({ type: 9, name: '读取实时计步数，卡路里，距离', content: { day: 'today', step: 999 } });
  assert.equal(returned.page.data.measuring, false);
  assert.equal(returned.page.data.pendingReading, null);
  initial.radio.state({ connected: false });
  assert.equal(returned.page.data.connected, false);
  assert.equal(returned.page.data.watchSync, null);
  assert.match(returned.page.data.message, /补同步/);
  app.api.clearSession();

  const doctor = await createPage({ id: 'doctor-1', role: 'doctor', identityConfirmed: true, user: { id: 'doctor-1', role: 'doctor' } },
    { patientId: 'patient-2', view: 'saved' });
  assert.equal(doctor.page.data.loggedIn, true);
  assert.equal(doctor.page.data.selectedPatientName, '患者二');
  assert.equal(doctor.page.data.captureTab, 'saved');
  assert.ok(doctor.requests.some(url => url.endsWith('/devices/?patient_id=patient-2')));

  const liveEcg = await createPage({ id: 'self', role: 'patient' },
    { intent: 'ecg-live' });
  assert.equal(liveEcg.page.data.captureTab, 'measure');
  assert.equal(liveEcg.page.data.measurementOptions[liveEcg.page.data.measurementIndex].id, 'ecg');
  assert.equal(liveEcg.radio.scans, 1, 'a single registered F300 starts scanning on the ECG entry path');
  const firstScan = liveEcg.radio.discovery;
  firstScan([{ deviceId: 'bluetooth-fallback', name: 'F300', mac: WATCH_MAC, RSSI: -12 }]);
  assert.deepEqual(liveEcg.radio.attempts, [], 'an SDK MAC guess or matching model does not initiate a connection');
  firstScan([watchFixture]);
  assert.deepEqual(liveEcg.radio.attempts, [watchFixture.deviceId]);
  const firstConnection = liveEcg.radio.connection;
  firstConnection({ connection: true });
  const staleNotification = liveEcg.radio.notifications;
  staleNotification({ type: 1, content: { VPDeviceAck: 'successfulVerification', VPDeviceMAC: '02:11:22:33:44:56' } });
  assert.equal(liveEcg.page.data.authenticated, false);
  assert.match(liveEcg.page.data.message, /不一致/);
  const disconnectsBefore = liveEcg.radio.closeCalls;
  liveEcg.page.scan();
  firstScan([watchFixture]);
  assert.equal(liveEcg.radio.attempts.length, 1, 'an old scan callback cannot start connecting');
  liveEcg.radio.discovery([watchFixture]);
  liveEcg.radio.connection({ connection: true });
  liveEcg.radio.notifications({ type: 1, content: { VPDeviceAck: 'successfulVerification', VPDeviceMAC: WATCH_MAC } });
  firstConnection({ connection: true });
  staleNotification({ type: 1, content: { VPDeviceAck: 'successfulVerification', VPDeviceMAC: '02:11:22:33:44:56' } });
  assert.equal(liveEcg.radio.closeCalls, disconnectsBefore);
  assert.equal(liveEcg.page.data.authenticated, true, 'a late authentication callback cannot invalidate the new link');
  assert.equal(liveEcg.page.data.hardwareId, WATCH_MAC);
  assert.equal(liveEcg.page.data.measurementOptions[liveEcg.page.data.measurementIndex].id, 'ecg');
  assert.equal(liveEcg.page.data.deviceDetailsOpen, false);
  liveEcg.page.toggleDeviceDetails();
  assert.equal(liveEcg.page.data.deviceDetailsOpen, true);
  const disconnectedNotification = liveEcg.radio.notifications;
  liveEcg.radio.state({ connected: false });
  disconnectedNotification({ type: 1, content: { VPDeviceAck: 'successfulVerification', VPDeviceMAC: WATCH_MAC } });
  assert.equal(liveEcg.page.data.connected, false);
  assert.equal(liveEcg.page.data.authenticated, false, 'a late notification cannot re-authenticate a disconnected watch');

  const patientEcg = await createPage({ id: 'self', role: 'patient', identityConfirmed: true, user: { id: 'self', role: 'patient' } },
    { intent: 'ecg-history' }, (options, fallback) => options.url.endsWith('/f300-1' + ARCHIVE_QUERY)
      ? [{ id: observationId(1), device_id: 'f300-1', data_type: 'veepoo_history',
        metadata: { kind: 'ecgRecord', capture_id: 'history-ecg-fixture', watch_record_time: '2026-11-30T09:02:08' } }]
      : fallback);
  assert.equal(patientEcg.page.data.captureTab, 'history');
  assert.equal(patientEcg.page.data.historyOptions[patientEcg.page.data.historyIndex].id, 'ecg');
  assert.equal(patientEcg.page.data.authenticated, false);
  const countBeforeSavedTab = patientEcg.requests.filter(url => url.endsWith(ARCHIVE_QUERY)).length;
  assert.equal(countBeforeSavedTab, 0, 'the archive API must not delay watch discovery');
  patientEcg.page.data.message = '已有上传回执';
  await patientEcg.page.setCaptureTab({ currentTarget: { dataset: { tab: 'saved' } } });
  assert.equal(patientEcg.requests.filter(url => url.endsWith(ARCHIVE_QUERY)).length, countBeforeSavedTab + 1);
  assert.equal(patientEcg.page.data.message, '已有上传回执');
  assert.equal(patientEcg.page.data.savedRecords[0].title, '心电（ECG）');
  assert.equal(patientEcg.page.data.savedRecords[0].watchTime, '2026-11-30 09:02:08');
  patientEcg.page.openSavedRecord({ currentTarget: { dataset: { id: observationId(1) } } });
  assert.equal(patientEcg.navigations.at(-1), '/pages/capture/ecg/index?deviceId=f300-1&observationId=' + observationId(1));
  const twoDevices = await createPage({ id: 'self', role: 'patient' }, { intent: 'ecg-live' },
    (options, fallback) => options.url.endsWith('/devices/') ? [...fallback, { ...fallback[0], id: 'f300-2' }] : fallback);
  assert.equal(twoDevices.page.data.devices.length, 2);
  assert.equal(twoDevices.radio.scans, 0, 'multiple bound watches require the user to choose');
  const legacyDevice = await createPage({ id: 'self', role: 'patient' }, { intent: 'ecg-live' },
    (options, fallback) => options.url.endsWith('/devices/') ? [{ ...fallback[0], settings: {} }] : fallback);
  assert.equal(legacyDevice.radio.scans, 0, 'a legacy registration without a hardware identifier has no automatic match');
  legacyDevice.page.onSdkEvent({ type: 1, content: { VPDeviceAck: 'successfulVerification', VPDeviceMAC: WATCH_MAC } });
  legacyDevice.page.onSdkEvent({ name: '手环功能汇总', FeatureType: { ECGFunction: 1 } });
  assert.equal(legacyDevice.page.data.needsHardwareConfirmation, true);
  legacyDevice.page.startMeasurement();
  assert.equal(legacyDevice.page.data.measuring, false, 'the first legacy association requires confirmation');
  legacyDevice.page.onBindingConfirmChange({ detail: { value: ['confirmed'] } });
  legacyDevice.page.startMeasurement();
  assert.equal(legacyDevice.page.data.measuring, true);
  legacyDevice.page.clearCapture();

  const scopedDoctor = await createPage({ id: 'doctor-1', role: 'doctor', identityConfirmed: true, user: { id: 'doctor-1', role: 'doctor' } },
    { patientId: 'patient-3' });
  assert.equal(scopedDoctor.page.data.selectedPatientName, '目录外授权患者');
  assert.ok(scopedDoctor.requests.some(url => url.includes('/doctors/patients?q=patient-3')));
  assert.ok(scopedDoctor.requests.some(url => url.endsWith('/devices/?patient_id=patient-3')));

  captureDraft.set({ actorId: 'doctor-1', role: 'doctor', patientId: 'patient-3', deviceId: 'f300-1',
    pendingReading: { value: 80, captureHardwareId: WATCH_MAC, readings: [{ data_type: 'heart_rate', value: 80 }] },
    pendingRaw: null, pendingOwner: { actorId: 'doctor-1', role: 'doctor', patientId: 'patient-3', deviceId: 'f300-1',
      bindingPatientId: 'patient-3', hardwareId: WATCH_MAC, captureId: 'measure-in-memory', label: '心率', patientName: '目录外授权患者' } });
  const resumedDoctor = await createPage(
    { id: 'doctor-1', role: 'doctor', identityConfirmed: true, user: { id: 'doctor-1', role: 'doctor' } },
    { patientId: 'patient-2' });
  assert.equal(resumedDoctor.page.data.selectedPatientName, '目录外授权患者');
  assert.equal(resumedDoctor.page.data.pendingReading.value, 80);
  assert.equal(resumedDoctor.page.data.pendingOwner.captureId, 'measure-in-memory');
  assert.equal(resumedDoctor.page.data.authenticated, false);
  assert.match(resumedDoctor.page.data.message, /此前患者/);
  assert.equal(resumedDoctor.requests.some(url => url.endsWith('/devices/?patient_id=patient-2')), false);
  captureDraft.clear();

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

  for (const [role, directory] of [
    ['doctor', '/doctors/patients'],
    ['health_manager', '/health-managers/patients'],
    ['admin', '/admin/clinical-patients'],
  ]) {
    const actor = { id: role, role };
    const patients = Array.from({ length: 110 }, (_, index) => ({ id: 'p-' + (index + 1), name: '同名患者' }));
    const { page, requests } = await createPage({ ...actor, identityConfirmed: true, user: actor }, {}, (options, fallback) => {
      const url = new URL(options.url);
      if (url.pathname !== '/api' + directory) return fallback;
      const skip = Number(url.searchParams.get('skip'));
      const limit = Number(url.searchParams.get('limit'));
      const keyword = url.searchParams.get('q');
      return (keyword ? patients.filter(patient => patient.id === keyword) : patients).slice(skip, skip + limit);
    });
    const select = id => page.onPatientChange({ currentTarget: { dataset: { id } } });
    await select('p-1');
    for (let step = 0; step < 5; step += 1) {
      await page.changePatientPage({ currentTarget: { dataset: { step: '1' } } });
    }
    assert.equal(page.data.patients[page.data.patientIndex].id, 'p-1', 'browsing leaves the active patient unchanged');
    assert.equal(page.data.selectedDeviceId, 'f300-1');
    assert.equal(page.data.patientChoices[0].id, 'p-101');
    assert.ok(requests.some(url => url.includes(directory + '?skip=100&limit=21')));
    page.onPatientQuery({ detail: { value: 'p-109' } });
    await select('p-101');
    assert.equal(page.data.patients[page.data.patientIndex].id, 'p-1', 'a pending query cannot select an old result');
    await page.searchPatients();
    assert.equal(page.data.patientChoices[0].id, 'p-109');
    page.setData({ pendingRaw: { label: '待上传' } });
    await select('p-109');
    assert.equal(page.data.patients[page.data.patientIndex].id, 'p-1', 'the pending capture keeps its owner');
    page.setData({ pendingRaw: null });
    await select('p-109');
    assert.equal(page.data.patients[page.data.patientIndex].id, 'p-109');
    assert.ok(requests.some(url => url.endsWith('/devices/?patient_id=p-109')));
  }

  const doctorActor = { id: 'doctor-1', role: 'doctor' };
  const prepareReadings = (page, readings) => {
    page.setData({ authenticated: true, hardwareId: WATCH_MAC });
    const owner = captureSave.captureOwner(page, '生命体征');
    assert.ok(owner);
    page.setData({ pendingOwner: owner,
      pendingReading: { ...readings[0], readings, captureHardwareId: WATCH_MAC } });
    return owner;
  };

  const capturedUploads = [];
  const capture = await createPage(doctorActor, { patientId: 'patient-2' }, (options, fallback) => {
    if (options.url.endsWith('/data/stored-1')) return { id: 'stored-1', device_id: 'f300-1', value: 80,
      unit: 'bpm', timestamp: SAVED_AT };
    if (options.url.endsWith('/data/stored-2')) return { id: 'stored-2', device_id: 'f300-1', value: 98,
      unit: '%', timestamp: SAVED_AT };
    if (!options.url.endsWith('/veepoo/readings')) return fallback;
    capturedUploads.push(options.data);
    const context = { device: { id: 'f300-1' }, patient_id: 'patient-2', capture_id: options.data.capture_id };
    if (capturedUploads.length === 1) {
      return { ...context, success: true, accepted_count: 1, duplicate_count: 0, rejected_count: 1,
        device_status_updated: false,
        readings: [
          { frame_index: 0, action: 'written', data_id: 'stored-1', saved_at: SAVED_AT, capture_id: options.data.capture_id },
          { frame_index: 1, action: 'rejected', reason: 'timestamp' },
        ],
        rejected: [{ frame_index: 1, error: 'timestamp invalid' }],
      };
    }
    return { ...context, success: true, accepted_count: 0, duplicate_count: 1, rejected_count: 0,
      readings: [{ frame_index: 0, action: 'duplicate', data_id: 'stored-2', saved_at: SAVED_AT, capture_id: 'stored-reference-2' }], rejected: [] };
  });
  const firstReading = { data_type: 'heart_rate', value: 80, unit: 'bpm', measured_at: '2026-11-30T00:00:00Z' };
  const rejectedReading = { data_type: 'spo2', value: 98, unit: '%', measured_at: '2026-11-30T00:00:01Z' };
  const scalarOwner = prepareReadings(capture.page, [firstReading, rejectedReading]);
  capture.page.disconnect();
  assert.equal(capture.page.data.authenticated, false);
  await capture.page.uploadReading();
  assert.equal(capturedUploads[0].readings.length, 2);
  assert.equal(capturedUploads[0].expected_patient_id, 'patient-2');
  assert.equal(capture.page.data.pendingReading.readings.length, 1);
  assert.equal(capture.page.data.pendingReading.readings[0].data_type, 'spo2');
  assert.match(capture.page.data.message, /只会重试这些记录/);
  assert.match(capture.page.data.message, /设备连接状态未刷新/);
  await capture.page.uploadReading();
  assert.equal(capturedUploads[1].capture_id, scalarOwner.captureId, 'partial retry retains the capture ID');
  assert.equal(capturedUploads[1].readings.length, 1);
  assert.equal(capturedUploads[1].readings[0].data_type, 'spo2');
  assert.equal(capture.page.data.pendingReading, null);
  assert.equal(capture.page.data.saveReceipt.owner.patientName, '患者二');
  assert.ok(capture.page.data.saveReceipt.savedAt);
  assert.deepEqual(capture.page.data.saveReceipt.recordIds, ['stored-1', 'stored-2']);
  assert.equal(capture.page.data.saveReceipt.captureId, '', 'records from multiple stored captures have no single shareable reference');
  capture.page.copyCaptureReference({ currentTarget: { dataset: {} } });
  assert.deepEqual(capture.clipboard, []);
  await capture.page.viewSavedResult();
  assert.match(capture.page.data.saveReceipt.detail, /80 bpm/);
  assert.match(capture.page.data.saveReceipt.detail, /98 %/);

  for (const storedRef of ['original-archived-capture', null, undefined]) {
    const recorded = await createPage(doctorActor, { patientId: 'patient-2' }, (options, fallback) => {
      if (options.url.endsWith('/data/original-reading')) {
        return { id: 'original-reading', device_id: 'f300-1', value: 80, unit: 'bpm', timestamp: SAVED_AT };
      }
      if (!options.url.endsWith('/veepoo/readings')) return fallback;
      return { device: { id: 'f300-1' }, patient_id: 'patient-2', capture_id: options.data.capture_id,
        success: true, accepted_count: 0, duplicate_count: 1, rejected_count: 0, rejected: [],
        readings: [{ frame_index: 0, action: 'duplicate', data_id: 'original-reading', saved_at: SAVED_AT,
          capture_id: storedRef }] };
    });
    const attempt = prepareReadings(recorded.page, [firstReading]);
    await recorded.page.uploadReading();
    assert.equal(recorded.page.data.saveReceipt.captureId, storedRef || '');
    assert.notEqual(recorded.page.data.saveReceipt.captureId, attempt.captureId);
    recorded.page.copyCaptureReference({ currentTarget: { dataset: {} } });
    assert.deepEqual(recorded.clipboard, storedRef ? [storedRef] : []);
    await recorded.page.viewSavedResult();
    assert.match(recorded.page.data.saveReceipt.detail, /80 bpm/);
  }

  const conflict = await createPage(doctorActor, { patientId: 'patient-2' }, (options, fallback) => {
    if (!options.url.endsWith('/veepoo/readings')) return fallback;
    const rejection = { frame_index: 0, action: 'rejected', error_code: 'VEEPOO_READING_CONFLICT',
      error: '同一设备、指标和测量时间已有不同读数或单位，请重新测量' };
    return { device: { id: 'f300-1' }, patient_id: 'patient-2', capture_id: options.data.capture_id,
      success: true, accepted_count: 0, duplicate_count: 0, rejected_count: 1, rejected: [rejection], readings: [rejection] };
  });
  prepareReadings(conflict.page, [firstReading]);
  await conflict.page.uploadReading();
  assert.equal(conflict.page.data.saveReceipt, null);
  assert.equal(conflict.page.data.pendingReading.value, firstReading.value);
  assert.match(conflict.page.data.message, /放弃冲突结果后重新测量/);

  const ambiguous = await createPage(doctorActor, { patientId: 'patient-2' }, (options, fallback) =>
    options.url.endsWith('/veepoo/readings')
      ? { device: { id: 'f300-1' }, patient_id: 'patient-2', capture_id: options.data.capture_id,
        success: true, accepted_count: 1, duplicate_count: 0, rejected_count: 0, readings: [], rejected: [] }
      : fallback);
  prepareReadings(ambiguous.page, [firstReading]);
  await ambiguous.page.uploadReading();
  assert.equal(ambiguous.page.data.pendingReading.readings.length, 1);
  assert.match(ambiguous.page.data.message, /无法与本次读数可靠对应/);

  const saved = [];
  const raw = await createPage(doctorActor, { patientId: 'patient-2', intent: 'ecg-live' }, (options, fallback) => {
    if (!options.url.endsWith('/veepoo/ecg')) return fallback;
    saved.push(options.data);
    if (saved.length === 1) throw new Error('network unavailable');
    return { action: 'duplicate', capture_id: options.data.capture_id, device_id: 'f300-1',
      patient_id: saved.length === 2 ? 'other-patient' : 'patient-2', data_id: 'waveform-1', saved_at: SAVED_AT };
  });
  raw.page.scan();
  raw.radio.discovery([watchFixture]);
  raw.radio.connection({ connection: true });
  raw.radio.notifications({ type: 1, content: { VPDeviceAck: 'successfulVerification', VPDeviceMAC: WATCH_MAC } });
  raw.radio.notifications({ name: '手环功能汇总', FeatureType: { ECGFunction: 1 } });
  raw.page.startMeasurement();
  raw.radio.notifications({ name: 'ecg波形数据', type: 42, content: [1, 2, 3] });
  raw.radio.notifications({ name: 'ecg测量', type: 42, content: { leadOffType: 0, diagParamBuf: [0] } });
  assert.ok(raw.page.data.pendingRaw);
  assert.equal(saved.length, 0, 'completed ECG requires the save action');
  assert.deepEqual(raw.previews, ['pending-ecg-waveform'], 'full ECG previews before saving');
  const { capture_id, measured_at } = raw.page._rawCapture.payload;
  raw.radio.state({ connected: false });
  assert.equal(raw.page.data.authenticated, false);
  raw.page.setData({ hardwareId: '' });
  await raw.page.uploadReading();
  assert.equal(raw.page._rawCapture.payload.capture_id, capture_id);
  assert.match(raw.page.data.message, /可以重试/);
  await raw.page.uploadReading();
  assert.ok(raw.page.data.pendingRaw, 'another patient in the API receipt cannot clear the draft');
  assert.match(raw.page.data.message, /无法与本次读数可靠对应/);
  await raw.page.uploadReading();
  assert.equal(raw.page.data.pendingRaw, null);
  assert.equal(raw.page.data.captureTab, 'measure');
  assert.equal(raw.navigations.length, 0);
  assert.equal(raw.page.data.saveReceipt.owner.patientName, '患者二');
  assert.equal(raw.page.data.saveReceipt.captureId, capture_id);
  assert.ok(raw.page.data.saveReceipt.time);
  assert.ok(raw.page.data.saveReceipt.savedAt);
  assert.equal(raw.page.data.saveReceipt.duplicate, true);
  assert.deepEqual(saved.map(row => [row.capture_id, row.measured_at, row.expected_patient_id]),
    Array.from({ length: 3 }, () => [capture_id, measured_at, 'patient-2']));
  await raw.page.viewSavedResult();
  assert.equal(raw.navigations.at(-1), '/pages/capture/ecg/index?deviceId=f300-1&captureId=' + capture_id);

  let finishUpload;
  const stale = await createPage(doctorActor, { patientId: 'patient-2' }, (options, fallback) => {
    if (!options.url.endsWith('/veepoo/readings')) return fallback;
    return new Promise(resolve => {
      finishUpload = () => resolve({ device: { id: 'f300-1' }, patient_id: 'patient-2', capture_id: options.data.capture_id,
        success: true, accepted_count: 1, duplicate_count: 0, rejected_count: 0,
        readings: [{ frame_index: 0, action: 'written', data_id: 'stored-1', saved_at: SAVED_AT }], rejected: [] });
    });
  });
  prepareReadings(stale.page, [firstReading]);
  const saving = stale.page.uploadReading();
  await Promise.resolve();
  assert.equal(typeof finishUpload, 'function');
  stale.api.setSession({ id: 'another-doctor', role: 'doctor' });
  finishUpload();
  await saving;
  assert.equal(stale.page.data.saveReceipt, null, 'a late response cannot show a previous account’s receipt');
  const earlierPosts = stale.requests.filter(url => url.endsWith('/veepoo/readings')).length;
  await stale.page.uploadReading();
  assert.equal(stale.requests.filter(url => url.endsWith('/veepoo/readings')).length, earlierPosts);

  let rejectUpload;
  const staleDenied = await createPage(doctorActor, { patientId: 'patient-2' }, (options, fallback) => {
    if (!options.url.endsWith('/veepoo/readings')) return fallback;
    return new Promise((_resolve, reject) => { rejectUpload = reject; });
  });
  prepareReadings(staleDenied.page, [firstReading]);
  const denied = staleDenied.page.uploadReading();
  await Promise.resolve();
  assert.equal(typeof rejectUpload, 'function');
  staleDenied.api.setSession({ id: 'another-doctor', role: 'doctor' });
  rejectUpload(Object.assign(new Error('旧账号已过期'), { statusCode: 401 }));
  await denied;
  assert.deepEqual(staleDenied.redirects, [], 'an unauthorized result from an old session cannot redirect a new login');

  const expired = await createPage(doctorActor, { patientId: 'patient-2' }, (options, fallback) => {
    if (!options.url.endsWith('/veepoo/readings')) return fallback;
    throw Object.assign(new Error('当前登录已过期'), { statusCode: 401 });
  });
  prepareReadings(expired.page, [firstReading]);
  await expired.page.uploadReading();
  assert.deepEqual(expired.redirects, ['/pages/index/index'], 'a current 401 still leads back to login');
  assert.equal(expired.api.getSession(), null);

  const changedBinding = await createPage(doctorActor, { patientId: 'patient-2' });
  prepareReadings(changedBinding.page, [firstReading]);
  changedBinding.page.data.devices[0].patient_id = 'other-patient';
  await changedBinding.page.uploadReading();
  assert.equal(changedBinding.requests.some(url => url.endsWith('/veepoo/readings')), false);
  assert.ok(changedBinding.page.data.pendingReading);

  let canonicalUpload;
  const canonical = await createPage({ id: 'self-login', role: 'patient' }, { intent: 'ecg-live' }, (options, fallback) => {
    if (options.url.endsWith('/devices/')) return [{ ...fallback[0], patient_id: 'clinical-card-42' }];
    if (!options.url.endsWith('/veepoo/readings')) return fallback;
    canonicalUpload = options.data;
    throw Object.assign(new Error('设备绑定已更换'), { statusCode: 409 });
  });
  prepareReadings(canonical.page, [firstReading]);
  await canonical.page.uploadReading();
  assert.equal(canonicalUpload.expected_patient_id, 'clinical-card-42');
  assert.ok(canonical.page.data.pendingReading, 'a concurrent server-side reassignment keeps the unsaved capture');
  assert.match(canonical.page.data.message, /绑定已更换/);
  let pagingAttempts = 0;
  const watchRows = Array.from({ length: 22 }, (_, index) => ({
    id: observationId(22 - index), device_id: 'f300-1', data_type: index === 20 ? 'veepoo_history' : 'heart_rate',
    timestamp: SAVED_AT, created_at: SAVED_AT, value: 78, unit: 'bpm',
    metadata: index === 20 ? { kind: 'daily', record_count: 12, capture_id: 'history-archive' } : {},
  }));
  const archived = await createPage({ id: 'self', role: 'patient' }, { view: 'saved' }, (options, fallback) => {
    if (options.url.endsWith(ARCHIVE_QUERY)) return watchRows.slice(0, 21);
    if (options.url.endsWith('&before_id=' + observationId(3))) {
      pagingAttempts += 1;
      if (pagingAttempts === 1) throw new Error('分页暂时失败');
      return watchRows.slice(20);
    }
    if (options.url.endsWith('/data/' + observationId(22))) return { ...watchRows[0], value: 78 };
    if (options.url.endsWith('/data/' + observationId(2))) return { ...watchRows[20],
      value: Array.from({ length: 12 }, (_, index) => ({ step: { stepCount: index + 100 }, ignored: '不可出现' })) };
    return fallback;
  });
  assert.equal(archived.page.data.savedRecords.length, 20);
  assert.equal(archived.page.data.savedHasMore, true);
  assert.equal(archived.page.data.savedRecords[0].value, '78');
  assert.equal(archived.requests.some(url => url.includes('/data/')), false, 'the first page retrieves summaries without raw payloads');
  await archived.page.loadMoreSavedRecords();
  assert.match(archived.page.data.savedError, /分页暂时失败/);
  assert.equal(archived.page.data.savedRecords.length, 20, 'loaded records survive an interrupted next page');
  await archived.page.retrySavedRecords();
  assert.equal(archived.page.data.savedRecords.length, 22);
  assert.equal(archived.page.data.savedHasMore, false);
  await archived.page.openSavedRecord({ currentTarget: { dataset: { id: observationId(22) } } });
  assert.equal(archived.page.data.savedDetail.value, '78');
  assert.equal(archived.page.data.savedDetail.unit, 'bpm');
  archived.page.closeSavedDetail();
  await archived.page.openSavedRecord({ currentTarget: { dataset: { id: observationId(2) } } });
  assert.equal(archived.page.data.savedDetail.title, '日常数据');
  assert.equal(archived.page.data.savedDetail.timeLabel, '读取时间');
  assert.equal(archived.page.data.savedHistoryItems.length, 10);
  assert.equal(archived.page.data.savedHistoryPageCount, 2);
  archived.page.changeSavedHistoryPage({ currentTarget: { dataset: { step: '1' } } });
  assert.equal(archived.page.data.savedHistoryItems[0].number, 11);
  assert.equal(archived.page.data.savedHistoryItems[0].fields[0].value, '110');
  assert.equal(archived.page.data.savedHistoryItems.length, 2);
  archived.page.copyCaptureReference({ currentTarget: { dataset: { source: 'archive' } } });
  assert.deepEqual(archived.clipboard, ['history-archive']);
  archived.page.closeSavedDetail();
  assert.equal(archived.page.data.savedRecords.length, 22);

  let completeOldDetail;
  let oldDetailDenied;
  const older = await createPage(doctorActor, { patientId: 'patient-1', view: 'saved' }, (options, fallback) => {
    if (options.url.endsWith(ARCHIVE_QUERY)) return watchRows.slice(0, 1);
    if (!options.url.endsWith('/data/' + observationId(22))) return fallback;
    return new Promise((resolve, reject) => { completeOldDetail = resolve; oldDetailDenied = reject; });
  });
  const opening = older.page.openSavedRecord({ currentTarget: { dataset: { id: observationId(22) } } });
  await Promise.resolve();
  await older.page.onPatientChange({ currentTarget: { dataset: { id: 'patient-2' } } });
  completeOldDetail({ ...watchRows[0], value: 81 });
  await opening;
  assert.equal(older.page.data.selectedPatientName, '患者二');
  assert.equal(older.page.data.savedDetail, null, 'a previous patient response is discarded even when the device ID is reused');
  const denying = older.page.openSavedRecord({ currentTarget: { dataset: { id: observationId(22) } } });
  await Promise.resolve();
  older.api.setSession({ id: 'another-doctor', role: 'doctor' });
  oldDetailDenied(Object.assign(new Error('旧会话失效'), { statusCode: 401 }));
  await denying;
  assert.deepEqual(older.redirects, [], 'a stale archive error cannot redirect a newer session');
  assert.equal(older.page.data.savedDetail, null);

  raw.page.copyCaptureReference({ currentTarget: { dataset: {} } });
  assert.deepEqual(raw.clipboard, [capture_id]);
  console.log('PASS: metadata pagination, exact ECG links, saved scalar and history details, reference copy, and late archive isolation.');

  console.log('PASS: capture route loads an authorized patient and checks each save against the capture owner.');
  console.log('PASS: one-tap save after BLE disconnect, offline retry, partial acceptance and receipt isolation.');

}

run().catch(error => { console.error(error); process.exitCode = 1; });
