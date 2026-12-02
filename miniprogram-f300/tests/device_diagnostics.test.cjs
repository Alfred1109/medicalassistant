const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function stubPage(role = 'health_manager') {
  const calls = [];
  const callbacks = {};
  const timers = new Map();
  let timerId = 0;
  let session = { role, identityConfirmed: true };
  let page;
  const veepooBle = {
    veepooWeiXinSDKStartScanDeviceAndReceiveScanningDevice(cb) { calls.push('scan'); callbacks.scan = cb; },
    veepooWeiXinSDKStopSearchBleManager() { calls.push('stop scan'); },
    veepooWeiXinSDKloseBluetoothAdapterManager() { calls.push('close adapter'); },
    veepooWeiXinSDKBleConnectionServicesCharacteristicsNotifyManager(device, cb) {
      calls.push(device);
      callbacks.connect = cb;
    },
    veepooWeiXinSDKNotifyMonitorValueChange(cb) { callbacks.notify = cb; },
    veepooWeiXinSDKBLEConnectionStateChangeManager(cb) { callbacks.connectionState = cb; },
  };
  const veepooFeature = {
    veepooBlePasswordCheckManager(args) { calls.push(args.isPair ? 'paired auth' : 'non-pairing auth'); },
    veepooSendHeartRateTestSwitchManager(args) { calls.push(args.switch ? 'start heart rate' : 'stop heart rate'); },
    veepooSendECGmeasureStartDataManager() { calls.push('start ECG'); },
    veepooSendECGmeasureStopDataManager() { calls.push('stop ECG'); },
  };
  const root = path.resolve(__dirname, '../miniprogram');
  const file = path.join(root, 'pages/capture/diagnostics/index.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    Page(value) { page = value; },
    require(name) {
      if (name.endsWith('/services/api')) return { getSession: () => session };
      if (name.endsWith('/libs/veepoo/index')) return { veepooBle, veepooFeature };
      if (name.includes('/utils/')) return require(path.resolve(path.dirname(file), name));
      throw new Error('Diagnostics cannot access module ' + name);
    },
    setTimeout(callback, duration) {
      timers.set(++timerId, { callback, duration });
      return timerId;
    },
    clearTimeout(id) { timers.delete(id); },
  });
  page.setData = values => Object.assign(page.data, values);
  page.onLoad();
  return {
    page, calls, callbacks,
    changeRole(role) { session = { role, identityConfirmed: true }; },
    fireTimer(duration) {
      const timer = [...timers].find(([, entry]) => entry.duration === duration);
      assert.ok(timer);
      timers.delete(timer[0]);
      timer[1].callback();
    },
  };
}

const authentication = {
  type: 1,
  content: { VPDeviceAck: 'successfulVerification', VPDeviceMAC: '12:34:56:78:90:AB', VPDeviceVersion: 'test-firmware' },
};

function discoverAndConnect(page, callbacks) {
  page.scan();
  callbacks.scan([{ deviceId: 'watch-1', name: 'F300', RSSI: -62 }]);
  callbacks.scan([{ deviceId: 'watch-1', RSSI: -60 }, { name: 'Missing ID' }]);
  page.connect({ currentTarget: { dataset: { id: 'watch-1' } } });
  callbacks.connect({ errMsg: 'createBLEConnection:ok' });
  callbacks.connect([{ uuid: 'service' }]);
  callbacks.connect({ characteristics: [] });
  assert.equal(page.data.phase, 'connecting');
  callbacks.connect({ connection: true });
}

test('staff can test the authenticated F300 and read a sample without persistence or an API client', () => {
  const { page, calls, callbacks, fireTimer } = stubPage();
  discoverAndConnect(page, callbacks);
  assert.equal(calls[2].name, 'F300');
  assert.equal(calls[2].RSSI, -60);
  assert.equal(page.data.phase, 'verifying');
  fireTimer(500);
  assert.equal(calls.at(-1), 'non-pairing auth');
  page.startMeasurement();
  assert.equal(calls.at(-1), 'non-pairing auth');
  callbacks.notify(authentication);
  assert.equal(page.data.deviceSuffix, '78:90:AB');
  assert.equal(page.data.firmware, 'test-firmware');
  assert.equal(page.data.phase, 'ready');
  page.startMeasurement();
  assert.equal(calls.at(-1), 'start heart rate');
  callbacks.notify({ type: 51, content: { heartRate: 72 } });
  assert.equal(page.data.phase, 'result');
  assert.equal(page.data.reading, '72 bpm');
  assert.equal(calls.at(-1), 'stop heart rate');
  page.onUnload();
  assert.equal(calls.at(-1), 'close adapter');
  assert.equal(page.data.reading, '');
});

test('firmware-reported ECG support exposes ECG but declares success only after a complete waveform', () => {
  const { page, calls, callbacks } = stubPage('doctor');
  discoverAndConnect(page, callbacks);
  callbacks.notify({ name: '手环功能汇总', FeatureType: { ECGFunction: '1' } });
  callbacks.notify(authentication);
  const index = page.data.options.findIndex(option => option.id === 'ecg');
  assert.ok(index >= 0);
  page.selectMeasurement({ detail: { value: index } });
  page.startMeasurement();
  callbacks.notify({ type: 42, name: 'ECG测量结果', content: { diagParamBuf: [] } });
  assert.equal(page.data.phase, 'ready');
  assert.match(page.data.message, /波形不完整/);
  page.startMeasurement();
  callbacks.notify({ type: 42, name: 'ECG波形数据', content: [24, 27] });
  callbacks.notify({ type: 42, name: 'ECG测量结果', content: { diagParamBuf: [] } });
  assert.equal(page.data.phase, 'result');
  assert.equal(page.data.reading, '心电波形 · 1 个数据包');
  assert.equal(calls.at(-1), 'stop ECG');
  page.onUnload();
});

test('failed authentication, session changes and late callbacks cannot start or publish a test', () => {
  const patient = stubPage('patient');
  patient.page.scan();
  assert.equal(patient.page.data.permitted, false);
  assert.deepEqual(patient.calls, []);

  const { page, calls, callbacks, changeRole } = stubPage('admin');
  discoverAndConnect(page, callbacks);
  callbacks.notify({ type: 1, content: {} });
  assert.match(page.data.message, /认证未通过/);
  assert.equal(calls.at(-1), 'close adapter');
  callbacks.notify(authentication);
  assert.equal(page.data.phase, 'idle');
  discoverAndConnect(page, callbacks);
  callbacks.notify(authentication);
  page.startMeasurement();
  changeRole('admin');
  callbacks.notify({ type: 51, content: { heartRate: 72 } });
  assert.equal(page.data.permitted, false);
  assert.equal(page.data.reading, '');
  assert.equal(calls.at(-1), 'close adapter');
});
