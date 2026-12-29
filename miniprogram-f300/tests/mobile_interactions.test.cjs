const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

// A single page module, multiple page instances, as on navigateBack followed by navigateTo.
function pageFactory(route, api, wx = {}) {
  const file = path.resolve(__dirname, '../miniprogram/pages', route, 'index.js');
  const load = createRequire(file);
  let definition;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    Page(page) { definition = page; }, wx, getCurrentPages: () => [{ route: 'pages/profile/index/index' }],
    require(name) {
      if (name.endsWith('/services/api')) return api;
      if (name.endsWith('/config')) return { apiBaseUrl: 'https://care.test/api' };
      if (name.endsWith('/utils/miniAuth')) return {
        miniProgramRandomBytes: async () => new Uint8Array(24), base64Url: () => 'test-request',
      };
      return load(name);
    },
  }, { filename: file });
  return () => ({
    ...definition, data: structuredClone(definition.data),
    setData(patch, done) { Object.assign(this.data, patch); done?.(); },
  });
}
const sessionFor = (role, sessionId = 1) => ({ identityConfirmed: true, sessionId, role, user: { id: 'example', role } });
const input = value => ({ detail: { value } });
const click = dataset => ({ currentTarget: { dataset } });
const settle = () => new Promise(resolve => setImmediate(resolve));

test('late assistant completion cannot erase a newer draft or expose it to a new login', async () => {
  let session = sessionFor('patient'), finish;
  const make = pageFactory('patient/assistant', {
    getSession: () => session,
    request: async (_, options) => options?.method === 'POST'
      ? new Promise(resolve => { finish = resolve; }) : { messages: [] },
  });
  const open = async version => {
    const page = make();
    page.onLoad({ version });
    await page.onShow();
    return page;
  };
  const first = await open();
  first.input(input('first'));
  const pending = first.send();
  await settle();
  first.onUnload();
  const next = await open();
  assert.equal(next.data.draft, 'first');
  assert.equal(next._pending.request_id, 'test-request');
  next.input(input('second'));
  next.onUnload();
  finish({ messages: [{ id: 'saved' }] });
  await pending;
  assert.equal((await open()).data.draft, 'second');
  assert.equal((await open('a'.repeat(24))).data.draft, '');
  session = sessionFor('patient', 2);
  assert.equal((await open()).data.draft, '');
});

for (const changed of [false, true]) {
  test('reopened assistant receives late confirmation during history read, edited=' + changed, async () => {
    const session = sessionFor('patient');
    let finish, history;
    const make = pageFactory('patient/assistant', {
      getSession: () => session,
      request: async (_, options) => {
        if (options?.method === 'POST') return new Promise(resolve => { finish = resolve; });
        if (finish) return new Promise(resolve => { history = resolve; });
        return { messages: [] };
      },
    });
    const first = make();
    first.onLoad();
    await first.onShow();
    first.input(input('first'));
    const send = first.send();
    await settle();
    first.onUnload();
    const next = make();
    next.onLoad();
    const read = next.onShow();
    if (changed) next.input(input('second'));
    finish({ messages: [{ id: 'saved' }] });
    await send;
    assert.equal(next.data.draft, changed ? 'second' : '');
    assert.equal(next.data.messages[0].id, 'saved');
    history({ messages: [] });
    await read;
    assert.equal(next.data.messages.length, 1);
    assert.equal(next.data.messages[0].id, 'saved');
    assert.equal(next.data.draft, changed ? 'second' : '');
  });
}

test('rescheduling survives panel back, filter and validation, scoped to appointment and version', async () => {
  const session = sessionFor('patient');
  const rows = ['a', 'b'].map(key => ({ id: key.repeat(24), status: 'scheduled',
    scheduled_date: '2999-01-01T01:00:00Z', mutation_version: 3 }));
  const page = pageFactory('patient/followups', {
    getSession: () => session,
    request: async url => url.endsWith('patient-context') ? { patient_id: 'patient' } : rows,
  })();
  page.onLoad();
  await page.loadFollowups();
  const open = index => page.openAppointmentRequest(click({ id: rows[index].id }));
  open(0);
  page.onReplyReason(input('Friday 3pm'));
  page.onReplyLeave();
  await page.selectFilter(click({ filter: 'pending' }));
  open(1);
  assert.equal(page.data.replyReason, '');
  page.onReplyLeave();
  open(0);
  page.sendAppointmentRequest();
  assert.match(page.data.replyError, /建议时间/);
  assert.equal(page.data.replyReason, 'Friday 3pm');
  page.onReplyLeave();
  rows[0].mutation_version++;
  await page.loadFollowups();
  open(0);
  assert.equal(page.data.replyReason, 'Friday 3pm');
  assert.match(page.data.replyError, /随访已更新/);
});

