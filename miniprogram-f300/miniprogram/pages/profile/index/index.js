const api = require('../../../services/api');
const { AUTH_HOME } = require('../../../services/navigation');
const captureDraft = require('../../../services/captureDraft');
const { clearTaskResume } = require('../../../services/taskResume');
Page({
  data: { user: null, role: '', roleLabel: '' },
  onShow() {
    const session = api.getSession();
    if (!session || !session.identityConfirmed) return this.setData({ user: null, role: '', roleLabel: '' });
    const labels = { patient: '患者', doctor: '医生', health_manager: '健康管理师', admin: '管理员' };
    const role = session.role || (session.user && session.user.role);
    this.setData({ user: session.user, role, roleLabel: labels[role] || role || '用户' });
  },
  openConsents() {
    const session = api.getSession();
    if (!session || !session.identityConfirmed || session.role !== 'patient') return;
    wx.navigateTo({ url: '/pages/patient/consents/index' });
  },
  returnToLogin() {
    const pages = getCurrentPages();
    if (pages.length <= 1 || '/' + pages[0].route !== AUTH_HOME) {
      wx.reLaunch({ url: AUTH_HOME });
      return;
    }
    wx.navigateBack({ delta: pages.length - 1, fail: () => wx.reLaunch({ url: AUTH_HOME }) });
  },
  logout() {
    const root = getCurrentPages()[0];
    if (root && '/' + root.route === AUTH_HOME && typeof root.logout === 'function') {
      root.logout();
    } else {
      const token = api.getMiniToken();
      api.clearSession();
      captureDraft.clearForLogout();
      clearTaskResume();
      wx.removeStorageSync('rehab_access_token');
      if (token) api.request('/auth/mini/session/logout', { method: 'POST', noAuth: true, accessToken: token }).catch(() => {});
    }
    this.setData({ user: null, role: '', roleLabel: '' });
    this.returnToLogin();
  },
});
