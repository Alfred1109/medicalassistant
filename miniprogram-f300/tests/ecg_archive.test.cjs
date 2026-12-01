const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { test } = require('node:test');

const source = readFileSync(join(__dirname, '../miniprogram/pages/capture/ecg/index.js'), 'utf8');
const deviceId = 'a'.repeat(24);
const id = n => String(n).padStart(24, '0');

function mockPage(respond) {
  let page;
  let session = { role: 'patient', identityConfirmed: true };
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
    require() {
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
  return { id: id(number), data_type: 'veepoo_history',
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
  const row = { id: id(9), data_type: 'ecg_waveform', metadata: { capture_id: 'live-receipt' }, timestamp: '2026-12-01T12:00:00Z' };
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
