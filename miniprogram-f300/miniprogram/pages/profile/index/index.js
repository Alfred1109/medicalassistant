const api = require('../../../services/api');
const { isVeepooWatch } = require('../../../utils/veepooConnection');
const { AUTH_HOME, openCapture, attachTab, restoreTab } = require('../../../services/navigation');
const captureDraft = require('../../../services/captureDraft');
const { clearTaskResume } = require('../../../services/taskResume');
const buildId = require('../../../build-id');
const emptyDevices = { devicesOpen: false, devices: [], devicesLoading: false, devicesError: '' };
const environments = { develop: '开发 / 预览', trial: '体验版', release: '正式版' };
Page({
  data: {
    palettes: [{ id: 'inherit', label: '跟随平台' }, { id: 'peach', label: '樱花粉' },
      { id: 'candy', label: '梦幻糖果色' }, { id: 'professional', label: '专业工作台' }],
    readings: [{ id: 'inherit', label: '跟随平台' }, { id: 'system', label: '跟随系统字号' },
      { id: 'standard', label: '标准阅读' }, { id: 'comfortable', label: '舒适阅读' }, { id: 'large', label: '大字阅读' }],
    modes: [{ id: 'inherit', label: '跟随平台' }, { id: 'light', label: '浅色' },
      { id: 'dark', label: '深色' }, { id: 'auto', label: '跟随系统' }],
    ...emptyDevices, user: null, role: '', roleLabel: '', theme: 'peach', themeClass: 'theme-peach', buildId, environment: '未知', version: '' },
  onPageScroll({ scrollTop }) { if (this._tab) this._tab.scrollTop = scrollTop; },
  onReady() { this._tabReady = true; restoreTab?.(this); },
  scanInvitation() { require('../../../services/invitations').scan(); },
  openInvitation(event) {
    wx.navigateTo({ url: '/pages/invitation/index?mode=' + event.currentTarget.dataset.mode });
  },
  onLoad(options) {
    if (!options?.view) attachTab?.(this, api.getSession(), 'profile');
    this._openDevices = options?.view === 'devices' || this._tab?.devicesOpen;
    try {
      const info = wx.getAccountInfoSync().miniProgram;
      this.setData({ environment: environments[info.envVersion] || '未知', version: info.version || '' });
    } catch (_) { /* Older clients still display the bundled build ID. */ }
  },
  selectTheme(event) {
    const { key, value } = event.currentTarget.dataset;
    return getApp().theme.select(this, key, value);
  },
  reloadTheme() {
    return getApp().theme.syncPageTheme(this);
  },
  copyVersion() {
    const { environment, version } = this.data;
    wx.setClipboardData({
      data: ['Rehabman', environment, version, '构建 ' + buildId].filter(Boolean).join(' · '),
      fail: () => wx.showToast({ title: '复制失败，请长按构建编号复制', icon: 'none' }),
    });
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    const session = api.getSession();
    if (this._session !== session) this.setData(emptyDevices);
    this._session = session;
    if (!session?.identityConfirmed) return this.setData({ user: null, role: '', roleLabel: '' });
    const labels = { patient: '患者', doctor: '医生', health_manager: '康复治疗师', admin: '管理员' };
    const role = session.role || (session.user && session.user.role);
    this.setData({ user: session.user, role, roleLabel: labels[role] || role || '用户' });
    if (this._openDevices) {
      this._openDevices = false;
      if (role === 'patient') return this.toggleDevices();
    }
    if (role === 'patient' && this.data.devicesOpen) this.loadDevices();
  },
  toggleDevices() {
    if (this._tab) this._tab.devicesOpen = !this.data.devicesOpen;
    if (this.data.devicesOpen) {
      this._deviceRequest = null;
      this.setData(emptyDevices);
      return;
    }
    if (this._session !== api.getSession() || this._session?.role !== 'patient') return;
    this.setData({ devicesOpen: true });
    return this.loadDevices();
  },
  async loadDevices() {
    const session = this._session;
    if (session?.role !== 'patient' || !session.identityConfirmed || session !== api.getSession()) return;
    const token = this._deviceRequest = {};
    this.setData({ devicesLoading: true, devicesError: '' });
    try {
      const rows = await api.request('/devices/');
      if (session !== api.getSession() || token !== this._deviceRequest) return;
      if (!Array.isArray(rows)) throw Error('设备列表格式异常。');
      this.setData({ devices: rows.filter(row => row.id && row.status !== 'deleted').map(row => ({
        id: row.id, title: row.name || row.model || '设备', model: row.model || '', isWatch: isVeepooWatch(row),
      })) });
    } catch (error) {
      if (session === api.getSession() && token === this._deviceRequest) this.setData({ devices: [], devicesError: error.message || '设备暂时无法读取。' });
    } finally {
      if (token === this._deviceRequest) {
        if (session !== api.getSession()) this.onShow();
        else this.setData({ devicesLoading: false });
      }
    }
  },
  openDeviceArchive(event) {
    if (!this._session?.identityConfirmed || this._session.role !== 'patient' || this._session !== api.getSession()) return;
    const device = this.data.devices.find(item => item.id === event.currentTarget.dataset.id && item.isWatch);
    if (device) wx.navigateTo({ url: '/pages/capture/ecg/index?deviceId=' + encodeURIComponent(device.id) });
  },
  connectWatch() {
    if (this._session?.identityConfirmed && this._session.role === 'patient' && this._session === api.getSession()) openCapture();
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
      const mini = api.getMiniToken();
      const token = mini || api.getAccessToken?.();
      api.clearSession();
      captureDraft.clearForLogout();
      clearTaskResume();
      wx.removeStorageSync('rehab_access_token');
      if (token) api.request(mini ? '/auth/mini/session/logout' : '/users/logout', {
        method: 'POST', noAuth: true, accessToken: token, header: { 'content-type': 'application/json' },
      }).catch(() => {
        if (!api.getAccessToken?.()) wx.showToast?.({ title: '本机已退出，未能确认服务器会话已结束。', icon: 'none' });
      });
    }
    this.setData({ user: null, role: '', roleLabel: '' });
    this.returnToLogin();
  },
});
