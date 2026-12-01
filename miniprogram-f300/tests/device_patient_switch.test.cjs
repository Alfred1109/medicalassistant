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
  const wx = {
    getStorageSync() { return ''; }, removeStorageSync() {},
    request(o) {
      requests.push(o.url);
      if (o.method === 'POST') uploads.push({ url: o.url, data: o.data });
      const data = /\/veepoo\/(?:ecg|history)$/.test(o.url) ? { action: 'stored', capture_id: o.data.capture_id }
        : o.url.includes('/admin/patients?')
        ? [{ id: 'admin-target', name: '可选患者' }, { id: 'inactive', status: '停用' }]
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
      if (name === '../../../config') return { apiBaseUrl: 'https://test.invalid/api' };
      if (name === '../../../services/api') return api;
      if (name === '../../../services/captureDraft') return require('../miniprogram/services/captureDraft');
      if (name === '../../../services/navigation') return { getRoleHome() { return '/pages/index/index'; } };
      if (name === '../../../libs/veepoo/index') return { veepooBle: ble, veepooFeature: features };
      if (['../../../utils/readings', '../../../utils/veepooMeasurements', '../../../utils/veepooEcg', '../../../utils/veepooHistory'].includes(name)) {
        return require(name.replace('../../../utils/', '../miniprogram/utils/'));
      }
      if (name === '../../../utils/miniAuth') return require('../miniprogram/utils/miniAuth');
      throw new Error(name);
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/capture/index/index.js'), 'utf8'), context);
  page.data = { ...page.data, loggedIn: true, identityConfirmed: true,
    user: { id: 'staff', role: 'doctor' }, patients: [{ id: 'p1' }, { id: 'p2' }], patientIndex: 0,
    scanResults: [{ deviceId: 'watch1' }], connected: true, authenticated: true,
    hardwareId: 'watch1', selectedDeviceId: 'record1', pendingReading: { value: 77 }, confirmUpload: true };
  page.setData = values => Object.assign(page.data, values);
  page._session = api.getSession();
  page.connect({ currentTarget: { dataset: { deviceid: 'watch1' } } });
  assert.equal(typeof connectionCallback, 'function');
  await page.onPatientChange({ detail: { value: '1' } });
  assert.equal(page.data.patientIndex, 0, 'unsubmitted capture stays with its original patient');
  page.discardCapture();
  await page.onPatientChange({ detail: { value: '1' } });
  connectionCallback({ connection: true });
  assert.equal(page.data.patientIndex, 1);
  assert.equal(page.data.authenticated, false);
  assert.equal(page.data.connected, false);
  assert.equal(page.data.hardwareId, '');
  assert.equal(page.data.pendingReading, null);
  assert.equal(page.data.confirmUpload, false);
  assert.equal(page.data.selectedDeviceId, '');
  assert.ok(disconnects >= 1);
  console.log('PASS: patient switch clears readings and rejects stale BLE connection callback');

  const admin = { id: 'admin', role: 'admin' };
  api.setSession(admin);
  page._session = api.getSession();
  page.setData({ user: admin, patients: [], activePanel: 'home' });
  requests = [];
  await page.loadPatientsAndDevices();
  assert.deepEqual(requests, ['https://test.invalid/api/admin/patients?skip=0&limit=51']);
  assert.equal(page.data.patientIndex, -1);
  assert.equal(page.data.patients.length, 1);
  assert.equal(page.data.patients[0].id, 'admin-target');
  await page.onPatientChange({ detail: { value: '0' } });
  assert.equal(requests[1], 'https://test.invalid/api/devices/?patient_id=admin-target');
  console.log('PASS: admin uses authorized patient list and must select a patient before loading devices');

  const authContent = { VPDevicepassword: '核验密码', VPDeviceMAC: 'AA:BB:CC:DD:EE:01', VPDeviceVersion: 'test' };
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
    content: { time: 'raw-watch-time', wavefrom: Array(15000).fill(10), diagnosticData: ['vendor-only'] } });
  assert.equal(page.data.pendingRaw.label, '手表心电（ECG）');
  page.setData({ connected: true, selectedDeviceId: 'record1', confirmUpload: true });
  await page.uploadReading();
  assert.equal(uploads.at(-1).url, 'https://test.invalid/api/devices/record1/veepoo/history');
  assert.equal(uploads.at(-1).data.kind, 'ecgRecord');
  assert.equal(uploads.at(-1).data.records[0].time, 'raw-watch-time');
  assert.equal(uploads.at(-1).data.records[0].watch_record_id, 25);
  assert.equal(uploads.at(-1).data.records[0].wavefrom.length, 15000);
  assert.equal('diagnosticData' in uploads.at(-1).data.records[0], false);
  assert.match(page.data.message, /读取时间/);

  page.onSdkEvent({ name: '手环功能汇总', FeatureType: { ECGFunction: 0 } });
  const count = commands.length;
  page.readEcgIds();
  page.startLiveEcg();
  assert.equal(page.data.ecgHistoryStatus, 'unsupported');
  assert.equal(commands.length, count, 'an explicit negative ECG flag blocks ECG commands');

  page.onSdkEvent({ name: '手环功能汇总', FeatureType: { bloodOxygenType: 1, ECGFunction: '1' } });
  page.onSdkEvent({ type: 1, content: { ...authContent, VPDeviceAck: 'successfulVerification' } });
  assert.equal(page.data.ecgHistoryStatus, 'supported');
  assert.equal(page.data.ecgLiveAvailable, true);
  page.setData({ connected: true, selectedDeviceId: 'record1' });
  const choose = id => page.selectMeasurement({
    detail: { value: page.data.measurementOptions.findIndex(option => option.id === id) },
  });
  choose('oxygen');
  page.startMeasurement();
  assert.equal(commands.at(-1)[1].switch, 'start');
  page.onSdkEvent({ type: 31, content: { bloodOxygen: 98 } });
  page.endMeasurement();
  assert.equal(page.data.pendingReading.data_type, 'spo2');
  assert.equal(page.data.pendingReading.value, '98');
  assert.equal(commands.at(-1)[1].switch, 'stop');
  page.discardCapture();

  choose('ecg');
  page.startMeasurement();
  page.onSdkEvent({ name: 'ecg波形数据', type: 42, content: [-1, 0, 1] });
  page.onSdkEvent({ name: 'ecg测量', type: 42, content: { leadOffType: 0, diagParamBuf: [0] } });
  assert.equal(page.data.pendingRaw.count, 1);
  page.setData({ confirmUpload: true });
  await page.uploadReading();
  assert.equal(uploads.at(-1).url, 'https://test.invalid/api/devices/record1/veepoo/ecg');
  assert.equal(uploads.at(-1).data.packets[0].samples.join(','), '-1,0,1');
  assert.equal('diagParamBuf' in uploads.at(-1).data, false);

  page.readHistory();
  page.onSdkEvent({ type: 5, Progress: 100, content: [{ date: 'raw-device-time', step: { stepCount: 10 } }] });
  assert.equal(page.data.pendingRaw.count, 1);
  page.setData({ confirmUpload: true });
  await page.uploadReading();
  assert.equal(uploads.at(-1).url, 'https://test.invalid/api/devices/record1/veepoo/history');
  assert.equal(uploads.at(-1).data.records[0].date, 'raw-device-time');
  console.log('PASS: capability-gated oxygen, raw ECG and history capture and upload contracts');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
