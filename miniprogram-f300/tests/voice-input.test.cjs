const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function setup() {
  let component, session = { role: 'patient' }, auth;
  const events = [], requests = [], removed = [];
  const recorder = {
    onStart(fn) { this.started = fn; }, onError(fn) { this.error = fn; }, onStop(fn) { this.stopped = fn; },
    start(opts) { assert.equal(opts.format, 'mp3'); }, stop() { this.stopRequested = true; },
  };
  const api = { getSession: () => session, request: (url, options) => new Promise((resolve, reject) => {
    requests.push({ url, options, resolve, reject });
  }) };
  const wx = {
    authorize(opts) { auth = opts; },
    getRecorderManager: () => recorder,
    getFileSystemManager: () => ({
      readFile: ({ success }) => success({ data: new ArrayBuffer(20) }),
      unlink: ({ filePath }) => removed.push(filePath),
    }),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/components/voice-input/index.js'), 'utf8'), {
    Component(c) { component = c; }, require: () => api, wx, setInterval: () => 1, clearInterval() {},
  });
  const page = { ...component.methods, data: { ...component.data, limit: 1200, value: '草稿' },
    setData(state) { Object.assign(this.data, state); }, triggerEvent(name, { value }) { events.push([name, value]); } };
  return { page, recorder, events, requests, removed, start() { page.start(); auth.success(); recorder.started(); },
    deny() { page.start(); auth.fail(); }, hide() { component.pageLifetimes.hide.call(page); },
    changeSession() { session = { role: 'patient' }; } };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const response = { transcript: '昨儿没头疼', standard_text: '昨天没头痛。' };

test('permission denied and manual stop; explicit insertion respects length and preserves original', async () => {
  const s = setup();
  s.deny();
  assert.equal(s.page.data.stage, 'failed');
  s.start();
  s.page.stop();
  s.recorder.stopped({ tempFilePath: 'a' });
  await flush();
  assert.equal(s.requests[0].url, '/patient-voice/transcribe');
  assert.equal(s.requests[0].options.header['content-type'], 'audio/mpeg');
  s.requests[0].resolve(response);
  await flush();
  assert.equal(s.page.data.formatted, false);
  s.page.mode({ currentTarget: { dataset: { mode: 'standard' } } });
  s.page.edit({ detail: { value: '昨天没有头痛。' } });
  assert.equal(s.page.data.transcript, response.transcript);
  s.page.data.limit = 4;
  s.page.insert();
  assert.deepEqual(s.events, []);
  s.page.data.limit = 1200;
  s.page.insert();
  s.page.insert();
  assert.deepEqual(s.events, [['insert', '草稿 昨天没有头痛。']]);
  assert.deepEqual(s.removed, ['a']);
});

test('time limit waits for consent, retry and hide never insert late results', async () => {
  const s = setup();
  s.start();
  s.recorder.stopped({ tempFilePath: 'b' });
  assert.equal(s.page.data.stage, 'ready');
  assert.equal(s.requests.length, 0);
  s.page.convert();
  await flush();
  s.requests[0].reject({ statusCode: 503 });
  await flush();
  assert.equal(s.page.data.stage, 'ready');
  s.page.convert();
  await flush();
  s.hide();
  s.requests[1].resolve(response);
  await flush();
  assert.equal(s.page.data.stage, '');
  assert.deepEqual(s.events, []);
  assert.deepEqual(s.removed, ['b']);
});

test('recording cancellation and session changes cannot upload a stale clip', async () => {
  const s = setup();
  s.start();
  s.hide();
  assert.ok(s.recorder.stopRequested);
  s.recorder.stopped({ tempFilePath: 'c' });
  s.start();
  s.page.stop();
  s.changeSession();
  s.recorder.stopped({ tempFilePath: 'd' });
  await flush();
  assert.deepEqual(s.requests, []);
  assert.deepEqual(s.removed, ['c', 'd']);
});
