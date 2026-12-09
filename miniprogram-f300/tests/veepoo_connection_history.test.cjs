const { test } = require('node:test');
const assert = require('node:assert/strict');
const { matchesVeepooDevice, preferredVeepooDevice, isVeepooWatch, watchModelFromAdvertisement } = require('../miniprogram/utils/veepooConnection');
const { createVeepooHistory, watchEcgTime } = require('../miniprogram/utils/veepooHistory');

const mac = '02:11:22:33:44:55';
const binding = { settings: { claimed_hardware_id: mac } };
const advertisement = Uint8Array.of(0x01, 0xf8, 0xf8, 0x55, 0x44, 0x33, 0x22, 0x11, 0x02).buffer;
const watch = { deviceId: 'F53D082C-E176-4E66-B1A1-44ABA28BD26F', name: 'F300', advertisData: advertisement };

test('the only preferred scan candidate has its own matching Veepoo advertisement', () => {
  const sameName = { deviceId: 'different', name: 'F300', mac, RSSI: -12 };
  const addressOnly = { deviceId: mac, name: 'F300' };
  assert.equal(preferredVeepooDevice(binding, [sameName, addressOnly, watch]), watch);
  assert.equal(preferredVeepooDevice(binding, [sameName, addressOnly]), null);
  assert.equal(preferredVeepooDevice(binding, [{ ...watch, connectable: false }]), null);
  assert.equal(preferredVeepooDevice(binding, [watch, { ...watch, deviceId: 'other UUID' }]), null);
  const conflictingAdvertisement = Uint8Array.of(
    0xf8, 0xf8, 0x55, 0x44, 0x33, 0x22, 0x11, 0x02,
    0xf8, 0xf8, 0x56, 0x44, 0x33, 0x22, 0x11, 0x02,
  ).buffer;
  assert.equal(preferredVeepooDevice(binding, [{ ...watch, advertisData: conflictingAdvertisement }]), null);
});

test('post-connection checks use the authenticated device identifier and reject contradictory registrations', () => {
  assert.equal(matchesVeepooDevice(binding, mac), true);
  assert.equal(matchesVeepooDevice(binding, '021122334455'), true);
  assert.equal(matchesVeepooDevice(binding, '02:11:22:33:44:56'), false);
  assert.equal(matchesVeepooDevice(binding, watch.deviceId), false);
  assert.equal(matchesVeepooDevice({}, mac), null);
  assert.equal(matchesVeepooDevice({ settings: { veepoo_hardware_id: 'opaque-legacy-id' } }, 'opaque-legacy-id'), true);
  const conflict = { settings: { ...binding.settings, veepoo_hardware_id: '02:11:22:33:44:56' } };
  assert.equal(matchesVeepooDevice(conflict, mac), false);
  assert.equal(preferredVeepooDevice(conflict, [watch]), null);
});

test('a discovery callback has an ID only, while an ECG record has its own watch-local time', () => {
  const history = createVeepooHistory();
  history.start('ecgIds');
  const catalog = history.consume({ type: 41, name: 'ECG 手动测量保存数据ID', content: { dataId: 25 } });
  assert.equal(catalog.complete, true);
  assert.deepEqual(catalog.records, [{ dataId: 25 }]);
  assert.equal(watchEcgTime(catalog.records[0].time), '');

  history.start('ecgRecord', 0, { dataId: 25 });
  const detail = history.consume({
    type: 42, name: 'ECG根据ID获取手动测量数据',
    content: { time: '2024-2-29-7-1-0', wavefrom: [1, 2, 3] },
  });
  assert.equal(detail.requestedRecordId, 25);
  assert.equal(watchEcgTime(detail.records[0].time), '2024-02-29 07:01:00');
  assert.equal(watchEcgTime('2026-12-01T07:01:00'), '2026-12-01 07:01:00');
  assert.equal(watchEcgTime('2026-12-01 07:01:00'), '2026-12-01 07:01:00');
  for (const invalid of ['', '25', 25, '0000-1-1-0-0-0', '2026-2-29-0-0-0',
    '2026-0-2-0-0-0', '2026-1-0-0-0-0', '2026-12-01T23:60:00', '2026-12-01T07:01:00Z']) {
    assert.equal(watchEcgTime(invalid), '');
  }
});

test('a Veepoo watch is recognized by manufacturer, not only the F300 model', () => {
  assert.equal(isVeepooWatch({ model: 'F300' }), true);
  assert.equal(isVeepooWatch({ model: 'F540', manufacturer: 'Veepoo' }), true);
  assert.equal(isVeepooWatch({ model: 'JMD-540' }), false);
  assert.equal(watchModelFromAdvertisement('F540'), 'F540');
  assert.equal(watchModelFromAdvertisement('未命名手表'), 'Veepoo');
});
