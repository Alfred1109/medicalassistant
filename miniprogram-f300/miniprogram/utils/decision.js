const palettes = require('../shared/design');

// Native modals follow the device, not the workspace's forced light/dark mode.
function showDecision(runtime, theme, { destructive, ...modal }) {
  const palette = palettes[theme] || palettes.professional;
  const tokens = runtime.getAppBaseInfo?.().theme === 'dark' ? palette.dark : palette.light;
  return runtime.showModal({
    cancelText: '返回',
    confirmColor: destructive ? tokens.danger : tokens.accent,
    ...modal,
  });
}

module.exports = { showDecision };
