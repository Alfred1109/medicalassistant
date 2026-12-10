const { getSession, request } = require('../../../services/api');
const { localRecordTime } = require('../../../utils/recordTime');
const PAGE_SIZE = 30;
const periods = [7, 30, 90];
const titles = { heart_rate: '心率', blood_pressure: '血压', oxygen_saturation: '血氧饱和度',
  blood_glucose: '血糖', body_temperature: '体温', respiratory_rate: '呼吸频率' };

function reading(row) {
  const { value, unit } = row.data_content;
  const text = value && typeof value === 'object' ? JSON.stringify(value) : String(value ?? '未记录');
  return { id: row.id, time: localRecordTime(row.recorded_at), value: text, unit: unit || '',
    numeric: typeof value === 'number' && Number.isFinite(value) ? value : null };
}

Page({
  data: { title: '', permitted: false, periods, days: 7, rows: [], hasMore: false, loading: false, error: '', patient: true },
  onLoad(options = {}) {
    this._session = getSession();
    this._type = String(options.type || '').trim();
    this._patientId = options.patientId || '';
    const patient = this._session?.role === 'patient';
    this.setData({ patient, title: titles[this._type] || this._type });
    if (!this._session?.identityConfirmed || !this._type || this._type.length > 100 ||
        (!patient && (!['doctor', 'health_manager'].includes(this._session.role) || !this._patientId))) {
      this._session = null;
      this.setData({ error: '无法确认患者或指标，请从健康档案或预警重新进入。' });
      return;
    }
    this.setData({ permitted: true });
    if (patient) this._patientId = '';
    return this.load(true);
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    if (this._session && this._session !== getSession()) {
      this._session = null;
      this.setData({ permitted: false, rows: [], hasMore: false, loading: false, error: '登录身份已变化，请重新进入。' });
    }
  },
  onUnload() { this._session = null; },
  selectDays(event) {
    const days = Number(event.currentTarget.dataset.days);
    if (!periods.includes(days) || days === this.data.days) return;
    this.setData({ days });
    return this.load(true);
  },
  async onPullDownRefresh() {
    try { await this.load(true); } finally { wx.stopPullDownRefresh(); }
  },
  retry() { return this.load(!this.data.rows.length); },
  more() { if (this.data.hasMore && !this.data.loading) return this.load(false); },
  async load(reset) {
    const session = this._session;
    if (!session || getSession() !== session) return;
    const token = this._request = {};
    const current = () => token === this._request && this._session === session && session === getSession();
    const skip = reset ? 0 : this.data.rows.length;
    if (reset) this._end = Date.now();
    const end = new Date(this._end), start = new Date(this._end - this.data.days * 86400000);
    this.setData({ loading: true, error: '', ...(reset ? { rows: [], hasMore: false } : {}) });
    try {
      if (!this._patientId) {
        const context = await request('/health-records/patient-context');
        if (!current()) return;
        if (!context?.patient_id) throw Error('无法确认当前患者档案。');
        this._patientId = context.patient_id;
      }
      const query = 'patient_id=' + encodeURIComponent(this._patientId) + '&data_type=vital_sign&vital_type='
        + encodeURIComponent(this._type) + '&start_date=' + encodeURIComponent(start.toISOString())
        + '&end_date=' + encodeURIComponent(end.toISOString()) + '&skip=' + skip + '&limit=' + (PAGE_SIZE + 1);
      const result = await request('/health-records/health-data?' + query);
      if (!current()) return;
      if (!Array.isArray(result) || !result.every(row => row.patient_id === this._patientId &&
          row.data_type === 'vital_sign' && row.data_content?.type === this._type)) throw Error('指标记录与查询条件不符。');
      const rows = this.data.rows.concat(result.slice(0, PAGE_SIZE).map(reading));
      // Compare only adjacent observations with the same unit; compound values retain their original form.
      const items = rows.map((row, index) => {
        const previous = rows[index + 1];
        const comparable = row.numeric !== null && previous && previous.numeric !== null && row.unit && row.unit === previous.unit;
        const difference = comparable ? Number((row.numeric - previous.numeric).toPrecision(6)) : null;
        return { ...row, change: difference === null ? '' : difference === 0 ? '与上次相同' :
          '较上次 ' + (difference > 0 ? '+' : '') + difference + ' ' + row.unit };
      });
      this.setData({ rows: items, hasMore: result.length > PAGE_SIZE });
    } catch (error) {
      if (current()) this.setData({ error: error.message || '读取失败，请重试。' });
    } finally {
      if (current()) this.setData({ loading: false });
      else if (this._request === token && this._session === session && session !== getSession()) this.onShow();
    }
  },
});
