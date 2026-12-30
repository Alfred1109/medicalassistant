const test = require('node:test');
const assert = require('node:assert/strict');
const { createWatchSync } = require('../miniprogram/services/watchSync');
const { createClient } = require('../miniprogram/services/api');

function setup(t, { features = {}, upload, policy, start = new Date(2026, 11, 28, 12).getTime(), delay = 5 } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: start });
  const api = createClient('https://test.invalid', () => ({ getStorageSync() {} }));
  api.setSession({ id: 'account', role: 'patient' });
  const sync = createWatchSync(api, policy || { verifiedSleep:true,
    storage:{getStorageSync:()=>['daily','stepActivity','temperatureHistory','manual','ecgIds','bodyCompositionIds','motionCrc','sleep']} });
  const requests = [], calls = [], bridge = {};
  const mac = '02:11:22:33:44:55';
  const device = { id: 'watch', patient_id: 'patient', settings: { veepoo_hardware_id: mac } };
  const page = {
    _session: api.getSession(), _features: { sleepFlagBitType: 2, ECGFunction: 0, ...features },
    data: { selectedDeviceId: 'watch', devices: [device], deviceIndex: 0, identityConfirmed: true,
      hardwareId: mac, authenticated: true, connected: true },
    isCurrentSession() { return this._session === api.getSession(); },
    setData(patch) { Object.assign(this.data, patch); },
    onSdkEvent() {}, refreshCaptureOptions() {}, watchLost() { this.data.connected = false; },
  };
  const ble = { veepooWeiXinSDKloseBluetoothAdapterManager() { calls.push(['close']); } };
  const receipt = data => ({ action: 'stored', capture_id: data.capture_id, device_id: 'watch',
    patient_id: 'patient', data_id: 'saved', new_records: data.records.length });
  api.request = async (path, { data }) => {
    requests.push({ path, data });
    return upload ? upload(data, requests.length, receipt) : receipt(data);
  };
  function reply(type, name, content, extra = {}, after = delay) {
    const notify = bridge.notify;
    setTimeout(() => notify({ type, name, content, Progress: 100, ...extra }), after);
  }
  const sdk = {
    veepooReadElectricQuantityManager() {
      calls.push(['battery', Date.now()]);
      reply(2, '电池电量读取', { VPDeviceElectricPercent: 86 });
    },
    veepooSendReadDailyDataManager(args) {
      calls.push(['daily', args]);
      reply(5, '读取日常数据', [{ currentPackageNum: 12, pulseReat: [72] }], { readDay: args.day });
    },
    veepooReadStepCalorieDistanceManager({ day }) {
      calls.push(['activity', day]);
      reply(9, '读取实时计步数，卡路里，距离', { day: ['today','yesterday','theDayBeforeYesterday'][day], step: 42 });
    },
    veepooSendReadTestSeavDataIdDataManager() {
      reply(41, 'ECG 手动测量保存的数据ID', [{ dataId: 7 }, { dataId: 8 }]);
    },
    veepooSendReadIdTestSeavDataManager({ dataId }) {
      calls.push(['ecg', dataId]);
      reply(42, 'ECG根据ID获取手动测量数据', { wavefrom: [dataId] }, {}, dataId === 7 ? 61000 : 5);
    },
  };
  async function advance(ms) {
    while (ms > 0) {
      const step = Math.min(50, ms);
      t.mock.timers.tick(step);
      await Promise.resolve();
      await Promise.resolve();
      ms -= step;
    }
  }
  return { api, page, requests, calls, bridge, sync, sdk, reply, advance, start: () => sync.start(page, bridge, sdk, ble) };
}

test('patient link backfills once, runs at five minutes across navigation, skips background, catches up once', async t => {
  const { page, calls, sync, requests, start, advance } = setup(t);
  start();
  await advance(5000);
  assert.equal(page.data.watchSync.battery, 86);
  assert.equal(page.data.watchSync.steps, 42);
  assert.equal(page.data.watchSync.next, '12:05');
  assert.deepEqual(calls.filter(c => c[0] === 'daily').map(c => c[1].day), [0, 1, 2]);
  assert.ok(requests.every(r => r.path === '/devices/watch/veepoo/sync' && r.data.expected_patient_id === 'patient'));
  assert.equal(sync.detach(page), true);
  await advance(295750);
  assert.equal(calls.filter(c => c[0] === 'battery').length, 1);
  await advance(3050);
  assert.deepEqual(calls.filter(c => c[0] === 'daily').at(-1)[1], { day: 0, package: 12 });
  assert.equal(sync.resume(page), true);
  assert.equal(page.data.watchSync.last, '12:05');
  sync.hide();
  await advance(900000);
  assert.equal(calls.filter(c => c[0] === 'battery').length, 2);
  sync.show();
  await advance(3000);
  assert.equal(calls.filter(c => c[0] === 'battery').length, 3);
  sync.toggle();
  await advance(300000);
  assert.equal(calls.filter(c => c[0] === 'battery').length, 3);
  sync.toggle();
  await advance(3000);
  assert.equal(calls.filter(c => c[0] === 'battery').length, 4);
});

