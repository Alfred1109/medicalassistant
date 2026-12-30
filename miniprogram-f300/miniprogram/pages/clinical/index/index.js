const { localRecordTime } = require('../../../utils/recordTime');
const { showDecision } = require('../../../utils/decision');
const { request, getSession } = require('../../../services/api');
const { patientSelfSnapshotDigest } = require('../../../utils/reviewEvidence');
const { openCapture, attachTab, restoreTab } = require('../../../services/navigation');
const { webAppUrl } = require('../../../services/webNavigation');
const { apiBaseUrl } = require('../../../config');
const {
  validObjectId, matchesFollowupReview,
  VITAL_LABELS: vitalLabels,
  ROLE_LABELS,
  FOLLOWUP_TYPES: followupTypes,
  FOLLOWUP_ACTIONS: followupActions,
  followupManagementActions,
} = require('../../../shared/contracts');

const PATIENT_PAGE_SIZE = 100;
const WORKBENCH_PREVIEW_SIZE = 3;
const ALERTS_PATH = '/health/alerts/alerts';
let followupSequence = 0;
const followupRequestId = () => `followup-${Date.now()}-${++followupSequence}-${Math.random().toString(36).slice(2, 12)}`;
const alertStatusLabels = { active: '待处置', resolved: '已解决', ignored: '已忽略' };
const emptyCareWork = {
  trainingQueue: [], trainingQueueLoading: false, trainingQueueError: '', trainingSkip: 0, trainingHasMore: false,
  preparationOpen: false, preparationItems: [], preparationLoading: false, preparationError: '', preparationSkip: 0, preparationTotal: null, preparationHasMore: false,
  healthAlerts: [], alertsLoading: false, alertsError: '', alertStatus: 'active', alertsSkip: 0, alertsHasMore: false,
    selectedAlert: null, alertNote: '', alertSaving: false, alertDispositionError: '',
};
const roleLabels = { doctor: ROLE_LABELS.doctor, health_manager: ROLE_LABELS.health_manager };
const preparationLabels = { intake: '核对入组资料', chart: '录入病历', assess: '开始初评', create: '创建康复方案', draft: '核对方案草稿' };
const validRouteId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
function preparationWebPath(item, role) {
  if (!validRouteId(item?.patient_id) || !Object.prototype.hasOwnProperty.call(preparationLabels, item.step)) return '';
  const patient = encodeURIComponent(item.patient_id);
  const prefix = role === 'health_manager' ? '/app/health-manager' : '/app/doctor';
  if (item.step === 'intake') return role === 'doctor' ? `${prefix}/clinical?patientId=${patient}&action=intake` : '';
  if (item.step === 'chart') return `${prefix}/health-records/${patient}?entry=chart`;
  if (item.step === 'assess') return `${prefix}/icf?patientId=${patient}`;
  if (item.step === 'draft' && !validRouteId(item.plan_id)) return '';
  return `/app/rehab-plans?patientId=${patient}${item.step === 'create' ? '&create=1' : '&planId=' + encodeURIComponent(item.plan_id)}`;
}
const statusLabels = {
  pending_schedule: '待安排', scheduled: '待随访', awaiting_fill: '待填写', in_review: '待审阅', completed: '已完成',
  overdue: '逾期', lost: '已失访', canceled: '已取消', cancelled: '已取消', missed: '未到访', rescheduled: '已改期',
};
const appointmentLabels = { confirmed: '患者已确认参加', reschedule_requested: '患者申请改期',
  reschedule_accepted: '已同意患者改期', reschedule_declined: '已保留原安排' };
// Visit times, the date picker and the existing scheduling form all use UTC+08.
const clinicDay = (at = Date.now()) => new Date(at + 8 * 3600000).toISOString().slice(0, 10);
function visitInterval(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
  const start = Date.parse(day + 'T00:00:00+08:00');
  if (!Number.isFinite(start) || clinicDay(start) !== day) return '';
  return '&start_date=' + encodeURIComponent(new Date(start).toISOString())
    + '&end_date=' + encodeURIComponent(new Date(start + 86400000).toISOString()) + '&sort_order=asc';
}
const followupFilters = [{ label: '全部状态', status: '' },
  ...['pending_schedule', 'scheduled', 'awaiting_fill', 'in_review', 'completed', 'overdue', 'lost', 'canceled', 'rescheduled', 'missed']
    .map(status => ({ label: statusLabels[status], status })),
  { label: '随访待办', status: 'pending_queue' }];
const emptyManagement = { managementTarget: null, managementAction: '', managementReason: '',
  managementDate: '', managementTime: '', managementMinDate: '', managementError: '', managementStale: false };

function dispositionReason(item) {
  const metadata = item.metadata;
  switch (item.status) {
    case 'overdue': return metadata?.overdue?.reason || '';
    case 'lost': return metadata?.lost?.reason || '';
    case 'awaiting_fill': return metadata?.lost?.restore_reason || '';
    default: return '';
  }
}

const valueText = (value, fallback = '未记录') => value === undefined || value === null || value === '' ? fallback : String(value);
const errorText = (error, fallback) => error && error.message ? error.message : fallback;
const formatDate = value => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '时间未记录';
};
const lineText = (value) => {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value !== 'object') return String(value);
  return Object.entries(value).map(([key, item]) => `${key}：${typeof item === 'object' && item !== null ? JSON.stringify(item) : valueText(item, '')}`).filter(Boolean).join('；');
};
const patientSuffix = id => id ? '尾号 ' + String(id).slice(-4) : '';
function vitalSummary(rows, patientId) {
  if (!Array.isArray(rows) || rows.some(row => row?.patient_id !== patientId)) {
    throw new Error('无法核对生命体征所属患者，请重新读取。');
  }
  // The provider returns the most recent 100 observations in descending order.
  const types = new Set();
  const vitalRows = rows.map(row => {
    const payload = row.data_content || row.data || {};
    const type = payload.type || payload.vital_type || '';
    const name = Object.prototype.hasOwnProperty.call(vitalLabels, type) ? vitalLabels[type] : type || '体征记录';
    const flags = row.metadata?.quality_flags;
    const quality = flags == null ? '' : Array.isArray(flags)
      ? flags.map(flag => typeof flag === 'string' && flag ? flag : '无法识别的质量标记').join('、')
      : '无法识别的质量标记';
    const latest = !types.has(type) && types.size < 3;
    types.add(type);
    return { latest, display: [name, lineText(payload.value) || '未记录', payload.unit].filter(Boolean).join(' '),
      origin:row.source === 'device' ? (row.metadata?.measurement_source === 'veepoo_wechat' ? '手表' : '设备') : '',
      date: localRecordTime(row.recorded_at) || '时间未记录', quality };
  });
  return { vitalRows, hasMoreVitals: vitalRows.some(row => !row.latest) };
}
const assignedPatientsPath = role => role === 'doctor' ? '/doctors/patients' : '/health-managers/patients';
const formatAlert = (alert, patientName = alert.patient_name) => ({
  ...alert, patientName: valueText(patientName, alert.patient_id ? '患者编号 ' + alert.patient_id : '患者身份未返回'),
  metricLabel: alert.test_name || vitalLabels[alert.vital_type] || alert.vital_type || '健康指标',
  dateLabel: formatDate(alert.recorded_at), valueLabel: lineText(alert.value),
  statusLabel: alertStatusLabels[alert.status], resolvedDateLabel: formatDate(alert.resolved_at),
});
const historyRows = (values) => (Array.isArray(values) ? values : []).map((item) => ({ display: lineText(item) }));

