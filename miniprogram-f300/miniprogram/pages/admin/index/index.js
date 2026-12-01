const { request, getSession } = require('../../../services/api');
const { openCapture } = require('../../../services/navigation');
const { apiBaseUrl } = require('../../../config');

const webOperations = [
  { title: '人员与机构', links: [
    { title: '账号绑定', path: '/app/admin/account-bindings' },
    { title: '医生管理', path: '/app/admin/doctors' },
    { title: '健康管理师', path: '/app/admin/health-managers' },
    { title: '组织机构', path: '/app/admin/organizations' },
  ] },
  { title: '患者与数据', links: [
    { title: '患者记录', path: '/app/admin/clinical' },
    { title: '患者与问卷来源', path: '/app/admin/patient-links' },
    { title: '同步记录', path: '/app/admin/integration-runs' },
    { title: '质量监管', path: '/app/quality-control' },
    { title: '数据可视化', path: '/app/admin/visualization' },
    { title: '定时报表', path: '/app/report-schedules' },
    { title: '联邦研究', path: '/app/research' },
  ] },
  { title: '系统与审计', links: [
    { title: '审计日志', path: '/app/admin/audit-logs' },
    { title: '权限审计', path: '/app/admin/permission-audit' },
    { title: '标签管理', path: '/app/admin/tags' },
    { title: '系统设置', path: '/app/admin/settings' },
  ] },
  { title: '康复与助手', links: [
    { title: '康复方案', path: '/app/rehab-plans' },
    { title: '康复评估', path: '/app/rehab-assessment' },
    { title: '练习库', path: '/app/exercises' },
    { title: '智能问答', path: '/app/agents' },
    { title: '训练推荐', path: '/app/exercise-recommendations' },
  ] },
];

const syncStatusPath = '/integrations/forms/change-sync';
const syncWebPath = '/app/admin/integration-runs';
const reconciliationWebPath = syncWebPath + '#answer-reconciliation';
const emptySync = { syncLoading: false, syncFailed: false, syncAttention: false, reconciliationAttention: false };
const EMPTY_CANDIDATES = { reviewUserId: '', selectedCandidate: null, candidateQuery: '', candidates: [], candidateSkip: 0,
  candidateMore: false, candidateLoading: false, candidateLoaded: false, candidateError: '' };

