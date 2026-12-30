const { request, getSession } = require('../../../services/api');

const sessionKey = (session) => `${String(session && session.user && (session.user.id || session.user.actor_id) || '')}|${String(session && session.sessionId || '')}`;
const sameSession = (expected) => {
  const current = getSession() || {};
  return !!(current.identityConfirmed && current.role === 'patient' && sessionKey(current) === sessionKey(expected));
};
const statusLabels = { pending: '待阅读与回应', signed: '已同意', declined: '已拒绝' };

Page({
  data: { documents: [], groups: [], loading: false, loaded: false, error: '' },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    const session = getSession() || {};
    const key = sessionKey(session);
    if (this._sessionKey !== key) this.setData({ documents: [], groups: [], loaded: false, error: '' });
    this._sessionKey = key;
    this.loadDocuments();
  },
  async onPullDownRefresh() { try { await this.loadDocuments(); } finally { wx.stopPullDownRefresh(); } },
  async loadDocuments() {
    const session = getSession() || {};
    if (!session.identityConfirmed || session.role !== 'patient') {
      this._sessionKey = '';
      this.setData({ documents: [], groups: [], loaded: true, error: '请先使用患者账号登录并确认身份。' });
      return;
    }
    const requestKey = this._activeRequest = {};
    const current = () => sameSession(session) && this._activeRequest === requestKey;
    this.setData({ loading: true, error: '' });
    try {
      const context = await request('/health-records/patient-context');
      if (!current()) return;
      if (!context || !context.patient_id) throw new Error('无法确定当前患者档案，请联系系统管理员。');
      const result = await request(`/consent/documents?patient_id=${encodeURIComponent(context.patient_id)}`);
      if (!current()) return;
      if (!Array.isArray(result?.documents)) throw new Error('同意文件列表格式异常。');
      const documents = result.documents.map(row => ({ ...row,
        sync_status:row.sync_status === 'synced' && (row.status !== 'signed' || typeof row.receipt_id !== 'string' ||
          !/^[a-zA-Z0-9_.:-]{1,128}$/.test(row.receipt_id)) ? 'pending' : row.sync_status, status_label: statusLabels[row.status] || '状态未说明' }));
      const groups = [
        { title: '待回应', items: documents.filter(row => row.status === 'pending') },
        { title: '已回应', items: documents.filter(row => ['signed', 'declined'].includes(row.status)) },
        { title: '其他文件', items: documents.filter(row => !['pending', 'signed', 'declined'].includes(row.status)) },
      ].filter(group => group.items.length);
      this.setData({ documents, groups, loaded: true, error: '' });
    } catch (error) {
      if (!current()) return;
      this.setData({ documents: [], groups: [], loaded: true, error: error.message || '暂时无法读取知情同意文件。' });
    } finally { if (current()) this.setData({ loading: false }); }
  },
  openDocument(event) {
    const id = String(event.currentTarget.dataset.id || '');
    if (sameSession(getSession()) && this._sessionKey === sessionKey(getSession()) && this.data.documents.some(row => row.id === id)) wx.navigateTo({ url: `/pages/patient/consent-detail/index?document_id=${encodeURIComponent(id)}` });
  },
});
