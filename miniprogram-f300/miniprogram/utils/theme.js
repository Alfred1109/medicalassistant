const THEME_KEY = 'rehab_patient_theme';

const THEMES = {
  peach: {
    key: 'peach',
    label: '蜜桃奶酪鼠尾草',
    navBg: '#fcf9f4',
  },
  candy: {
    key: 'candy',
    label: '梦幻糖果色',
    navBg: '#fdf8ff',
  },
};

function normalizeTheme(value) {
  return value === 'candy' ? 'candy' : 'peach';
}

function getTheme() {
  try {
    if (typeof wx !== 'undefined' && typeof wx.getStorageSync === 'function') {
      return normalizeTheme(wx.getStorageSync(THEME_KEY));
    }
  } catch (_) {
    // Ignore storage failures in restricted runtimes or tests.
  }
  return 'peach';
}

function getThemeClass(theme) {
  return normalizeTheme(theme) === 'candy' ? 'theme-candy' : 'theme-peach';
}

function applyNavigationBar(theme) {
  const spec = THEMES[normalizeTheme(theme)];
  try {
    if (typeof wx !== 'undefined' && typeof wx.setNavigationBarColor === 'function') {
      wx.setNavigationBarColor({
        frontColor: '#000000',
        backgroundColor: spec.navBg,
        animation: { duration: 150, timingFunc: 'easeIn' },
      });
    }
  } catch (_) {
    // Ignore when page navigation bar is not ready or mocked.
  }
}

function setTheme(theme) {
  const next = normalizeTheme(theme);
  try {
    if (typeof wx !== 'undefined' && typeof wx.setStorageSync === 'function') {
      wx.setStorageSync(THEME_KEY, next);
    }
  } catch (_) {
    // Ignore storage failures.
  }
  applyNavigationBar(next);
  return next;
}

function syncPageTheme(page) {
  const theme = getTheme();
  const themeClass = getThemeClass(theme);
  if (page && typeof page.setData === 'function') {
    page.setData({ theme, themeClass });
  }
  applyNavigationBar(theme);
  return theme;
}

module.exports = {
  THEME_KEY,
  THEMES,
  getTheme,
  getThemeClass,
  setTheme,
  applyNavigationBar,
  syncPageTheme,
};
