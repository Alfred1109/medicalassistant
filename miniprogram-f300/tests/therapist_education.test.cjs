const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

function harness() {
  const requests = [];
  const api = {
    session: { user: { id: 'staff' }, identityConfirmed: true, role: 'health_manager' },
    getSession: () => api.session,
    request(url) {
      assert.equal(url, '/clinical/education');
      return new Promise((resolve, reject) => requests.push({ resolve, reject }));
    },
  };
  let page;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/clinical/education/index.js'), 'utf8'), {
    getApp: () => ({}), require: () => api, Page: definition => { page = definition; },
  });
  page.setData = values => Object.assign(page.data, values);
  return { page, api, requests };
}
const catalog = title => ({ materials: [{ id: 'm', title, body: '记录步数' }],
  courses: [{ id: 'c', title: '训练准备', lessons: [{ id: 'l', title: '准备物品', body: '水杯' }] }] });

test('therapist can retry, search course content, preview and close a material', async () => {
  const { page, requests } = harness();
  const failed = page.onShow();
  requests[0].reject(new Error());
  await failed;
  assert.match(page.data.error, /暂时无法读取/);
  const retry = page.load();
  requests[1].resolve(catalog('记录'));
  await retry;
  assert.equal(page.data.error, '');
  page.search({ detail: { value: '水杯' } });
  assert.equal(page.data.rows.length, 1);
  assert.equal(page.data.rows[0].title, '训练准备');
  page.search({ detail: { value: '步数' } });
  const event = { currentTarget: { dataset: { key: page.data.rows[0].key } } };
  page.toggle(event);
  assert.equal(page.data.detail.body, '记录步数');
  page.toggle(event);
  assert.equal(page.data.detail, null);
});

test('leaving and returning invalidates even a pending request from the same session', async () => {
  const { page, requests } = harness();
  const previous = page.onShow();
  page.onHide();
  const current = page.onShow();
  requests[1].resolve(catalog('新资料'));
  await current;
  requests[0].resolve(catalog('旧资料'));
  await previous;
  assert.equal(page.data.rows.at(-1).title, '新资料');
  assert.equal(page.data.loading, false);
});

test('expired session clears private content and reports login instead of an empty catalog', async () => {
  const { page, api, requests } = harness();
  const loading = page.onShow();
  api.session = null;
  requests[0].reject(new Error('401'));
  await loading;
  assert.equal(page.data.rows.length, 0);
  assert.match(page.data.error, /登录/);
  api.session = { user: { id: 'doctor' }, identityConfirmed: true, role: 'doctor' };
  await page.onShow();
  assert.equal(requests.length, 1);
  assert.match(page.data.error, /治疗师/);
});
