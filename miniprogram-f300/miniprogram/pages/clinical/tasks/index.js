const { showDecision } = require('../../../utils/decision');
const { request, getSession } = require('../../../services/api');
const { apiBaseUrl } = require('../../../config');
const { apiOrigin, trustedFormWebviewUrl } = require('../../../services/formWebview');
const { selfTaskFilters, taskReceipt, taskTime } = require('../../../utils/formTasks');

const labels = { assigned: '待患者填写', active: '患者填写中', revoking: '正在取消', revoke_failed: '取消未完成，请重试', revoked: '已取消', session_created: '会话已创建', waiting_fill: '等待填写', submitted: '已提交待核验', confirmed: '已核实', cancelled: '已取消', expired: '已过期', failed: '失败' };
const purposeLabels = { initial_assessment: '初评', followup: '随访', reassessment: '复评' };
const staffFilters = [{ value: '', label: '全部' }, ...['session_created', 'waiting_fill', 'submitted', 'confirmed', 'cancelled', 'failed']
  .map(value => ({ value, label: labels[value] }))];
const PATIENT_LIST_SIZE = 25;
const patientPaths = { admin: '/admin/clinical-patients', doctor: '/doctors/patients', health_manager: '/health-managers/patients' };
const emptyPatientDirectory = { patientFilterOpen: false, patientFilterInput: '', patientFilterQuery: '',
  patientFilterRows: [], patientFilterSkip: 0, patientFilterHasMore: false, patientFilterLoading: false, patientFilterError: '' };

function taskRow(task) {
  const label = task.status === 'confirmed' && task.followupVisitId ? '已核实待审阅' : (labels[task.status] || task.status);
  return { ...task, statusLabel: task.sourceAttention ? '答卷变更待处理' : label,
    title: task.questionnaireTitle || task.visitName || (task.remoteRefs?.questionnaire_id ? `问卷 ${task.remoteRefs.questionnaire_id}` : '问卷任务'),
    createdLabel: taskTime(task.createdAt), receipt: taskReceipt(task) };
}

