const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { test } = require('node:test');

const source = readFileSync(join(__dirname, '../miniprogram/pages/capture/ecg/index.js'), 'utf8');
const deviceId = 'a'.repeat(24);
const id = n => String(n).padStart(24, '0');

function mockPage(respond, role = 'patient') {
  let page;
  let session = { role, identityConfirmed: true };
  let draws = 0;
  const requests = [];
  const chain = {
    select() { return chain; },
    boundingClientRect(callback) { chain.callback = callback; return chain; },
    exec() { chain.callback({ width: 50, height: 80 }); },
  };
  runInNewContext(source, {
    Page(value) { page = value; },
    wx: {
      createSelectorQuery() { return chain; },
      createCanvasContext() {
        return {
          setStrokeStyle() {}, setLineWidth() {}, beginPath() {},
          moveTo() {}, lineTo() {}, stroke() {}, draw() { draws += 1; },
        };
      },
    },
    require(name) {
      if (name === '../../../utils/veepooHistory') return require('../miniprogram/utils/veepooHistory');
      if (name === '../../../utils/veepooConnection') return require('../miniprogram/utils/veepooConnection');
      if (name === '../../../utils/ecgWaveform') return require('../miniprogram/utils/ecgWaveform');
      assert.equal(name, '../../../services/api');
      return {
        getSession: () => session,
        request(url) { requests.push(url); return Promise.resolve(respond(url)); },
      };
    },
  });
  page.setData = (value, callback) => { Object.assign(page.data, value); callback?.(); };
  return { page, requests, drawn: () => draws, expire: () => { session = null; } };
}

function historyRow(number, value = null) {
  return { id: id(number), device_id: deviceId, data_type: 'veepoo_history',
    metadata: { kind: 'ecgRecord', capture_id: 'history-receipt' },
    value, timestamp: '2026-12-01T12:10:00Z', created_at: '2026-12-01T12:11:00Z' };
}

test('metadata-only archive pages loads older records and retrieves the waveform only for a selected item', async () => {
  const rows = Array.from({ length: 21 }, (_, index) => historyRow(index + 1));
  const { page, requests, drawn } = mockPage(url => {
    if (url.includes('before_id=')) return rows.slice(20);
    if (url.endsWith('/data/' + rows[0].id)) return {
      ...rows[0], value: [{ time: '2026-12-1-19-0-5', watch_record_id: 25, wavefrom: [3, 5, 4] }],
    };
    return rows;
  });
  await page.onLoad({ deviceId });
  assert.match(requests[0], /ecg_only=true&metadata_only=true&limit=21$/);
  assert.equal(page.data.records.length, 20);
  assert.equal(page.data.hasMore, true);
  await page.loadMore();
  assert.ok(requests[1].endsWith('before_id=' + rows[19].id));
  assert.equal(page.data.records.length, 21);
  assert.equal(page.data.hasMore, false);
  await page.openRecord({ currentTarget: { dataset: { id: rows[0].id } } });
  assert.equal(page.data.detail.measuredAt, '2026-12-01 19:00:05');
  assert.equal(page.data.detail.watchRecordId, 25);
  assert.equal(page.data.sampleCount, 3);
  assert.equal(drawn(), 1);
  await page.showList();
  assert.equal(page.data.records.length, 21);
});

test('a receipt selects only the captured ECG and clears sensitive results if the account changes', async () => {
  const row = { id: id(9), device_id: deviceId, data_type: 'ecg_waveform', metadata: { capture_id: 'live-receipt' }, timestamp: '2026-12-01T12:00:00Z' };
  const { page, requests, expire } = mockPage(url => url.includes('capture_id=') ? [row] : {
    ...row, value: [{ samples: [1, 2] }, { samples: [3] }],
  });
  await page.onLoad({ deviceId, captureId: 'live-receipt' });
  assert.equal(page.data.detail.kind, '小程序实时测量');
  assert.equal(page.data.sampleCount, 3);
  assert.equal(requests.length, 2);
  expire();
  page.onShow();
  assert.equal(page.data.detail, null);
  assert.equal(page.data.sampleCount, 0);
  const mismatch = mockPage(() => [historyRow(42)]);
  await mismatch.page.onLoad({ deviceId, captureId: 'wrong-receipt' });
  assert.match(mismatch.page.data.error, /对应的心电记录/);
  assert.equal(mismatch.requests.length, 1);
});

