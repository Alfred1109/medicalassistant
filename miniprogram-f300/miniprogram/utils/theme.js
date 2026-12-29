const palettes = require('../shared/design');
const api = require('../services/api');
const endpoint = '/settings/me/appearance';
const colors = Object.keys(palettes);
const modes = ['light', 'dark', 'auto'];
const keys = { palette: colors, theme: modes, reading: ['system', 'standard', 'comfortable', 'large'] };

// Explicit modes have fixed design scales. Device mode reads the current WeChat text setting on each show.
function readingClass(reading) {
  if (reading !== 'system') return ' reading-' + reading;
  try {
    const size = wx.getAppBaseInfo?.().fontSizeSetting ?? wx.getSystemInfoSync?.().fontSizeSetting;
    if (Number.isFinite(size) && Math.round(size) > 16) return ' reading-device-' + Math.min(32, Math.round(size));
  } catch (_) { /* A missing device preference must not block display or login. */ }
  return '';
}
let owner;
let saved;
let writing;
let generation = 0;
let systemTheme;

function decode(row) {
  const platform = row?.platform;
  const base = platform?.ui;
  const ui = row?.ui;
  if (!Number.isSafeInteger(row?.ui_revision) || row.ui_revision < 0 || !ui || typeof ui !== 'object' ||
      Array.isArray(ui) || !base || !['professional', 'peach'].includes(platform.role_palette)) throw Error();
  const defaults = { palette: base.palette === 'role' ? platform.role_palette : base.palette, theme: base.theme, reading: base.reading === undefined ? 'system' : base.reading };
  for (const key of Object.keys(keys)) {
    if (!keys[key].includes(defaults[key]) || (key in ui && !keys[key].includes(ui[key]))) throw Error();
  }
  return { defaults, ui, revision: row.ui_revision };
}

function activeSession() {
  const session = api.getSession();
  return session?.identityConfirmed ? session : null;
}

function appearance(session) {
  if (owner !== session) {
    owner = session;
    saved = writing = null;
    generation++;
  }
  // Device preferences from older clients are a fallback only, never an account write.
  let palette = session && session.role !== 'patient' ? 'professional' : 'peach';
  if (!saved && palette === 'peach') {
    try { if (wx.getStorageSync('rehab_patient_theme') === 'candy') palette = 'candy'; } catch (_) { /* optional */ }
  }
  const actual = { palette, theme: 'light', reading: 'system', ...saved?.defaults, ...saved?.ui };
  const dark = actual.theme === 'dark' || (actual.theme === 'auto' && systemTheme === 'dark');
  return {
    theme: actual.palette, themeClass: 'theme-' + actual.palette + (dark ? ' mode-dark' : '') + readingClass(actual.reading),
    readingChoice: saved?.ui.reading || 'inherit',
    paletteChoice: saved?.ui.palette || 'inherit', modeChoice: saved?.ui.theme || 'inherit',
    displayDark: dark, accentColor: palettes[actual.palette][dark ? 'dark' : 'light'].accent,
    canvasColor: palettes[actual.palette][dark ? 'dark' : 'light'].canvas,
  };
}

function visible(page) {
  return typeof getCurrentPages !== 'function' || getCurrentPages().slice(-1)[0] === page;
}

function paint(page, session, status) {
  if (!page || !visible(page) || activeSession() !== session) return;
  const data = appearance(session);
  // In a webview the CSS inset may be zero even on a gesture-navigation device.
  const info = wx.getWindowInfo?.();
  const safeBottom = info?.safeArea?.bottom > 0 && info.screenHeight >= info.safeArea.bottom
    ? info.screenHeight - info.safeArea.bottom : 0;
  page.setData({ ...data, ...status, safeBottom });
  wx.setNavigationBarColor?.({ frontColor: data.displayDark ? '#ffffff' : '#000000', backgroundColor: data.canvasColor });
  wx.setBackgroundColor?.({ backgroundColor: data.canvasColor });
}

async function syncPageTheme(page) {
  const session = activeSession();
  appearance(session);
  if (writing) {
    paint(page, session, { themeBusy: true });
    await writing;
    if (!visible(page) || session !== activeSession()) return;
  }
  const turn = ++generation;
  paint(page, session, { themeBusy: !!session, themeError: '', themeSaved: false });
  if (!session) return;
  try {
    const result = decode(await api.request(endpoint));
    if (turn !== generation || session !== activeSession()) return;
    saved = result;
    paint(page, session, { themeBusy: false });
  } catch (_) {
    if (turn === generation) paint(page, session, { themeBusy: false, themeError: '外观暂未同步，请重新读取。' });
  }
}

async function select(page, key, value) {
  const session = activeSession();
  if (!session || owner !== session || page._session !== session || !saved || writing ||
      page.data.themeBusy || page.data.themeError || !Object.prototype.hasOwnProperty.call(keys, key) ||
      (value !== 'inherit' && !keys[key].includes(value)) || value === (saved.ui[key] || 'inherit')) return;
  const revision = saved.revision;
  const turn = ++generation;
  const reset = value === 'inherit';
  const data = { ui_revision: revision, ui: reset ? {} : { [key]: value }, inherit: reset ? [key] : [] };
  paint(page, session, { themeBusy: true, themeSaved: false });
  writing = Promise.resolve().then(() => {
    if (turn !== generation || session !== activeSession()) return;
    return api.request(endpoint, { method: 'PUT', data });
  }).then(row => {
    if (turn !== generation || session !== activeSession()) return;
    const result = decode(row);
    if (result.revision !== revision + 1 || result.ui[key] !== (reset ? undefined : value)) throw Error();
    saved = result;
    paint(page, session, { themeBusy: false, themeSaved: true });
  }).catch(error => {
    if (turn === generation) paint(page, session, { themeBusy: false, themeError: error?.statusCode === 409
      ? '其他设备已更改外观，请重新读取后核对。' : '保存结果未确认，请重新读取后核对。' });
  }).finally(() => { if (turn === generation) writing = null; });
  return writing;
}

function listen() {
  systemTheme = wx.getAppBaseInfo?.().theme;
  wx.onThemeChange?.(({ theme }) => {
    systemTheme = theme;
    paint(getCurrentPages().slice(-1)[0], activeSession());
  });
}

module.exports = { syncPageTheme, select, listen };