Page({
  data: {
    actorId: '', role: '', roleLabel: '', isAdmin: false, taskMode: 'staff', tasks: [], loading: false, saving: false, error: '', message: '',
    patientId: '', patientName: '', section: 'home',
    statusOptions: staffFilters, statusIndex: 0, lastReceipt: null, ...emptyPatientDirectory,
    total: 0, skip: 0, limit: 50, hasMore: false, createOpen: false, candidateLoading: false,
    candidates: [], referenceOptions: [], formOptions: [], candidateTotal: 0, candidateSkip: 0, candidateLimit: 50, candidateHasMore: false,
    patientIndex: -1, referenceIndex: -1, formIndex: -1, followups: [], followupOptions: [{ id: '', description: '不关联随访' }],
    followupIndex: 0, followupLoading: false, followupError: '', followupSkip: 0, followupTotal: 0, followupHasMore: false, webviewUrl: '',
  },
  onLoad(options = {}) {
    this._generation = 0;
    this._candidateGeneration = 0;
    this._followupGeneration = 0;
    this._followupPatientId = '';
    this._followupRetryReset = true;
    this._identityKey = '';
    const session = getSession();
    const identity = session?.identityConfirmed ? this.identityKey(session) : '';
    this._initialContext = identity ? {
      identity,
      patientId: String(options.patientId || '').slice(0, 128),
      patientName: String(options.patientName || '').slice(0, 240),
      section: ['home', 'patients', 'followups', 'discover'].includes(options.section) ? options.section : 'home',
    } : null;
    if (this._initialContext) {
      try { this._initialContext.patientName = decodeURIComponent(this._initialContext.patientName); } catch {}
    }
    this.syncIdentity();
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    if (!this.syncIdentity()) return;
    if (this._returnedTaskId && !this.data.saving && this.data.taskMode === 'staff') {
      const taskId = this._returnedTaskId;
      this._returnedTaskId = '';
      return this.refreshReturnedStaffTask(taskId);
    }
    if (!this.data.webviewUrl && !this.data.loading && !this.data.saving) this.loadTasks(true);
  },
  navigationState() { if (this.data.saving) return 'pending'; },
  onUnload() {
    this._identityKey = '';
    this._patientFilterRequest = null;
  },
  isCurrent(identityKey) {
    const session = getSession(), user = session && session.user;
    return !!(session && session.identityConfirmed && user && identityKey === this._identityKey &&
      identityKey === `${session.role}:${String(user.id || user.actor_id || '')}:${String(session.sessionId || '')}`);
  },
  identityKey(session) {
    return `${session.role}:${String(session.user?.id || session.user?.actor_id || '')}:${String(session.sessionId || '')}`;
  },
  selectMode(event) {
    const mode = event.currentTarget.dataset.mode;
    if (this.data.isAdmin && mode !== 'staff') return;
    if (!['staff', 'patient'].includes(mode) || mode === this.data.taskMode || this.data.saving) return;
    this._generation += 1;
    this.setData({ taskMode: mode, statusOptions: mode === 'patient' ? selfTaskFilters : staffFilters,
      statusIndex: 0, lastReceipt: null, tasks: [], skip: 0, hasMore: false, loading: false, error: '', message: '' });
    this.loadTasks(true);
  },
  syncIdentity() {
    const session = getSession();
    if (!session || !session.identityConfirmed || !session.user || !['doctor', 'health_manager', 'admin'].includes(session.role)) {
      this.clearState('请登录已确认的管理员、医生或康复治疗师账号。');
      return false;
    }
    const actorId = String(session.user.id || session.user.actor_id || '');
    if (!actorId) { this.clearState('账号信息无效，请重新登录。'); return false; }
    const identityKey = this.identityKey(session);
    if (!actorId || !this.isCurrent(identityKey)) {
      this.clearState('账号已切换，已清除上一账号的问卷任务。');
      this._identityKey = identityKey;
      const roleLabels = { doctor: '医生', health_manager: '康复治疗师', admin: '管理员' };
      const context = this._initialContext;
      this._initialContext = null;
      this.setData({ actorId, role: session.role, roleLabel: roleLabels[session.role],
        isAdmin: session.role === 'admin', taskMode: 'staff', error: '',
        ...(context?.identity === identityKey ? { patientId: context.patientId, patientName: context.patientName, section: context.section } : {}),
      });
      this.loadTasks(true);
    }
    return true;
  },
  clearState(message) {
    this._generation += 1;
    this._candidateGeneration += 1;
    this._followupGeneration += 1;
    this._followupPatientId = '';
    this._followupRetryReset = true;
    this._identityKey = '';
    this._returnedTaskId = '';
    this._patientFilterRequest = null;
    this.setData({ actorId: '', role: '', roleLabel: '', isAdmin: false, taskMode: 'staff', tasks: [], total: 0, skip: 0, hasMore: false,
      statusOptions: staffFilters, statusIndex: 0, lastReceipt: null, ...emptyPatientDirectory,
      patientId: '', patientName: '', section: 'home',
      createOpen: false, candidates: [], referenceOptions: [], formOptions: [], candidateTotal: 0, candidateSkip: 0, candidateHasMore: false,
      patientIndex: -1, referenceIndex: -1, formIndex: -1, followups: [], followupOptions: [{ id: '', description: '不关联随访' }],
      followupSkip: 0, followupTotal: 0, followupHasMore: false, followupError: '',
      webviewUrl: '', loading: false, candidateLoading: false, followupLoading: false, saving: false,
      error: message || '登录已失效，请重新登录。', message: '' });
  },
  async loadTasks(reset = false) {
    if (this.data.loading) return;
    const generation = ++this._generation;
    const identityKey = this._identityKey;
    const skip = reset ? 0 : this.data.skip;
    this.setData({ loading: true, error: '' });
    try {
      const selfFill = this.data.taskMode === 'patient';
      const path = selfFill ? '/integrations/forms/patient-self/tasks' : '/integrations/forms/fill-tasks';
      const status = this.data.statusOptions[this.data.statusIndex]?.value;
      const statusQuery = selfFill ? `&status_group=${encodeURIComponent(status || 'all')}`
        : status ? `&status=${encodeURIComponent(status)}` : '';
      const result = await request(`${path}?skip=${skip}&limit=${this.data.limit}${this.patientQuery()}${statusQuery}`);
      if (generation !== this._generation || !this.isCurrent(identityKey)) return;
      if (!result || !Array.isArray(result.items)) throw new Error('问卷任务列表格式异常。');
      const items = result.items.map(taskRow);
      this.setData({ tasks: reset ? items : this.data.tasks.concat(items), skip: skip + items.length,
        total: Number(result.total || 0), hasMore: skip + items.length < Number(result.total || 0) });
    } catch (error) {
      if (generation === this._generation && this.isCurrent(identityKey)) {
        if (error.statusCode === 401) this.clearState('登录已失效，请重新登录。');
        else this.setData({ error: error.message || '问卷任务加载失败。' });
      }
    } finally { if (generation === this._generation && this.isCurrent(identityKey)) this.setData({ loading: false }); }
  },
  async onPullDownRefresh() {
    try {
      if (this.data.saving || this.data.createOpen || !this.isCurrent(this._identityKey)) return;
      if (this.data.patientFilterOpen) await this.searchPatients();
      else await this.refresh();
    } finally { wx.stopPullDownRefresh(); }
  },
  onReachBottom() {
    if (!this.data.createOpen && !this.data.patientFilterOpen && !this.data.error && this.data.hasMore && !this.data.saving) return this.loadMore();
  },
  async refresh() { await this.loadTasks(true); },
  async loadMore() { await this.loadTasks(false); },
  patientQuery() { return this.data.patientId ? `&patient_id=${encodeURIComponent(this.data.patientId)}` : ''; },
  setListFilter(patch) {
    if (this.data.saving || !this.isCurrent(this._identityKey)) return;
    this._generation += 1;
    this.setData({ ...patch, tasks: [], skip: 0, total: 0, hasMore: false, loading: false,
      error: '', message: '', lastReceipt: null });
    return this.loadTasks(true);
  },
  selectStatus(event) {
    const index = Number(event.detail.value);
    if (!Number.isInteger(index) || !this.data.statusOptions[index] || index === this.data.statusIndex) return;
    return this.setListFilter({ statusIndex: index });
  },
  onPanelLeave() {
    if (this.data.patientFilterOpen) this.closePatientFilter();
    else if (this.data.createOpen && this.data.saving) this.setData({ createOpen: false, message: '正在提交任务…' });
    else if (this.data.createOpen) this.closeCreate();
  },
  openPatientFilter() {
    if (this.data.saving || !this.isCurrent(this._identityKey)) return;
    this.setData({ ...emptyPatientDirectory, patientFilterOpen: true });
    return this.searchPatients();
  },
  closePatientFilter() {
    this._patientFilterRequest = null;
    this.setData({ ...emptyPatientDirectory });
  },
  onPatientFilterInput(event) { this.setData({ patientFilterInput: event.detail.value }); },
  searchPatients() {
    const query = String(this.data.patientFilterInput || '').trim();
    this.setData({ patientFilterQuery: query, patientFilterRows: [], patientFilterSkip: 0, patientFilterHasMore: false });
    return this.loadPatientFilter(0);
  },
  loadMorePatients() {
    if (this.data.patientFilterHasMore && !this.data.patientFilterLoading) {
      return this.loadPatientFilter(this.data.patientFilterSkip);
    }
  },
  async loadPatientFilter(skip) {
    const identity = this._identityKey;
    const path = patientPaths[this.data.role];
    if (!path || !this.data.patientFilterOpen || !this.isCurrent(identity)) return;
    const pending = {};
    this._patientFilterRequest = pending;
    const current = () => this._patientFilterRequest === pending && this.isCurrent(identity);
    const query = this.data.patientFilterQuery ? `&q=${encodeURIComponent(this.data.patientFilterQuery)}` : '';
    this.setData({ patientFilterLoading: true, patientFilterError: '' });
    try {
      const rows = await request(`${path}?skip=${skip}&limit=${PATIENT_LIST_SIZE + 1}${query}`);
      if (!current()) return;
      if (!Array.isArray(rows)) throw new Error('患者目录响应格式异常。');
      const page = rows.slice(0, PATIENT_LIST_SIZE);
      const patients = page.map(row => ({ id: String(row.patient_id || row.id || row._id || ''),
        name: row.name || row.full_name || '' })).filter(row => row.id);
      this.setData({ patientFilterRows: this.data.patientFilterRows.concat(patients),
        patientFilterSkip: skip + page.length, patientFilterHasMore: rows.length > PATIENT_LIST_SIZE });
    } catch (error) {
      if (current()) this.setData({ patientFilterError: error.message || '无法读取患者目录，请重试。' });
    } finally { if (current()) this.setData({ patientFilterLoading: false }); }
  },
  selectFilterPatient(event) {
    const id = event.currentTarget.dataset.id;
    const selected = this.data.patientFilterRows.find(row => row.id === id);
    if (id && !selected) return;
    this.closePatientFilter();
    if (id === this.data.patientId) return;
    return this.setListFilter({ patientId: selected?.id || '', patientName: selected?.name || '' });
  },
  async openCreate() {
    if (this.data.createOpen || this.data.candidateLoading || this.data.saving) return;
    const generation = ++this._candidateGeneration;
    this._followupGeneration += 1;
    this._followupPatientId = '';
    this._followupRetryReset = true;
    const identityKey = this._identityKey;
    this.setData({ createOpen: true, candidateLoading: true, error: '', patientIndex: -1, referenceIndex: -1, formIndex: -1, followups: [], followupOptions: [{ id: '', description: '不关联随访' }], followupIndex: 0, followupLoading: false, followupError: '', followupSkip: 0, followupTotal: 0, followupHasMore: false });
    try {
      const page = await request(`/integrations/forms/fill-candidates?skip=0&limit=50${this.patientQuery()}`);
      if (generation !== this._candidateGeneration || !this.isCurrent(identityKey)) return;
      if (!page || !Array.isArray(page.patients)) throw new Error('可填报患者目录格式异常。');
      this.setData({ candidates: page.patients, candidateTotal: Number(page.total || 0), candidateSkip: (page.skip || 0) + page.patients.length, candidateLimit: page.limit || 50, candidateHasMore: (page.skip || 0) + page.patients.length < Number(page.total || 0) });
      const selected = this.data.patientId && page.patients.findIndex(patient => patient.patient_id === this.data.patientId);
      if (typeof selected === 'number' && selected >= 0) void this.onPatientChange({ detail: { value: selected } });
    } catch (error) {
      if (generation === this._candidateGeneration && this.isCurrent(identityKey)) this.setData({ createOpen: false, error: error.message || '无法读取已审核的患者和问卷关联。' });
    } finally { if (generation === this._candidateGeneration && this.isCurrent(identityKey)) this.setData({ candidateLoading: false }); }
  },
  async loadMoreCandidates() {
    if (!this.data.candidateHasMore || this.data.candidateLoading) return;
    const generation = ++this._candidateGeneration;
    const identityKey = this._identityKey;
    this.setData({ candidateLoading: true });
    try {
      const page = await request(`/integrations/forms/fill-candidates?skip=${this.data.candidateSkip}&limit=${this.data.candidateLimit}${this.patientQuery()}`);
      if (generation !== this._candidateGeneration || !this.isCurrent(identityKey)) return;
      if (!page || !Array.isArray(page.patients)) throw new Error('可填报患者目录格式异常。');
      this.setData({ candidates: this.data.candidates.concat(page.patients), candidateSkip: (page.skip || 0) + page.patients.length,
        candidateTotal: Number(page.total || 0), candidateHasMore: (page.skip || 0) + page.patients.length < Number(page.total || 0) });
    } catch (error) { if (generation === this._candidateGeneration && this.isCurrent(identityKey)) this.setData({ error: error.message || '无法加载更多可填报患者。' }); }
    finally { if (generation === this._candidateGeneration && this.isCurrent(identityKey)) this.setData({ candidateLoading: false }); }
  },
  closeCreate() {
    if (this.data.saving) return;
    this._candidateGeneration += 1;
    this._followupGeneration += 1;
    this._followupPatientId = '';
    this.setData({ createOpen: false, candidateLoading: false, followupLoading: false });
  },
  onPatientChange(event) {
    const patientIndex = Number(event.detail.value);
    const patient = this.data.candidates[patientIndex];
    const referenceOptions = (patient && Array.isArray(patient.references) ? patient.references : []).map((reference) => ({
      ...reference, display: `项目 ${reference.project_id} · 中心 ${reference.center_id} · 受试者 ${reference.subject_id}`,
    }));
    this.setData({ patientIndex, referenceIndex: -1, formIndex: -1, referenceOptions, formOptions: [], followups: [], followupOptions: [{ id: '', description: '不关联随访' }], followupIndex: 0 });
    return this.loadPatientFollowups(patient ? patient.patient_id : '');
  },
  onReferenceChange(event) {
    const referenceIndex = Number(event.detail.value);
    const patient = this.data.candidates[this.data.patientIndex];
    const reference = patient && patient.references[referenceIndex];
    const formOptions = (reference && Array.isArray(reference.forms) ? reference.forms : []).map((form) => ({
      ...form, display: `${form.title} · ${purposeLabels[form.purpose] || form.purpose} · 版本 ${form.version}`,
    }));
    this.setData({ referenceIndex, formIndex: -1, formOptions });
  },
  onFormChange(event) { this.setData({ formIndex: Number(event.detail.value) }); },
  onFollowupChange(event) { this.setData({ followupIndex: Number(event.detail.value) }); },
  async loadPatientFollowups(patientId, reset = true) {
    const generation = ++this._followupGeneration;
    this._followupPatientId = String(patientId || '');
    const identityKey = this._identityKey;
    if (!this._followupPatientId) {
      this._followupRetryReset = true;
      this.setData({ followups: [], followupOptions: [{ id: '', description: '不关联随访' }], followupIndex: 0, followupLoading: false, followupError: '', followupSkip: 0, followupTotal: 0, followupHasMore: false });
      return;
    }
    const skip = reset ? 0 : this.data.followupSkip;
    this._followupRetryReset = reset;
    this.setData({ followupLoading: true, followupError: '', ...(reset ? { followups: [], followupOptions: [{ id: '', description: '不关联随访' }], followupIndex: 0, followupSkip: 0, followupTotal: 0, followupHasMore: false } : {}) });
    try {
      const page = await request(`/health-records/followup-workbench?patient_id=${encodeURIComponent(this._followupPatientId)}&skip=${skip}&limit=50`);
      if (generation !== this._followupGeneration || !this.isCurrent(identityKey) || this._followupPatientId !== String(patientId)) return;
      if (!page || !Array.isArray(page.items)) throw new Error('随访列表格式异常。');
      const items = page.items.filter((row) => !['completed', 'canceled', 'cancelled'].includes(row.status));
      const followups = reset ? items : this.data.followups.concat(items.filter((item) => !this.data.followups.some((current) => current.id === item.id)));
      const pageSkip = Number.isInteger(page.skip) ? page.skip : skip;
      const followupSkip = pageSkip + page.items.length;
      const followupTotal = Number(page.total || 0);
      this.setData({ followups, followupOptions: [{ id: '', description: '不关联随访' }, ...followups.map((item) => ({ id: item.id, description: item.description || item.id, visit_code: item.visit_code }))],
        followupSkip, followupTotal, followupHasMore: followupSkip < followupTotal });
    } catch (error) {
      if (generation === this._followupGeneration && this.isCurrent(identityKey) && this._followupPatientId === String(patientId)) {
        this.setData({ followupError: error.message || '读取关联随访失败，请重试。' });
      }
    } finally {
      if (generation === this._followupGeneration && this.isCurrent(identityKey) && this._followupPatientId === String(patientId)) this.setData({ followupLoading: false });
    }
  },
  async loadMorePatientFollowups() {
    if (!this.data.followupHasMore || this.data.followupLoading || !this._followupPatientId) return;
    await this.loadPatientFollowups(this._followupPatientId, false);
  },
  async retryPatientFollowups() {
    if (this.data.followupLoading || !this._followupPatientId) return;
    await this.loadPatientFollowups(this._followupPatientId, this._followupRetryReset);
  },
  async createTask() {
    if (this.data.isAdmin && this.data.taskMode !== 'staff') return;
    const patient = this.data.candidates[this.data.patientIndex];
    const reference = patient && patient.references[this.data.referenceIndex];
    const form = reference && reference.forms[this.data.formIndex];
    if (!patient || !reference || !form || this.data.saving) return;
    if (!apiBaseUrl) return this.setData({ error: '尚未配置小程序 API 地址。' });
    const origin = apiOrigin(apiBaseUrl);
    if (!origin) return this.setData({ error: '填报任务需要 HTTPS 系统域名。' });
    const selectedFollowup = this.data.followupOptions[this.data.followupIndex];
    this.setData({ saving: true, error: '', message: '' });
    const identityKey = this._identityKey;
    try {
      const selfFill = this.data.taskMode === 'patient';
      const refs = { remote_project_id: reference.project_id, remote_center_id: reference.center_id,
        remote_subject_id: reference.subject_id, remote_questionnaire_id: form.form_id };
      await request(selfFill ? '/integrations/forms/patient-self/tasks' : '/integrations/forms/fill-tasks', { method: 'POST', data: {
        patient_id: patient.patient_id,
        ...refs,
        form_binding_id: form.binding_id,
        form_purpose: form.purpose,
        allowed_origin: origin,
        ...(selectedFollowup && selectedFollowup.id ? { followup_visit_id: selectedFollowup.id, ...(selectedFollowup.visit_code ? { visit_code: selectedFollowup.visit_code } : {}) } : {}),
      }, header: { 'content-type': 'application/json' } });
      if (!this.isCurrent(identityKey)) return;
      this.setData({ createOpen: false, message: selfFill ? '已分配患者本人填写。' : '已按已审核的患者和问卷关联创建任务。' });
      await this.loadTasks(true);
    } catch (error) {
      if (this.isCurrent(identityKey)) {
        if (error.statusCode === 401) this.clearState('登录已失效，请重新登录。');
        else this.setData({ createOpen: true, message: '', error: error.message || '创建问卷任务失败。' });
      }
    } finally { if (this.isCurrent(identityKey)) this.setData({ saving: false }); }
  },
  async launchTask(event) {
    const taskId = String(event.currentTarget.dataset.id || '');
    if (!taskId || this.data.saving) return;
    this.setData({ saving: true, error: '' });
    const identityKey = this._identityKey;
    try {
      const result = await request(`/integrations/forms/fill-tasks/${encodeURIComponent(taskId)}/launch`, { method: 'POST' });
      if (!this.isCurrent(identityKey)) return;
      if (result.taskId !== taskId || typeof result.webviewUrl !== 'string') throw new Error('小程序未收到受信任的填报入口。');
      if (!apiBaseUrl) throw new Error('尚未配置小程序 API 地址。');
      const launchUrl = trustedFormWebviewUrl(apiBaseUrl, result.webviewUrl, 'fill-tasks');
      if (!launchUrl) throw new Error('填报入口地址校验失败，请从任务列表重试。');
      wx.navigateTo({ url: `/pages/clinical/tasks/webview/index?url=${encodeURIComponent(launchUrl)}&taskId=${encodeURIComponent(taskId)}`,
        success: () => {
          if (this.isCurrent(identityKey)) this._returnedTaskId = taskId;
        },
        fail: () => {
          if (this.isCurrent(identityKey)) this.setData({ error: '无法打开问卷，请重试。' });
        },
      });
    } catch (error) {
      if (this.isCurrent(identityKey)) {
        if (error.statusCode === 401) this.clearState('登录已失效，请重新登录。');
        else this.setData({ error: error.message || '填报入口暂不可用。' });
      }
    } finally { if (this.isCurrent(identityKey)) this.setData({ saving: false }); }
  },
  async confirmTask(event) {
    return this.confirmStaffTask(String(event.currentTarget.dataset.id || ''));
  },
  async refreshReturnedStaffTask(taskId) {
    const identity = this._identityKey;
    if (!this.isCurrent(identity)) return;
    this.setData({ saving: true, error: '', message: '' });
    let task;
    try {
      task = await request(`/integrations/forms/fill-tasks/${encodeURIComponent(taskId)}`);
      if (!this.isCurrent(identity)) return;
      if (task?.id !== taskId) throw new Error('无法确认本次填报任务。');
    } catch (error) {
      if (this.isCurrent(identity)) this.setData({ error: error.message || '暂时无法核对本次提交。' });
      return;
    } finally {
      if (this.isCurrent(identity)) this.setData({ saving: false });
    }
    if (task.status !== 'confirmed' && task.remoteStatus === 'submitted') {
      return this.confirmStaffTask(taskId);
    }
    await this.loadTasks(true);
    if (!this.isCurrent(identity)) return;
    this.setData({ lastReceipt: this.data.tasks.some(row => row.id === task.id) ? null : taskReceipt(task),
      message: task.remoteQueryError ? '暂时无法核对源端状态，可稍后重新核实。' : '' });
  },
  async confirmStaffTask(taskId) {
    if (!taskId || this.data.saving || !this.isCurrent(this._identityKey)) return;
    this.setData({ saving: true, error: '', message: '' });
    const identityKey = this._identityKey;
    try {
      const result = await request(`/integrations/forms/fill-tasks/${encodeURIComponent(taskId)}/confirm`, { method: 'POST' });
      if (!this.isCurrent(identityKey)) return;
      if (result.status === 'confirmed') this.setData({ message: result.followupVisitId
        ? '已核实答卷，随访进入待医护审阅。' : '已核实答卷。' });
      else this.setData({ message: '远端尚未核实到已提交答卷，可继续填写后再核实。' });
      await this.loadTasks(true);
      if (this.isCurrent(identityKey)) {
        this.setData({ lastReceipt: this.data.tasks.some(row => row.id === taskId) ? null : taskReceipt(result) });
      }
    } catch (error) {
      if (this.isCurrent(identityKey)) {
        if (error.statusCode === 401) this.clearState('登录已失效，请重新登录。');
        else this.setData({ error: error.message || '核实失败；请确认远端答卷状态。' });
      }
    } finally { if (this.isCurrent(identityKey)) this.setData({ saving: false }); }
  },
  cancelTask(event) {
    const taskId = String(event.currentTarget.dataset.id || ''), identityKey = this._identityKey;
    if (!taskId || this.data.saving) return;
    showDecision(wx, this.data.theme, { title: '取消问卷任务', content: '确认取消？源端会话会同步作废，已核实提交的任务不能取消。',
      destructive: true, confirmText: '确认取消', cancelText: '返回', success: (result) => { if (result.confirm && this.isCurrent(identityKey)) this.performCancel(taskId); } });
  },
  revokePatientTask(event) {
    const taskId = String(event.currentTarget.dataset.id || ''), identityKey = this._identityKey;
    if (!taskId || this.data.saving || !this.isCurrent(identityKey)) return;
    showDecision(wx, this.data.theme, { title: '取消患者问卷', destructive: true, confirmText: '取消分配', content: '确认取消分配？患者将不能继续填写。', success: async result => {
      if (!result.confirm || !this.isCurrent(identityKey)) return;
      this.setData({ saving: true, error: '' });
      try {
        await request(`/integrations/forms/patient-self/tasks/${encodeURIComponent(taskId)}/revoke`, { method: 'POST', data: { reason: '医护取消分配' } });
        if (this.isCurrent(identityKey)) { this.setData({ message: '取消请求已处理。' }); await this.loadTasks(true); }
      } catch (error) { if (this.isCurrent(identityKey)) this.setData({ error: error.message || '取消失败，请重试。' }); }
      finally { if (this.isCurrent(identityKey)) this.setData({ saving: false }); }
    } });
  },
  async refreshPatientTask(event) {
    const taskId = String(event.currentTarget.dataset.id || ''), identityKey = this._identityKey;
    if (!taskId || this.data.saving || !this.isCurrent(identityKey)) return;
    this.setData({ saving: true, error: '' });
    try {
      await request(`/integrations/forms/patient-self/tasks/${encodeURIComponent(taskId)}`);
      if (this.isCurrent(identityKey)) { this.setData({ message: '已核实源端提交状态。' }); await this.loadTasks(true); }
    } catch (error) { if (this.isCurrent(identityKey)) this.setData({ error: error.message || '核实状态失败。' }); }
    finally { if (this.isCurrent(identityKey)) this.setData({ saving: false }); }
  },
  async confirmPatientTask(event) {
    const taskId = String(event.currentTarget.dataset.id || ''), identityKey = this._identityKey;
    if (!taskId || this.data.saving || !this.isCurrent(identityKey)) return;
    this.setData({ saving: true, error: '' });
    try {
      const result = await request(`/integrations/forms/patient-self/tasks/${encodeURIComponent(taskId)}/confirm`, { method: 'POST' });
      if (!this.isCurrent(identityKey)) return;
      this.setData({ message: result.followupVisitId ? '患者答卷已核验，请到随访记录中审阅。' : '患者答卷已核验。' });
      await this.loadTasks(true);
      if (this.isCurrent(identityKey)) {
        this.setData({ lastReceipt: this.data.tasks.some(row => row.id === taskId) ? null : taskReceipt(result) });
      }
    } catch (error) { if (this.isCurrent(identityKey)) this.setData({ error: error.message || '答卷核验失败，请重试。' }); }
    finally { if (this.isCurrent(identityKey)) this.setData({ saving: false }); }
  },
  async performCancel(taskId) {
    this.setData({ saving: true, error: '' });
    const identityKey = this._identityKey;
    try {
      await request(`/integrations/forms/fill-tasks/${encodeURIComponent(taskId)}/cancel`, { method: 'POST' });
      if (!this.isCurrent(identityKey)) return;
      this.setData({ message: '任务已取消，源端会话已作废。' });
      await this.loadTasks(true);
    } catch (error) {
      if (this.isCurrent(identityKey)) {
        if (error.statusCode === 401) this.clearState('登录已失效，请重新登录。');
        else this.setData({ error: error.message || '取消任务失败。' });
      }
    } finally { if (this.isCurrent(identityKey)) this.setData({ saving: false }); }
  },
  closeWebview() { this.setData({ webviewUrl: '' }); wx.navigateBack(); },
  openTasks() { wx.navigateTo({ url: '/pages/clinical/tasks/index' }); },
});