test('lost response retries the identical payload; logout closes the link and stale callbacks cannot write', async t => {
  const { api, start, requests, advance, page, calls, bridge, sync } = setup(t, {
    upload(data, n, receipt) {
      if (n === 1) throw new Error('offline');
      return receipt(data);
    },
  });
  start();
  await advance(3000);
  assert.match(page.data.watchSync.status, /未确认/);
  assert.equal(requests.length, 1);
  sync.online();
  await advance(3000);
  assert.deepEqual(requests[0], requests[1]);
  const n = requests.length;
  api.clearSession();
  bridge.notify({ type: 5, Progress: 100, content: [{ pulseReat: [88] }] });
  await advance(310000);
  assert.equal(requests.length, n);
  assert.equal(calls.at(-1)[0], 'close');
  assert.equal(page.data.watchSync, null);
});

test('timeout quarantines uncorrelated ECG 7 so it cannot be saved as 8 or consumed by a manual read', async t => {
  const { start, advance, requests, calls, sync, page } = setup(t, { features: { ECGFunction: 1 } });
  start();
  await advance(70000);
  assert.deepEqual(calls.filter(c => c[0] === 'ecg'), [['ecg', 7]]);
  assert.equal(sync.blocked('ecgRecord'), true);
  assert.equal(requests.some(r => r.data.kind === 'ecgRecord'), false);
  assert.match(page.data.watchSync.status, /重连/);
});

test('manual capture gets the next BLE slot, disconnect and a different binding cannot resume it', async t => {
  const { page, start, advance, requests, bridge, sync } = setup(t, { delay: 200 });
  start();
  await advance(900);
  assert.equal(sync.defer(page, () => { page.data.measuring = true; }), true);
  await advance(5000);
  assert.equal(requests.length, 0);
  page.data.measuring = false;
  await advance(5000);
  assert.ok(requests.length);
  bridge.lost();
  assert.equal(page.data.connected, false);
  const n = requests.length;
  page.data.connected = true;
  page.data.hardwareId = '02:11:22:33:44:66';
  start();
  await advance(310000);
  assert.equal(requests.length, n);
  assert.equal(page.data.watchSync, null);
});

test('old daily step count disappears after midnight, even if paused', async t => {
  const { page, start, advance, sync } = setup(t, { start: new Date(2026, 11, 28, 23, 59, 50).getTime() });
  start();
  await advance(5000);
  assert.equal(page.data.watchSync.steps, 42);
  sync.toggle();
  await advance(10000);
  assert.equal(page.data.watchSync.steps, null);
});

test('a late activity response cannot feed later automatic or manual activity reads', async t => {
  const { sdk, start, advance, reply, requests, sync, page } = setup(t);
  let count = 0;
  sdk.veepooReadStepCalorieDistanceManager = () => {
    count++;
    reply(9, '读取实时计步数，卡路里，距离', { day: 'today', step: 999 }, {}, 13000);
  };
  start();
  await advance(305000);
  assert.equal(count, 1);
  assert.equal(sync.blocked('stepActivity'), true);
  assert.equal(requests.some(r => r.data.kind === 'stepActivity'), false);
  assert.equal(page.data.watchSync.steps, null);
  page.data.devices[0].patient_id = 'new-owner';
  assert.equal(sync.resume(page), false);
  assert.equal(page.data.connected, false);
});

