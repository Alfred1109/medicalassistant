const assert = require('node:assert/strict');
const { createClient } = require('../miniprogram/services/api');
let call;
const storage = new Map();
const redirects = [];
const wx = {
  reLaunch({ url, complete }) { redirects.push(url); complete(); },
  getStorageSync: key => storage.get(key), removeStorageSync: key => storage.delete(key),
  request(options) { call = options; options.success({ statusCode: 401, data: { detail: '已失效' } }); },
};
(async () => {
  const api = createClient('https://care.test/api', () => wx);
  api.setMiniToken('temporary'); api.setSession({ id: 'u1', role: 'patient' });
  const first = api.getSession().sessionId;
  api.clearSession(); api.setMiniToken('new'); api.setSession({ id: 'u1', role: 'patient' });
  assert.notEqual(api.getSession().sessionId, first, 'same user must receive a new session generation');
  await assert.rejects(api.request('/patients/todo-items'), /已失效/);
  assert.equal(call.header.Authorization, 'Bearer new');
  assert.equal(api.getSession(), null);
  assert.deepEqual(redirects, ['/pages/index/index']);
  assert.equal(api.getMiniToken(), '');
  let oldRequest;
  wx.request = options => { oldRequest = options; };
  api.setMiniToken('old'); api.setSession({ id: 'u1', role: 'patient' });
  const pending = api.request('/patients/todo-items');
  api.setMiniToken('fresh'); api.setSession({ id: 'u1', role: 'patient' });
  oldRequest.success({ statusCode: 401, data: { detail: '已失效' } });
  await assert.rejects(pending, /已失效/);
  assert.equal(api.getMiniToken(), 'fresh');
  assert.equal(api.getSession().user.id, 'u1');
  let uploadCall;
  wx.uploadFile = options => { uploadCall = options; options.success({ statusCode: 201, data: JSON.stringify({ id: 'a'.repeat(32) }) }); };
  const uploaded = await api.uploadFile('/rehabilitation/plans/0123456789abcdef01234567/patient-feedback/media', '/tmp/train.mp4');
  assert.equal(uploaded.id, 'a'.repeat(32));
  assert.equal(uploadCall.name, 'file');
  assert.equal(uploadCall.header.Authorization, 'Bearer fresh');
  let finishUpload, progress;
  wx.uploadFile = options => {
    finishUpload = options;
    return { onProgressUpdate(callback) { progress = callback; } };
  };
  const percentages = [];
  const staleUpload = api.uploadFile('/rehabilitation/plans/0123456789abcdef01234567/patient-feedback/media',
    '/tmp/train.mp4', 'file', value => percentages.push(value));
  progress({ progress: 44.6 });
  api.clearSession(); api.setMiniToken('next'); api.setSession({ id: 'u1', role: 'patient' });
  progress({ progress: 100 });
  assert.deepEqual(percentages, [45]);
  finishUpload.success({ statusCode: 201, data: '{"id":"old"}' });
  await assert.rejects(staleUpload, /登录状态已变化/);
  wx.request = options => {
    options.success({ statusCode: 401, data: { detail: { code: 'MINI_ROUTE_NOT_ALLOWED', message: '当前接口不支持小程序直接访问' } } });
  };
  await assert.rejects(api.request('/unlisted-route'), /当前接口不支持小程序直接访问/);
  assert.equal(redirects.length, 1, 'stale and route-scope 401s must not open login');
  assert.equal(api.getMiniToken(), 'next', 'route-scope 401 must not wipe a valid mini session');
  assert.equal(api.getSession().user.id, 'u1');
  console.log('PASS: session generation and authentication failure clear');
})().catch(error => { console.error(error); process.exitCode = 1; });
