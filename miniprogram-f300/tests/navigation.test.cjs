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
  assert.deepEqual(Array.from(component.data.items, item => item.label), ['康复', '联系', '发现', '我的']);
  assert.equal(component.data.items.find(item => item.key === 'messages').showsUnread, true);
  assert.equal(component.data.showDock, true);
  pages.push({ route: 'pages/patient/home/index', options: { view: 'tasks' } });
  component.refresh();
  assert.equal(component.data.showDock, false);
  pages.pop();
  component.refresh();
  assert.equal(component.data.showDock, true);
  definition.observers['current, patient, doctor'].call(component, 'messages', true, false);
  assert.equal(component.data.activeKey, 'messages');
  definition.observers['current, patient, doctor'].call(component, 'followups', true, false);
  assert.equal(component.data.activeKey, 'home');
  pages.push({ route: 'pages/patient/daily-records/index' });
  definition.observers['current, patient, doctor'].call(component, 'daily', true, false);
  assert.equal(component.data.activeKey, 'home');
  pages[1].options = { view: 'discover' };
  definition.observers['current, patient, doctor'].call(component, 'daily', true, false);
  assert.equal(component.data.activeKey, 'discover');
  pages.pop();
  delete pages[1].options;

  select('messages');
  assert.deepEqual(calls.splice(0), [['replace', '/pages/messages/index/index']]);
  pages.push({ route: 'pages/patient/home/index', options: { view: 'tasks' } });
  select('home');
  assert.deepEqual(calls.splice(0), [['back', 1]]);
  pages[2] = { route: 'pages/patient/records/index' };
  select('discover');
  assert.deepEqual(calls.splice(0), [['back', 1], ['replace', '/pages/patient/home/index?view=discover']]);

  session = { role: 'doctor', identityConfirmed: true };
  component.refresh();
  assert.deepEqual(Array.from(component.data.items, item => item.label), ['工作台', '患者', '发现', '我的']);
  definition.observers['current, patient, doctor'].call(component, 'messages', false, true);
  assert.equal(component.data.activeKey, 'patients');
  assert.equal(component.data.items[2].url, '/pages/clinical/index/index?view=discover');
  definition.observers['current, patient, doctor'].call(component, 'assistant', false, true);
  assert.equal(component.data.activeKey, 'discover');
  session = { role: 'health_manager', identityConfirmed: true };
  component.refresh();
  assert.deepEqual(Array.from(component.data.items, item => item.label), ['工作台', '患者', '发现', '我的']);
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

test('each page resolves its navigation components relative to the page on cold launch', () => {
  for (const route of registered) {
    const base = path.join(miniRoot, route);
    const view = fs.readFileSync(base + '.wxml', 'utf8');
    for (const name of ['role-nav', 'page-back']) {
      if (!view.includes('<' + name)) continue;
      const component = JSON.parse(fs.readFileSync(base + '.json', 'utf8')).usingComponents[name];
      assert.equal(path.resolve(path.dirname(base), component), path.join(miniRoot, 'components', name, 'index'));
    }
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
      if (name === '../../../build-id') return 'test-source';
      if (name === '../../../services/captureDraft') return { clearForLogout() { calls.push('clear draft'); } };
      if (name === '../../../services/taskResume') return { clearTaskResume() { calls.push('clear task resume'); } };
      if (name === '../../../services/api') return {
        getMiniToken: () => '', clearSession() { calls.push('clear session'); },
      };
      if (name === '../../../utils/veepooConnection') return { isVeepooWatch() { return false; } };
      throw Error(name);
    },
  };
  evalModule('pages/profile/index/index.js', context);
  const page = { ...definition, setData(fields) { Object.assign(this.data, fields); } };
  page.onLoad();
  assert.equal(page.data.environment, '未知');
  context.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'trial', version: '1.0.1' } });
  context.wx.setClipboardData = ({ data }) => calls.push(data);
  page.onLoad();
  page.copyVersion();
  assert.equal(calls.pop(), 'Rehabman · 体验版 · 1.0.1 · 构建 test-source');
  page.logout();
  assert.deepEqual(calls.splice(0), ['root logout', ['back', 1]]);
  pages = [{ route: 'pages/profile/index/index' }];
  page.logout();
  assert.deepEqual(calls, ['clear session', 'clear draft', 'clear task resume', ['clear storage', 'rehab_access_token'],
    ['relaunch', '/pages/index/index']]);
});

