const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const apiFactory = require('../miniprogram/services/api').createClient;

async function run() {
  let connectionCallback;
  let disconnects = 0;
  let requests = [];
  let uploads = [];
  const navigations = [];
  const watchMac = 'AA:BB:CC:DD:EE:01';
  const wx = {
    getStorageSync() { return ''; }, removeStorageSync() {},
    navigateTo({ url }) { navigations.push(url); },
    request(o) {
      requests.push(o.url);
      if (o.method === 'POST') uploads.push({ url: o.url, data: o.data });
      const data = /\/veepoo\/(?:ecg|history)$/.test(o.url) ? { action: 'stored', capture_id: o.data.capture_id,
        device_id: 'record1', patient_id: 'admin-target', data_id: 'result-1', saved_at: '2026-11-30T00:00:00Z' }
        : o.url.includes('/admin/clinical-patients?')
        ? [{ id: 'admin-target', name: '可选患者' }, { id: 'inactive', status: '停用' }]
        : o.url.endsWith('/devices/?patient_id=admin-target')
        ? [{ id: 'record1', name: 'F300', model: 'F300', patient_id: 'admin-target',
          settings: { veepoo_hardware_id: watchMac } }]
        : [];
      o.success({ statusCode: 200, data });
    },
  };
  const api = apiFactory('https://test.invalid/api', () => wx);
  api.setMiniToken('mock');
  api.setSession({ id: 'staff', role: 'doctor' });
  const ble = {
    veepooWeiXinSDKStopSearchBleManager(cb) { cb(); },
    veepooWeiXinSDKloseBluetoothAdapterManager(cb) { disconnects += 1; cb(); },
    veepooWeiXinSDKBleConnectionServicesCharacteristicsNotifyManager(_d, cb) { connectionCallback = cb; },
  };
  const commands = [];
  const features = {
    veepooSendHeartRateTestSwitchManager(args) { commands.push(['heart', args]); },
    veepooSendBloodOxygenControlDataManager(args) { commands.push(['spo2', args]); },
    veepooSendBodyCompositionTestStartDataManager() { commands.push(['body-start']); },
    veepooSendBodyCompositionTestStopDataManager() { commands.push(['body-stop']); },
    veepooSendECGmeasureStartDataManager() { commands.push(['ecg']); },
    veepooSendECGmeasureStopDataManager() {},
    veepooSendReadTestSeavDataIdDataManager(args) { commands.push(['ecgIds', args]); },
    veepooSendReadIdTestSeavDataManager(args) { commands.push(['ecgRecord', args]); },
    veepooSendReadDailyDataManager(args) { commands.push(['daily', args]); },
  };
  let page;
  const context = {
    wx, Page(definition) { page = definition; }, Date, Promise, Number, String, Array, Math,
    setTimeout() { return 1; }, clearTimeout() {},
    require(name) {
      if (name === '../../../utils/decision') return require('../miniprogram/utils/decision');
      if (name === '../../../config') return { apiBaseUrl: 'https://test.invalid/api' };
      if (name === '../../../services/api') return api;
      if (name === '../../../services/captureDraft') return require('../miniprogram/services/captureDraft');
      if (name === '../../../services/captureArchive') return require('../miniprogram/services/captureArchive');
      if (name === '../../../services/captureSave') return require('../miniprogram/services/captureSave');
      if (name === '../../../services/navigation') return { getRoleHome() { return '/pages/index/index'; } };
      if (name === '../../../libs/veepoo/index') return { veepooBle: ble, veepooFeature: features };
      if (['../../../utils/readings', '../../../utils/veepooMeasurements', '../../../utils/veepooEcg', '../../../utils/veepooHistory',
        '../../../utils/veepooConnection', '../../../utils/recordTime', '../../../utils/ecgWaveform'].includes(name)) {
        return require(name.replace('../../../utils/', '../miniprogram/utils/'));
      }
      if (name === '../../../utils/miniAuth') return require('../miniprogram/utils/miniAuth');
      throw new Error(name);
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/capture/index/index.js'), 'utf8'), context);
  page.data = { ...page.data, loggedIn: true, identityConfirmed: true,
    user: { id: 'staff', role: 'doctor' }, patients: [{ id: 'p1' }, { id: 'p2' }], patientIndex: 0,
    patientChoices: [{ id: 'p1' }, { id: 'p2' }],
    scanResults: [{ deviceId: 'watch1' }], connected: true, authenticated: true,
    hardwareId: 'watch1', selectedDeviceId: 'record1' };
  page.setData = values => Object.assign(page.data, values);
  page._session = api.getSession();
  page.connect({ currentTarget: { dataset: { deviceid: 'watch1' } } });
  assert.equal(typeof connectionCallback, 'function');
  page.setData({ pendingReading: { value: 77 } });
  await page.onPatientChange({ currentTarget: { dataset: { id: 'p2' } } });
  assert.equal(page.data.patientIndex, 0, 'unsubmitted capture stays with its original patient');
  page.discardCapture();
  await page.onPatientChange({ currentTarget: { dataset: { id: 'p2' } } });
  connectionCallback({ connection: true });
  assert.equal(page.data.patientIndex, 1);
  assert.equal(page.data.authenticated, false);
  assert.equal(page.data.connected, false);
  assert.equal(page.data.hardwareId, '');
  assert.equal(page.data.pendingReading, null);
  assert.equal(page.data.selectedDeviceId, '');
  assert.ok(disconnects >= 1);
  console.log('PASS: patient switch clears readings and rejects stale BLE connection callback');

  const admin = { id: 'admin', role: 'admin' };
  api.setSession(admin);
  page._session = api.getSession();
  page.setData({ user: admin, patients: [], activePanel: 'home' });
  requests = [];
  await page.loadPatients();
  assert.deepEqual(requests, ['https://test.invalid/api/admin/clinical-patients?skip=0&limit=21']);
  assert.equal(page.data.patientIndex, -1);
  assert.equal(page.data.patients.length, 1);
  assert.equal(page.data.patients[0].id, 'admin-target');
  await page.onPatientChange({ currentTarget: { dataset: { id: 'admin-target' } } });
  assert.equal(requests[1], 'https://test.invalid/api/devices/?patient_id=admin-target');
  console.log('PASS: admin uses authorized patient list and must select a patient before loading devices');

  const authContent = { VPDevicepassword: '核验密码', VPDeviceMAC: watchMac, VPDeviceVersion: 'test' };
  page.onSdkEvent({ type: 1, content: { ...authContent, VPDeviceAck: 'successfulVerification' } });
  assert.equal(page.data.authenticated, true);
  assert.equal(page.data.hardwareId, authContent.VPDeviceMAC);
  page.onSdkEvent({ type: 1, content: { ...authContent, VPDeviceAck: 'verifyNotPass' } });
  assert.equal(page.data.authenticated, false);
  assert.equal(page.data.hardwareId, '');
  page.onSdkEvent({ type: 1, content: { VPDeviceAck: 'successfulVerification' } });
  assert.equal(page.data.authenticated, false);
  assert.equal(page.data.bleStatus, '设备标识缺失');

  page.readEcgIds();
  assert.equal(commands.length, 0, 'ECG requires a verified watch');
  page.onSdkEvent({ type: 1, content: { ...authContent, VPDeviceAck: 'successfulVerification' } });
  assert.equal(page.data.ecgHistoryStatus, 'unknown');
  assert.equal(page.data.ecgLiveAvailable, false);
  assert.match(page.data.ecgLiveHint, /尚未收到/);
  page.onSdkEvent({ name: '手环功能汇总', FeatureType: { ECGFunction: 2 } });
  assert.equal(page.data.ecgHistoryStatus, 'unknown');
  assert.match(page.data.ecgLiveHint, /ECGFunction=2/);
  page.readEcgIds();
  assert.equal(commands.at(-1)[0], 'ecgIds');
  assert.equal(commands.at(-1)[1].IdType, '02');
  page.onSdkEvent({ name: 'ECG 自动测量保存数据ID', type: 41, content: { dataId: 98 } });
  assert.equal(page.data.ecgRecordId, '');
  page.onSdkEvent({ name: 'ECG 手动测量保存数据ID', type: 41, content: { dataId: 25 } });
  assert.equal(page.data.ecgRecordId, '25');
  page.readEcgRecord();
  assert.equal(commands.at(-1)[0], 'ecgRecord');
  assert.equal(commands.at(-1)[1].dataId, 25);
  page.onSdkEvent({ name: 'ECG根据ID获取手动测量数据', type: 42,
    content: { time: '2026-11-29-8-30-1', wavefrom: Array(15000).fill(10), diagnosticData: ['vendor-only'] } });
  assert.equal(page.data.pendingRaw.label, '手表心电（ECG）');
  assert.equal(page.data.pendingRaw.timeLabel, '手表测量时间');
  assert.equal(page.data.pendingRaw.time, '2026-11-29 08:30:01');
  await page.uploadReading();
  assert.equal(uploads.at(-1).url, 'https://test.invalid/api/devices/record1/veepoo/history');
  assert.equal(uploads.at(-1).data.kind, 'ecgRecord');
  assert.equal(uploads.at(-1).data.expected_patient_id, 'admin-target');
  assert.equal(uploads.at(-1).data.records[0].time, '2026-11-29-8-30-1');
  assert.equal(uploads.at(-1).data.records[0].watch_record_id, 25);
  assert.equal(uploads.at(-1).data.records[0].wavefrom.length, 15000);
  assert.equal('diagnosticData' in uploads.at(-1).data.records[0], false);
  assert.equal(page.data.saveReceipt.timeLabel, '手表测量时间');

  page.onSdkEvent({ name: '手环功能汇总', FeatureType: { ECGFunction: 0 } });
  const count = commands.length;
  assert.equal(page.data.ecgHistoryStatus, 'unsupported');
  assert.match(page.data.ecgLiveHint, /ECGFunction=0/);
  const choose = id => page.selectMeasurement({
    detail: { value: page.data.measurementOptions.findIndex(option => option.id === id) },
  });
  const chooseHistory = id => page.setHistoryKind({
    detail: { value: page.data.historyOptions.findIndex(option => option.id === id) },
  });
  choose('ecg');
  assert.equal(page.data.captureTab, 'measure');
  assert.equal(page.data.measurementOptions[page.data.measurementIndex].id, 'ecg');
  page.openEcgHistory();
  assert.equal(page.data.captureTab, 'measure', 'an explicitly unsupported history capability stays on measurement');
  page.startMeasurement();
  page.setCaptureTab({ currentTarget: { dataset: { tab: 'history' } } });
  chooseHistory('ecg');
  page.readEcgFromWatch();
  assert.equal(commands.length, count, 'an explicit negative ECG flag blocks ECG commands');
  page.setCaptureTab({ currentTarget: { dataset: { tab: 'measure' } } });

  page.onSdkEvent({ name: '手环功能汇总', FeatureType: { bloodOxygenType: 1, ECGFunction: '1' } });
  page.onSdkEvent({ type: 1, content: { ...authContent, VPDeviceAck: 'successfulVerification' } });
  assert.equal(page.data.ecgHistoryStatus, 'supported');
  assert.equal(page.data.ecgLiveAvailable, true);
  assert.equal(page.data.measurementOptions[page.data.measurementIndex].id, 'ecg',
    'a refreshed capability list keeps the selected measurement');
  page.setData({ ecgLiveAvailable: false });
  page.openEcgHistory();
  assert.equal(page.data.captureTab, 'history');
  assert.equal(page.data.historyOptions[page.data.historyIndex].id, 'ecg');
  assert.equal(commands.length, count, 'the explicit shortcut opens history without starting a read');
  page.setCaptureTab({ currentTarget: { dataset: { tab: 'measure' } } });
  page.setData({ ecgLiveAvailable: true });
  page.setData({ connected: true, selectedDeviceId: 'record1' });
  choose('oxygen');
  page.startMeasurement();
  assert.equal(commands.at(-1)[1].switch, 'start');
  page.onSdkEvent({ type: 31, content: { bloodOxygen: 98 } });
  page.endMeasurement();
  assert.equal(page.data.pendingReading.data_type, 'spo2');
  assert.equal(page.data.pendingReading.value, '98');
  assert.equal(commands.at(-1)[1].switch, 'stop');
  page.discardCapture();

  page.onSdkEvent({ name: '手环功能汇总', FeatureType: { bodyCompositionType: 1 } });
  choose('bodyComposition');
  const uploadsBefore = uploads.length;
  page.startMeasurement();
  assert.equal(commands.at(-1)[0], 'body-start');
  const liveBody = { type: 32, name: '身体成分检测' };
  page.onSdkEvent({ ...liveBody, progress: 100, content: { BMI: 22, muscleRate: 101 } });
  assert.equal(page.data.measuring, false);
  assert.match(page.data.message, /范围/);
  assert.equal(page.data.pendingRaw, null, 'an impossible field invalidates the entire packet');
  page.startMeasurement();
  page.onSdkEvent({ ...liveBody, content: { BMI: 22 } });
  assert.equal(page.data.pendingRaw, null, 'a retry must first receive its own progress');
  page.onSdkEvent({ ...liveBody, progress: 100, lead: 'leadThrough' });
  assert.equal(page.data.measuring, true);
  assert.equal(page.data.pendingRaw, null);
  page.onSdkEvent({ type: 32, name: '根据Id获取身体成分数据', progress: 100, content: { BMI: 24 } });
  assert.equal(page.data.pendingRaw, null, 'a historical result cannot finish a live capture');
  page.onSdkEvent({ ...liveBody, content: { BMI: '  ', bodyFatPercentage: null } });
  assert.equal(page.data.pendingRaw, null);
  page.onSdkEvent({ ...liveBody, content: { BMI: '21.5', muscleMass: 30, ignored: 99 } });
  assert.equal(page.data.measuring, false);
  assert.equal(commands.at(-1)[0], 'body-stop');
  assert.equal(page.data.pendingRaw.label, '身体成分');
  assert.equal(page._rawCapture.payload.kind, 'bodyComposition');
  assert.deepEqual(page._rawCapture.payload.records[0], { BMI: 21.5, muscleMass: 30 });
  assert.equal(uploads.length, uploadsBefore, 'collecting a result must not save it');
  page.discardCapture();
  page.onSdkEvent({ ...liveBody, content: { BMI: 25 } });
  assert.equal(page.data.pendingRaw, null, 'late packets cannot repopulate a discarded capture');

  const beforeSelectingEcg = commands.length;
  choose('ecg');
  assert.equal(page.data.captureTab, 'measure');
  assert.equal(page.data.measurementOptions[page.data.measurementIndex].id, 'ecg');
  assert.equal(commands.length, beforeSelectingEcg, 'selecting ECG does not start a measurement');
  page.startMeasurement();
  assert.equal(commands.at(-1)[0], 'ecg');
  page.onSdkEvent({ name: 'ecg波形数据', type: 42, content: [-1, 0, 1] });
  page.onSdkEvent({ name: 'ecg测量', type: 42, content: { leadOffType: 0, diagParamBuf: [0] } });
  assert.equal(page.data.pendingRaw.count, 1);
  await page.uploadReading();
  assert.equal(uploads.at(-1).url, 'https://test.invalid/api/devices/record1/veepoo/ecg');
  assert.equal(uploads.at(-1).data.packets[0].samples.join(','), '-1,0,1');
  assert.equal('diagParamBuf' in uploads.at(-1).data, false);
  assert.equal(page.data.captureTab, 'measure');
  assert.equal(navigations.length, 0);

  page.setCaptureTab({ currentTarget: { dataset: { tab: 'history' } } });
  chooseHistory('daily');
  page.readHistory();
  page.onSdkEvent({ type: 5, Progress: 100, content: [{ date: 'raw-device-time', step: { stepCount: 10 } }] });
  assert.equal(page.data.pendingRaw.count, 1);
  await page.uploadReading();
  assert.equal(uploads.at(-1).url, 'https://test.invalid/api/devices/record1/veepoo/history');
  assert.equal(uploads.at(-1).data.records[0].date, 'raw-device-time');

  page.setData({ ecgRecordId: '', ecgRecordIds: [] });
  const beforeSelectingHistoryEcg = commands.length;
  chooseHistory('ecg');
  assert.equal(page.data.captureTab, 'history');
  assert.equal(page.data.historyOptions[page.data.historyIndex].id, 'ecg');
  assert.equal(commands.length, beforeSelectingHistoryEcg, 'selecting ECG does not read the watch');
  page.readEcgFromWatch();
  assert.equal(commands.at(-1)[0], 'ecgIds', 'reading ECG discovers available records');
  page.onSdkEvent({ name: 'ECG 手动测量保存数据ID', type: 41, content: [{ dataId: 12 }, { dataId: 25 }, { dataId: 0 }] });
  assert.deepEqual(Array.from(page.data.ecgRecordIds), [12, 25]);
  assert.equal(page.data.ecgRecordId, '', 'multiple records require an explicit selection');
  page.selectEcgRecord({ currentTarget: { dataset: { id: 25 } } });
  page.readEcgFromWatch();
  assert.equal(commands.at(-1)[1].dataId, 25);
  const beforeUpload = uploads.length;
  page.onSdkEvent({ name: 'ECG根据ID获取手动测量数据', type: 42, content: { wavefrom: [1, 2, 3] } });
  assert.equal(uploads.length, beforeUpload, 'discovering and reading a record cannot upload it');
  assert.equal(page.data.pendingRaw.timeLabel, '读取时间', 'missing watch time is labelled as read time');
  await page.uploadReading();
  assert.equal(page.data.captureTab, 'history');
  assert.equal(navigations.length, 0);
  assert.equal(page.data.ecgReceipt.captureId, uploads.at(-1).data.capture_id);
  page.openEcgArchive({ currentTarget: { dataset: { receipt: true } } });
  assert.match(navigations.at(-1), /^\/pages\/capture\/ecg\/index\?deviceId=record1&captureId=history-/);

  page.setData({ ecgRecordId: '', ecgRecordIds: [] });
  page.readEcgFromWatch();
  page.onSdkEvent({ name: 'ECG 手动测量保存数据ID', type: 41, content: { dataId: 33 } });
  assert.equal(commands.at(-1)[0], 'ecgRecord', 'an explicit read continues automatically when exactly one record is available');
  assert.equal(commands.at(-1)[1].dataId, 33);
  page.clearCapture();
  console.log('PASS: capability-gated oxygen, raw ECG and history capture and upload contracts');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
