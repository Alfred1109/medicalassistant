const api = require('../../../services/api');
const { watchEcgTime } = require('../../../utils/veepooHistory');
const { isVeepooWatch } = require('../../../utils/veepooConnection');
const { extractWaveformSamples, renderEcgWaveform } = require('../../../utils/ecgWaveform');

const PAGE_SIZE = 20;
const objectId = value => typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);
const isEcg = row => row?.data_type === 'ecg_waveform'
  || (row?.data_type === 'veepoo_history' && row.metadata?.kind === 'ecgRecord');

function localTime(value) {
  if (typeof value !== 'string' || !value) return '';
  const timestamp = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : value + 'Z');
  if (!Number.isFinite(timestamp.getTime())) return '';
  const padded = number => String(number).padStart(2, '0');
  const date = [timestamp.getFullYear(), timestamp.getMonth() + 1, timestamp.getDate()].map(padded).join('-');
  return date + ' ' + [timestamp.getHours(), timestamp.getMinutes(), timestamp.getSeconds()].map(padded).join(':');
}

function summarize(row) {
  const historical = row.data_type !== 'ecg_waveform';
  return {
    id: row.id,
    historical,
    kind: historical ? '手表历史' : '小程序实时测量',
    captureId: row.metadata?.capture_id || '未记录',
    watchRecordId: row.metadata?.source_record_id ?? row.metadata?.record_id ?? '',
    measuredAt: historical ? watchEcgTime(row.metadata?.watch_record_time) : localTime(row.timestamp),
    readAt: historical ? localTime(row.timestamp) : '',
    savedAt: localTime(row.created_at),
  };
}