test('patient directory reloads visited batches and search for the same login only', async () => {
  let session = sessionFor('doctor');
  const requests = [];
  const make = pageFactory('clinical/index', {
    getSession: () => session,
    request: async url => {
      requests.push(url);
      const offset = url.includes('skip=100') ? 100 : 0;
      return Array.from({ length: offset ? 8 : 100 }, (_, i) => ({ id: 'p' + (i + offset) }));
    },
  });
  const enter = async () => {
    const page = make();
    page.onLoad({ view: 'patients' });
    await settle();
    return page;
  };
  const page = await enter();
  page.onPatientSearch(input('long'));
  await page.searchPatients();
  await page.onReachBottom();
  assert.equal(page.data.patients.length, 108);
  page.onPageScroll({ scrollTop: 950 });
  requests.length = 0;
  const back = await enter();
  assert.equal(back.data.patientKeyword, 'long');
  assert.equal(back.data.patients.length, 108);
  assert.equal(back._restoreTop, 950);
  assert.equal(requests.length, 2);
  assert.match(requests[1], /skip=100&limit=100&q=long/);
  session = sessionFor('doctor', 2);
  const other = await enter();
  assert.equal(other.data.patientKeyword, '');
  assert.equal(other._restoreTop, 0);
});

test('task pull ends on failure and leaves an open form alone', async () => {
  let stops = 0, calls = 0;
  const page = pageFactory('clinical/tasks', {}, { stopPullDownRefresh() { stops++; } })();
  page.isCurrent = () => true;
  page.refresh = async () => { calls++; throw new Error('offline'); };
  await assert.rejects(page.onPullDownRefresh(), /offline/);
  page.data.createOpen = true;
  await page.onPullDownRefresh();
  assert.equal(stops, 2);
  assert.equal(calls, 1);
});

for (const mini of [true, false]) {
  test('profile revokes ' + (mini ? 'mini' : 'legacy') + ' login without an auth page underneath', () => {
    const log = [];
    const page = pageFactory('profile/index', {
      getMiniToken: () => mini ? 'temporary' : '', getAccessToken: () => 'legacy',
      clearSession() { log.push('clear'); },
      async request(url, options) { log.push([url, options.method, options.accessToken]); },
    }, { removeStorageSync() {}, reLaunch({ url }) { log.push(url); } })();
    page.logout();
    assert.deepEqual(log, ['clear', [mini ? '/auth/mini/session/logout' : '/users/logout', 'POST',
      mini ? 'temporary' : 'legacy'], '/pages/index/index']);
  });
}

test('a failed submission after panel back reopens the original task and clears pending status', async () => {
  let reject;
  const page = pageFactory('clinical/tasks', {
    request: () => new Promise((_, fail) => { reject = fail; }),
  })();
  page.isCurrent = () => true;
  page.setData({ createOpen: true, patientIndex: 0, referenceIndex: 0, formIndex: 0,
    candidates: [{ patient_id: 'example', references: [{ forms: [{ form_id: 'one' }] }] }] });
  const submit = page.createTask();
  assert.equal(page.navigationState(), 'pending');
  page.onPanelLeave();
  assert.equal(page.data.createOpen, false);
  assert.match(page.data.message, /提交/);
  reject(new Error('offline'));
  await submit;
  assert.equal(page.data.createOpen, true);
  assert.equal(page.data.error, 'offline');
  assert.equal(page.data.message, '');
  assert.equal(page.data.saving, false);
  assert.equal(page.data.candidates[page.data.patientIndex].patient_id, 'example');
});
