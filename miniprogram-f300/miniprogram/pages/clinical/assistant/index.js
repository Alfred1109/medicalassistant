const { getSession } = require('../../../services/api');
const { apiBaseUrl } = require('../../../config');
const { webAppUrl } = require('../../../services/webNavigation');

function isDoctor() {
  const session = getSession();
  return !!(session && session.identityConfirmed && session.role === 'doctor' && session.user);
}

Page({
  data: { authorized: false, error: '' },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    this.setData({ authorized: isDoctor(), error: '' });
  },
  copyAssistantLink() {
    if (!isDoctor()) return this.setData({ authorized: false });
    const url = webAppUrl(apiBaseUrl, '/app/agents');
    if (!url) return this.setData({ error: '网站地址暂不可用。' });
    wx.setClipboardData({
      data: url,
      success: () => wx.showToast({ title: '链接已复制', icon: 'success' }),
      fail: () => this.setData({ error: '链接复制失败，请重试。' }),
    });
  },
});