test('patient badges split business and chat, staff badges combine them and ignores stale account responses', async () => {
  let definition, release;
  const initial = { identityConfirmed: true, role: 'patient' };
  let session = initial, delay = false;
  const context = {
    Component(value) { definition = value; },
    require(name) {
      if (name.endsWith('/navigation')) return {};
      return { getSession: () => session, request: async path => {
        if (path === '/communications/unread-count') return { count: 2 };
        assert.equal(path, '/notifications/unread/count?business_only=true');
        if (delay) return new Promise(resolve => { release = resolve; });
        return 3;
      } };
    },
  };
  evalModule('components/role-nav/index.js', context);
  const component = { ...definition.methods, _attached: true, data: {}, setData(patch) { Object.assign(this.data, patch); } };
  await component.refreshUnread(initial);
  assert.equal(component.data.badges.messages, '2');
  assert.equal(component.data.badges.home, '3');
  session = { identityConfirmed: true, role: 'health_manager' };
  await component.refreshUnread(session);
  assert.equal(component.data.badges.patients, '5');
  session = initial;
  delay = true;
  const pending = component.refreshUnread(initial);
  session = null;
  release(10);
  await pending;
  assert.equal(Object.keys(component.data.badges).length, 0);
});

test('profile loads bound devices on demand and only opens a listed F300 archive', async () => {
  let definition, role = { identityConfirmed: true, role: 'patient', user: { id: 'a' } };
  const calls = [], routes = [];
  const context = {
    Page(value) { definition = value; }, wx: { navigateTo({ url }) { routes.push(url); } },
    require(name) {
      if (name.endsWith('/api')) return { getSession: () => role, request: async url => {
        calls.push(url);
        return [{ id: 'watch-a', model: 'F300' }, { id: 'other', model: 'scale' }];
      } };
      if (name.endsWith('/veepooConnection')) return { isVeepooWatch: row => row.model === 'F300' };
      return {};
    },
  };
  evalModule('pages/profile/index/index.js', context);
  const page = { ...definition, data: { ...definition.data }, setData(patch) { Object.assign(this.data, patch); } };
  page.onShow();
  assert.equal(calls.length, 0);
  await page.toggleDevices();
  assert.deepEqual(calls, ['/devices/']);
  await page.toggleDevices();
  page.onLoad({view:'devices'});
  await page.onShow();
  assert.equal(page.data.devicesOpen, true);
  assert.deepEqual(calls, ['/devices/', '/devices/']);
  const open = id => page.openDeviceArchive({ currentTarget: { dataset: { id } } });
  open('other');
  open('watch-a');
  role = { identityConfirmed: true, role: 'patient', user: { id: 'b' } };
  open('watch-a');
  page.onShow();
  assert.deepEqual(routes, ['/pages/capture/ecg/index?deviceId=watch-a']);
  assert.equal(page.data.devices.length, 0);
});

test('registered pages have an incoming reference outside their own page, including dynamic clinical tools', () => {
  const sources = [...registered].map(route => ({
    route, content: ['.js', '.wxml'].map(ext => fs.readFileSync(path.join(miniRoot, route + ext),'utf8')).join('\n'),
  }));
  for (const file of fs.readdirSync(path.join(miniRoot, 'services'))) {
    if (file.endsWith('.js')) sources.push({route:file, content:fs.readFileSync(path.join(miniRoot,'services',file),'utf8')});
  }
  const clinical = sources.find(source => source.route === 'pages/clinical/index/index');
  for (const [,tool] of clinical.content.matchAll(/data-tool="(\w+)" bindtap="openClinicalTool"/g)) {
    const route = 'pages/clinical/' + tool + '/index';
    assert.ok(registered.has(route),route);
    clinical.content += '\n/' + route;
  }
  for (const route of registered) {
    assert.ok(sources.some(source => source.route !== route && source.content.includes('/'+route)),route);
  }
});

test('draft confirmations fit the native four-character modal button limit', () => {
  for (const file of ['services/navigation.js', 'components/page-back/index.js', ...[...registered].map(page => page + '.js')]) {
    const source = fs.readFileSync(path.join(miniRoot, file), 'utf8');
    for (const [, label] of source.matchAll(/(?:confirmText|cancelText):\s*['"]([^'"]+)['"]/g)) {
      assert.ok([...label].length <= 4, file + ': ' + label);
    }
  }
});