Page({
  data: {
    roleLabel: '', actorName: '', actorId: '', patients: [], patientKeyword: '', patientSearchPending: false,
    patientSkip: 0, patientHasMore: false, selectedPatientId: '', selectedPatientName: '',
    patientLoading: false, detailLoading: false, busy: false, error: '', message: '',
    healthRecord: null, followups: [], hasMore: false, skip: 0, limit: 50,
    viewMode: 'patients', overviewLoading: false, overviewItems: [], overviewSkip: 0, overviewHasMore: false, overviewTotal: null,
    followupFilters, followupFilterIndex: 0, visitDay: '',
    ...emptyCareWork,
    alertLinkLoading: false,
    chooseForSchedule: false, chooseForCapture: false, chooseForTraining: false,
    detailTab: 'record', returnView: '',
    typeOptions: followupTypes, typeIndex: 0, createOpen: false, scheduledDate: '', scheduledTime: '09:00',
    description: '', completionTarget: null, completionResult: '', completionNotes: '', completionAnswers: [],
    reviewTarget: null, reviewComment: '', reviewLoading: false, reviewUncertain: false, reviewEvidenceRows: [], reviewEvidenceError: '', reevaluateTarget: null, reevaluateDate: '', reevaluateReason: '',
    appointmentTarget: null, appointmentNote: '',
    ...emptyManagement,
  },
  onLoad(options = this.options) {
    this._patientsGeneration = 0;
    this._patientGeneration = 0;
    this._overviewGeneration = 0;
    this._reviewGeneration = 0;
    this._careWorkGeneration = 0;
    this._alertsGeneration = 0;
    const requestedView = options?.view;
    if (requestedView === 'detail') {
      this.setView({ viewMode: 'patients', detailPage: true });
      if (!this.syncIdentity()) return;
      const channel = this.getOpenerEventChannel?.();
      if (!channel?.on) return this.setData({ error: '请从患者目录重新进入。' });
      channel.on('patient', ({ identity, id, name, source, tab, alert }) => {
        if (!id || !this.isCurrentIdentity(identity)) return;
        if (alert) return this.showAlert(alert, source);
        this.setView({ selectedPatientId: id, selectedPatientName: name, detailTab: tab, returnView: source });
        this.loadPatientDetail(true);
      });
      return;
    }
    const fromAlertLink = options?.alertId !== undefined;
    const viewMode = fromAlertLink ? 'alert' : ['workbench', 'followups', 'discover', 'training'].includes(requestedView) ? requestedView : 'patients';
    if (!fromAlertLink && !options?.intent && ['workbench', 'patients', 'discover'].includes(viewMode)) {
      attachTab?.(this, getSession(), viewMode);
    }
    this.setView({ viewMode });
    if (!this.syncIdentity(viewMode === 'patients' ? options?.intent : viewMode === 'followups' && options?.queue === 'pending' ? 'pending' : undefined) || !fromAlertLink) return;
    if (!validObjectId(options.alertId)) return this.setData({ error: '预警入口无效，请从消息列表重新打开。' });
    this._alertLink = options.alertId;
    return this.loadAlertLink();
  },
  pushPatient(id, name, tab, alert) {
    if (this._openingDetail) return;
    const payload = { identity: this._identityKey, id, name, source: this.data.viewMode, tab, alert };
    this._openingDetail = true;
    wx.navigateTo({
      url: '/pages/clinical/index/index?view=detail',
      success: ({ eventChannel }) => eventChannel.emit('patient', payload),
      fail: () => this.setData({ error: '无法打开患者详情，请重试。' }),
      complete: () => { this._openingDetail = false; },
    });
  },
  onReady() {
    this._tabReady = true;
    if (this.data.viewMode === 'discover' || this._listReady) restoreTab?.(this);
  },
  onReachBottom() {
    if (this.data.selectedPatientId || this.data.error || this.data.busy) return;
    if (this.data.viewMode === 'patients' && this.data.patientHasMore) return this.loadMorePatients();
    if (this.data.viewMode === 'followups' && this.data.overviewHasMore) return this.loadMoreOverview();
  },
  navigationState() {
    if (this.data.alertSaving || this.data.busy) return 'pending';
    if (this.data.alertNote?.trim() || (this.data.createOpen && (this.data.description?.trim() || this._followupAttempt?.uncertain))) return 'draft';
  },
  guardClinicalBack(active) {
    if (!!this._clinicalBackGuarded === active) return;
    this._clinicalBackGuarded = active;
    if (active) wx.enableAlertBeforeUnload?.({ message: '内容尚未保存，离开后本次填写会丢失。' });
    else wx.disableAlertBeforeUnload?.();
  },
  onHide() { this._visible = false; this.guardClinicalBack(false); },
  onUnload() {
    this.guardClinicalBack(false);
    this._visible = false;
    this._patientsGeneration += 1;
    this._patientGeneration += 1;
    this._overviewGeneration += 1;
    this._reviewGeneration += 1;
    this._reviewScope = null;
    this._careWorkGeneration += 1;
    this._alertsGeneration += 1;
    this._alertLink = '';
    this._identityKey = '';
  },
  onPullDownRefresh() { this.refresh().finally(() => wx.stopPullDownRefresh()); },
  onPageScroll(event) {
    if (this._tab && !this.data.selectedPatientId && !this.data.chooseForSchedule) this._tab.scrollTop = event.scrollTop;
    if (!this.data.selectedPatientId && this.data.viewMode === 'patients') this._patientScrollTop = event.scrollTop;
    if (!this.data.selectedPatientId && ['workbench', 'followups', 'discover'].includes(this.data.viewMode)) this._overviewScrollTop = event.scrollTop;
  },
  onSelectTopLevel() {
    if (this.data.selectedPatientId || this.data.chooseForSchedule || this.data.chooseForCapture || this.data.chooseForTraining) this.backToPatients();
  },
  setView(patch, callback) {
    if ('selectedPatientId' in patch) {
      patch.selectedSuffix = patientSuffix(patch.selectedPatientId);
      patch.assessmentRows = [];
    }
    this.setData(patch, callback);
    this.syncNavigationTitle();
  },
  syncNavigationTitle() {
    if (!this._visible) return;
    const { viewMode, selectedPatientId, chooseForCapture, chooseForSchedule } = this.data;
    const title = viewMode === 'alert' ? '健康预警'
      : selectedPatientId ? '患者详情'
      : this.data.chooseForTraining ? '选择训练患者'
      : chooseForCapture ? '选择采集对象'
      : chooseForSchedule ? '选择随访对象'
      : viewMode === 'workbench' ? '工作台'
      : viewMode === 'discover' ? '发现'
      : viewMode === 'training' ? (this.data.sessionRole === 'doctor' ? '训练核验' : '指导训练')
      : viewMode === 'followups' ? '随访记录' : '患者';
    wx.setNavigationBarTitle?.({ title });
  },
  onShow() {
    this._visible = true;
    this.syncNavigationTitle();
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    if (!this.identityFrom(getSession()) || this.identityFrom(getSession()).key !== this._identityKey) { this.syncIdentity(); return; }
    this.guardClinicalBack(this.navigationState() === 'draft');
    if (this.data.viewMode === 'training') return this.loadTrainingQueue();
    if (this.data.selectedPatientId && this.data.detailTab === 'record' && !this.data.healthRecord && !this.data.detailLoading && !this.data.busy) this.loadPatientDetail(true);
    else if (['workbench', 'followups'].includes(this.data.viewMode) && !this.data.overviewLoading && !this.data.busy) this.loadFollowupOverview(true);
    if (this.data.viewMode === 'workbench' && !this.data.selectedPatientId) {
      this.loadCareWork();
      if (this.data.preparationOpen) this.loadPreparation();
    }
  },
  identityFrom(session) {
    const user = session && session.user;
    if (!session || !session.identityConfirmed || !user || !['doctor', 'health_manager'].includes(session.role)) return null;
    const actorId = String(user.id || user.actor_id || '');
    const sessionId = String(session.sessionId || '');
    const actorName = String(user.display_name || user.full_name || user.name || '').trim();
    return actorId ? { actorId, actorName, role: session.role, sessionId, key: `${session.role}:${actorId}:${sessionId}` } : null;
  },
  isCurrentIdentity(identityKey = this._identityKey) {
    const identity = this.identityFrom(getSession());
    return !!identity && identity.key === identityKey && this._identityKey === identityKey;
  },
  reconcileIdentity(identityKey = this._identityKey) {
    if (this.isCurrentIdentity(identityKey)) return true;
    this.syncIdentity();
    return false;
  },
  clearSensitiveState(message) {
    this._patientsGeneration += 1;
    this._patientGeneration += 1;
    this._overviewGeneration += 1;
    this._reviewGeneration += 1;
    this._reviewScope = null;
    this._careWorkGeneration += 1;
    this._alertsGeneration += 1;
    this._alertLink = '';
    this._alertAttempt = null;
    this._alertLeavePrompt = false;
    this._createLeavePrompt = false;
    this._followupAttempt = null;
    this.guardClinicalBack(false);
    this._overviewNeedsRefresh = false;
    this._patientScrollTop = 0;
    this._overviewScrollTop = 0;
    this._identityKey = '';
    this.setView({
      actorId: '', sessionRole: '', roleLabel: '', actorName: '', patients: [], patientKeyword: '', patientSearchPending: false,
      patientSkip: 0, patientHasMore: false, selectedPatientId: '', selectedPatientName: '',
      healthRecord: null, followups: [], overviewItems: [], skip: 0, overviewSkip: 0, hasMore: false, overviewHasMore: false,
      patientLoading: false, detailLoading: false, overviewLoading: false, busy: false,
      ...emptyCareWork, alertLinkLoading: false,
      createOpen: false, completionTarget: null, reviewTarget: null, reviewLoading: false, reviewUncertain: false, reviewEvidenceRows: [], reviewEvidenceError: '', reevaluateTarget: null, overviewTotal: null,
      appointmentTarget: null, appointmentNote: '', followupFilterIndex: 0, visitDay: '', ...emptyManagement,
      completionAnswers: [], completionResult: '', completionNotes: '', reviewComment: '', description: '',
      chooseForSchedule: false, chooseForCapture: false, chooseForTraining: false, detailTab: 'record', returnView: '',
      error: message || '登录已失效，请重新登录后查看患者信息。', message: '',
    });
  },
  syncIdentity(intent) {
    const identity = this.identityFrom(getSession());
    if (!identity) { this.clearSensitiveState('请先使用已确认的医生或康复治疗师账号登录。'); return false; }
    if (identity.key !== this._identityKey) {
      this.clearSensitiveState('账号已切换，已清除上一账号的患者资料。');
      this._identityKey = identity.key;
      this.setView({ roleLabel: roleLabels[identity.role], actorName: identity.actorName, actorId: identity.actorId, sessionRole: identity.role,
        followupFilterIndex: intent === 'pending' ? followupFilters.findIndex(item => item.status === 'pending_queue') : 0,
        chooseForCapture: intent === 'device', chooseForTraining: intent === 'training' && identity.role === 'health_manager', error: '' });
      if (this.data.viewMode === 'patients' && !this.data.detailPage) {
        if (this._tabSession === getSession() && this._tab?.keyword) this.setData({ patientKeyword: this._tab.keyword });
        this.loadPatients(true);
      }
      if (['workbench', 'followups'].includes(this.data.viewMode)) this.loadFollowupOverview(true);
      if (this.data.viewMode === 'workbench') this.loadCareWork();
    }
    return true;
  },
  async refresh() {
    if (this.data.viewMode === 'training') return this.loadTrainingQueue();
    if (this.data.viewMode === 'workbench' && !this.data.selectedPatientId) await Promise.all([this.loadFollowupOverview(true), this.loadCareWork(), ...(this.data.preparationOpen ? [this.loadPreparation()] : [])]);
    else if (this.data.viewMode === 'followups' && !this.data.selectedPatientId) await this.loadFollowupOverview(true);
    else if (this.data.selectedPatientId) await Promise.all([
      this.loadPatientDetail(true), this.refreshSelectedAlert(),
    ]);
    else if (this.data.viewMode === 'alert') await this.loadAlertLink();
    else if (this.data.viewMode === 'patients') await this.loadPatients(true);
    else if (this.data.viewMode !== 'discover') await this.loadFollowupOverview(true);
  },
  async loadPatients(reset = false) {
    if (this.data.patientLoading || this.data.patientSearchPending) return;
    if (!this.reconcileIdentity()) return;
    const generation = ++this._patientsGeneration;
    const identityKey = this._identityKey;
    const skip = reset ? 0 : this.data.patientSkip;
    const keyword = this.data.patientKeyword.trim();
    this.setData({ patientLoading: true, error: '' });
    try {
      const route = assignedPatientsPath(this.data.sessionRole);
      const query = keyword ? `&q=${encodeURIComponent(keyword)}` : '';
      // Re-read only the pages previously visited. Do not cache patient rows.
      const until = reset && this._restoreTop ? this._tab?.loaded : 0;
      const rows = [];
      let more;
      do {
        const batch = await request(`${route}?skip=${skip + rows.length}&limit=${PATIENT_PAGE_SIZE}${query}`);
        if (generation !== this._patientsGeneration || !this.reconcileIdentity(identityKey)) return;
        if (!Array.isArray(batch)) throw new Error('患者目录响应格式异常。');
        rows.push(...batch);
        more = batch.length === PATIENT_PAGE_SIZE;
      } while (more && rows.length < until);
      const patients = rows.map((row) => ({
        id: String(row.id || row._id || row.patient_id || ''),
        suffix: patientSuffix(row.id || row._id || row.patient_id),
        name: valueText(row.name, '未命名患者'),
        diagnosis: valueText(row.diagnosis || row.primary_diagnosis, ''),
      })).filter((row) => row.id);
      const all = Array.from(new Map((reset ? patients : this.data.patients.concat(patients)).map(row => [row.id, row])).values());
      if (this._tab) this._tab.loaded = skip + rows.length;
      this._listReady = true;
      this.setData({ patients: all, patientSkip: skip + rows.length, patientHasMore: more },
        () => restoreTab?.(this));
    } catch (error) {
      if (generation === this._patientsGeneration && this.reconcileIdentity(identityKey)) {
        if (error.statusCode === 401) this.clearSensitiveState('登录已失效，请重新登录后查看患者信息。');
        else this.setData({ error: errorText(error, '患者目录加载失败。') });
      }
    } finally { if (generation === this._patientsGeneration && this.isCurrentIdentity(identityKey)) this.setData({ patientLoading: false }); }
  },
  onPatientSearch(event) {
    const patientKeyword = String(event.detail.value || '').slice(0, 100);
    if (this._tab) this._tab.keyword = patientKeyword;
    if (patientKeyword.trim() === this.data.patientKeyword.trim()) {
      this.setData({ patientKeyword });
      return;
    }
    this._patientsGeneration += 1;
    this._restoreTop = 0;
    if (this._tab) Object.assign(this._tab, { loaded: 0, scrollTop: 0 });
    this.setData({ patientKeyword, patientSearchPending: true, patients: [], patientSkip: 0, patientHasMore: false, patientLoading: false, error: '' });
  },
  searchPatients() {
    if (!this.reconcileIdentity()) return;
    this.setData({ patientSearchPending: false });
    return this.loadPatients(true);
  },
  async loadMorePatients() { await this.loadPatients(false); },
  async selectPatient(event) {
    const identityKey = this._identityKey;
    const patientId = String(event.currentTarget.dataset.id || '');
    if (!patientId || patientId === this.data.selectedPatientId || !this.reconcileIdentity(identityKey)) return;
    const patient = this.data.patients.find((item) => item.id === patientId);
    if (!patient) return;
    if (this.data.chooseForTraining) return this.openPatientTraining(patientId, patient.name, 'home');
    if (this.data.chooseForCapture) {
      openCapture(patientId);
      return;
    }
    if (this.data.chooseForSchedule) {
      const confirmed = await new Promise((resolve) => showDecision(wx, this.data.theme, {
        title: '确认随访对象', content: `将为${patient ? patient.name + '（' + patientSuffix(patientId) + '）' : '该患者'}安排随访。`,
        confirmText: '继续安排', cancelText: '重新选择', success: (result) => resolve(!!result.confirm), fail: () => resolve(false),
      }));
      if (!confirmed || !this.reconcileIdentity(identityKey)) return;
      this.closeReview();
      this.setView({ selectedPatientId: patientId, selectedPatientName: patient.name, chooseForSchedule: false, viewMode: 'patients', detailTab: 'followups' },
        () => wx.pageScrollTo?.({ scrollTop: 0, duration: 0 }));
      this.openCreate();
      return this.loadPatientDetail(true);
    }
    if (this.getOpenerEventChannel) return this.pushPatient(patientId, patient.name, 'record');
    this.closeReview();
    this._patientGeneration += 1;
    this.setView({ selectedPatientId: patientId, selectedPatientName: patient.name, detailTab: 'record',
      skip: 0, followups: [], healthRecord: null, detailLoading: false, error: '', message: '' },
    () => wx.pageScrollTo?.({ scrollTop: 0, duration: 0 }));
    await this.loadPatientDetail(true);
  },
  async loadFollowupOverview(reset = false) {
    if (this.data.overviewLoading) return;
    if (!this.reconcileIdentity()) return;
    const generation = ++this._overviewGeneration;
    const identityKey = this._identityKey;
    const skip = reset ? 0 : this.data.overviewSkip;
    const workbench = this.data.viewMode === 'workbench';
    this.setData({ overviewLoading: true, error: '' });
    try {
      const pending = workbench || followupFilters[this.data.followupFilterIndex].status === 'pending_queue';
      const statuses = pending ? '&status=awaiting_fill&status=in_review&status=overdue&include_appointment_requests=true' + (this.data.visitDay && !workbench ? '' : '&sort_order=asc')
        : (followupFilters[this.data.followupFilterIndex].status ? '&status=' + followupFilters[this.data.followupFilterIndex].status : '');
      const interval = workbench ? '' : visitInterval(this.data.visitDay);
      const page = await request(`/health-records/followup-workbench?skip=${skip}&limit=${workbench ? WORKBENCH_PREVIEW_SIZE : 50}${statuses}${interval}`);
      if (generation !== this._overviewGeneration || !this.reconcileIdentity(identityKey)) return;
      if (!Array.isArray(page?.items) || !Number.isSafeInteger(page.total) || page.total < 0) throw new Error('随访列表响应格式异常。');
      const rows = page.items.map((item) => ({ ...this.formatFollowup(item), patientName: valueText(item.patient_name, '患者'), patientId: String(item.patient_id || '') }));
      this.setData({
        overviewItems: reset ? rows : this.data.overviewItems.concat(rows),
        overviewSkip: skip + rows.length,
        overviewHasMore: rows.length > 0 && skip + rows.length < page.total,
        overviewTotal: page.total,
      }, () => {
        if (workbench) { this._listReady = true; restoreTab?.(this); }
      });
    } catch (error) {
      if (generation === this._overviewGeneration && this.reconcileIdentity(identityKey)) {
        if (error.statusCode === 401) this.clearSensitiveState('登录已失效，请重新登录后查看患者信息。');
        else this.setData({ error: errorText(error, '随访工作台加载失败。') });
      }
    }
    finally { if (generation === this._overviewGeneration && this.isCurrentIdentity(identityKey)) this.setData({ overviewLoading: false }); }
  },
  async refreshFollowups() {
    if (this.data.returnView) this._overviewNeedsRefresh = true;
    // Discard any in-flight list request that could have read the pre-mutation state.
    this._overviewGeneration += 1;
    this._patientGeneration += 1;
    this.setData({ overviewLoading: false, detailLoading: false });
    await this.refresh();
  },
  chooseQueueStatus(event) {
    const status = event.currentTarget.dataset.status;
    const value = followupFilters.findIndex(item => item.status === status);
    if (value >= 0) return this.selectFollowupStatus({ detail: { value } });
  },
  selectFollowupStatus(event) {
    const followupFilterIndex = Number(event.detail.value);
    if (!followupFilters[followupFilterIndex] || followupFilterIndex === this.data.followupFilterIndex) return;
    return this.changeVisitScope({followupFilterIndex});
  },
  chooseVisitDay(event) {
    const action = event.currentTarget.dataset.action;
    const visitDay = action === 'today' ? clinicDay() : action === 'clear' ? '' : event.detail.value;
    if ((action !== 'clear' && !visitInterval(visitDay)) || visitDay === this.data.visitDay) return;
    return this.changeVisitScope({visitDay});
  },
  changeVisitScope(scope) {
    if (this.data.viewMode !== 'followups' || this.data.busy || !this.reconcileIdentity()) return;
    this._overviewGeneration += 1;
    this.closeReview();
    this.setData({ ...scope, overviewLoading: false, overviewItems: [], overviewSkip: 0, overviewHasMore: false, overviewTotal: null });
    return this.loadFollowupOverview(true);
  },
  async loadMoreOverview() { await this.loadFollowupOverview(false); },
  async loadCareWork() {
    await Promise.all([this.loadTrainingQueue(), this.loadAlerts()]);
    if (!this._visible || this.data.overviewLoading) return;
    this._listReady = true;
    restoreTab?.(this);
  },
  togglePreparation() {
    if (!this.reconcileIdentity()) return;
    const open = !this.data.preparationOpen;
    this.setData({ preparationOpen: open });
    if (open && this.data.preparationTotal === null && !this.data.preparationLoading) return this.loadPreparation();
  },
  async loadPreparation(more = false) {
    if (this.data.preparationLoading || !this.isCurrentIdentity() || (more && !this.data.preparationHasMore)) return;
    const generation = this._careWorkGeneration;
    const identityKey = this._identityKey;
    const skip = more ? this.data.preparationSkip : 0;
    this.setData({ preparationLoading: true, preparationError: '' });
    try {
      const result = await request(`/rehabilitation/reports/preparation?skip=${skip}&limit=${WORKBENCH_PREVIEW_SIZE}`);
      if (generation !== this._careWorkGeneration || !this.reconcileIdentity(identityKey)) return;
      if (!Array.isArray(result?.items) || !Number.isSafeInteger(result.total) || result.items.length > WORKBENCH_PREVIEW_SIZE
          || result.total < skip + result.items.length || (!result.items.length && skip < result.total)
          || result.items.some(item => !preparationWebPath(item, this.data.sessionRole))) throw new Error('方案准备事项格式异常。');
      const rows = result.items.map(item => ({ ...item, stepLabel: preparationLabels[item.step] }));
      const previous = more ? this.data.preparationItems : [];
      const preparationItems = [...new Map(previous.concat(rows).map(row => [row.patient_id + ':' + row.step + ':' + (row.plan_id || ''), row])).values()];
      this.setData({ preparationItems, preparationSkip: skip + rows.length, preparationTotal: result.total,
        preparationHasMore: rows.length > 0 && skip + rows.length < result.total });
    } catch (error) {
      if (generation === this._careWorkGeneration && this.reconcileIdentity(identityKey)) this.setData({ preparationError: errorText(error, '方案准备事项暂时无法读取。') });
    } finally {
      if (generation === this._careWorkGeneration && this.isCurrentIdentity(identityKey)) this.setData({ preparationLoading: false });
    }
  },
  loadMorePreparation() { return this.loadPreparation(true); },
  retryPreparation() { return this.loadPreparation(false); },
  copyPreparationLink(event) {
    if (!this.reconcileIdentity()) return;
    const item = this.data.preparationItems[Number(event.currentTarget.dataset.index)];
    const path = preparationWebPath(item, this.data.sessionRole);
    const url = path && webAppUrl(apiBaseUrl, path);
    if (!url || typeof wx.setClipboardData !== 'function') return wx.showToast({ title: '无法生成电脑端链接', icon: 'none' });
    wx.setClipboardData({ data: url, success: () => wx.showToast({ title: '已复制，请在电脑端登录', icon: 'none' }) });
  },
  async loadTrainingQueue(more = false) {
    if (this.data.trainingQueueLoading || !this.isCurrentIdentity() || (more && !this.data.trainingHasMore)) return;
    const generation = this._careWorkGeneration;
    const identityKey = this._identityKey;
    const skip = more ? this.data.trainingSkip : 0;
    this.setData({ trainingQueueLoading: true, trainingQueueError: '' });
    try {
      const result = await request(`/rehabilitation/plans/training-review-queue?skip=${skip}&limit=${WORKBENCH_PREVIEW_SIZE}`);
      if (generation !== this._careWorkGeneration || !this.reconcileIdentity(identityKey)) return;
      if (!Array.isArray(result?.items) || !Number.isSafeInteger(result.total) || result.total < 0) {
        throw new Error('训练待核验列表格式异常。');
      }
      const rows = result.items.map(task => ({ ...task, dateLabel: formatDate(task.performed_at) }));
      const previous = more ? this.data.trainingQueue : [];
      this.setData({ trainingQueue: [...new Map(previous.concat(rows).map(row => [row.id, row])).values()],
        trainingSkip: skip + rows.length, trainingHasMore: rows.length > 0 && skip + rows.length < result.total });
    } catch (error) {
      if (generation === this._careWorkGeneration && this.reconcileIdentity(identityKey)) {
        this.setData({ trainingQueueError: errorText(error, '训练待核验暂时无法读取。') });
      }
    } finally {
      if (generation === this._careWorkGeneration && this.isCurrentIdentity(identityKey)) this.setData({ trainingQueueLoading: false });
    }
  },
  async loadAlerts(more = false, replacePending = false) {
    if ((this.data.alertsLoading && !replacePending) || !this.isCurrentIdentity() || (more && !this.data.alertsHasMore)) return;
    const generation = ++this._alertsGeneration;
    const identityKey = this._identityKey;
    const status = this.data.alertStatus;
    const skip = more ? this.data.alertsSkip : 0;
    this.setData({ alertsLoading: true, alertsError: '' });
    try {
      const result = await request(`${ALERTS_PATH}?status=${status}&skip=${skip}&limit=${WORKBENCH_PREVIEW_SIZE + 1}`);
      if (generation !== this._alertsGeneration || !this.reconcileIdentity(identityKey)) return;
      if (!Array.isArray(result)) throw new Error('健康预警列表格式异常。');
      const previous = more ? this.data.healthAlerts : [];
      const rows = result.slice(0, WORKBENCH_PREVIEW_SIZE);
      const hasMore = result.length > WORKBENCH_PREVIEW_SIZE;
      const nextRows = [...new Map(previous.concat(rows.map(row => formatAlert(row))).map(row => [row.id, row])).values()];
      this.setData({ healthAlerts: nextRows, alertsSkip: skip + rows.length, alertsHasMore: hasMore });
      await this.loadAlertPatientNames(rows, generation, identityKey);
    } catch (error) {
      if (generation === this._alertsGeneration && this.reconcileIdentity(identityKey)) {
        this.setData({ alertsError: errorText(error, '健康预警暂时无法读取。') });
      }
    } finally {
      if (generation === this._alertsGeneration && this.isCurrentIdentity(identityKey)) this.setData({ alertsLoading: false });
    }
  },
  async loadAlertPatientNames(rows, generation, identityKey) {
    const missing = [...new Set(rows.filter(row => !row.patient_name && row.patient_id).map(row => String(row.patient_id)))];
    if (!missing.length) return;
    const route = assignedPatientsPath(this.data.sessionRole);
    const pairs = await Promise.all(missing.map(async id => {
      try {
        const patients = await request(`${route}?skip=0&limit=${PATIENT_PAGE_SIZE}&q=${encodeURIComponent(id)}`);
        if (!Array.isArray(patients)) return null;
        const patient = patients.find(row => String(row.id || row._id || row.patient_id || '') === id);
        return typeof patient?.name === 'string' && patient.name.trim() ? [id, patient.name] : null;
      } catch (_) { return null; }
    }));
    if (generation !== this._alertsGeneration || !this.reconcileIdentity(identityKey)) return;
    const names = new Map(pairs.filter(Boolean));
    if (names.size) this.setData({ healthAlerts: this.data.healthAlerts.map(row =>
      names.has(String(row.patient_id)) ? { ...row, patientName: names.get(String(row.patient_id)) } : row),
    });
  },
  loadMoreTraining() { return this.loadTrainingQueue(true); },
  loadMoreAlerts() { return this.loadAlerts(true); },
  retryTrainingQueue() { return this.loadTrainingQueue(); },
  retryAlerts() { return this.loadAlerts(); },
  selectAlertStatus(event) {
    const status = event.currentTarget.dataset.status;
    if (!Object.prototype.hasOwnProperty.call(alertStatusLabels, status) || this.data.alertsLoading || status === this.data.alertStatus) return;
    this.setData({ alertStatus: status, healthAlerts: [], alertsSkip: 0, alertsHasMore: false });
    return this.loadAlerts();
  },
  openTrainingFromQueue(event) {
    if (!this.reconcileIdentity()) return;
    const task = this.data.trainingQueue.find(row => row.id === event.currentTarget.dataset.id);
    if (!task?.plan_id || !task.patient_id) return;
    const query = `patientId=${encodeURIComponent(task.patient_id)}&patientName=${encodeURIComponent(task.patient_name || '')}`
      + `&planId=${encodeURIComponent(task.plan_id)}&feedbackId=${encodeURIComponent(task.id)}&section=home`;
    wx.navigateTo({ url: `/pages/clinical/training/index?${query}` });
  },
  openAlert(event) {
    if (!this.reconcileIdentity()) return;
    const alert = this.data.healthAlerts.find(row => row.id === event.currentTarget.dataset.id);
    if (!alert?.patient_id) return;
    if (this.getOpenerEventChannel) return this.pushPatient(alert.patient_id, alert.patientName, 'record', alert);
    return this.showAlert(alert, 'workbench');
  },
  async loadAlertLink() {
    const alertId = this._alertLink;
    if (!alertId || this.data.alertLinkLoading || !this.reconcileIdentity()) return;
    const identityKey = this._identityKey;
    const current = () => this._alertLink === alertId && this.isCurrentIdentity(identityKey);
    this.setData({ alertLinkLoading: true, error: '' });
    try {
      const alert = await request(`${ALERTS_PATH}/${alertId}`);
      if (!current()) return;
      if (alert?.id !== alertId || !validObjectId(alert.patient_id)
          || !Object.prototype.hasOwnProperty.call(alertStatusLabels, alert.status)) {
        throw new Error('健康预警详情格式异常。');
      }
      return this.showAlert(formatAlert(alert), 'alert');
    } catch (error) {
      if (current()) this.setData({ error: errorText(error, '预警暂时无法读取，可下拉刷新重试。') });
    } finally {
      if (current()) this.setData({ alertLinkLoading: false });
    }
  },
  showAlert(alert, source) {
    this._alertAttempt = null;
    this.closeReview();
    this._patientGeneration += 1;
    this.setView({ selectedPatientId: alert.patient_id, selectedPatientName: alert.patientName,
      selectedAlert: alert, alertNote: '', alertDispositionError: '', detailTab: 'record', returnView: source,
      viewMode: source === 'alert' ? 'alert' : 'patients',
      skip: 0, followups: [], healthRecord: null, detailLoading: false, error: '', message: '' },
    () => wx.pageScrollTo?.({ scrollTop: 0, duration: 0 }));
    return this.loadPatientDetail(true);
  },
  onAlertNote(event) {
    const alertNote = event.detail.value;
    const wasDraft = !!this.data.alertNote?.trim();
    const isDraft = !!String(alertNote || '').trim();
    this.setData({ alertNote, alertDispositionError: '' });
    if (isDraft !== wasDraft) this.guardClinicalBack(isDraft || !!(this.data.createOpen && this.data.description?.trim()));
  },
  openAlertMetric() {
    const alert = this.data.selectedAlert;
    if (!this.reconcileIdentity() || !alert?.vital_type || alert.patient_id !== this.data.selectedPatientId) return;
    wx.navigateTo({ url: '/pages/metrics/history/index?patientId=' + encodeURIComponent(alert.patient_id)
      + '&type=' + encodeURIComponent(alert.vital_type) });
  },
  async disposeAlert(event) {
    const { selectedAlert: alert, alertSaving } = this.data;
    const status = event.currentTarget.dataset.status;
    if (alertSaving || alert?.status !== 'active' || !['resolved', 'ignored'].includes(status)
        || !validObjectId(alert.id) || !this.reconcileIdentity()) return;
    const note = this.data.alertNote.trim();
    if (!note) {
      this.setData({ alertDispositionError: '请填写处置意见。' });
      return;
    }
    const identityKey = this._identityKey;
    const version = alert.version ?? 0;
    if (!Number.isSafeInteger(version) || version < 0) {
      this.setData({ alertDispositionError: '预警版本无法确认，请重新读取记录。' });
      return;
    }
    const fingerprint = JSON.stringify([alert.id, status, note, version]);
    if (this._alertAttempt?.fingerprint !== fingerprint) {
      this._alertAttempt = { fingerprint, id: `alert-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` };
    }
    const current = () => this.isCurrentIdentity(identityKey) && this.data.selectedAlert?.id === alert.id;
    const path = `${ALERTS_PATH}/${alert.id}`;
    this.setData({ alertSaving: true, alertDispositionError: '', message: '' });
    try {
      const updated = await request(path, { method: 'PUT', data: {
        status, resolution_notes: note, expected_version: version, request_id: this._alertAttempt.id,
      } });
      if (!current()) return;
      if (updated?.id !== alert.id || updated.patient_id !== alert.patient_id
          || !Object.prototype.hasOwnProperty.call(alertStatusLabels, updated.status)) {
        throw new Error('处置结果未确认，请重新读取记录。');
      }
      this._alertAttempt = null;
      const confirmed = updated.status === status && updated.version === version + 1 && updated.resolution_notes === note;
      if (updated.status !== 'active') this.guardClinicalBack(!!(this.data.createOpen && this.data.description?.trim()));
      this.setData({
        selectedAlert: formatAlert(updated, alert.patientName),
        alertNote: updated.status === 'active' ? note : '',
        message: confirmed ? '预警处置已记录。' : '',
        alertDispositionError: confirmed ? '' : '预警状态已经变化，请核对最新记录。',
      });
      if (updated.status !== 'active') {
        this.setData({ healthAlerts: this.data.healthAlerts.filter(row => row.id !== alert.id) });
      }
      if (this.data.viewMode !== 'alert') await this.loadAlerts(false, true);
    } catch (error) {
      if (current()) this.setData({ alertDispositionError: error.statusCode === 409
        ? '预警已被更新。请刷新记录并核对最新状态。' : errorText(error, '处置未确认，请重试。') });
    } finally {
      if (current()) this.setData({ alertSaving: false });
    }
  },
  async refreshSelectedAlert() {
    const alert = this.data.selectedAlert;
    if (!alert || this.data.alertSaving || !this.reconcileIdentity()) return;
    const identityKey = this._identityKey;
    this.setData({ alertSaving: true });
    try {
      const updated = await request(`${ALERTS_PATH}/${encodeURIComponent(alert.id)}`);
      if (!this.isCurrentIdentity(identityKey) || this.data.selectedAlert?.id !== alert.id) return;
      if (updated?.id !== alert.id || updated.patient_id !== alert.patient_id || !Object.prototype.hasOwnProperty.call(alertStatusLabels, updated.status)) throw new Error('健康预警详情格式异常。');
      this._alertAttempt = null;
      this.setData({ selectedAlert: formatAlert(updated, alert.patientName), alertDispositionError: '',
        alertNote: updated.status === 'active' ? this.data.alertNote : '' });
      if (this.data.viewMode !== 'alert') await this.loadAlerts(false, true);
    } catch (error) {
      if (this.isCurrentIdentity(identityKey)) this.setData({ alertDispositionError: errorText(error, '预警刷新失败。') });
    } finally {
      if (this.isCurrentIdentity(identityKey)) this.setData({ alertSaving: false });
    }
  },
  async viewPatientFromFollowup(event) {
    const patientId = String(event.currentTarget.dataset.patientId || '');
    if (!patientId || !this.reconcileIdentity()) return;
    const patient = this.data.patients.find((item) => item.id === patientId);
    const name = patient ? patient.name : String(event.currentTarget.dataset.patientName || '患者');
    if (this.getOpenerEventChannel) return this.pushPatient(patientId, name, 'followups');
    this.closeReview();
    this._patientGeneration += 1;
    this.setView({ selectedPatientId: patientId, selectedPatientName: name, skip: 0, followups: [], healthRecord: null,
      detailLoading: false, detailTab: 'followups', returnView: this.data.viewMode, viewMode: 'patients', error: '', message: '' },
    () => wx.pageScrollTo?.({ scrollTop: 0, duration: 0 }));
    await this.loadPatientDetail(true);
  },
  choosePatientForNewFollowup() {
    if (!this.reconcileIdentity()) return;
    this.closeReview();
    this.setView({ selectedPatientId: '', returnView: this.data.viewMode, viewMode: 'patients', chooseForSchedule: true },
      () => wx.pageScrollTo?.({ scrollTop: 0, duration: 0 }));
    if (!this.data.patients.length && !this.data.patientLoading) void this.loadPatients(true);
  },
  setDetailTab(event) {
    const tab = event.currentTarget.dataset.tab;
    if (!['record', 'assessments', 'followups'].includes(tab) || tab === this.data.detailTab || this.data.busy) return;
    this._patientGeneration += 1;
    this.setData({ detailTab: tab, assessmentRows: [], detailLoading: false, error: '', hasMore: false });
    return this.loadPatientDetail(true);
  },
  retryDetail() {
    return this.loadPatientDetail(true);
  },
  locateQueue(event) {
    const panel = event.currentTarget.dataset.panel;
    if (!this.isCurrentIdentity() || !['training', 'alerts'].includes(panel)) return;
    wx.pageScrollTo({ selector: '#queue-' + panel, duration: 0 });
  },
  openDirectory(event) {
    if (!this.reconcileIdentity()) return;
    const view = event.currentTarget.dataset.view;
    if (view === 'training' && ['doctor', 'health_manager'].includes(this.data.sessionRole)) {
      return wx.navigateTo({ url: '/pages/clinical/index/index?view=training' });
    }
    if (!['patients', 'followups'].includes(view)) return;
    const action = event.currentTarget.dataset.intent;
    const intent = view === 'followups' && action === 'pending' ? '&queue=pending' : view === 'patients' && (action === 'device' || (action === 'training' && this.data.sessionRole === 'health_manager'))
      ? '&intent=' + action : '';
    wx.navigateTo({ url: `/pages/clinical/index/index?view=${view}${intent}` });
  },
  openClinicalTool(event) {
    const tool = event.currentTarget.dataset.tool;
    if (this.isCurrentIdentity() && ((tool === 'assistant' && ['doctor', 'health_manager'].includes(this.data.sessionRole)) ||
        (tool === 'education' && this.data.sessionRole === 'health_manager') ||
        (tool === 'knowledge' && this.data.sessionRole === 'doctor'))) {
      wx.navigateTo({ url: '/pages/clinical/' + tool + '/index' });
    }
  },
  openMessages() {
    if (!this.isCurrentIdentity()) return;
    const patient = this.data.selectedPatientId;
    const query = patient ? '?patientId=' + encodeURIComponent(patient) : '';
    wx.navigateTo({ url: '/pages/messages/index/index' + query });
  },
  startAssessment() {
    if (!this.reconcileIdentity() || this.data.selectedPatientId) return;
    wx.navigateTo({ url: '/pages/clinical/tasks/index?start=assessment' });
  },
  openTasks() {
    if (!this.reconcileIdentity()) return;
    const patient = this.data.selectedPatientId;
    const section = this.detailSection();
    const context = patient ? `&patientId=${encodeURIComponent(patient)}&patientName=${encodeURIComponent(this.data.selectedPatientName)}` : '';
    wx.navigateTo({ url: `/pages/clinical/tasks/index?section=${section}${context}` });
  },
  openPatientCapture(event) {
    if (!this.reconcileIdentity() || !this.data.selectedPatientId) return;
    const intent = event?.currentTarget?.dataset?.intent === 'ecg-history' ? 'ecg-history' : undefined;
    openCapture(this.data.selectedPatientId, intent);
  },
  openDiagnostics() {
    if (this.isCurrentIdentity()) wx.navigateTo({ url: '/pages/capture/diagnostics/index' });
  },
  openSavedEcg() {
    if (!this.reconcileIdentity() || !this.data.selectedPatientId) return;
    wx.navigateTo({ url: `/pages/capture/ecg/index?patientId=${encodeURIComponent(this.data.selectedPatientId)}` });
  },
  openTraining() {
    if (!this.reconcileIdentity()) return;
    if (!this.data.selectedPatientId) return;
    this.openPatientTraining(this.data.selectedPatientId, this.data.selectedPatientName, this.detailSection());
  },
  openPatientTraining(id, name, section) {
    wx.navigateTo({ url: `/pages/clinical/training/index?patientId=${encodeURIComponent(id)}&patientName=${encodeURIComponent(name)}&section=${section}`,
      fail: () => this.setData({ error: '无法打开训练记录，请重试。' }) });
  },
  detailSection() {
    const source = this.data.returnView || this.data.viewMode;
    return source === 'discover' ? 'discover' : source === 'workbench' ? 'home' : source === 'followups' ? 'followups' : 'patients';
  },
  toggleVitals() {
    if (this.reconcileIdentity()) this.setData({ showMoreVitals: !this.data.showMoreVitals });
  },
  async loadPatientDetail(reset) {
    const patientId = this.data.selectedPatientId;
    if (!patientId || this.data.detailLoading) return;
    if (!this.reconcileIdentity()) return;
    const generation = ++this._patientGeneration;
    const identityKey = this._identityKey;
    const skip = reset ? 0 : this.data.skip;
    this.setData({ detailLoading: true, error: '' });
    const rolePrefix = this.data.sessionRole === 'doctor' ? '/doctors' : '/health-managers';
    const followupQuery = `patient_id=${encodeURIComponent(patientId)}&skip=${skip}&limit=${this.data.limit}`;
    try {
      const record = this.data.detailTab === 'record';
      const history = this.data.detailTab === 'assessments';
      const data = await request(history ? `/integrations/forms/fill-tasks?assessment_history=true&${followupQuery}`
        : record ? `${rolePrefix}/health-records/${encodeURIComponent(patientId)}`
        : `/health-records/followup-workbench?${followupQuery}`);
      if (generation !== this._patientGeneration || !this.reconcileIdentity(identityKey) || patientId !== this.data.selectedPatientId) return;
      if (history) {
        if (data?.patientId !== patientId || !Array.isArray(data.items) || !Number.isSafeInteger(data.total)
          || data.items.some(row => !row?.confirmedAt || !['initial_assessment','reassessment'].includes(row.purpose))) {
          throw new Error('无法核对评估记录，请重新读取。');
        }
        const rows = data.items.map(row => ({
          id:row.id, title:row.title || '问卷 ' + row.formId, purpose:row.purpose === 'initial_assessment' ? '初评' : '复评',
          projectId:row.projectId, confirmed:localRecordTime(row.confirmedAt) || '未记录',
          submitted:localRecordTime(row.submittedAt), needsReview:row.needsReview,
        }));
        this.setData({ assessmentRows: reset ? rows : this.data.assessmentRows.concat(rows),
          skip:skip + rows.length, hasMore:rows.length > 0 && skip + rows.length < data.total });
        return;
      }
      if (record) {
        const healthRecord = { ...data };
        if (healthRecord.patient_id && healthRecord.patient_id !== patientId) throw new Error('患者健康档案不匹配。');
        healthRecord.allergies = Array.isArray(healthRecord.allergies) ? healthRecord.allergies : [];
        healthRecord.allergiesLabel = healthRecord.allergies.map(lineText).filter(Boolean).join('、');
        healthRecord.medicalHistoryRows = historyRows(healthRecord.medicalHistory);
        healthRecord.rehabHistoryRows = historyRows(healthRecord.rehabHistory);
        healthRecord.medicationRows = historyRows(healthRecord.medications);
        Object.assign(healthRecord, vitalSummary(healthRecord.vitalSigns, patientId));
        delete healthRecord.vitalSigns;
        this.setData({ healthRecord, showMoreVitals: false,
          ...(typeof healthRecord.name === 'string' && healthRecord.name ? { selectedPatientName: healthRecord.name } : {}) });
        return;
      }
      if (!Array.isArray(data?.items) || data.items.some(item => item.patient_id && item.patient_id !== patientId)) {
        throw new Error('随访列表响应格式异常。');
      }
      const formatted = data.items.map((item) => this.formatFollowup(item));
      this.setData({ followups: reset ? formatted : this.data.followups.concat(formatted),
        skip: skip + formatted.length, hasMore: skip + formatted.length < Number(data.total || 0) });
    } catch (error) {
      if (generation === this._patientGeneration && this.reconcileIdentity(identityKey) && patientId === this.data.selectedPatientId) {
        if (error.statusCode === 401) this.clearSensitiveState('登录已失效，请重新登录后查看患者信息。');
        else this.setData({
          error: errorText(error, '患者信息加载失败。'),
          ...(error.statusCode === 403 || error.statusCode === 404
            ? { healthRecord: null, assessmentRows: [], followups: [], selectedAlert: null, hasMore: false, skip: 0 }
            : this.data.detailTab === 'assessments' ? { assessmentRows: [], hasMore: false, skip: 0 }
            : this.data.detailTab === 'record' ? { healthRecord: null } : {}),
        });
      }
    } finally { if (generation === this._patientGeneration && this.isCurrentIdentity(identityKey)) this.setData({ detailLoading: false }); }
  },
  formatFollowup(item) {
    const dateLabel = formatDate(item.scheduled_date);
    const type = followupTypes.find((option) => option.value === item.follow_up_type);
    const evidenceSource = item.current_evidence && item.current_evidence.source;
    const manualEvidence = !item.effective_response && (evidenceSource === 'manual_entry' || (item.completion_data && item.completion_data.source === 'manual_entry'));
    const responsibleIds = Array.isArray(item.review_responsible_ids) ? item.review_responsible_ids.map(String)
      : (item.provider_handed_off ? [item.provider_id] : [item.provider_id, item.created_by]).filter(Boolean).map(String);
    const canReview = !!this.data.actorId && (item.status === 'in_review' || (item.status === 'completed' && !!item.source_review_required))
      && responsibleIds.includes(this.data.actorId);
    const canApprove = canReview && item.status === 'in_review' && !item.source_review_required && manualEvidence;
    const canReevaluate = ['completed', 'canceled', 'missed', 'overdue'].includes(item.status) && !item.next_visit_id && !item.next_follow_up_id;
    const appointment = item.appointment_response;
    const canDecideAppointment = ['scheduled', 'awaiting_fill', 'rescheduled', 'overdue'].includes(item.status)
      && appointment?.state === 'reschedule_requested';
    return {
      ...item,
      managementActions: followupManagementActions(item),
      dispositionReason: dispositionReason(item),
      statusLabel: item.source_review_required ? '来源答卷待复核' : (statusLabels[item.status] || valueText(item.status)),
      typeLabel: type ? type.label : valueText(item.follow_up_type), dateLabel,
      responsibilityLabel: item.provider_id ? (String(item.provider_id) === this.data.actorId ? '当前负责人：本人' : '当前负责人：其他医护') : '当前负责人未明确',
      reviewResponsibilityLabel: (item.status === 'in_review' || item.source_review_required)
        ? (canReview ? '本人可审阅' : '需责任医护审阅') : '',
      canComplete: ['scheduled', 'awaiting_fill', 'overdue', 'rescheduled'].includes(item.status),
      canReview, canApprove, canReevaluate,
      canDecideAppointment, appointmentLabel: appointment?.state === 'reschedule_requested' && !canDecideAppointment
        ? '有历史改期申请' : appointmentLabels[appointment?.state] || '',
      appointmentDateLabel: appointment?.proposed_date ? formatDate(appointment.proposed_date) : '',
      canAdoptAppointment: canDecideAppointment && new Date(appointment.proposed_date).getTime() > Date.now(),
      evidenceLabel: evidenceSource === 'external_form' ? '外部表单答卷' : evidenceSource === 'manual_entry' ? '手工录入' : evidenceSource === 'ambiguous' ? '来源冲突' : '尚无有效证据',
      descriptionLabel: valueText(item.description, '未填写随访说明'),
      resultLabel: valueText(item.follow_up_result || item.completion_data && item.completion_data.result, ''),
      questions: Array.isArray(item.questions) ? item.questions : [],
    };
  },
  async loadMore() { await this.loadPatientDetail(false); },
  openFollowupMoreActions(event) {
    if (this.data.busy || !this.reconcileIdentity()) return;
    const rows = this.data.selectedPatientId ? this.data.followups : this.data.overviewItems;
    const item = rows.find(row => row.id === event.currentTarget.dataset.id);
    if (!item) return;
    const options = [];
    if (item.canReevaluate) options.push({ label: '安排复评', run: () => this.openReevaluate(event) });
    if (item.managementActions?.length) options.push({ label: '管理随访', run: () => this.openFollowupManagement(event) });
    if (options.length === 1) return options[0].run();
    if (!options.length) return;
    wx.showActionSheet({
      itemList: options.map(o => o.label),
      success: ({ tapIndex }) => options[tapIndex]?.run(),
    });
  },
  openFollowupManagement(event) {
    if (this.data.busy || !this.reconcileIdentity()) return;
    const rows = this.data.selectedPatientId ? this.data.followups : this.data.overviewItems;
    const item = rows.find(row => row.id === event.currentTarget.dataset.id);
    if (!item?.managementActions?.length || !Number.isInteger(item.mutation_version) || !item.patient_id) return;
    const { id, patient_id, status, scheduled_date, mutation_version, typeLabel, statusLabel, dateLabel, managementActions } = item;
    const managementMinDate = clinicDay();
    this.setData({ ...emptyManagement, error: '', message: '', managementMinDate,
      managementTarget: { id, patient_id, status, scheduled_date, mutation_version, typeLabel, statusLabel, dateLabel,
        managementActions, patientName: item.patientName || this.data.selectedPatientName },
      managementAction: managementActions.length === 1 ? managementActions[0].key : '' });
  },
  closeFollowupManagement() {
    if (!this.data.busy) this.setData({ ...emptyManagement });
  },
  selectManagementAction(event) {
    const managementAction = event.currentTarget.dataset.action;
    if (this.data.busy || this.data.managementStale
        || !this.data.managementTarget?.managementActions.some(action => action.key === managementAction)) return;
    if (managementAction !== this.data.managementAction) this.setData({ managementAction, managementReason: '', managementError: '' });
  },
  onManagementDate(event) { this.setData({ managementDate: event.detail.value }); },
  onManagementTime(event) { this.setData({ managementTime: event.detail.value }); },
  onManagementReason(event) { this.setData({ managementReason: event.detail.value }); },
  async submitFollowupManagement() {
    const { managementTarget: target, managementAction, managementDate, managementTime } = this.data;
    if (!target || this.data.busy || this.data.managementStale || !this.reconcileIdentity()
        || !target.managementActions.some(action => action.key === managementAction)) return;
    const reason = this.data.managementReason.trim();
    if (!reason || reason.length > 500) return this.setData({ managementError: '请填写操作原因（1 到 500 字）。' });
    const action = followupActions[managementAction];
    const data = { expected_version: target.mutation_version };
    if (action.key === 'cancel') data.cancel_reason = reason;
    else data.reason = reason;
    if (action.key === 'reschedule') {
      const timestamp = new Date(`${managementDate}T${managementTime}:00+08:00`);
      if (!Number.isFinite(timestamp.getTime()) || timestamp.getTime() <= Date.now()) {
        return this.setData({ managementError: '请选择未来的随访日期和时间。' });
      }
      if (timestamp.getTime() === new Date(target.scheduled_date).getTime()) {
        return this.setData({ managementError: '新时间与原安排相同，请另选时间。' });
      }
      data.new_date = timestamp.toISOString();
    }
    const identityKey = this._identityKey;
    this.setData({ busy: true, managementError: '', message: '' });
    try {
      const result = await request(`/health-records/followups/${encodeURIComponent(target.id)}/${action.key}`, { method: 'POST', data });
      if (!this.isCurrentIdentity(identityKey)) return;
      if (result?.id !== target.id || result.patient_id !== target.patient_id || result.status !== action.status
          || result.mutation_version !== target.mutation_version + 1
          || (data.new_date && new Date(result.scheduled_date).getTime() !== Date.parse(data.new_date))) {
        this.setData({ managementStale: true, managementError: '暂时无法核对操作结果，请关闭并在列表中查看最新状态。' });
        await this.refreshFollowups();
        return;
      }
      const message = action.receipt + (data.new_date ? formatDate(result.scheduled_date) : '');
      this.setData({ ...emptyManagement, message });
      await this.refreshFollowups();
    } catch (error) {
      if (error.statusCode === 401 && this._identityKey === identityKey && !this.identityFrom(getSession())) {
        this.clearSensitiveState('登录已失效，请重新登录后管理随访。');
        return;
      }
      if (!this.isCurrentIdentity(identityKey)) return;
      if (error.statusCode === 401) this.clearSensitiveState('登录已失效，请重新登录后管理随访。');
      else if (error.statusCode === 409) {
        this.setData({ managementStale: true, managementError: errorText(error, '随访信息已变化，请重新打开最新记录。') });
        await this.refreshFollowups();
      } else if (error.statusCode === 403 || error.statusCode === 404) {
        await this.refreshFollowups();
        if (this.isCurrentIdentity(identityKey)) this.setData({ ...emptyManagement, error: errorText(error, '无法访问该随访。') });
      } else this.setData({ managementError: errorText(error, '暂时无法确认操作结果，可以重试。') });
    } finally {
      if (this.isCurrentIdentity(identityKey)) this.setData({ busy: false });
    }
  },
  openAppointmentDecision(event) {
    const id = event.currentTarget.dataset.id;
    const rows = this.data.selectedPatientId ? this.data.followups : this.data.overviewItems;
    const item = rows.find(row => row.id === id);
    if (!item?.canDecideAppointment || this.data.busy || !this.reconcileIdentity()) return;
    this.setData({ appointmentTarget: item, appointmentNote: '', error: '' });
  },
  closeAppointmentDecision() {
    if (!this.data.busy) this.setData({ appointmentTarget: null, appointmentNote: '', error: '' });
  },
  onAppointmentNote(event) { this.setData({ appointmentNote: event.detail.value }); },
  async submitAppointmentDecision(event) {
    const item = this.data.appointmentTarget;
    const decision = event.currentTarget.dataset.decision;
    if (!item || this.data.busy || !['reschedule_accepted', 'reschedule_declined'].includes(decision)
        || (decision === 'reschedule_accepted' && !item.canAdoptAppointment) || !this.reconcileIdentity()) return;
    const identityKey = this._identityKey;
    this.setData({ busy: true, error: '', message: '' });
    try {
      const result = await request(`/health-records/followups/${encodeURIComponent(item.id)}/appointment-decision`, { method: 'POST', data: {
        expected_version: Number(item.mutation_version || 0), decision, note: this.data.appointmentNote.trim(),
      } });
      if (!this.reconcileIdentity(identityKey)) return;
      if (result?.id !== item.id || result.appointment_response?.state !== decision) throw new Error('暂时无法核对改期决定，请刷新后查看。');
      this.setData({ appointmentTarget: null, appointmentNote: '', message: decision === 'reschedule_accepted'
        ? '改期已确认，新时间为 ' + formatDate(result.scheduled_date) : '改期申请已处理，保留原随访时间。' });
      await this.refreshFollowups();
    } catch (error) {
      if (!this.reconcileIdentity(identityKey)) return;
      if (error.statusCode === 401) this.clearSensitiveState('登录已失效，请重新登录后查看患者信息。');
      else this.setData({ error: errorText(error, '改期决定未保存，请刷新后重试。') });
    } finally {
      if (this.isCurrentIdentity(identityKey)) this.setData({ busy: false });
    }
  },
  backToPatients() {
    if (this.data.alertSaving || this.data.busy) return;
    if (this.data.alertNote?.trim()) {
      if (this._alertLeavePrompt) return;
      const identityKey = this._identityKey;
      const alertId = this.data.selectedAlert?.id;
      const patientId = this.data.selectedPatientId;
      const note = this.data.alertNote;
      this._alertLeavePrompt = true;
      return showDecision(wx, this.data.theme, {
        title: '放弃未保存的处置意见？', content: '返回后，这份处置意见将不会保存。',
        confirmText: '放弃填写', cancelText: '继续填写', destructive: true,
        success: result => {
          this._alertLeavePrompt = false;
          if (!result.confirm || !this.isCurrentIdentity(identityKey) || this.data.alertSaving || this.data.busy
              || this.data.selectedAlert?.id !== alertId || this.data.selectedPatientId !== patientId
              || this.data.alertNote !== note) return;
          this.finishBackToPatients();
        },
        fail: () => { this._alertLeavePrompt = false; },
      });
    }
    this.finishBackToPatients();
  },
  finishBackToPatients() {
    this.guardClinicalBack(false);
    if (this.data.detailPage || this.data.viewMode === 'alert') return wx.navigateBack();
    this._alertAttempt = null;
    this.closeReview();
    this._patientGeneration += 1;
    const returnView = this.data.returnView;
    this.setView({ selectedPatientId: '', selectedPatientName: '', selectedAlert: null, alertNote: '', alertDispositionError: '', alertSaving: false, healthRecord: null, followups: [], skip: 0,
      hasMore: false, detailLoading: false, viewMode: returnView || 'patients', returnView: '',
      chooseForSchedule: false, chooseForCapture: false, chooseForTraining: false, detailTab: 'record', error: '', message: '' },
    () => wx.pageScrollTo?.({ scrollTop: (returnView ? this._overviewScrollTop : this._patientScrollTop) || 0, duration: 0 }));
    if (returnView && this._overviewNeedsRefresh) {
      this._overviewNeedsRefresh = false;
      if (returnView !== 'discover') this.loadFollowupOverview(true);
    }
  },
  openCreate() {
    if (this.data.createOpen) return;
    this._followupAttempt = null;
    const now = new Date();
    const date = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    this.setData({ createOpen: true, typeIndex: 0, scheduledDate: date, scheduledTime: '09:00', description: '' });
  },
  closeCreate() {
    if (this.data.busy || this._createLeavePrompt) return;
    if (!this.data.description?.trim() && !this._followupAttempt?.uncertain) {
      this._followupAttempt = null;
      return this.setData({ createOpen: false });
    }
    const identityKey = this._identityKey;
    const patientId = this.data.selectedPatientId;
    const description = this.data.description;
    const uncertain = !!this._followupAttempt?.uncertain;
    this._createLeavePrompt = true;
    return showDecision(wx, this.data.theme, {
      title: '放弃本次填写？',
      content: uncertain ? '此前的保存结果未确认。退出后请先查看随访列表，避免重复安排。' : '关闭后，本次填写的随访说明将清空。',
      confirmText: '放弃填写', cancelText: '继续填写', destructive: true,
      success: result => {
        this._createLeavePrompt = false;
        if (!result.confirm || !this.isCurrentIdentity(identityKey) || this.data.busy
            || this.data.selectedPatientId !== patientId || this.data.description !== description) return;
        this._followupAttempt = null;
        this.setData({ createOpen: false, error: '' });
        this.guardClinicalBack(!!this.data.alertNote?.trim());
      },
      fail: () => { this._createLeavePrompt = false; },
    });
  },
  onTypeChange(event) { this.setData({ typeIndex: Number(event.detail.value) || 0 }); },
  onScheduledDate(event) { this.setData({ scheduledDate: event.detail.value }); },
  onScheduledTime(event) { this.setData({ scheduledTime: event.detail.value }); },
  onDescriptionInput(event) {
    this.setData({ description: event.detail.value });
    this.guardClinicalBack(this.navigationState() === 'draft');
  },
  async createFollowup() {
    if (this.data.busy || !this.data.selectedPatientId) return;
    if (!this.reconcileIdentity()) return;
    const identityKey = this._identityKey;
    const session = getSession();
    const actor = session && session.user;
    const scheduledDate = this.data.scheduledDate && this.data.scheduledTime ? new Date(`${this.data.scheduledDate}T${this.data.scheduledTime}:00`).toISOString() : '';
    const description = String(this.data.description || '').trim();
    if (!scheduledDate || !description) return this.setData({ error: '请填写计划时间和随访说明。' });
    const patientId = this.data.selectedPatientId;
    const payload = {
      patient_id: patientId,
      follow_up_type: this.data.typeOptions[this.data.typeIndex].value,
      scheduled_date: scheduledDate,
      provider_id: String(actor.id || actor.actor_id),
      description,
      questions: [],
    };
    if (this._followupAttempt && (this._followupAttempt.identityKey !== identityKey || this._followupAttempt.patientId !== patientId)) {
      return this.setData({ error: '患者或登录状态已变化，请重新打开随访安排。' });
    }
    const fingerprint = JSON.stringify(payload);
    this._followupAttempt ||= { id: followupRequestId(), identityKey, patientId, fingerprint, uncertain: false };
    const attempt = this._followupAttempt;
    const requestId = attempt.id;
    this.setData({ busy: true, error: '', message: '' });
    let saved = false;
    try {
      const receipt = await request('/health-records/followups', { method: 'POST', data: {
        ...payload, request_id: requestId,
      }, header: { 'content-type': 'application/json' } });
      if (!this.reconcileIdentity(identityKey)) return;
      if (!receipt || typeof receipt.id !== 'string' || !receipt.id) throw new Error('保存结果未确认，请重试同一内容。');
      saved = true;
      if (this._followupAttempt === attempt) this._followupAttempt = null;
      if (this.data.selectedPatientId !== patientId) return;
      this.setData({ createOpen: false, message: '随访计划已保存。' });
      this.guardClinicalBack(!!this.data.alertNote?.trim());
      await this.refreshFollowups();
    } catch (error) {
      if (!this.reconcileIdentity(identityKey)) return;
      if (this.data.selectedPatientId !== patientId) return;
      const previousUncertain = attempt.uncertain;
      if (!saved && this._followupAttempt === attempt) {
        attempt.uncertain ||= !error.statusCode || error.statusCode >= 500 || error.statusCode === 408 || error.statusCode === 409;
      }
      if (error.statusCode === 401) this.clearSensitiveState('登录已失效，请重新登录后查看患者信息。');
      else if (saved) this.setData({ error: '随访计划已保存，列表暂未更新，请刷新查看。' });
      else if (error.statusCode === 409 && previousUncertain && attempt.fingerprint !== fingerprint) this.setData({ error: '本次随访内容与已提交的内容不一致，请先查看随访列表核对上次是否已安排。' });
      else if (!error.statusCode || error.statusCode >= 500 || error.statusCode === 408) this.setData({ error: '保存结果未确认，请检查网络后重试同一内容。' });
      else this.setData({ error: errorText(error, '随访计划未保存。') });
    }
    finally { if (this.isCurrentIdentity(identityKey)) this.setData({ busy: false }); }
  },
  openCompletion(event) {
    const item = [...this.data.followups, ...this.data.overviewItems].find((row) => row.id === event.currentTarget.dataset.id);
    if (!item) return;
    const answers = item.questions.map((question) => ({ question_id: question.question_id, answer_value: '', answer_text: '' }));
    this.setData({ completionTarget: item, completionResult: '', completionNotes: '', completionAnswers: answers });
  },
  closeCompletion() { this.setData({ completionTarget: null }); },
  onCompletionResult(event) { this.setData({ completionResult: event.detail.value }); },
  onCompletionNotes(event) { this.setData({ completionNotes: event.detail.value }); },
  onAnswerInput(event) {
    const index = Number(event.currentTarget.dataset.index);
    if (!Number.isInteger(index) || !this.data.completionAnswers[index]) return;
    this.setData({ [`completionAnswers[${index}].answer_value`]: event.detail.value, [`completionAnswers[${index}].answer_text`]: event.detail.value });
  },
  async submitCompletion() {
    const item = this.data.completionTarget;
    if (!item || this.data.busy) return;
    if (!this.reconcileIdentity()) return;
    const identityKey = this._identityKey;
    const result = String(this.data.completionResult || '').trim();
    if (!result) return this.setData({ error: '请填写随访结果。' });
    const missing = item.questions.some((question, index) => question.required && !String(this.data.completionAnswers[index].answer_value || '').trim());
    if (missing) return this.setData({ error: '请完成所有必填问题。' });
    this.setData({ busy: true, error: '', message: '' });
    try {
      await request(`/health-records/followups/${encodeURIComponent(item.id)}/complete`, { method: 'POST', data: {
        expected_version: Number(item.mutation_version || 0),
        actual_date: new Date().toISOString(),
        answers: this.data.completionAnswers.map((answer) => ({ ...answer, answered_at: new Date().toISOString() })),
        follow_up_result: result,
        notes: String(this.data.completionNotes || '').trim() || undefined,
      }, header: { 'content-type': 'application/json' } });
      if (!this.reconcileIdentity(identityKey)) return;
      this.setData({ completionTarget: null, message: '随访结果已提交，当前状态为待医护审阅。' });
      await this.refreshFollowups();
    } catch (error) {
      if (!this.reconcileIdentity(identityKey)) return;
      if (error.statusCode === 401) this.clearSensitiveState('登录已失效，请重新登录后查看患者信息。');
      else this.setData({ error: errorText(error, '随访结果未提交，请刷新核对当前版本。') });
    }
    finally { if (this.isCurrentIdentity(identityKey)) this.setData({ busy: false }); }
  },
  async reloadReview() {
    const record = this.data.reviewTarget;
    if (!record || !this.data.reviewUncertain || this.data.busy) return;
    const comment = this.data.reviewComment;
    const generation = this._reviewGeneration + 1;
    await this.openReview({ currentTarget: { dataset: { id: record.id } } });
    if (generation !== this._reviewGeneration || !this.isCurrentIdentity()) return;
    const updated = this.data.reviewTarget;
    if (updated?.id === record.id && updated.patient_id === record.patient_id
        && updated.mutation_version === record.mutation_version) this.setData({ reviewComment: comment });
    if (!updated) await this.refreshFollowups();
  },
  async openReview(event) {
    const selected = this.data.selectedPatientId;
    const item = (selected ? this.data.followups : this.data.overviewItems).find(row => row.id === event.currentTarget.dataset.id);
    if (this.data.busy || !item?.patient_id || (selected && item.patient_id !== selected) || !item.canReview || !this.reconcileIdentity()) return;
    const identityKey = this._identityKey, generation = ++this._reviewGeneration;
    this._reviewScope = { generation, identityKey, selected, id: item.id, patient: item.patient_id };
    this.setData({ reviewTarget: null, reviewComment: '', reviewEvidenceRows: [], reviewEvidenceError: '', reviewLoading: true, reviewUncertain: false, error: '', message: '' });
    let reviewed = null;
    try {
      const record = await request(`/health-records/followups/${encodeURIComponent(item.id)}`);
      if (generation !== this._reviewGeneration || !this.isCurrentIdentity(identityKey)) return;
      if (record?.id !== item.id || record.patient_id !== item.patient_id || selected !== this.data.selectedPatientId)
        throw new Error('无法核实随访与患者，请刷新后重新审阅。');
      reviewed = this.formatFollowup(record);
      reviewed.patientName = this.data.selectedPatientName || item.patient_name || record.patient_name || '患者';
      if (!reviewed.canReview || !Number.isInteger(reviewed.mutation_version)) throw new Error('随访状态或责任人已变化，请刷新后重新审阅。');
      let evidenceRows = [];
      if (reviewed.current_evidence && reviewed.current_evidence.source === 'external_form') {
        const ref = reviewed.effective_response;
        if (!ref || !ref.task_id || !ref.response_id) throw new Error('缺少可核实的答卷引用，不能批准。');
        let task, selfTask = false;
        try { task = await request(`/integrations/forms/fill-tasks/${encodeURIComponent(ref.task_id)}`); }
        catch (error) {
          if (error.statusCode !== 404) throw error;
          selfTask = true;
          task = await request(`/integrations/forms/patient-self/tasks/${encodeURIComponent(ref.task_id)}`);
        }
        if (generation !== this._reviewGeneration || !this.isCurrentIdentity(identityKey)) return;
        if (task && task.sourceAttention) throw new Error('来源答卷已变更，无法批准。请退回随访并重新提交。');
        const confirmation = task && (task.confirmation || task.verifiedEvidence);
        const self = confirmation && confirmation.fill_mode === 'patient_self';
        const version = confirmation && confirmation.questionnaire_version_ref;
        const validSelf = !selfTask || (self && task.session && task.session.status === 'submitted' && task.session.sessionId
          && confirmation.session_uuid === task.session.sessionId && confirmation.is_voided === false && confirmation.user_id === null
          && version && task.remoteRefs && version.form_id === task.remoteRefs.questionnaire_id
          && Number.isInteger(version.form_id) && Number.isInteger(version.family_id) && Number.isInteger(version.version) && version.version > 0
          && /^[a-f0-9]{64}$/i.test(version.definition_sha256 || '') && /^[a-f0-9]{64}$/i.test(confirmation.snapshot_sha256 || '')
          && !!confirmation.verified_at && (!reviewed.visit_code || !confirmation.visit_code || reviewed.visit_code === confirmation.visit_code)
          && patientSelfSnapshotDigest(confirmation) === confirmation.snapshot_sha256.toLowerCase());
        const verified = task && String(task.id) === String(ref.task_id) && String(task.patientId) === String(reviewed.patient_id)
          && String(task.followupVisitId) === String(reviewed.id) && task.status === 'confirmed' && confirmation
          && String(confirmation.response_id) === String(ref.response_id)
          && ['submitted', 'restored'].includes(confirmation.remote_status) && !task.remoteQueryError
          && !['revoked', 'cancelled', 'expired', 'invalidated'].includes(task.remoteStatus || '')
          && Array.isArray(confirmation.answers) && confirmation.answers.length > 0
          && confirmation.answers.every(answer => answer && Number.isInteger(answer.question_id)
            && (answer.answer_text === null || typeof answer.answer_text === 'string')) && validSelf;
        if (!verified) throw new Error('无法核实本次答卷的回答快照，请先在完整工作台检查。');
        evidenceRows = confirmation.answers.map(answer => ({ question: `问题 ${valueText(answer.question_id, '未标识')}`,
          answer: lineText(answer.answer_text) || '未提供' }));
        if (confirmation.fill_mode === 'patient_self') reviewed.evidenceLabel = '患者本人填写的问卷';
        reviewed.canApprove = reviewed.status === 'in_review' && !reviewed.source_review_required;
      }
      this.setData({ reviewTarget: reviewed, reviewEvidenceRows: evidenceRows });
    } catch (error) {
      if (generation === this._reviewGeneration && this.isCurrentIdentity(identityKey)) {
        const message = errorText(error, '读取审阅证据失败，请重试。');
        if (reviewed && reviewed.canReview && Number.isInteger(reviewed.mutation_version)) {
          reviewed.canApprove = false;
          this.setData({ reviewTarget: reviewed, reviewEvidenceRows: [], reviewEvidenceError: message });
        } else this.setData({ error: message });
      }
    } finally { if (generation === this._reviewGeneration && this.isCurrentIdentity(identityKey)) this.setData({ reviewLoading: false }); }
  },
  closeReview() {
    this._reviewScope = null;
    this._reviewGeneration += 1;
    this.setData({ reviewTarget: null, reviewUncertain: false, reviewComment: '', reviewEvidenceRows: [], reviewEvidenceError: '', reviewLoading: false });
  },
  onReviewComment(event) { this.setData({ reviewComment: event.detail.value }); },
  async submitReview(event) {
    const item = this.data.reviewTarget;
    const decision = event.currentTarget.dataset.decision;
    if (!item || !['approved', 'returned'].includes(decision) || this.data.busy || this.data.reviewUncertain) return;
    const scope = this._reviewScope;
    if (!scope || scope.generation !== this._reviewGeneration || scope.identityKey !== this._identityKey
        || scope.selected !== this.data.selectedPatientId || scope.id !== item.id || scope.patient !== item.patient_id) {
      this.closeReview();
      return;
    }
    if (!this.reconcileIdentity()) return;
    const identityKey = this._identityKey;
    const comment = String(this.data.reviewComment || '').trim();
    if (decision === 'approved' && !item.canApprove) return this.setData({ error: '此条记录的证据类型需要在完整工作台核验；小程序不提供直接批准。' });
    if (decision === 'returned' && !comment) return this.setData({ error: '退回前请填写原因。' });
    this.setData({ busy: true, error: '', message: '' });
    try {
      const saved = await request(`/health-records/followups/${encodeURIComponent(item.id)}/review`, { method: 'POST', data: {
        expected_version: Number(item.mutation_version), decision,
        ...(item.current_evidence && item.current_evidence.source === 'external_form' && item.effective_response ? { evidence: item.effective_response } : {}),
        ...(comment ? { comment } : {}),
      }, header: { 'content-type': 'application/json' } });
      if (scope !== this._reviewScope || !this.reconcileIdentity(identityKey)) return;
      if (!matchesFollowupReview(saved, item, decision, this.data.actorId)) {
        return this.setData({ reviewUncertain: true, error: '无法核实审阅结果，请重新读取随访，勿重复提交。' });
      }
      this.closeReview();
      this.setData({ message: decision === 'approved' ? '随访审阅已通过。' : '随访已退回待重新填写。' });
      await this.refreshFollowups();
    } catch (error) {
      if (!this.reconcileIdentity(identityKey)) return;
      if (error.statusCode === 401) this.clearSensitiveState('登录已失效，请重新登录后查看患者信息。');
      else if (scope === this._reviewScope) this.setData({ reviewUncertain: true, error: errorText(error, '无法核实审阅结果，请重新读取随访。') });
    }
    finally { if (this.isCurrentIdentity(identityKey)) this.setData({ busy: false }); }
  },
  openReevaluate(event) {
    const item = [...this.data.followups, ...this.data.overviewItems].find((row) => row.id === event.currentTarget.dataset.id);
    if (!item || !item.canReevaluate) return;
    const now = new Date();
    const date = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    this.setData({ reevaluateTarget: item, reevaluateDate: date, reevaluateReason: '' });
  },
  closeReevaluate() { this.setData({ reevaluateTarget: null }); },
  onReevaluateDate(event) { this.setData({ reevaluateDate: event.detail.value }); },
  onReevaluateReason(event) { this.setData({ reevaluateReason: event.detail.value }); },
  async submitReevaluate() {
    const item = this.data.reevaluateTarget;
    if (!item || this.data.busy) return;
    if (!this.reconcileIdentity()) return;
    const identityKey = this._identityKey;
    if (!this.data.reevaluateDate) return this.setData({ error: '请选择复评计划日期。' });
    this.setData({ busy: true, error: '', message: '' });
    try {
      const date = new Date(`${this.data.reevaluateDate}T09:00:00`).toISOString();
      await request(`/health-records/followups/${encodeURIComponent(item.id)}/re-evaluate`, { method: 'POST', data: {
        scheduled_date: date,
        ...(this.data.reevaluateReason.trim() ? { reason: this.data.reevaluateReason.trim() } : {}),
      }, header: { 'content-type': 'application/json' } });
      if (!this.reconcileIdentity(identityKey)) return;
      this.setData({ reevaluateTarget: null, message: '复评节点已建立，并关联到原随访。' });
      await this.refreshFollowups();
    } catch (error) {
      if (!this.reconcileIdentity(identityKey)) return;
      if (error.statusCode === 401) this.clearSensitiveState('登录已失效，请重新登录后查看患者信息。');
      else this.setData({ error: errorText(error, '复评未建立，请刷新节点状态后重试。') });
    }
    finally { if (this.isCurrentIdentity(identityKey)) this.setData({ busy: false }); }
  },
});
