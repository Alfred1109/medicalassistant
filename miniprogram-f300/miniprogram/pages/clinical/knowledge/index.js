const { getSession } = require('../../../services/api');
const { apiBaseUrl } = require('../../../config');
const { webAppUrl } = require('../../../services/webNavigation');

const routes = {
  education: '/app/doctor/clinical?tab=education',
  exercise: '/app/exercises',
};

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
  openQuestionnaires() {
    if (!isDoctor()) return this.setData({ authorized: false });
    wx.navigateTo({
      url: '/pages/clinical/tasks/index?section=home',
      fail: () => this.setData({ error: '无法打开问卷任务，请重试。' }),
    });
  },
  copyLink(event) {
    if (!isDoctor()) return this.setData({ authorized: false });
    const path = routes[event.currentTarget.dataset.key];
    if (!path) return;
    const url = webAppUrl(apiBaseUrl, path);
    if (!url) return this.setData({ error: '网站地址暂不可用。' });
    wx.setClipboardData({
      data: url,
      success: () => wx.showToast({ title: '链接已复制', icon: 'success' }),
      fail: () => this.setData({ error: '链接复制失败，请重试。' }),
    });
  },
});
