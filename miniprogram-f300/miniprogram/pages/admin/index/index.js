const { request, getSession } = require('../../../services/api');
const { openCapture } = require('../../../services/navigation');

Page({
  data: {
    view: 'overview', captureIntent: '', actorId: '', patients: [], patientQuery: '', patientQueryDirty: false,
    patientSkip: 0, patientLimit: 20, patientHasMore: false, patientLoading: false,
    applications: [], applicationsLoaded: false, applicationLoading: false, applicationError: '',
    reviewApplication: null, reviewUserId: '',
    evidenceReference: '', rejectionReason: '', decisionLoading: false, error: '',
  },

  onLoad(options = {}) {
    this._identityKey = '';
    this._patientGeneration = 0;
    this._applicationGeneration = 0;
    this.syncIdentity(options.view);
  },

  onShow() {
    if (this.syncIdentity() && this.data.view === 'overview') this.loadApplications();
  },

  onSelectTopLevel() {
    if (this.isCurrent() && this.data.view !== 'overview') this.setView('overview');
  },

  onPullDownRefresh() {
    const task = this.refreshCurrentView();
    Promise.resolve(task).finally(() => wx.stopPullDownRefresh());
  },

  syncIdentity(initialView) {
    const session = getSession();
    if (!session || !session.identityConfirmed || session.role !== 'admin' || !session.user) {
      this._patientGeneration += 1;
      this._applicationGeneration += 1;
      this._identityKey = '';
      this.setData({ actorId: '', patients: [], applications: [], applicationsLoaded: false, captureIntent: '', reviewApplication: null,
        reviewUserId: '', evidenceReference: '', rejectionReason: '', decisionLoading: false,
        patientLoading: false, applicationLoading: false, error: '请使用已确认的管理员账号登录。' });
      return false;
    }
    const actorId = String(session.user.id || session.user._id || session.user.actor_id || '');
    if (!actorId) {
      this._patientGeneration += 1;
      this._applicationGeneration += 1;
      this._identityKey = '';
      this.setData({ actorId: '', patients: [], applications: [], applicationsLoaded: false, captureIntent: '', reviewApplication: null,
        reviewUserId: '', evidenceReference: '', rejectionReason: '', patientLoading: false,
        applicationLoading: false, error: '管理员账号信息无效，请重新登录。' });
      return false;
    }
    const identityKey = `${session.role}:${actorId}:${String(session.sessionId || '')}`;
    if (identityKey !== this._identityKey) {
      this._identityKey = identityKey;
      this.setData({ actorId, patients: [], applications: [], applicationsLoaded: false, reviewApplication: null,
        patientSkip: 0, patientQuery: '', patientQueryDirty: false, patientHasMore: false, patientLoading: false,
        applicationLoading: false, applicationError: '', reviewUserId: '',
        evidenceReference: '', rejectionReason: '', decisionLoading: false, error: '' });
      this.setView(['patients', 'applications'].includes(initialView) ? initialView : 'overview');
      return true;
    }
    return true;
  },

  isCurrent(key = this._identityKey) {
    const session = getSession();
    const user = session && session.user;
    return Boolean(session && session.identityConfirmed && session.role === 'admin' && user
      && key === this._identityKey
      && key === `${session.role}:${String(user.id || user._id || user.actor_id || '')}:${String(session.sessionId || '')}`);
  },

  setView(view, intent) {
    if (!this.isCurrent() || !['overview', 'patients', 'applications'].includes(view)) return;
    this._patientGeneration += 1;
    this._applicationGeneration += 1;
    const captureIntent = view === 'patients' && intent === 'ecg-history' ? 'ecg-history' : '';
    this.setData({ view, captureIntent, patientLoading: false, applicationLoading: false,
      reviewApplication: null, applicationError: '', error: '' });
    if (view === 'patients' && !this.data.patientQueryDirty) this.loadPatients(true);
    else if (view === 'applications' || view === 'overview') this.loadApplications();
  },

  refreshCurrentView() {
    if (this.data.view === 'patients') return this.loadPatients(true);
    return this.loadApplications();
  },

  onViewChange(event) {
    const { view, intent } = event.currentTarget.dataset;
    this.setView(view, intent);
  },

  onPatientQuery(event) {
    const patientQuery = String(event.detail.value || '').slice(0, 100);
    if (patientQuery === this.data.patientQuery) return;
    this._patientGeneration += 1;
    this.setData({ patientQuery, patientQueryDirty: true, patients: [], patientSkip: 0,
      patientHasMore: false, patientLoading: false, error: '' });
  },

  searchPatients() {
    this._patientGeneration += 1;
    this.setData({ patientSkip: 0, patientQueryDirty: false, patientLoading: false });
    return this.loadPatients(true);
  },

  async loadPatients(reset = false) {
    if (this.data.patientLoading || this.data.patientQueryDirty || !this.isCurrent()) return;
    const generation = ++this._patientGeneration;
    const identityKey = this._identityKey;
    const skip = reset ? 0 : this.data.patientSkip;
    const patientQuery = this.data.patientQuery.trim();
    this.setData({ patientLoading: true, error: '' });
    try {
      const query = encodeURIComponent(patientQuery);
      const result = await request(`/admin/patients?skip=${skip}&limit=${this.data.patientLimit + 1}&q=${query}`);
      if (generation !== this._patientGeneration || !this.isCurrent(identityKey)
          || patientQuery !== this.data.patientQuery.trim()) return;
      if (!Array.isArray(result)) throw new Error('患者列表格式异常。');
      const page = result.slice(0, this.data.patientLimit);
      const items = page.map((patient) => ({ ...patient,
        id: String(patient.id || patient._id || ''), displayName: patient.name || patient.email || '未命名患者' }));
      this.setData({ patients: reset ? items : this.data.patients.concat(items),
        patientSkip: skip + items.length, patientHasMore: result.length > this.data.patientLimit });
    } catch (error) {
      if (generation === this._patientGeneration && this.isCurrent(identityKey)) {
        if (error.statusCode === 401 || error.statusCode === 403) this.setData({ error: '当前账号没有患者管理权限。' });
        else this.setData({ error: error.message || '患者列表加载失败。' });
      }
    } finally {
      if (generation === this._patientGeneration && this.isCurrent(identityKey)) this.setData({ patientLoading: false });
    }
  },

  loadMorePatients() {
    if (this.data.patientHasMore && !this.data.patientLoading) return this.loadPatients(false);
  },

  startCapture(event) {
    const patientId = String(event.currentTarget.dataset.patientId || '');
    const patient = this.data.patients.find((item) => item.id === patientId);
    if (!patient || patient.status === '停用' || !this.isCurrent()) return;
    const intent = event.currentTarget.dataset.intent === 'ecg-history' ? 'ecg-history' : undefined;
    openCapture(patientId, intent);
  },

  openQuestionnaires() {
    if (!this.isCurrent()) return;
    wx.navigateTo({ url: '/pages/clinical/tasks/index' });
  },

  async loadApplications() {
    if (this.data.applicationLoading || !this.isCurrent()) return;
    const generation = ++this._applicationGeneration;
    const identityKey = this._identityKey;
    this.setData({ applicationLoading: true, applicationError: '' });
    try {
      const result = await request('/auth/access-applications?status=pending');
      if (generation !== this._applicationGeneration || !this.isCurrent(identityKey)) return;
      if (!result || !Array.isArray(result.applications)) throw new Error('接入申请列表格式异常。');
      this.setData({ applications: result.applications, applicationsLoaded: true });
    } catch (error) {
      if (generation === this._applicationGeneration && this.isCurrent(identityKey)) {
        this.setData({ applicationsLoaded: false, applicationError: error.message || '接入申请加载失败。' });
      }
    } finally {
      if (generation === this._applicationGeneration && this.isCurrent(identityKey)) this.setData({ applicationLoading: false });
    }
  },

  openReview(event) {
    const application = this.data.applications.find((item) => item.id === event.currentTarget.dataset.id);
    if (!application || !this.isCurrent()) return;
    this.setData({ reviewApplication: application, reviewUserId: '', evidenceReference: '', rejectionReason: '', applicationError: '' });
  },

  closeReview() {
    if (!this.data.decisionLoading) this.setData({ reviewApplication: null });
  },

  onReviewInput(event) {
    const field = event.currentTarget.dataset.field;
    const values = { reviewUserId: 'reviewUserId', evidenceReference: 'evidenceReference', rejectionReason: 'rejectionReason' };
    if (!values[field]) return;
    this.setData({ [values[field]]: String(event.detail.value || '').slice(0, field === 'rejectionReason' ? 500 : 240) });
  },

  approveApplication() {
    return this.decideApplication(true);
  },

  rejectApplication() {
    return this.decideApplication(false);
  },

  async decideApplication(approved) {
    const application = this.data.reviewApplication;
    if (!application || this.data.decisionLoading || !this.isCurrent()) return;
    const localUserId = this.data.reviewUserId.trim();
    const evidenceReference = this.data.evidenceReference.trim();
    const reason = this.data.rejectionReason.trim();
    if (approved && (!localUserId || !evidenceReference)) return this.setData({ applicationError: '审批通过需要填写已核实的本地账号 ID 和核验依据。' });
    if (!approved && !reason) return this.setData({ applicationError: '请填写拒绝原因。' });
    const identityKey = this._identityKey;
    this.setData({ decisionLoading: true, applicationError: '' });
    try {
      await request(`/auth/access-applications/${encodeURIComponent(application.id)}/decision`, {
        method: 'POST', data: { approved, local_user_id: localUserId,
          evidence_reference: evidenceReference, reason },
      });
      if (!this.isCurrent(identityKey)) return;
      this.setData({ reviewApplication: null });
      await this.loadApplications();
    } catch (error) {
      if (this.isCurrent(identityKey)) this.setData({ applicationError: error.message || '审批未完成，请刷新状态后重试。' });
    } finally {
      if (this.isCurrent(identityKey)) this.setData({ decisionLoading: false });
    }
  },

});