Page({
  data: {
    patient: false, devices: [], deviceIndex: -1, devicesLoaded: false,
    records: [], detail: null, detailOpen: false, loading: false,
    hasMore: false, error: '', sampleCount: 0, renderError: '',
  },
  onLoad(options = {}) {
    this._session = api.getSession();
    this._serial = 0;
    const observationId = options.observationId;
    const capture = typeof options.captureId === 'string' && options.captureId.length <= 128 ? options.captureId : '';
    const role = this._session?.role;
    this.setData({ patient: role === 'patient' });
    if (!this.isCurrent()) return this.resetExpired();
    if (options.deviceId === undefined) {
      if (observationId !== undefined) return this.setData({ error: '无法确认设备，请返回上一级重新选择。' });
      if (role === 'patient' && options.patientId === undefined) {
        this._deviceListUrl = '/devices/';
      } else if (['doctor', 'health_manager'].includes(role) && objectId(options.patientId)) {
        this._deviceListUrl = '/devices/?patient_id=' + encodeURIComponent(options.patientId);
      } else {
        return this.setData({ error: '无法确认患者，请返回患者档案后重试。' });
      }
      return this.loadDevices();
    }
    if (!objectId(options.deviceId)) return this.setData({ error: '无法确认设备，请返回上一级重新选择。' });
    this._deviceId = options.deviceId;
    if (observationId !== undefined) {
      if (!objectId(observationId)) return this.setData({ error: '无法确认这条心电记录。' });
      return this.loadDetail(observationId);
    }
    if (capture) {
      this._captureId = capture;
      return this.loadReceipt();
    }
    return this.loadPage(true);
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    if (!this.isCurrent()) this.resetExpired();
  },
  onUnload() {
    this._serial += 1;
  },
  async onPullDownRefresh() {
    try { await this.retry(); } finally { wx.stopPullDownRefresh(); }
  },
  isCurrent() {
    return !!this._session?.identityConfirmed && api.getSession() === this._session;
  },
  resetExpired() {
    this._serial += 1;
    this.setData({ devices: [], deviceIndex: -1, devicesLoaded: false, records: [], detail: null, detailOpen: false,
      renderError: '', sampleCount: 0, loading: false, hasMore: false, error: '登录身份已变化，请返回上一级重新进入。' });
  },
  async loadDevices() {
    if (!this.isCurrent()) return this.resetExpired();
    if (this.data.loading) return;
    await this.run(async current => {
      const result = await api.request(this._deviceListUrl);
      if (!current()) return;
      if (!Array.isArray(result)) throw new Error('无法读取已绑定设备，请重试。');
      const devices = result
        .filter(row => objectId(row?.id) && row.status !== 'deleted' && isVeepooWatch(row))
        .map(row => ({
          id: row.id,
          label: (row.name || row.model) + ' · ' + row.id.slice(-6).toUpperCase(),
        }));
      this.setData({ devices, devicesLoaded: true });
    });
    if (this.isCurrent() && this.data.devices.length && !this._deviceId) return this.setDevice(0);
  },
  selectDevice(event) {
    const index = Number(event.detail.value);
    if (!this.isCurrent()) return this.resetExpired();
    if (!Number.isInteger(index) || index === this.data.deviceIndex) return;
    return this.setDevice(index);
  },
  setDevice(index) {
    const device = this.data.devices[index];
    if (!device) return;
    this._serial += 1;
    this._detailId = '';
    this._captureId = '';
    this._deviceId = device.id;
    this.setData({ deviceIndex: index, records: [], detail: null, detailOpen: false, hasMore: false,
      error: '', renderError: '', loading: false, sampleCount: 0 });
    return this.loadPage(true);
  },
  listUrl(extra = '') {
    return '/devices/' + this._deviceId + '/data?ecg_only=true&metadata_only=true' + extra;
  },
  async loadPage(reset) {
    const rows = this.data.records;
    const cursor = reset ? '' : rows[rows.length - 1]?.id;
    if (!this._deviceId || this.data.loading || (!reset && !cursor)) return;
    await this.run(async current => {
      const data = await api.request(this.listUrl('&limit=' + (PAGE_SIZE + 1) + (cursor ? '&before_id=' + cursor : '')));
      if (!current()) return;
      if (!Array.isArray(data) || data.some(row => !objectId(row?.id) || !isEcg(row))) {
        throw new Error('心电列表响应异常，请确认服务器已更新。');
      }
      const seen = new Set(reset ? [] : rows.map(row => row.id));
      const next = data.slice(0, PAGE_SIZE).filter(row => !seen.has(row.id)).map(summarize);
      this.setData({ records: (reset ? [] : rows).concat(next), hasMore: data.length > PAGE_SIZE && next.length > 0 });
    });
  },
  loadMore() { return this.loadPage(false); },
  retry() {
    if (!this.isCurrent()) return this.resetExpired();
    if (!this._deviceId && this._deviceListUrl) return this.loadDevices();
    if (this._captureId && !this._detailId) return this.loadReceipt();
    if (this.data.detailOpen && this._detailId) return this.loadDetail(this._detailId);
    return this.loadPage(true);
  },
  async loadReceipt() {
    this.setData({ detailOpen: true });
    return this.run(async current => {
      const data = await api.request(this.listUrl('&limit=2&capture_id=' + encodeURIComponent(this._captureId)));
      if (!current()) return;
      if (!Array.isArray(data) || data.length !== 1 || !objectId(data[0]?.id) || !isEcg(data[0])
          || data[0].metadata?.capture_id !== this._captureId) {
        throw new Error('暂未查到与本次回执对应的心电记录。');
      }
      this._detailId = data[0].id;
      await this.getDetail(this._detailId, current);
    });
  },
  openRecord(event) {
    const id = event.currentTarget.dataset.id;
    if (!this.data.records.some(row => row.id === id)) return;
    return this.loadDetail(id);
  },
  loadDetail(id) {
    if (this.data.loading || !objectId(id)) return;
    this._detailId = id;
    this.setData({ detailOpen: true, detail: null, sampleCount: 0, renderError: '' });
    return this.run(current => this.getDetail(id, current));
  },
  async getDetail(id, current) {
    const row = await api.request('/devices/' + this._deviceId + '/data/' + id);
    if (!current()) return;
    if (row?.id !== id || row.device_id !== this._deviceId || !isEcg(row)) throw new Error('无法核对这条心电记录。');
    const detail = summarize(row);
    if (detail.historical) {
      const original = row.value?.[0];
      if (!detail.measuredAt) detail.measuredAt = watchEcgTime(original?.time);
      const id = original?.watch_record_id ?? original?.dataId;
      if (detail.watchRecordId === '' && (typeof id === 'string' || Number.isInteger(id))) detail.watchRecordId = id;
    }
    const samples = extractWaveformSamples(row.value, detail.historical ? 'wavefrom' : 'samples');
    this.setData({ detail, sampleCount: samples.length, renderError: '' }, () => {
      renderEcgWaveform(wx, 'ecg-waveform', samples, current, () => {
        this.setData({ renderError: '暂时无法绘制波形。请下拉刷新后重试。' });
      });
    });
  },
  showList() {
    this._serial += 1;
    this._detailId = '';
    this._captureId = '';
    this.setData({ detailOpen: false, detail: null, sampleCount: 0, loading: false, error: '', renderError: '' });
    if (!this.data.records.length) return this.loadPage(true);
  },
  async run(action) {
    if (!this.isCurrent()) return this.resetExpired();
    if (this.data.loading) return;
    const serial = ++this._serial;
    const current = () => serial === this._serial && this.isCurrent();
    this.setData({ loading: true, error: '' });
    try { await action(current); }
    catch (error) {
      if (current()) this.setData({ error: error.message || '读取心电记录失败，请重试。' });
    } finally {
      if (current()) this.setData({ loading: false });
      else if (serial === this._serial) this.resetExpired();
    }
  },
});
