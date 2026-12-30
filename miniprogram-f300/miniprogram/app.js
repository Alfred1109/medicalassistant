const theme = require('./utils/theme');

const { createWatchSync } = require('./services/watchSync');
const watchSync = createWatchSync(require('./services/api'), { storage: wx });

App({
  watchSync,
  onShow() { watchSync.show(); },
  onHide() { watchSync.hide(); },
  theme,
  onLaunch() {
    theme.listen();
    wx.onNetworkStatusChange?.(state => { if (state.isConnected) watchSync.online(); });
  },
});
