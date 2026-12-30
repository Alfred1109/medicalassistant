const { request, getSession } = require('../../../services/api');
const { openCapture, openMetricHistory } = require('../../../services/navigation');
const { localRecordTime } = require('../../../utils/recordTime');
const { VITAL_LABELS } = require('../../../shared/contracts');
const { isVeepooWatch } = require('../../../utils/veepooConnection');
const PAGE_SIZE = 100;
const sessionKey = (session) => `${String(session && session.user && (session.user.id || session.user.actor_id) || '')}|${String(session && session.sessionId || '')}`;
const sameSession = (expected) => {
  const current = getSession() || {};
  return !!(current.identityConfirmed && current.role === 'patient' && sessionKey(current) === sessionKey(expected));
};
const emptyMetrics = { metrics: [], metricsLoading: false, metricsLoaded: false, metricsError: '' };

Page({
  data: { activeTab: 'records', records: [], patientAccess: false, loading: false, loadingMore: false, loaded: false, hasMore: false, moreError: '', error: '', ...emptyMetrics },
  onLoad(options = {}) {
    if (options.view === 'metrics') this.setData({ activeTab:'metrics' });
  },
  onHide() { this._off?.(); this._off = null; this._queuedMetrics = null; },
  onUnload() { this.onHide(); },
  async loadBinding(session) {
    try {
      const rows = await request('/devices/');
      if (!Array.isArray(rows)) throw Error();
      if (sameSession(session)) this.setData({deviceStatus:rows.some(r=>r.status!=='deleted' && isVeepooWatch(r)) ?
        '手表未连接，连接后可同步' : '尚未绑定手表'});
    } catch {
      if (sameSession(session)) this.setData({deviceStatus:'暂时无法查询设备绑定'});
    }
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    const session = getSession() || {};
    const canLoad = Boolean(session.identityConfirmed && session.role === 'patient');
    const key = canLoad ? sessionKey(session) : '';
    if (!canLoad || this._sessionKey !== key) this.setData({
      watch:null, deviceStatus:'', records: [], loaded: false, hasMore: false, loading: false, loadingMore: false, moreError: '', error: '', ...emptyMetrics,
    });
    this._sessionKey = key;
    this.setData({ patientAccess: canLoad });
    this._off?.();
    if (!canLoad || !sameSession(this._queuedMetrics)) this._queuedMetrics = null;
    if (canLoad) {
      const watch = typeof getApp === 'function' && getApp()?.watchSync;
      this._off = watch?.subscribe?.(state => {
        if (!sameSession(session)) return;
        const finished = this.data.watch?.running && !state?.running;
        this.setData({watch:state});
        if (finished) {
          if (this.data.metricsLoading) this._queuedMetrics = session;
          else this.loadMetrics();
        }
      });
      if (this.data.activeTab === 'metrics') {
        watch?.refresh?.();
        this.loadBinding(session);
      }
    }
    return Promise.all([this.loadRecords(true), this.loadMetrics()]);
  },
  async onPullDownRefresh() { try { await this.onShow(); } finally { wx.stopPullDownRefresh(); } },
  selectTab(event) {
    const tab = event?.currentTarget?.dataset?.tab;
    if (tab === 'metrics' && this.data.patientAccess) this.loadBinding(getSession());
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
      if (sameSession(session)) this.setData({ metrics:metrics.map(m=>({
        ...m, name:Object.prototype.hasOwnProperty.call(VITAL_LABELS,m.type) ? VITAL_LABELS[m.type] : m.name,
        collected:localRecordTime(m.timestamp), synced:localRecordTime(m.synced_at),
        origin:m.source === 'device' ? (m.measurement_source === 'veepoo_wechat' ? '手表' : '设备') : '',
      })), metricsLoaded: true });
    } catch (error) {
      if (sameSession(session)) {
        const denied = [401,403,404,409].includes(error.statusCode);
        this.setData({ ...(denied ? emptyMetrics : {}), metricsError: !denied && this.data.metrics.length ?
          '刷新失败，以下为上次读取的记录。' : '健康指标暂时无法读取。' });
      }
    } finally {
      if (sameSession(session)) {
        this.setData({ metricsLoading:false });
        const refresh = this._queuedMetrics;
        this._queuedMetrics = null;
        if (refresh && sameSession(refresh)) await this.loadMetrics();
      }
    }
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
