const { request, getSession } = require('../../../services/api');
const { openCapture, attachTab, restoreTab } = require('../../../services/navigation');
const { apiBaseUrl } = require('../../../config');
const { webAppUrl } = require('../../../services/webNavigation');

const mobileOperations = [
  { title: '患者与设备', detail: '查找患者，连接手表', icon: 'people', color: 'blue', view: 'patients' },
  { title: '手表心电', detail: '读取已保存的心电', icon: 'watch', color: 'pink', view: 'patients', intent: 'ecg-history' },
  { title: '设备台账', detail: '设备绑定与采集记录', icon: 'watch', color: 'teal', view: 'devices' },
  { title: '手表连接测试', detail: '验证蓝牙连接与采集', icon: 'watch', color: 'blue', view: 'diagnostics' },
  { title: '问卷任务', detail: '分配与跟进问卷', icon: 'document', color: 'teal', view: 'questionnaires' },
  { title: '接入审批', detail: '核验并处理申请', icon: 'person-card', color: 'violet', view: 'applications' },
];
const webOperations = [
  { title: '机构与人员', links: [
    { title: '组织机构', path: '/app/admin/organizations' },
    { title: '医生管理', path: '/app/admin/doctors' },
    { title: '康复治疗师', path: '/app/admin/health-managers' },
  ] },
  { title: '数据接入与人员导入', links: [
    { title: '患者与问卷来源', path: '/app/admin/patient-links' },
    { title: '同步记录', path: '/app/admin/integration-runs' },
  ] },
  { title: '账号与权限', links: [
    { title: '账号绑定', path: '/app/admin/account-bindings' },
    { title: '权限审计', path: '/app/admin/permission-audit' },
  ] },
  { title: '康复业务管理', links: [
    { title: '患者记录', path: '/app/admin/clinical' },
    { title: '康复评估', path: '/app/rehab-assessment' },
    { title: '康复方案', path: '/app/rehab-plans' },
    { title: '练习库', path: '/app/exercises' },
    { title: '训练推荐', path: '/app/exercise-recommendations' },
    { title: '智能问答', path: '/app/agents' },
  ] },
  { title: '数据分析与质控', links: [
    { title: '数据可视化', path: '/app/admin/visualization' },
    { title: '定时报表', path: '/app/report-schedules' },
    { title: '质量监管', path: '/app/quality-control' },
    { title: '联邦研究', path: '/app/research' },
  ] },
  { title: '系统与安全', links: [
    { title: '标签管理', path: '/app/admin/tags' },
    { title: '系统设置', path: '/app/admin/settings' },
    { title: '审计日志', path: '/app/admin/audit-logs' },
  ] },
];

const syncStatusPath = '/integrations/forms/change-sync';
const syncWebPath = '/app/admin/integration-runs';
const reconciliationWebPath = syncWebPath + '#answer-reconciliation';
const APPLICATION_PAGE_SIZE = 20;
const applicationFilters = [
  { key: 'pending', label: '待处理' }, { key: 'approved', label: '已通过' }, { key: 'rejected', label: '已拒绝' },
];
const emptySync = { syncLoading: false, syncFailed: false, syncAttention: false, reconciliationAttention: false };
const EMPTY_CANDIDATES = { reviewUserId: '', selectedCandidate: null, candidateQuery: '', candidates: [], candidateSkip: 0,
  candidateMore: false, candidateLoading: false, candidateLoaded: false, candidateError: '' };