test('a directly selected historical ECG opens by observation ID without a capture reference', async () => {
  const row = { ...historyRow(44, [{ wavefrom: [1, 2, 3] }]), metadata: { kind: 'ecgRecord' } };
  const { page, requests } = mockPage(() => row);
  await page.onLoad({ deviceId, observationId: row.id });
  assert.deepEqual(requests, ['/devices/' + deviceId + '/data/' + row.id]);
  assert.equal(page.data.sampleCount, 3);
  const otherDevice = mockPage(() => ({ ...row, device_id: id(45) }));
  await otherDevice.page.onLoad({ deviceId, observationId: row.id });
  assert.equal(otherDevice.page.data.detail, null);
  assert.match(otherDevice.page.data.error, /无法核对/);
});

test('the patient archive lists only bound F300s and automatically opens the only eligible device without BLE', async () => {
  const { page, requests } = mockPage(url => {
    if (url === '/devices/') return [
      { id: deviceId, model: 'F300', name: '当前手表', status: 'offline' },
      { id: id(2), model: 'F300', status: 'deleted' },
      { id: id(3), model: 'Other watch' },
    ];
    return [historyRow(10)];
  });
  await page.onLoad();
  assert.equal(requests[0], '/devices/');
  assert.match(requests[1], new RegExp('^/devices/' + deviceId + '/data\\?'));
  assert.equal(page.data.devices.length, 1);
  assert.equal(page.data.records[0].id, id(10));
});

test('the clinical archive requests the selected patient and ignores pending results after switching devices', async () => {
  const patientId = id(7);
  const olderDevice = id(8);
  let completeFirstRequest;
  const firstPage = new Promise(resolve => { completeFirstRequest = resolve; });
  const { page, requests } = mockPage(url => {
    if (url.startsWith('/devices/?')) return [
      { id: deviceId, model: 'F300', name: '手表' },
      { id: olderDevice, manufacturer: 'Veepoo', model: '新版手表', name: '手表' },
    ];
    if (url.startsWith('/devices/' + deviceId + '/data?')) return firstPage;
    return [{ ...historyRow(2), device_id: olderDevice }];
  }, 'doctor');
  const opening = page.onLoad({ patientId });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests[0], '/devices/?patient_id=' + patientId);
  assert.equal(page.data.devices.length, 2);
  assert.notEqual(page.data.devices[0].label, page.data.devices[1].label);
  await page.selectDevice({ detail: { value: '1' } });
  assert.equal(page.data.records[0].id, id(2));
  completeFirstRequest([historyRow(1)]);
  await opening;
  assert.equal(page.data.records[0].id, id(2));
  assert.equal(page.data.deviceIndex, 1);
});

test('patient scoped archives reject patient overrides and clinical archives require a patient identifier', async () => {
  const patient = mockPage(() => []);
  const clinical = mockPage(() => [], 'health_manager');
  await patient.page.onLoad({ patientId: id(9) });
  await clinical.page.onLoad();
  for (const result of [patient, clinical]) {
    assert.match(result.page.data.error, /无法确认患者/);
    assert.equal(result.requests.length, 0);
  }
});

test('shared waveform rendering reserves the pending canvas and ignores layout callbacks after account or capture changes', () => {
  const { extractWaveformSamples, renderEcgWaveform } = require('../miniprogram/utils/ecgWaveform');
  const realtime = extractWaveformSamples([{ samples: [2, 4] }, { samples: [1, 3] }], 'samples');
  assert.deepEqual(realtime, [2, 4, 1, 3]);
  assert.deepEqual(extractWaveformSamples([{ wavefrom: [3, 5, 4] }], 'wavefrom'), [3, 5, 4]);
  assert.deepEqual(extractWaveformSamples([{ wavefrom: ['5', 4] }], 'wavefrom'), []);

  let onLayout;
  let current = true;
  let failures = 0;
  let draws = 0;
  const canvasId = 'pending-ecg-waveform';
  const runtime = {
    createSelectorQuery() {
      return {
        select(selector) { assert.equal(selector, '#' + canvasId); return this; },
        boundingClientRect(callback) { onLayout = callback; return this; },
        exec() {},
      };
    },
    createCanvasContext(id) {
      assert.equal(id, canvasId);
      return {
        setStrokeStyle() {}, setLineWidth() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
        draw() { draws += 1; },
      };
    },
  };
  const render = () => renderEcgWaveform(runtime, canvasId, realtime, () => current, () => { failures += 1; });
  render();
  current = false;
  onLayout({ width: 120, height: 86 });
  assert.equal(draws, 0);
  current = true;
  render();
  onLayout(null);
  assert.equal(failures, 1);
  render();
  onLayout({ width: 120, height: 86 });
  assert.equal(draws, 1);
});