test('tab switch guards nested forms and ignores stale confirmation', () => {
  let modal, blocked = 0, redirects = 0;
  const form = { route: 'pages/patient/daily-records/index', navigationState: () => 'draft' };
  const pages = [{route: 'pages/index/index'}, { route: 'pages/patient/home/index' }, form, {route: 'pages/patient/assistant/index'}];
  const context = { module: { exports: {} }, getCurrentPages: () => pages.slice(), wx: {
    showModal(o) { modal = o; }, showToast() { blocked++; },
    navigateBack(o) { o.success(); }, redirectTo(o) { redirects++; o.complete(); },
  } };
  evalModule('services/navigation.js', context);
  const go = () => context.module.exports.switchTopLevel('/pages/messages/index/index');
  go(); modal.success({confirm: false});
  go(); pages.pop(); modal.success({confirm: true});
  assert.equal(redirects, 0);
  go(); form.navigationState = () => 'pending'; modal.success({confirm: true});
  assert.equal(blocked, 1);
  form.navigationState = () => 'draft';
  go(); modal.success({confirm: true});
  assert.equal(redirects, 1);
});

test('secondary direct entry offers a guarded role-home fallback without duplicating native back', () => {
  let definition, modal, session = { role: 'doctor', identityConfirmed: true };
  let state = '', pages = [{ route: 'pages/clinical/knowledge/index', navigationState: () => state }];
  const calls = [];
  const context = {
    module: { exports: {} }, getCurrentPages: () => pages,
    Component(value) { definition = value; },
    wx: {
      redirectTo({url, complete}) { calls.push(['replace', url]); complete?.(); },
      reLaunch({url}) { calls.push(['relaunch', url]); },
      showToast({title}) { calls.push(['toast', title]); },
      showModal(options) { modal = options; },
    },
    require(name) {
      if (name.endsWith('/api')) return { getSession: () => session };
      if (name.endsWith('/navigation')) return context.module.exports;
      throw Error(name);
    },
  };
  evalModule('services/navigation.js', context);
  evalModule('components/page-back/index.js', context);
  const component = { ...definition.methods, data: {main: false}, setData(patch) { Object.assign(this.data, patch); } };
  component.refresh();
  assert.equal(component.data.visible, true);
  assert.equal(component.data.label, '返回首页');
  pages = [{route:'pages/index/index'}, {route:'pages/clinical/index/index'}, pages[0]];
  component.refresh();
  assert.equal(component.data.visible, false, 'native back remains the only back control in a page stack');
  pages = [pages[2]];
  component.data.main = true; component.refresh();
  assert.equal(component.data.visible, false, 'main destinations do not gain a second home button');
  component.data.main = false; component.refresh();
  state = 'pending'; component.back();
  assert.deepEqual(calls.splice(0), [['toast', '正在提交，请稍候']]);
  state = 'draft'; component.back();
  modal.success({confirm: false});
  assert.deepEqual(calls, []);
  component.back(); state = 'pending'; modal.success({confirm: true});
  assert.deepEqual(calls.splice(0), [['toast', '正在提交，请稍候']]);
  state = 'draft'; component.back(); modal.success({confirm: true});
  assert.deepEqual(calls.splice(0), [['replace', '/pages/clinical/index/index?view=workbench']], 'confirmed draft is not prompted twice');
  state = ''; session = null; component.back();
  assert.deepEqual(calls, [['relaunch', '/pages/index/index']]);
});

test('secondary journeys preserve their real callers while top-level navigation remains separate', () => {
  const source = fs.readFileSync(path.join(miniRoot, 'pages/clinical/index/index.js'), 'utf8');
  const home = fs.readFileSync(path.join(miniRoot, 'pages/patient/home/index.js'), 'utf8');
  const profile = fs.readFileSync(path.join(miniRoot, 'pages/profile/index/index.js'), 'utf8');
  assert.match(source, /wx\.navigateTo\(\{ url: '\/pages\/clinical\/' \+ tool \+ '\/index' \}\)/);
  assert.match(source, /wx\.navigateTo\(\{ url: `\/pages\/clinical\/tasks\/index\?/);
  assert.match(home, /if \(routes\[key\]\) wx\.navigateTo\(\{ url: routes\[key\] \}\)/);
  assert.match(profile, /wx\.navigateTo\(\{ url: '\/pages\/capture\/ecg\/index\?/);
});
