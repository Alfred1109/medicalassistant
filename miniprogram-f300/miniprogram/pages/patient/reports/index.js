const { request, uploadFile, getSession } = require('../../../services/api');

const REPORTS_PATH = '/clinical/patient-reports';
const REPORT_ID = /^[0-9a-f]{24}$/i;
const REHAB_REPORT_ID = /^[0-9a-f]{64}$/i;
const MAX_BYTES = 5 * 1024 * 1024;
const EMPTY = {
  uploadOpen: false, patientAccess: false, reports: [], loading: false, loadError: '', reportDate: '', fileName: '',
  choosing: false, uploading: false, uploadProgress: 0, uploadError: '', receipt: '', needsRefresh: false,
  rehabReports: [], rehabLoading: false, rehabLoaded: false, rehabError: '', rehabHasMore: false,
  rehabSelected: null, rehabDetailLoading: false, rehabDetailError: '',
  focusedRehab: null, focusedRehabLoading: false, focusedRehabError: '',
};
const REPORT_ERRORS = {
  UNSUPPORTED_FILE: '请选择 PDF、JPG 或 PNG 格式的报告。',
  INVALID_FILE_SIZE: '请选择 5 MB 以内的报告。',
  REPORT_DATE_REQUIRED: '请选择报告日期。',
  INVALID_REPORT_DATE: '请选择有效的报告日期。',
};

function comparisonTime(value) {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return '';
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp + 8 * 60 * 60 * 1000);
  const pad = value => String(value).padStart(2, '0');
  return date.getUTCFullYear() + '-' + pad(date.getUTCMonth() + 1) + '-' + pad(date.getUTCDate()) +
    ' ' + pad(date.getUTCHours()) + ':' + pad(date.getUTCMinutes());
}

function displayComparison(item) {
  const row = item && typeof item === 'object' ? item : {};
  const title = typeof row.title === 'string' && row.title.trim() ? row.title.trim() : '未命名维度';
  const label = typeof row.label === 'string' && row.label.trim() ? row.label.trim() : '未命名指标';
  const value = n => typeof n === 'number' && Number.isFinite(n) ? String(n) : '未记录';
  const comparable = typeof row.prior === 'number' && Number.isFinite(row.prior) &&
    typeof row.value === 'number' && Number.isFinite(row.value);
  const change = (typeof row.change === 'string' && row.change.trim()) ||
    (typeof row.change === 'number' && Number.isFinite(row.change) ? String(row.change) : '');
  const from = comparisonTime(row.from), to = comparisonTime(row.to);
  const source = row.source === 'plan' ? '方案初评与复评' : row.source === 'icf' ? '患者同期评估'
    : row.source === 'video' ? '已核验训练视频' : '来源未记录';
  return {
    heading: title + ' · ' + label,
    priorText: value(row.prior), valueText: value(row.value),
    changeText: comparable && row.prior === row.value ? '两次同值'
      : comparable && change ? '变化 ' + change : '变化未记录',
    sourceText: source,
    periodText: from && to ? from + ' 至 ' + to + '（北京时间）' : '时间未记录',
    isVideo: row.source === 'video',
  };
}

function displayReport(report) {
  const snapshot = report.snapshot && typeof report.snapshot === 'object' ? report.snapshot : {};
  const comparisons = Array.isArray(snapshot.comparisons) ? snapshot.comparisons.map(displayComparison) : [];
  return { ...report, snapshot: { ...snapshot, comparisons,
    hasVideoComparison: comparisons.some(item => item.isVideo),
    measurements: Array.isArray(snapshot.measurements) ? snapshot.measurements : [] } };
}

function reviewStatus(report) {
  if (report.review_status === 'rejected') return { label: '已退回', tone: 'returned' };
  if (report.review_status === 'reviewed') {
    return report.review_current === true
      ? { label: '审核通过', tone: 'passed' }
      : { label: '待重新审核', tone: 'pending' };
  }
  return report.review_status === 'pending'
    ? { label: '待医护审核', tone: 'pending' }
    : { label: '审核状态待核对', tone: 'pending' };
}

