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
      navigateBack({ delta, success, complete }) { calls.push(['back', delta]); success?.(); complete?.(); },
      navigateTo({ url, complete }) { calls.push(['to', url]); complete?.(); },
      redirectTo({ url, complete }) { calls.push(['replace', url]); complete?.(); },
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
  assert.deepEqual(Array.from(component.data.items, item => item.label), ['工作台', '我的']);
  assert.equal(context.module.exports.getRoleHome('admin'), '/pages/admin/index/index');
  session = null;
  select('admin');
  component.refresh();
  assert.equal(component.data.items.length, 0);
  assert.deepEqual(calls, []);
});

test('each page with role navigation resolves the component relative to its page', () => {
  for (const route of registered) {
    const base = path.join(miniRoot, route);
    if (!fs.readFileSync(base + '.wxml', 'utf8').includes('<role-nav')) continue;
    const component = JSON.parse(fs.readFileSync(base + '.json', 'utf8')).usingComponents['role-nav'];
    assert.equal(path.resolve(path.dirname(base), component), path.join(miniRoot, 'components/role-nav/index'));
  }
});

test('rapid tab taps cannot start a second navigation during an unfinished pop-and-replace', () => {
  let popping, replacing;
  const context = {
    module: { exports: {} },
    getCurrentPages: () => [
      { route: 'pages/index/index' }, { route: 'pages/patient/home/index' }, { route: 'pages/patient/plan-detail/index' },
    ],
    wx: {
      navigateBack(options) { assert.equal(popping, undefined); popping = options; },
      redirectTo(options) { replacing = options; },
    },
  };
  evalModule('services/navigation.js', context);
  const { switchTopLevel } = context.module.exports;
  switchTopLevel('/pages/patient/records/index');
  switchTopLevel('/pages/patient/plans/index');
  assert.equal(popping.delta, 1);
  popping.success();
  assert.equal(replacing.url, '/pages/patient/records/index');
  switchTopLevel('/pages/patient/plans/index');
  replacing.complete();
  popping = undefined;
  switchTopLevel('/pages/patient/plans/index');
  popping.success();
  assert.equal(replacing.url, '/pages/patient/plans/index');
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
  openCapture(undefined, 'ecg-history');
  assert.equal(launched, '/pages/capture/index/index?intent=ecg-history');
  openCapture('p + 1', 'ecg-history');
  assert.equal(launched, '/pages/capture/index/index?patientId=p%20%2B%201&intent=ecg-history');
});


test('profile uses the existing login root and clears local state when opened standalone', () => {
  let definition;
  const calls = [];
  let pages = [
    { route: 'pages/index/index', logout() { calls.push('root logout'); } },
    { route: 'pages/profile/index/index' },
  ];
  const context = {
    Page(value) { definition = value; },
    getCurrentPages: () => pages,
    wx: {
      navigateBack(options) { calls.push(['back', options.delta]); },
      reLaunch(options) { calls.push(['relaunch', options.url]); },
      removeStorageSync(key) { calls.push(['clear storage', key]); },
    },
    require(name) {
      if (name === '../../../services/navigation') return { AUTH_HOME: '/pages/index/index' };
      if (name === '../../../services/captureDraft') return { clearForLogout() { calls.push('clear draft'); } };
      if (name === '../../../services/taskResume') return { clearTaskResume() { calls.push('clear task resume'); } };
      if (name === '../../../services/api') return {
        getMiniToken: () => '', clearSession() { calls.push('clear session'); },
      };
      throw Error(name);
    },
  };
  evalModule('pages/profile/index/index.js', context);
  const page = { ...definition, setData(fields) { Object.assign(this.data, fields); } };
  page.logout();
  assert.deepEqual(calls.splice(0), ['root logout', ['back', 1]]);
  pages = [{ route: 'pages/profile/index/index' }];
  page.logout();
  assert.deepEqual(calls, ['clear session', 'clear draft', 'clear task resume', ['clear storage', 'rehab_access_token'],
    ['relaunch', '/pages/index/index']]);
});
