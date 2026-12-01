const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createClient } = require('../miniprogram/services/api');
const { rememberTask, recoverExpiredTask, takeTaskResume, hasTaskResume, clearTaskResume } =
  require('../miniprogram/services/taskResume');

const planId = '0123456789abcdef01234567';
const feedbackId = '1123456789abcdef01234567';
const registered = new Set(require('../miniprogram/app.json').pages);
const actor = (id, role, sessionId) => ({ identityConfirmed: true, user: { id, role }, role, sessionId });
const planPage = { route: 'pages/patient/plan-detail/index', options: {
  plan_id: planId, feedback_id: feedbackId.toUpperCase(), token: 'never-in-navigation', url: 'https://other.test',
} };
const planUrl = `/pages/patient/plan-detail/index?plan_id=${planId}&feedback_id=${feedbackId}`;

test('continuation accepts registered routes and only the same confirmed account and role', () => {
  clearTaskResume();
  const first = actor('u1', 'patient', 1);
  const next = actor('u1', 'patient', 2);
  assert.equal(rememberTask(first, [planPage]), true);
  assert.equal(hasTaskResume(), true);
  assert.equal(takeTaskResume(next), planUrl);
  assert.equal(takeTaskResume(next), '');
  assert.equal(registered.has(planUrl.slice(1).split('?')[0]), true);

  assert.equal(rememberTask(first, [planPage]), true);
  assert.equal(takeTaskResume(actor('u2', 'patient', 2)), '');
  assert.equal(takeTaskResume(next), '', 'switching account consumes the old task');
  assert.equal(rememberTask(first, [planPage]), true);
  assert.equal(takeTaskResume(actor('u1', 'doctor', 2)), '');
  assert.equal(rememberTask(first, [{ ...planPage, options: { plan_id: 'bad-id/route' } }]), false);
  assert.equal(rememberTask(first, [{ ...planPage, route: 'pages/unknown/elsewhere' }]), false);

  const webview = { route: 'pages/patient/questionnaires/webview/index', options: {
    taskId: planId, url: 'https://example.test/one-time-launch-token',
  } };
  assert.equal(rememberTask(first, [webview]), true);
  assert.equal(takeTaskResume(next), `/pages/patient/questionnaires/index?task_id=${planId}`);

  const clinician = actor('u1', 'doctor', 1);
  const training = { route: 'pages/clinical/training/index', options: {
    patientId: 'entity_1', patientName: '不带入导航', planId, feedbackId, section: 'followups',
  } };
  assert.equal(rememberTask(first, [training]), false);
  assert.equal(rememberTask(clinician, [training]), true);
  assert.equal(takeTaskResume(actor('u1', 'doctor', 2)),
    `/pages/clinical/training/index?patientId=entity_1&section=followups&planId=${planId}&feedbackId=${feedbackId}`);
  clearTaskResume();
});

test('continuation expires and a repeated 401 on a restored task goes back to the role home after login', () => {
  clearTaskResume();
  const first = actor('u1', 'patient', 1);
  const next = actor('u1', 'patient', 2);
  const currentTime = Date.now;
  let time = 60_000;
  Date.now = () => time;
  try {
    assert.equal(rememberTask(first, [planPage]), true);
    time += 5 * 60 * 1000;
    assert.equal(hasTaskResume(), false);
    assert.equal(takeTaskResume(next), '');
    assert.equal(rememberTask(first, [planPage]), true);
    assert.equal(takeTaskResume(next), planUrl);
    const nav = [];
    const runtime = { reLaunch({ url, complete }) { nav.push(url); complete(); } };
    assert.equal(recoverExpiredTask(runtime, next, [planPage]), true);
    assert.deepEqual(nav, ['/pages/index/index']);
    assert.equal(takeTaskResume(actor('u1', 'patient', 3)), '');
  } finally { Date.now = currentTime; clearTaskResume(); }
});

test('the public session client captures the task once for a current request and ignores stale failures', async () => {
  clearTaskResume();
  const previousPages = global.getCurrentPages;
  global.getCurrentPages = () => [planPage];
  const requests = [];
  const navigations = [];
  const runtime = {
    request(options) { requests.push(options); },
    getStorageSync() { return ''; },
    removeStorageSync() {},
    reLaunch({ url, complete }) { navigations.push(url); complete(); },
  };
  try {
    const api = createClient('https://system.test/api', () => runtime);
    api.setMiniToken('same-token');
    api.setSession({ id: 'u1', role: 'patient' });
    const old = api.request('/private-task');
    api.setSession({ id: 'u1', role: 'patient' });
    requests[0].success({ statusCode: 401, data: { detail: '旧会话失效' } });
    await assert.rejects(old, /旧会话失效/);
    assert.equal(api.getSession().user.id, 'u1');
    assert.deepEqual(navigations, []);

    const forbidden = api.request('/private-task');
    requests[1].success({ statusCode: 403, data: { detail: '无权访问此任务' } });
    await assert.rejects(forbidden, /无权访问此任务/);
    assert.equal(api.getSession().user.id, 'u1');
    assert.deepEqual(navigations, []);

    const pending = [api.request('/private-task'), api.request('/another-task-endpoint')];
    requests[2].success({ statusCode: 401, data: { detail: '会话已超时' } });
    requests[3].success({ statusCode: 401, data: { detail: '会话已超时' } });
    assert.equal((await Promise.allSettled(pending)).every(result => result.status === 'rejected'), true);
    assert.deepEqual(navigations, ['/pages/index/index']);
    assert.equal(api.getSession(), null);
    assert.equal(takeTaskResume(actor('u1', 'patient', 3)), planUrl);
  } finally { global.getCurrentPages = previousPages; clearTaskResume(); }
});
