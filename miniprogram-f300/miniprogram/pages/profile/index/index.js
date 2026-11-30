const { getSession } = require('../../../services/api');
Page({
  data: { user: null, roleLabel: '' },
  onShow() {
    const session = getSession();
    if (!session || !session.identityConfirmed) return this.setData({ user: null, roleLabel: '' });
    const labels = { patient: '患者', doctor: '医生', health_manager: '健康管理师', admin: '管理员' };
    const role = session.role || (session.user && session.user.role);
    this.setData({ user: session.user, roleLabel: labels[role] || role || '用户' });
  },
  openConsents() {
    const session = getSession();
    if (!session || !session.identityConfirmed || session.role !== 'patient') return;
    wx.navigateTo({ url: '/pages/patient/consents/index' });
  },
  logout() {
    const pages = getCurrentPages();
    const root = pages[0];
    if (root && typeof root.logout === 'function') root.logout();
    wx.navigateBack({ delta: Math.max(1, pages.length - 1) });
  },
});