Page({
  data: {
    view: 'overview', captureIntent: '', actorId: '', patients: [], patientQuery: '', patientQueryDirty: false,
    patientSkip: 0, patientLimit: 20, patientHasMore: false, patientLoading: false,
    applications: [], applicationsLoaded: false, applicationLoading: false, applicationError: '',
    pendingApplicationCount: null, reviewApplication: null, ...EMPTY_CANDIDATES,
    evidenceReference: '', rejectionReason: '', decisionLoading: false, error: '',
    webOperations, ...emptySync,
  },

  onLoad(options = {}) {
    this._identityKey = '';
    this._syncGeneration = 0;
    this._patientGeneration = 0;
    this._applicationGeneration = 0;
    this._candidateGeneration = 0;
    this.syncIdentity(options.view);
  },

  onShow() {
    if (this.syncIdentity() && this.data.view === 'overview') this.refreshCurrentView();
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
      this._candidateGeneration += 1;
      this._identityKey = '';
      this.setData({ ...emptySync, actorId: '', patients: [], applications: [], applicationsLoaded: false, captureIntent: '', reviewApplication: null,
        ...EMPTY_CANDIDATES, pendingApplicationCount: null, evidenceReference: '', rejectionReason: '', decisionLoading: false,
        patientLoading: false, applicationLoading: false, error: '请使用已确认的管理员账号登录。' });
      return false;
    }
    const actorId = String(session.user.id || session.user._id || session.user.actor_id || '');
    if (!actorId) {
      this._patientGeneration += 1;
      this._applicationGeneration += 1;
      this._candidateGeneration += 1;
      this._identityKey = '';
      this.setData({ ...emptySync, actorId: '', patients: [], applications: [], applicationsLoaded: false, captureIntent: '', reviewApplication: null,
        ...EMPTY_CANDIDATES, pendingApplicationCount: null, evidenceReference: '', rejectionReason: '', patientLoading: false,
        applicationLoading: false, error: '管理员账号信息无效，请重新登录。' });
      return false;
    }
    const identityKey = `${session.role}:${actorId}:${String(session.sessionId || '')}`;
    if (identityKey !== this._identityKey) {
      this._candidateGeneration += 1;
      this._identityKey = identityKey;
      this.setData({ ...emptySync, actorId, patients: [], applications: [], applicationsLoaded: false, reviewApplication: null,
        patientSkip: 0, patientQuery: '', patientQueryDirty: false, patientHasMore: false, patientLoading: false,
        applicationLoading: false, applicationError: '', pendingApplicationCount: null, ...EMPTY_CANDIDATES,
        evidenceReference: '', rejectionReason: '', decisionLoading: false, error: '' });
      this.setView(['patients', 'applications', 'business'].includes(initialView) ? initialView : 'overview');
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
    if (!this.isCurrent() || this.data.decisionLoading || !['overview', 'patients', 'applications', 'business'].includes(view)) return;
    this._patientGeneration += 1;
    this._applicationGeneration += 1;
    this._candidateGeneration += 1;
    const captureIntent = view === 'patients' && intent === 'ecg-history' ? 'ecg-history' : '';
    this._syncGeneration += 1;
    this.setData({ ...emptySync, view, captureIntent, patientLoading: false, applicationLoading: false,
      reviewApplication: null, applicationError: '', error: '', ...EMPTY_CANDIDATES });
    if (view === 'patients' && !this.data.patientQueryDirty) this.loadPatients(true);
    else if (view === 'applications' || view === 'overview') this.refreshCurrentView();
  },

  refreshCurrentView() {
    if (this.data.view === 'patients') return this.loadPatients(true);
    if (this.data.view === 'overview') return Promise.all([this.loadApplications(), this.loadSyncStatus()]);
    if (this.data.view === 'applications') return this.loadApplications();
  },

  async loadSyncStatus() {
    if (!this.isCurrent() || this.data.syncLoading || this.data.view !== 'overview') return;
    const key = this._identityKey;
    const generation = ++this._syncGeneration;
    this.setData({ syncLoading: true, syncFailed: false });
    const [sync, reconciliation] = await Promise.all([
      request(syncStatusPath).catch(() => undefined),
      request(syncStatusPath + '/reconciliation').catch(() => undefined),
    ]);
    if (!this.isCurrent(key) || generation !== this._syncGeneration || this.data.view !== 'overview') return;
    const validSync = typeof sync?.initialized === 'boolean';
    const validRun = reconciliation === null || typeof reconciliation?.status === 'string';
    this.setData({ syncLoading: false, syncFailed: !validSync || !validRun,
      syncAttention: validSync && ['retrying', 'attention_required'].includes(sync.automatic?.status),
      reconciliationAttention: validRun && ['ready', 'stale'].includes(reconciliation?.status) });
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
      const result = await request(`/admin/clinical-patients?skip=${skip}&limit=${this.data.patientLimit + 1}&q=${query}`);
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

  copyWebOperation(event) {
    const path = event.currentTarget.dataset.path;
    const allowed = webOperations.some(group => group.links.some(link => link.path === path))
      || (path === reconciliationWebPath && this.data.reconciliationAttention);
    if (!this.isCurrent() || !allowed) return;
    const base = String(apiBaseUrl || '').match(/^(https:\/\/[A-Za-z\d.:-]+(?:\/[A-Za-z\d_-]+)*)\/api\/?$/i);
    if (!base) return this.setData({ error: '网站地址暂不可用。' });
    wx.setClipboardData({
      data: base[1] + path,
      success: () => wx.showToast({ title: '链接已复制', icon: 'success' }),
      fail: () => this.setData({ error: '链接复制失败，请重试。' }),
    });
  },

  async loadApplications() {
    if (this.data.applicationLoading || !this.isCurrent()) return;
    const generation = ++this._applicationGeneration;
    const identityKey = this._identityKey;
    const summary = this.data.view === 'overview';
    this.setData({ applicationLoading: true, applicationError: '' });
    try {
      const result = await request(summary ? '/auth/access-applications/summary' : '/auth/access-applications?status=pending');
      if (generation !== this._applicationGeneration || !this.isCurrent(identityKey)) return;
      if (summary) {
        if (!Number.isSafeInteger(result?.pending_count) || result.pending_count < 0) throw new Error('接入申请数量格式异常。');
        this.setData({ pendingApplicationCount: result.pending_count, applicationsLoaded: true });
      } else {
        if (!result || !Array.isArray(result.applications)) throw new Error('接入申请列表格式异常。');
        this.setData({ applications: result.applications, applicationsLoaded: true });
      }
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
    this._candidateGeneration += 1;
    this.setData({ reviewApplication: application, ...EMPTY_CANDIDATES, evidenceReference: '', rejectionReason: '', applicationError: '' });
    return this.loadCandidates(true);
  },

  closeReview() {
    if (this.data.decisionLoading) return;
    this._candidateGeneration += 1;
    this.setData({ reviewApplication: null, ...EMPTY_CANDIDATES });
  },

  onCandidateQuery(event) {
    const candidateQuery = String(event.detail.value || '').slice(0, 100);
    if (candidateQuery.trim() === this.data.candidateQuery.trim()) return this.setData({ candidateQuery });
    this._candidateGeneration += 1;
    this.setData({ ...EMPTY_CANDIDATES, candidateQuery });
  },

  searchCandidates() { return this.loadCandidates(true); },

  loadMoreCandidates() {
    if (this.data.candidateMore) return this.loadCandidates(false);
  },

  async loadCandidates(reset) {
    const application = this.data.reviewApplication;
    if (!application || !this.isCurrent() || this.data.decisionLoading || this.data.candidateLoading) return;
    const generation = ++this._candidateGeneration;
    const identityKey = this._identityKey;
    const skip = reset ? 0 : this.data.candidateSkip;
    const query = encodeURIComponent(this.data.candidateQuery.trim());
    this.setData({ candidateLoading: true, candidateError: '' });
    try {
      const result = await request(`/auth/access-applications/${encodeURIComponent(application.id)}/candidates?q=${query}&skip=${skip}&limit=20`);
      if (generation !== this._candidateGeneration || !this.isCurrent(identityKey)) return;
      if (!Array.isArray(result?.items) || typeof result.more !== 'boolean') throw new Error('候选账号格式异常。');
      this.setData({ candidates: reset ? result.items : this.data.candidates.concat(result.items),
        candidateLoaded: true, candidateSkip: skip + result.items.length, candidateMore: result.more });
    } catch (error) {
      if (generation === this._candidateGeneration && this.isCurrent(identityKey)) {
        this.setData({ candidateError: error.message || '候选账号读取失败。' });
      }
    } finally {
      if (generation === this._candidateGeneration && this.isCurrent(identityKey)) this.setData({ candidateLoading: false });
    }
  },

  selectCandidate(event) {
    if (!this.data.reviewApplication || !this.isCurrent() || this.data.decisionLoading) return;
    const candidate = this.data.candidates.find(item => item.id === event.currentTarget.dataset.id);
    if (candidate) this.setData({ selectedCandidate: candidate, reviewUserId: candidate.id, applicationError: '' });
  },

  onReviewInput(event) {
    const field = event.currentTarget.dataset.field;
    const values = { evidenceReference: 'evidenceReference', rejectionReason: 'rejectionReason' };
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
    if (approved && (!localUserId || this.data.selectedCandidate?.id !== localUserId || !evidenceReference)) {
      return this.setData({ applicationError: '请选择已核实的本地账号并填写核验依据。' });
    }
    if (!approved && !reason) return this.setData({ applicationError: '请填写拒绝原因。' });
    const identityKey = this._identityKey;
    this.setData({ decisionLoading: true, applicationError: '' });
    try {
      await request(`/auth/access-applications/${encodeURIComponent(application.id)}/decision`, {
        method: 'POST', data: approved ? { approved, local_user_id: localUserId, evidence_reference: evidenceReference }
          : { approved, reason },
      });
      if (!this.isCurrent(identityKey)) return;
      this._candidateGeneration += 1;
      this.setData({ reviewApplication: null, ...EMPTY_CANDIDATES });
      await this.loadApplications();
    } catch (error) {
      if (this.isCurrent(identityKey)) this.setData({ applicationError: error.message || '审批未完成，请刷新状态后重试。' });
    } finally {
      if (this.isCurrent(identityKey)) this.setData({ decisionLoading: false });
    }
  },

});
