const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const miniRoot = path.join(__dirname, '../miniprogram');
const registered = new Set(require('../miniprogram/app.json').pages);
const evalModule = (file, context) => {
  const source = fs.readFileSync(path.join(miniRoot, file), 'utf8');
  vm.runInNewContext('(function () {\n' + source + '\n})();', context);
};

test('role navigation keeps the auth root and returns directly to an existing top-level page', () => {
  let definition;
  let session = { role: 'patient', identityConfirmed: true };
  let pages = [{ route: 'pages/index/index' }, { route: 'pages/patient/home/index' }];
  const calls = [];
  const context = {
    wx: {
      navigateBack({ delta, success }) { calls.push(['back', delta]); success?.(); },
      navigateTo({ url }) { calls.push(['to', url]); },
      redirectTo({ url }) { calls.push(['replace', url]); },
    },
    getCurrentPages: () => pages,
    Component(value) { definition = value; },
    module: { exports: {} },
    require(name) {
      if (name === '../../services/api') return { getSession: () => session };
      if (name === '../../services/navigation') return context.module.exports;
      throw new Error(name);
    },
  };
  evalModule('services/navigation.js', context);
  evalModule('components/role-nav/index.js', context);
  const component = { ...definition.methods, data: {}, setData(data) { Object.assign(this.data, data); } };
  const select = key => component.navigate({ currentTarget: { dataset: { key } } });
  component.refresh();
  assert.deepEqual(Array.from(component.data.items, item => item.label), ['首页', '康复', '健康', '消息', '我的']);

  select('plans');
  assert.deepEqual(calls.splice(0), [['replace', '/pages/patient/plans/index']]);
  pages.push({ route: 'pages/patient/home/index', options: { view: 'tasks' } });
  select('home');
  assert.deepEqual(calls.splice(0), [['back', 1]]);
  select('plans');
  assert.deepEqual(calls.splice(0), [['back', 1], ['replace', '/pages/patient/plans/index']]);

  session = { role: 'doctor', identityConfirmed: true };
  component.refresh();
  assert.deepEqual(Array.from(component.data.items, item => item.label), ['工作台', '患者', '随访', '消息', '我的']);
  session = { role: 'admin', identityConfirmed: true };
  component.refresh();
  assert.deepEqual(Array.from(component.data.items, item => item.label), ['管理', '我的']);
  assert.equal(context.module.exports.getRoleHome('admin'), '/pages/admin/index/index');
  session = null;
  select('admin');
  component.refresh();
  assert.equal(component.data.items.length, 0);
  assert.deepEqual(calls, []);
});

test('every role destination is registered and capture retains its caller', () => {
  const context = { module: { exports: {} }, wx: { navigateTo: ({ url }) => { launched = url; } } };
  let launched;
  evalModule('services/navigation.js', context);
  const { getRoleNavigation, openCapture } = context.module.exports;
  for (const role of ['admin', 'patient', 'doctor', 'health_manager']) {
    for (const { url } of getRoleNavigation(role)) assert.ok(registered.has(url.slice(1).split('?')[0]), url);
  }
  openCapture('p + 1', 'saved');
  assert.equal(launched, '/pages/capture/index/index?patientId=p%20%2B%201&view=saved');
  assert.ok(registered.has(launched.slice(1).split('?')[0]));
});
