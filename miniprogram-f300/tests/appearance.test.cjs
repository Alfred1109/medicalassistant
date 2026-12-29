const { test } = require('node:test');
const assert = require('node:assert/strict');
const api = require('../miniprogram/services/api');
const theme = require('../miniprogram/utils/theme');

function fixture(t, role = 'doctor') {
  let session = { identityConfirmed: true, role };
  const page = { _session: session, data: {}, setData(patch) { Object.assign(this.data,patch); } };
  const row = { ui_revision: 3, ui: {}, platform: {
    role_palette: role === 'patient' ? 'peach' : 'professional', ui: { palette:'role', theme:'auto' },
  } };
  const writes = [];
  let change;
  global.wx = {
    getAppBaseInfo: () => ({theme:'dark'}),
    onThemeChange(cb) { change = cb; },
    getStorageSync: () => 'candy',
  };
  global.getCurrentPages = () => [page];
  t.after(() => { delete global.wx; delete global.getCurrentPages; });
  t.mock.method(api, 'getSession', () => session);
  t.mock.method(api, 'request', async (path, options) => {
    assert.equal(path, '/settings/me/appearance');
    if (options) {
      assert.equal(options.method, 'PUT');
      const edit = options.data;
      writes.push(edit);
      assert.equal(edit.ui_revision, row.ui_revision++);
      Object.assign(row.ui, edit.ui);
      for (const key of edit.inherit) delete row.ui[key];
    }
    return structuredClone(row);
  });
  theme.listen();
  return { page, row, writes, change, switchUser() { session = { identityConfirmed: true, role: 'patient' }; } };
}

test('system mode, role inheritance and independent selector writes', async t => {
  const { page, writes, change } = fixture(t);
  await theme.syncPageTheme(page);
  assert.equal(page.data.themeClass,'theme-professional mode-dark');
  change({theme:'light'});
  assert.equal(page.data.themeClass,'theme-professional');
  await Promise.all([theme.select(page,'palette','candy'),theme.select(page,'palette','peach')]);
  assert.deepEqual(writes,[{ui_revision:3,ui:{palette:'candy'},inherit:[]}]);
  await theme.select(page,'theme','dark');
  await theme.select(page,'palette','inherit');
  assert.equal(page.data.themeClass,'theme-professional mode-dark');
  assert.deepEqual(writes[2],{ui_revision:5,ui:{},inherit:['palette']});
  assert.equal(page.data.themeSaved,true);
});

test('stale writes, timeouts and wrong receipts require a fresh read', async t => {
  const { page,row } = fixture(t,'patient');
  await theme.syncPageTheme(page);
  api.request.mock.mockImplementationOnce(async()=>{ throw Object.assign(Error(),{statusCode:409}); });
  await theme.select(page,'palette','professional');
  assert.match(page.data.themeError,/其他设备/);
  assert.equal(page.data.themeSaved,false);
  await theme.select(page,'theme','dark');
  assert.equal(api.request.mock.callCount(),2);
  await theme.syncPageTheme(page);
  api.request.mock.mockImplementationOnce(async()=>({...row,ui_revision:4,ui:{palette:'peach'}}));
  await theme.select(page,'palette','professional');
  assert.match(page.data.themeError,/未确认/);
  assert.equal(page.data.theme,'peach');
  api.request.mock.mockImplementationOnce(async()=>{throw Error('offline');});
  await theme.syncPageTheme(page);
  assert.match(page.data.themeError,/暂未同步/);
  assert.equal(page.data.theme,'peach');
  await theme.syncPageTheme(page);
  assert.equal(page.data.themeError,'');
});

test('late account results and queued writes cannot cross session changes', async t => {
  const {page, row, switchUser, writes} = fixture(t);
  await theme.syncPageTheme(page);
  const sending = theme.select(page,'theme','light');
  switchUser();
  await sending;
  assert.equal(writes.length,0);
  let resolve;
  api.request.mock.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
  const slow = theme.syncPageTheme(page);
  switchUser();
  row.ui = {palette:'peach'};
  await theme.syncPageTheme(page);
  resolve({...row,ui:{palette:'professional'}});
  await slow;
  assert.equal(page.data.theme,'peach');
  await theme.select(page,'theme','light');
  assert.equal(writes.length,0);
});

test('reading inherits independently, follows the device and never alters color settings', async t => {
  const { page, row, writes, change } = fixture(t, 'patient');
  global.wx.getAppBaseInfo = () => ({fontSizeSetting:20});
  await theme.syncPageTheme(page);
  assert.match(page.data.themeClass,/reading-device-20/);
  row.platform.ui.reading = 'comfortable';
  await theme.syncPageTheme(page);
  assert.equal(page.data.readingChoice,'inherit');
  assert.match(page.data.themeClass,/reading-comfortable/);
  await theme.select(page,'reading','large');
  assert.deepEqual(writes[0],{ui_revision:3,ui:{reading:'large'},inherit:[]});
  change({theme:'light'});
  assert.match(page.data.themeClass,/reading-large/);
  await theme.select(page,'reading','unknown');
  assert.equal(writes.length,1);
  await theme.select(page,'reading','inherit');
  assert.match(page.data.themeClass,/reading-comfortable/);
  await theme.select(page,'reading','standard');
  assert.match(page.data.themeClass,/reading-standard/);
});

test('fixed actions receive the current device inset, including after a window change', async t => {
  const { page } = fixture(t, 'patient');
  global.wx.getWindowInfo = () => ({ screenHeight: 844, safeArea: { bottom: 810 } });
  await theme.syncPageTheme(page);
  assert.equal(page.data.safeBottom, 34);
  global.wx.getWindowInfo = () => ({ screenHeight: 568, safeArea: { bottom: 568 } });
  await theme.syncPageTheme(page);
  assert.equal(page.data.safeBottom, 0);
});