Page({
  data: {
    applicationFilters, applicationStatus: 'pending', applicationMore: false,
    view: 'overview', searchOpen: false, captureIntent: '', actorId: '', patients: [], patientQuery: '', patientQueryDirty: false,
    patientSkip: 0, patientLimit: 20, patientHasMore: false, patientLoading: false,
    applications: [], applicationsLoaded: false, applicationLoading: false, applicationError: '',
    pendingApplicationCount: null, reviewApplication: null, ...EMPTY_CANDIDATES,
    reviewDecision: '', evidenceReference: '', rejectionReason: '', decisionLoading: false, error: '',
    mobileOperations, matchingMobileOperations: mobileOperations, webOperations, businessQuery: '', businessSearching: false, ...emptySync,
  },

  onLoad(options = {}) {
    this._identityKey = '';
    this._syncGeneration = 0;
    this._patientGeneration = 0;
    this._applicationGeneration = 0;
    this._candidateGeneration = 0;
    const tab = !options.view && attachTab?.(this, getSession(), 'admin');
    this.syncIdentity(options.view || tab?.view);
    if (tab?.query) this.onBusinessQuery({ detail: { value: tab.query } });
  },

  onPageScroll({ scrollTop }) { if (this._tab) this._tab.scrollTop = scrollTop; },
  onReady() { this._tabReady = true; restoreTab?.(this); },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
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
        ...EMPTY_CANDIDATES, pendingApplicationCount: null, reviewDecision: '', evidenceReference: '', rejectionReason: '', decisionLoading: false,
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
        ...EMPTY_CANDIDATES, pendingApplicationCount: null, reviewDecision: '', evidenceReference: '', rejectionReason: '', patientLoading: false,
        applicationLoading: false, error: '管理员账号信息无效，请重新登录。' });
      return false;
    }
    const identityKey = `${session.role}:${actorId}:${String(session.sessionId || '')}`;
    if (identityKey !== this._identityKey) {
      this._candidateGeneration += 1;
      this._identityKey = identityKey;
      this.setData({ ...emptySync, actorId, businessQuery: '', businessSearching: false, matchingMobileOperations: mobileOperations, webOperations, patients: [], applications: [], applicationsLoaded: false, reviewApplication: null,
        patientSkip: 0, patientQuery: '', patientQueryDirty: false, patientHasMore: false, patientLoading: false,
        applicationLoading: false, applicationError: '', pendingApplicationCount: null, ...EMPTY_CANDIDATES,
        reviewDecision: '', evidenceReference: '', rejectionReason: '', decisionLoading: false, error: '' });
      const saved = this._tabSession === session && this._tab?.view === initialView ? this._tab : null;
      if (saved?.patientQuery) this.setData({ patientQuery: saved.patientQuery });
      this.setView(['patients', 'applications', 'business'].includes(initialView) ? initialView : 'overview', saved?.intent, saved?.status);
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

  onReachBottom() {
    const d = this.data;
    if (d.reviewApplication || d.error || d.applicationError) return;
    if (d.view === 'patients' && d.patientHasMore) return this.loadMorePatients();
    if (d.view === 'applications' && d.applicationMore) return this.loadMoreApplications();
  },

  setView(view, intent, status = 'pending') {
    if (!this.isCurrent() || this.data.decisionLoading || !['overview', 'patients', 'applications', 'business'].includes(view)) return;
    this._patientGeneration += 1;
    this._applicationGeneration += 1;
    this._candidateGeneration += 1;
    if (view === 'overview' && this.data.businessQuery) this.clearBusinessQuery();
    const captureIntent = view === 'patients' && intent === 'ecg-history' ? 'ecg-history' : '';
    this._syncGeneration += 1;
    if (this._tab) Object.assign(this._tab, { view, intent: captureIntent, status });
    if (view !== this.data.view && typeof wx.pageScrollTo === 'function') wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    this.setData({ ...emptySync, view, searchOpen: false, captureIntent, applications: [], applicationStatus: status, applicationMore: false, applicationsLoaded: false, patientLoading: false, applicationLoading: false,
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
    if (view === this.data.view && (intent || '') === this.data.captureIntent) return;
    this.setView(view, intent);
  },

  openMobileOperation(event) {
    const { view, intent } = event.currentTarget.dataset;
    if (!this.isCurrent()) return;
    if (view === 'devices') return wx.navigateTo({ url: '/pages/admin/devices/index' });
    if (view === 'diagnostics') return wx.navigateTo({ url: '/pages/capture/diagnostics/index' });
    if (view === 'questionnaires') return this.openQuestionnaires();
    this.setView(view, intent);
  },

  onBusinessQuery(event) {
    const businessQuery = String(event.detail.value || '').slice(0, 100);
    if (this._tab) this._tab.query = businessQuery;
    const query = businessQuery.trim().toLowerCase();
    const matches = text => text.toLowerCase().includes(query);
    this.setData({
      businessQuery, businessSearching: Boolean(query),
      matchingMobileOperations: mobileOperations.filter(item => matches(item.title + ' ' + item.detail)),
      webOperations: webOperations
        .map(group => ({
          ...group,
          links: group.links.filter(link => matches(link.title) || matches(group.title) ||
            (link.path === '/app/admin/patient-links' && matches('导入人员 关联账号 授权 来源项目 导入患者 工作人员')) ||
            (link.path === '/app/rehab-assessment' && matches('复评 初评'))),
        }))
        .filter(group => group.links.length),
    });
  },

  showBusinessSearch() {
    if (this.isCurrent()) this.setData({ searchOpen: true });
  },
  hideBusinessSearch() {
    this.clearBusinessQuery();
    this.setData({ searchOpen: false });
  },
  clearBusinessQuery() {
    this.onBusinessQuery({ detail: { value: '' } });
  },

  clearPatientQuery() {
    this.onPatientQuery({ detail: { value: '' } });
    return this.searchPatients();
  },

  onPatientQuery(event) {
    const patientQuery = String(event.detail.value || '').slice(0, 100);
    if (patientQuery === this.data.patientQuery) return;
    this._patientGeneration += 1;
    if (this._tab) this._tab.patientQuery = patientQuery;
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
    const intent = (event.currentTarget.dataset.intent || this.data.captureIntent) === 'ecg-history'
      ? 'ecg-history' : undefined;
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
    const url = webAppUrl(apiBaseUrl, path);
    if (!url) return this.setData({ error: '网站地址暂不可用。' });
    wx.setClipboardData({
      data: url,
      success: () => wx.showToast({ title: '链接已复制', icon: 'success' }),
      fail: () => this.setData({ error: '链接复制失败，请重试。' }),
    });
  },

  selectApplicationStatus(event) {
    const status = event.currentTarget.dataset.status;
    if (!this.isCurrent() || this.data.view !== 'applications' || this.data.reviewApplication ||
        !applicationFilters.some(filter => filter.key === status) || this.data.applicationStatus === status) return;
    this._applicationGeneration += 1;
    if (this._tab) this._tab.status = status;
    this.setData({ applicationStatus: status, applications: [], applicationMore: false, applicationLoading: false });
    return this.loadApplications();
  },

  loadMoreApplications() {
    if (this.data.applicationMore) return this.loadApplications(true);
  },

  async loadApplications(append = false) {
    if (this.data.applicationLoading || !this.isCurrent()) return;
    const generation = ++this._applicationGeneration;
    const identityKey = this._identityKey;
    const summary = this.data.view === 'overview';
    const skip = append === true ? this.data.applications.length : 0;
    this.setData({ applicationLoading: true, applicationError: '' });
    try {
      const result = await request(summary ? '/auth/access-applications/summary' :
        `/auth/access-applications?status=${this.data.applicationStatus}&skip=${skip}&limit=${APPLICATION_PAGE_SIZE + 1}`);
      if (generation !== this._applicationGeneration || !this.isCurrent(identityKey)) return;
      if (summary) {
        if (!Number.isSafeInteger(result?.pending_count) || result.pending_count < 0) throw new Error('接入申请数量格式异常。');
        this.setData({ pendingApplicationCount: result.pending_count, applicationsLoaded: true });
      } else {
        if (!result || !Array.isArray(result.applications)) throw new Error('接入申请列表格式异常。');
        const page = result.applications.slice(0, APPLICATION_PAGE_SIZE);
        this.setData({ applications: skip ? this.data.applications.concat(page) : page,
          applicationsLoaded: true, applicationMore: result.applications.length > APPLICATION_PAGE_SIZE });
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
    if (this.data.view !== 'applications' || this.data.applicationStatus !== 'pending' || application?.status !== 'pending' || !this.isCurrent()) return;
    this._candidateGeneration += 1;
    this.setData({ reviewApplication: application, reviewDecision: '', ...EMPTY_CANDIDATES,
      evidenceReference: '', rejectionReason: '', applicationError: '' });
  },

  selectReviewDecision(event) {
    const decision = event.currentTarget.dataset.decision;
    if (!this.data.reviewApplication || !this.isCurrent() || this.data.decisionLoading
        || !['approve', 'reject'].includes(decision) || decision === this.data.reviewDecision) return;
    this.setData({ reviewDecision: decision, applicationError: '' });
    if (decision === 'approve' && !this.data.candidateLoaded && !this.data.candidateError) return this.loadCandidates(true);
  },

  closeReview() {
    if (this.data.decisionLoading) return;
    this._candidateGeneration += 1;
    this.setData({ reviewApplication: null, reviewDecision: '', ...EMPTY_CANDIDATES });
  },

  onCandidateQuery(event) {
    const candidateQuery = String(event.detail.value || '').slice(0, 100);
    if (candidateQuery.trim() === this.data.candidateQuery.trim()) return this.setData({ candidateQuery });
    this._candidateGeneration += 1;
    this.setData({ ...EMPTY_CANDIDATES, evidenceReference: '', candidateQuery });
  },

  searchCandidates() { return this.loadCandidates(true); },

  loadMoreCandidates() {
    if (this.data.candidateMore) return this.loadCandidates(false);
  },

  async loadCandidates(reset) {
    const application = this.data.reviewApplication;
    if (!application || this.data.reviewDecision !== 'approve' || !this.isCurrent() || this.data.decisionLoading || this.data.candidateLoading) return;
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
    if (!this.data.reviewApplication || this.data.reviewDecision !== 'approve' || !this.isCurrent() || this.data.decisionLoading) return;
    const candidate = this.data.candidates.find(item => item.id === event.currentTarget.dataset.id);
    if (candidate) this.setData({ selectedCandidate: candidate,
      evidenceReference: candidate.id === this.data.reviewUserId ? this.data.evidenceReference : '', reviewUserId: candidate.id, applicationError: '' });
  },

  changeCandidate() {
    if (!this.data.decisionLoading) this.setData({ selectedCandidate: null, reviewUserId: '', evidenceReference: '' });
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
    if (!application || this.data.decisionLoading || !this.isCurrent()
        || this.data.reviewDecision !== (approved ? 'approve' : 'reject')) return;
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
      this.setData({ reviewApplication: null, reviewDecision: '', ...EMPTY_CANDIDATES });
      await this.loadApplications();
    } catch (error) {
      if (this.isCurrent(identityKey)) this.setData({ applicationError:
        ['IDENTITY_REVIEW_REQUIRED', 'INVITATION_INVALID'].includes(error.payload?.detail?.code)
          ? '信息待核验，请核对 MedVault 项目、邀请人和患者档案。' : error.message || '审批未完成，请刷新状态后重试。' });
    } finally {
      if (this.isCurrent(identityKey)) this.setData({ decisionLoading: false });
    }
  },

});