test('capabilities govern history reads; confirmed ECG, composition and movement are not downloaded twice', async t => {
  const { start, sdk, calls, requests, reply, advance, page } = setup(t, { features: {
    dailyDataReadDayType: 1, sleepFlagBitType: 1, bodyTemperatureFunctionType: 2, ECGFunction: 1,
    bodyCompositionType: 1, motionModeType: 0, bloodPressureType: 3, microCheckType: 1,
  } });
  Object.assign(sdk, {
    veepooSendReadPreciseSleepManager({ day }) {
      reply(4, '精准睡眠数据', { sleepTotalTime: 408 }, { readDay: day });
    },
    veepooReadAutoTemperatureMeasurementDataManager() {
      reply(7, '体温自动检测', { totalData: [{ bodyTemperature: 36.4 }] });
    },
    veepooSendManualMeasurementDataReadManager({ dataType }) {
      reply(35, '手动测量读取', [{ timestamp: 1798400400 }], { dataType });
    },
    veepooSendReadBodyCompositionTestIdDataManager() {
      reply(32, '身体成分读取测量保存的数据ID', [{ dataId: 10 }]);
    },
    veepooSendBodyCompositionIdReadDataManager({ dataId }) {
      assert.equal(dataId, '10');
      reply(32, '根据Id获取身体成分数据', { BMI: 23 });
    },
    veepooSendAppStartMovementPatternD3DataManager() {
      reply(14, '读取运动数据的CRC', { CRC0: 123 });
    },
    veepooSendReadMovementPatternD4DataManager({ module }) {
      reply(16, '读取运动数据', { distance: 3100 }, { Module: module });
    },
    veepooSendReadIdTestSeavDataManager({ dataId }) {
      reply(42, 'ECG根据ID获取手动测量数据', { time: '2026-12-27-11-30-00', wavefrom: [1, dataId, 3] });
    },
  });
  start();
  await advance(12000);
  const records = kind => requests.filter(r => r.data.kind === kind).flatMap(r => r.data.records);
  assert.equal(page.data.watchSync.last, '12:00', page.data.watchSync.status);
  assert.deepEqual(calls.filter(c => c[0] === 'daily').map(c => c[1].day), [0]);
  assert.deepEqual(records('manual').map(r => r.measurement_type), [0, 9]);
  for (const kind of ['sleep', 'temperatureHistory', 'stepActivity']) {
    assert.deepEqual(records(kind).map(r => r.day), ['2026-12-28', '2026-12-27', '2026-12-26']);
  }
  await advance(300000);
  assert.equal(page.data.watchSync.last, '12:05');
  assert.deepEqual(records('ecgRecord').map(r => r.watch_record_id), [7, 8]);
  assert.deepEqual(records('bodyCompositionRecord').map(r => r.watch_record_id), [10]);
  assert.equal(records('motionRecord').length, 1);
});

test('a full day fits the byte limit; an oversized UTF-8 packet is rejected as a whole', () => {
  const { createVeepooHistory } = require('../miniprogram/utils/veepooHistory');
  const history = createVeepooHistory();
  const day = text => Array.from({ length: 288 }, (_, i) => ({ currentPackageNum: i + 1, detail: text }));
  const read = content => {
    history.start('daily', 0);
    return history.consume({ type: 5, name: '读取日常数据', Progress: 100, content });
  };
  const result = read(day('0'.repeat(1500)));
  assert.equal(result.truncated, false);
  assert.equal(result.records.length, 288);
  assert.equal(read(day('值'.repeat(1500))).truncated, true);
});

test('new watches start private, only selected groups upload and unknown sleep permissions stay off', async t => {
  const settings = new Map();
  const storage = { getStorageSync:key=>settings.get(key), setStorageSync:(key,value)=>settings.set(key,value) };
  const { page, sync, requests, calls, advance, start } = setup(t,{policy:{storage}, features:{sleepFlagBitType:1}});
  start();
  await advance(3000);
  assert.equal(page.data.watchSync.enabled,false);
  assert.equal(calls.length,0);
  sync.select(page,['stepActivity','sleep','unknown']);
  await advance(5000);
  assert.deepEqual([...settings.values()], [['stepActivity']]);
  assert.deepEqual(requests.map(r=>r.data.kind),['stepActivity','stepActivity','stepActivity']);
  sync.toggle();
  sync.refresh();
  await advance(301000);
  assert.equal(requests.length,3);
  sync.toggle();
  sync.select(page,[]);
  await advance(301000);
  assert.equal(requests.length,3);
  assert.equal(page.data.watchSync.enabled,false);
});

test('scope changes discard an in-flight daily response and stop retries of deselected packets', async t=>{
  let selected=['daily'];
  const storage={ getStorageSync:()=>selected, setStorageSync:(k,v)=>{selected=v;} };
  const { page, sync, requests, advance, calls, start } = setup(t,{policy:{storage}, delay:500,
    upload(){throw Error('offline');}});
  start();
  await advance(1500);
  assert.equal(calls.at(-1)[0],'daily');
  sync.select(page,['stepActivity']);
  await advance(5000);
  assert.deepEqual(requests.map(r=>r.data.kind),['stepActivity']);
  sync.select(page,[]);
  sync.online();
  await advance(301000);
  assert.equal(requests.length,1);
  sync.select(page,['daily']);
  await advance(4000);
  assert.deepEqual(requests.map(r=>r.data.kind),['stepActivity','daily']);
});
