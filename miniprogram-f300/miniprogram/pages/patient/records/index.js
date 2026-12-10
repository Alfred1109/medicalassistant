const { request, getSession } = require('../../../services/api');
const { openCapture, openMetricHistory } = require('../../../services/navigation');
const PAGE_SIZE = 100;
const sessionKey = (session) => `${String(session && session.user && (session.user.id || session.user.actor_id) || '')}|${String(session && session.sessionId || '')}`;
const sameSession = (expected) => {
  const current = getSession() || {};
  return !!(current.identityConfirmed && current.role === 'patient' && sessionKey(current) === sessionKey(expected));
};
const emptyMetrics = { metrics: [], metricsLoading: false, metricsLoaded: false, metricsError: '' };

Page({
  data: { activeTab: 'records', records: [], patientAccess: false, loading: false, loadingMore: false, loaded: false, hasMore: false, moreError: '', error: '', ...emptyMetrics },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    const session = getSession() || {};
    const canLoad = Boolean(session.identityConfirmed && session.role === 'patient');
    const key = canLoad ? sessionKey(session) : '';
    if (!canLoad || this._sessionKey !== key) this.setData({
      records: [], loaded: false, hasMore: false, loading: false, loadingMore: false, moreError: '', error: '', ...emptyMetrics,
    });
    this._sessionKey = key;
    this.setData({ patientAccess: canLoad });
    return Promise.all([this.loadRecords(true), this.loadMetrics()]);
  },
  async onPullDownRefresh() { try { await this.onShow(); } finally { wx.stopPullDownRefresh(); } },
  selectTab(event) {
    const tab = event?.currentTarget?.dataset?.tab;
    if (tab === 'records' || tab === 'metrics') this.setData({ activeTab: tab });
  },
  openDailyRecords() {
    const session = getSession();
    if (session?.identityConfirmed && session.role === 'patient' && this._sessionKey === sessionKey(session)) {
      wx.navigateTo({ url: '/pages/patient/daily-records/index' });
    }
  },
  openReports() {
    const session = getSession();
    if (sameSession(session) && this._sessionKey === sessionKey(session)) {
      wx.navigateTo({ url: '/pages/patient/reports/index' });
    }
  },
  showMetric(event) {
    const session = getSession();
    if (sameSession(session) && this._sessionKey === sessionKey(session)) openMetricHistory(this.data.metrics, event.currentTarget.dataset.id);
  },
  openSavedEcg() {
    const session = getSession();
    if (sameSession(session) && this._sessionKey === sessionKey(session)) {
      wx.navigateTo({ url: '/pages/capture/ecg/index' });
    }
  },
  openDeviceHistory(event) {
    const session = getSession();
    if (session?.identityConfirmed && session.role === 'patient' && this._sessionKey === sessionKey(session)) {
      const view = event?.currentTarget.dataset.view;
      openCapture(undefined, view === 'ecg-history' ? 'ecg-history' : view === 'measure' ? undefined : 'saved');
    }
  },
  async loadMetrics() {
    const session = getSession();
    if (!sameSession(session) || this.data.metricsLoading) return;
    this.setData({ metricsLoading: true, metricsError: '' });
    try {
      const metrics = await request('/patients/health-metrics');
      if (!Array.isArray(metrics)) throw new Error('指标接口响应格式有误。');
      if (sameSession(session)) this.setData({ metrics, metricsLoaded: true });
    } catch (error) {
      if (sameSession(session)) this.setData({ metricsError: error.message || '健康指标暂时无法读取。' });
    } finally { if (sameSession(session)) this.setData({ metricsLoading: false }); }
  },
  async loadRecords(reset = true) {
    const session = getSession() || {};
    if (!session.identityConfirmed || session.role !== 'patient') {
      this._sessionKey = '';
      this.setData({ records: [], loaded: true, hasMore: false, error: '请先使用患者账号登录并确认身份。' });
      return;
    }
    if (this.data.loading || this.data.loadingMore) return;
    const skip = reset ? 0 : this.data.records.length;
    this.setData({ [reset ? 'loading' : 'loadingMore']: true, error: reset ? '' : this.data.error, moreError: '' });
    try {
      const context = await request('/health-records/patient-context');
      if (!sameSession(session)) return;
      if (!context || !context.patient_id) throw new Error('无法确定当前患者档案，请联系系统管理员。');
      const result = await request(`/health-records?patient_id=${encodeURIComponent(context.patient_id)}&skip=${skip}&limit=${PAGE_SIZE}`);
      if (!sameSession(session)) return;
      const items = Array.isArray(result) ? result : [];
      const records = reset ? items : this.data.records.concat(items);
      this.setData({ records, loaded: true, hasMore: items.length === PAGE_SIZE, error: '' });
    } catch (error) {
      if (!sameSession(session)) return;
      if (reset) this.setData({ records: [], loaded: true, error: error.message || '暂时无法读取健康档案，请稍后重试。' });
      else this.setData({ moreError: error.message || '加载更多失败，请重试。' });
    } finally { if (sameSession(session)) this.setData({ [reset ? 'loading' : 'loadingMore']: false }); }
  },
  loadMore() { return this.loadRecords(false); },
});