Page({
  data: { ...EMPTY, rehabView: false, planId: '' },
  onLoad(options = {}) {
    const planId = String(options.plan_id || '');
    const outcomeId = String(options.outcome_id || '');
    this.setData({ rehabView: options.view === 'rehab', planId: REPORT_ID.test(planId) ? planId : '',
      invalidPlan: !!planId && !REPORT_ID.test(planId),
      outcomeId: REHAB_REPORT_ID.test(outcomeId) && REPORT_ID.test(planId) ? outcomeId : '',
      invalidOutcome: !!outcomeId && (!REHAB_REPORT_ID.test(outcomeId) || !REPORT_ID.test(planId)) });
    if (options.view === 'rehab') wx.setNavigationBarTitle?.({ title: '康复报告' });
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    const session = getSession();
    const patientAccess = Boolean(session?.identityConfirmed && session.role === 'patient');
    if (!patientAccess || this._session !== session) {
      this._rehabRevision = (this._rehabRevision || 0) + 1;
      this._filePath = '';
      this._session = patientAccess ? session : null;
      this.setData({ ...EMPTY, patientAccess });
    }
    return this.data.rehabView ? this.refreshRehabReports() : this.loadReports();
  },
  toggleUpload() {
    if (!this.data.uploading && !this.data.choosing) this.setData({ uploadOpen: !this.data.uploadOpen });
  },
  onUnload() {
    this._session = null;
    this._filePath = '';
  },
  async onPullDownRefresh() {
    try { await this.onShow(); } finally { wx.stopPullDownRefresh(); }
  },
  isCurrent(session) {
    return Boolean(session && session === this._session && session === getSession());
  },
  async refreshRehabReports() {
    if (this.data.rehabLoading) return;
    const list = this.loadRehabReports(true);
    const focused = this.loadFocusedOutcome();
    await Promise.all([list, focused]);
  },
  async loadFocusedOutcome() {
    const session = this._session, id = this.data.outcomeId, planId = this.data.planId;
    const revision = this._rehabRevision;
    if (!this.isCurrent(session) || !id || this.data.invalidOutcome) return;
    const current = () => this.isCurrent(session) && revision === this._rehabRevision &&
      this.data.outcomeId === id && this.data.planId === planId;
    this.setData({ focusedRehab: null, focusedRehabLoading: true, focusedRehabError: '' });
    try {
      const report = await request(`/rehabilitation/reports/${encodeURIComponent(id)}`);
      if (!current()) return;
      if (report?.id !== id || report.plan_id !== planId || report.status !== 'published' || report.kind !== 'outcome') {
        throw new Error('无法核对指定的康复效果报告。');
      }
      this.setData({ focusedRehab: displayReport(report) });
    } catch (error) {
      if (current()) this.setData({ focusedRehabError: error.message || '暂时无法读取康复效果报告，请重试。' });
    } finally { if (current()) this.setData({ focusedRehabLoading: false }); }
  },
  async loadRehabReports(reset = true) {
    const session = this._session;
    if (!this.isCurrent(session) || this.data.rehabLoading) return;
    if (this.data.invalidPlan) return this.setData({ rehabLoaded: true, rehabError: '方案标识无效，请返回方案重试。' });
    if (reset) this._rehabRevision = (this._rehabRevision || 0) + 1;
    const skip = reset ? 0 : this.data.rehabReports.length;
    const plan = this.data.planId ? `&plan_id=${encodeURIComponent(this.data.planId)}` : '';
    this.setData({ rehabLoading: true, rehabError: '', ...(reset ? { rehabReports: [], rehabLoaded: false, rehabHasMore: false,
      rehabSelected: null, rehabDetailError: '', rehabDetailLoading: false } : {}) });
    try {
      const result = await request(`/rehabilitation/reports?skip=${skip}&limit=20${plan}`);
      if (!this.isCurrent(session)) return;
      if (!Array.isArray(result?.items) || typeof result.has_more !== 'boolean' || result.items.some(item =>
        !REHAB_REPORT_ID.test(item?.id || '') || item.status !== 'published' ||
        (this.data.planId && item.plan_id !== this.data.planId))) throw new Error('无法核对康复报告列表，请重试。');
      const ids = (reset ? [] : this.data.rehabReports).map(item => item.id).concat(result.items.map(item => item.id));
      if (new Set(ids).size !== ids.length || (result.has_more && !result.items.length)) {
        throw new Error('康复报告列表已变化，请刷新后重试。');
      }
      const rows = result.items.map(item => ({ ...item, kindLabel: item.kind === 'outcome' ? '康复结果报告' : '康复进度报告' }));
      this.setData({ rehabReports: reset ? rows : this.data.rehabReports.concat(rows), rehabHasMore: result.has_more, rehabLoaded: true });
    } catch (error) {
      if (this.isCurrent(session)) this.setData({ rehabError: error.message || '暂时无法读取康复报告，请重试。', rehabLoaded: true });
    } finally { if (this.isCurrent(session)) this.setData({ rehabLoading: false }); }
  },
  loadMoreRehab() { return this.loadRehabReports(false); },
  async openRehabReport(event) {
    const session = this._session;
    const id = String(event.currentTarget.dataset.id || '');
    const revision = this._rehabRevision;
    const current = () => this.isCurrent(session) && revision === this._rehabRevision;
    if (!this.isCurrent(session) || this.data.rehabDetailLoading || !this.data.rehabReports.some(row => row.id === id)) return;
    if (this.data.rehabSelected?.id === id) return this.setData({ rehabSelected: null, rehabDetailError: '' });
    this.setData({ rehabDetailLoading: true, rehabSelected: null, rehabDetailError: '' });
    try {
      const report = await request(`/rehabilitation/reports/${encodeURIComponent(id)}`);
      if (!current()) return;
      if (report?.id !== id || report.status !== 'published' || (this.data.planId && report.plan_id !== this.data.planId)) {
        throw new Error('无法核对康复报告，请重试。');
      }
      this.setData({ rehabSelected: displayReport(report) });
    } catch (error) {
      if (current()) this.setData({ rehabDetailError: error.message || '暂时无法读取康复报告，请重试。' });
    } finally { if (current()) this.setData({ rehabDetailLoading: false }); }
  },
  async loadReports() {
    const session = this._session;
    if (!this.isCurrent(session) || this.data.loading || this.data.uploading) return;
    this.setData({ loading: true, loadError: '' });
    try {
      const result = await request(REPORTS_PATH);
      if (!Array.isArray(result?.reports) || result.reports.some(report => !REPORT_ID.test(report?.id || ''))) {
        throw new Error('暂时无法核对报告列表，请重试。');
      }
      if (this.isCurrent(session)) {
        const reports = result.reports.map(report => ({
          id: report.id,
          filename: report.filename || '检查报告',
          date: report.report_date || '',
          note: report.review_note || '',
          status: reviewStatus(report),
          findings: report.review_status === 'reviewed' && report.review_current === true && Array.isArray(report.findings)
            ? report.findings : [],
        })).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
        this.setData({ reports, needsRefresh: false, ...(this.data.needsRefresh && { uploadError: '' }) });
      }
    } catch (error) {
      if (this.isCurrent(session)) this.setData({ loadError: error.message || '暂时无法读取报告，请重试。' });
    } finally {
      if (this.isCurrent(session)) this.setData({ loading: false });
    }
  },
  changeDate(event) {
    if (this.isCurrent(this._session) && !this.data.uploading) {
      this.setData({ reportDate: event.detail.value, uploadError: '', receipt: '' });
    }
  },
  async selectFile(event) {
    const session = this._session;
    if (!this.isCurrent(session) || this.data.uploading || this.data.choosing) return;
    const image = event.currentTarget.dataset.source === 'image';
    const picker = image ? wx.chooseMedia : wx.chooseMessageFile;
    if (!picker) return this.setData({ uploadError: '当前微信版本无法选择此类文件。' });
    const options = image
      ? { count: 1, mediaType: ['image'], sourceType: ['album', 'camera'], sizeType: ['original'] }
      : { count: 1, type: 'file', extension: ['pdf'] };
    this.setData({ choosing: true, uploadError: '', receipt: '' });
    try {
      const file = await new Promise((resolve, reject) => picker.call(wx, {
        ...options,
        success: ({ tempFiles }) => resolve(tempFiles?.[0]),
        fail: (error) => {
          if (/cancel/i.test(error?.errMsg || '')) return resolve(null);
          reject(new Error('无法选择文件，请检查微信权限后重试。'));
        },
      }));
      if (!file || !this.isCurrent(session)) return;
      this._filePath = '';
      this.setData({ fileName: '' });
      const path = file.tempFilePath || file.path;
      if (!path) throw new Error('无法读取所选文件，请重新选择。');
      const name = file.name || String(path).split('/').pop();
      if (!(image ? /\.(jpeg|jpg|png)$/i : /\.pdf$/i).test(name)) {
        throw new Error(REPORT_ERRORS.UNSUPPORTED_FILE);
      }
      if (!Number.isFinite(file.size) || file.size <= 0 || file.size > MAX_BYTES) {
        throw new Error(REPORT_ERRORS.INVALID_FILE_SIZE);
      }
      this._filePath = path;
      this.setData({ fileName: name });
    } catch (error) {
      if (this.isCurrent(session)) this.setData({ uploadError: error.message });
    } finally {
      if (this.isCurrent(session)) this.setData({ choosing: false });
    }
  },
  async submitReport() {
    const session = this._session;
    if (!this.isCurrent(session) || this.data.uploading || this.data.choosing || this.data.loading || this.data.needsRefresh) return;
    const date = this.data.reportDate;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return this.setData({ uploadError: REPORT_ERRORS.REPORT_DATE_REQUIRED });
    if (!this._filePath) return this.setData({ uploadError: '请先选择本人的报告原件。' });
    this.setData({ uploading: true, uploadProgress: 0, uploadError: '', receipt: '' });
    let submitted = false;
    try {
      const receipt = await uploadFile(REPORTS_PATH, this._filePath, 'file', (progress) => {
        if (this.isCurrent(session)) this.setData({ uploadProgress: progress });
      }, { report_date: date });
      if (!this.isCurrent(session)) return;
      if (!REPORT_ID.test(receipt?.id || '') || receipt.review_status !== 'pending') {
        throw new Error('未收到报告上传回执。');
      }
      submitted = true;
      this._filePath = '';
      this.setData({ reportDate: '', fileName: '', receipt: '报告已提交，等待医护审核。' });
    } catch (error) {
      if (!this.isCurrent(session)) return;
      const code = error.payload?.detail?.code || error.message;
      const needsRefresh = !error.statusCode || error.statusCode >= 500;
      this.setData({ needsRefresh, uploadError: needsRefresh
        ? '暂未确认上传结果，请刷新报告列表核对后再试。'
        : (REPORT_ERRORS[code] || '报告提交失败，请检查登录状态后重试。') });
    } finally {
      if (this.isCurrent(session)) this.setData({ uploading: false });
    }
    if (submitted) await this.loadReports();
  },
});
