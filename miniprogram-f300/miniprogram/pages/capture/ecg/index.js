const api = require('../../../services/api');

const PAGE_SIZE = 20;
const MAX_SAMPLES = 120000;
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

function watchTime(value) {
  if (typeof value !== 'string') return '';
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})[T-](\d{1,2})[:-](\d{1,2})[:-](\d{1,2})$/.exec(value);
  if (!match) return '';
  const [, year, month, day, hour, minute, second] = match.map(part => part.padStart(2, '0'));
  return year + '-' + month + '-' + day + ' ' + hour + ':' + minute + ':' + second;
}

function summarize(row) {
  const historical = row.data_type !== 'ecg_waveform';
  return {
    id: row.id,
    historical,
    kind: historical ? '手表历史' : '小程序实时测量',
    captureId: row.metadata?.capture_id || '未记录',
    watchRecordId: row.metadata?.source_record_id ?? row.metadata?.record_id ?? '',
    measuredAt: historical ? watchTime(row.metadata?.watch_record_time) : localTime(row.timestamp),
    readAt: historical ? localTime(row.timestamp) : '',
    savedAt: localTime(row.created_at),
  };
}

function extractSamples(row) {
  if (!Array.isArray(row.value)) return [];
  const samples = [];
  for (const packet of row.value) {
    const values = row.data_type === 'ecg_waveform' ? packet?.samples : packet?.wavefrom;
    if (!Array.isArray(values) || values.length + samples.length > MAX_SAMPLES) return [];
    for (const sample of values) {
      if (typeof sample !== 'number' || !Number.isFinite(sample)) return [];
      samples.push(sample);
    }
  }
  return samples;
}

Page({
  data: {
    patient: false, records: [], detail: null, detailOpen: false, loading: false,
    hasMore: false, error: '', sampleCount: 0, renderError: '',
  },
  onLoad(options = {}) {
    this._session = api.getSession();
    this._deviceId = objectId(options.deviceId) ? options.deviceId : '';
    this._serial = 0;
    const capture = typeof options.captureId === 'string' && options.captureId.length <= 128 ? options.captureId : '';
    this.setData({ patient: this._session?.role === 'patient' });
    if (!this.isCurrent()) return this.resetExpired();
    if (!this._deviceId) return this.setData({ error: '无法确认设备。请返回采集页重新选择。' });
    if (capture) {
      this._captureId = capture;
      return this.loadReceipt();
    }
    return this.loadPage(true);
  },
  onShow() {
    if (!this.isCurrent()) this.resetExpired();
  },
  onUnload() {
    this._serial += 1;
    this._samples = [];
  },
  async onPullDownRefresh() {
    try { await this.retry(); } finally { wx.stopPullDownRefresh(); }
  },
  isCurrent() {
    return !!this._session?.identityConfirmed && api.getSession() === this._session;
  },
  resetExpired() {
    this._serial += 1;
    this._samples = [];
    this.setData({ records: [], detail: null, detailOpen: false, renderError: '', sampleCount: 0, loading: false, hasMore: false,
      error: '登录身份已变化，请返回设备采集页。' });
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
    if (row?.id !== id || !isEcg(row)) throw new Error('无法核对这条心电记录。');
    const detail = summarize(row);
    if (detail.historical) {
      const original = row.value?.[0];
      if (!detail.measuredAt) detail.measuredAt = watchTime(original?.time);
      const id = original?.watch_record_id ?? original?.dataId;
      if (detail.watchRecordId === '' && (typeof id === 'string' || Number.isInteger(id))) detail.watchRecordId = id;
    }
    const samples = extractSamples(row);
    this._samples = samples;
    this.setData({ detail, sampleCount: samples.length }, () => {
      if (current() && samples.length > 1) this.renderWaveform(current);
    });
  },
  showList() {
    this._serial += 1;
    this._samples = [];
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
  renderWaveform(current) {
    wx.createSelectorQuery().select('.waveform').boundingClientRect(rect => {
      if (!current()) return;
      if (!rect?.width || !rect?.height) {
        this.setData({ renderError: '暂时无法绘制波形。请下拉刷新后重试。' });
        return;
      }
      const { width, height } = rect;
      const samples = this._samples;
      let low = samples[0], high = low;
      for (const sample of samples) {
        low = Math.min(low, sample);
        high = Math.max(high, sample);
      }
      const context = wx.createCanvasContext('ecg-waveform');
      context.setStrokeStyle('#e0e9e5');
      context.setLineWidth(1);
      context.beginPath();
      for (let x = 0; x < width; x += 16) { context.moveTo(x, 0); context.lineTo(x, height); }
      for (let y = 0; y < height; y += 16) { context.moveTo(0, y); context.lineTo(width, y); }
      context.stroke();
      context.beginPath();
      context.setStrokeStyle('#076e50');
      const columns = Math.max(2, Math.min(Math.floor(width), samples.length));
      // A low/high envelope keeps short spikes visible when a capture has more samples than pixels.
      const position = value => {
        if (high === low) return height / 2;
        const span = high - low;
        const ratio = Number.isFinite(span) ? (value - low) / span : (value / 2 - low / 2) / (high / 2 - low / 2);
        return height - 8 - (height - 16) * ratio;
      };
      for (let i = 0; i < columns; i++) {
        const start = Math.floor(i * samples.length / columns);
        const end = Math.floor((i + 1) * samples.length / columns);
        let floor = samples[start], ceiling = floor;
        for (let j = start + 1; j < end; j++) {
          floor = Math.min(floor, samples[j]);
          ceiling = Math.max(ceiling, samples[j]);
        }
        const x = 1 + i * (width - 2) / (columns - 1);
        if (i === 0) context.moveTo(x, position(samples[start]));
        else context.lineTo(x, position(samples[start]));
        context.lineTo(x, position(floor));
        context.lineTo(x, position(ceiling));
        context.lineTo(x, position(samples[end - 1]));
      }
      context.stroke();
      context.draw();
    }).exec();
  },
});
