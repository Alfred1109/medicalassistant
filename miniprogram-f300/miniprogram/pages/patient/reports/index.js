const { request, uploadFile, getSession } = require('../../../services/api');

const REPORTS_PATH = '/clinical/patient-reports';
const REPORT_ID = /^[0-9a-f]{24}$/i;
const MAX_BYTES = 5 * 1024 * 1024;
const EMPTY = {
  uploadOpen: false, patientAccess: false, reports: [], loading: false, loadError: '', reportDate: '', fileName: '',
  choosing: false, uploading: false, uploadProgress: 0, uploadError: '', receipt: '', needsRefresh: false,
};
const REPORT_ERRORS = {
  UNSUPPORTED_FILE: '请选择 PDF、JPG 或 PNG 格式的报告。',
  INVALID_FILE_SIZE: '请选择 5 MB 以内的报告。',
  REPORT_DATE_REQUIRED: '请选择报告日期。',
  INVALID_REPORT_DATE: '请选择有效的报告日期。',
};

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
  data: { ...EMPTY },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    const session = getSession();
    const patientAccess = Boolean(session?.identityConfirmed && session.role === 'patient');
    if (!patientAccess || this._session !== session) {
      this._filePath = '';
      this._session = patientAccess ? session : null;
      this.setData({ ...EMPTY, patientAccess });
    }
    return this.loadReports();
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
