const { request, getSession } = require('../../../services/api');
const sessionDrafts = new WeakMap();
function replyDrafts(session) {
  if (!session?.identityConfirmed || session.role !== 'patient') return;
  if (!sessionDrafts.has(session)) sessionDrafts.set(session, new Map());
  return sessionDrafts.get(session);
}
const PAGE_SIZE = 100;
const OBJECT_ID = /^[0-9a-f]{24}$/i;
const sessionKey = (session) => `${String(session && session.user && (session.user.id || session.user.actor_id) || '')}|${String(session && session.sessionId || '')}`;
const sameSession = (expected) => {
  const current = getSession() || {};
  return !!(current.identityConfirmed && current.role === 'patient' && sessionKey(current) === sessionKey(expected));
};

const statusLabels = {
  pending_schedule: '待安排',
  pending: '待安排',
  done: '已完成',
  finished: '已完成',
  scheduled: '待随访',
  awaiting_fill: '待填写',
  filled: '已填写，待审核',
  in_review: '待审核',
  completed: '已完成',
  overdue: '已逾期',
  lost: '已失访',
  canceled: '已取消',
  cancelled: '已取消',
  missed: '未到访',
  rescheduled: '已改期',
};
const typeLabels = { phone: '电话', online: '线上', onsite: '门诊', home_visit: '家庭访视', remote_monitoring: '远程监测', group: '小组', other: '其他' };
const statusGroups = {
  pending: ['pending_schedule', 'pending', 'scheduled', 'awaiting_fill', 'filled', 'in_review', 'overdue', 'rescheduled'],
  completed: ['completed', 'done', 'finished'],
};
const replyLabels = { confirmed: '已确认参加', reschedule_requested: '改期申请待处理', reschedule_accepted: '医护已同意改期', reschedule_declined: '医护保留原安排' };
const formatDate = value => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '';
};
function formatReply(reply) {
  return { ...reply, key: reply.state + ':' + reply.requested_at, label: replyLabels[reply.state], originalLabel: formatDate(reply.original_date),
    proposedLabel: formatDate(reply.proposed_date) };
}
function formatFollowup(item) {
  const reply = item.appointment_response;
  const appointmentReply = reply ? formatReply(reply) : null;
  if (reply?.state === 'reschedule_requested' && !['scheduled', 'awaiting_fill', 'rescheduled', 'overdue'].includes(item.status)) {
    appointmentReply.label = '原随访已结束';
  }
  const canRespond = ['scheduled', 'awaiting_fill', 'rescheduled'].includes(item.status)
    && new Date(item.scheduled_date).getTime() > Date.now() && reply?.state !== 'reschedule_requested';
  return { ...item, status_label: statusLabels[item.status] || item.status || '状态未说明',
    type_label: typeLabels[item.follow_up_type] || item.follow_up_type || '方式未说明',
    scheduledLabel: formatDate(item.scheduled_date), actualLabel: formatDate(item.actual_date),
    appointmentReply,
    appointmentHistory: (item.appointment_response_history || []).map(formatReply),
    canConfirm: canRespond && reply?.state !== 'confirmed', canRequest: canRespond };
}

Page({
  data: { detailMode: false, detailUnavailable: false, followupFilter: 'all', followups: [], loading: false, loadingMore: false,
    loaded: false, hasMore: false, moreError: '', error: '', replyTargetId: '', replyEditorOpen: false, replySaving: false, replyError: '',
    proposedDate: '', proposedTime: '', replyReason: '' },
  onLoad(options = {}) {
    const hasFollowupId = Object.prototype.hasOwnProperty.call(options, 'followupId');
    this._followupId = typeof options.followupId === 'string' ? options.followupId : '';
    this.setData({ detailMode: hasFollowupId });
    if (typeof wx !== 'undefined' && hasFollowupId) wx.setNavigationBarTitle?.({ title: '随访详情' });
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    const session = getSession() || {};
    const key = sessionKey(session);
    if (this._sessionKey !== key) {
      this._activeLoad = null;
      this._activeReply = null;
      this.setData({ proposedDate: '', proposedTime: '', replyReason: '', originalTime: '' });
      this.setData({ followups: [], loading: false, loadingMore: false, loaded: false, hasMore: false,
        moreError: '', error: '', replyError: '', replyTargetId: '', replyEditorOpen: false, replySaving: false });
    }
    if (this.data.replyEditorOpen && this._sessionKey === key) return;
    if (this.data.detailMode && !this.data.replySaving) this.setData({ followups: [], loaded: false });
    this._sessionKey = key;
    this.loadFollowups(true);
  },
  onUnload() { this._activeLoad = null; this._activeReply = null; },
  navigationState() { if (this.data.replySaving) return 'pending'; },
  onReachBottom() {
    if (this.data.hasMore && !this.data.replyEditorOpen && !this.data.moreError) return this.loadMore();
  },
  async onPullDownRefresh() { try { if (!this.data.replyEditorOpen) await this.loadFollowups(true); } finally { wx.stopPullDownRefresh(); } },
  async loadFollowups(reset = true) {
    const session = getSession() || {};
    if (!session.identityConfirmed || session.role !== 'patient') {
      this._sessionKey = '';
      this.setData({ followups: [], loaded: true, hasMore: false, error: '请先使用患者账号登录并确认身份。' });
      return;
    }
    if (this.data.loading || this.data.loadingMore || this.data.replySaving) return;
    const detailMode = this.data.detailMode;
    const followupId = this._followupId;
    if (detailMode && !OBJECT_ID.test(followupId || '')) {
      this.setData({ followups: [], loaded: true, detailUnavailable: true, error: '随访入口已失效。' });
      return;
    }
    const load = {};
    this._activeLoad = load;
    const isCurrent = () => this._activeLoad === load;
    const skip = reset ? 0 : this.data.followups.length;
    this.setData({ [reset ? 'loading' : 'loadingMore']: true, error: reset ? '' : this.data.error, moreError: '',
      detailUnavailable: false });
    try {
      let result;
      if (detailMode) {
        const detail = await request(`/health-records/followups/${followupId}`);
        if (String(detail?.id || '').toLowerCase() !== followupId.toLowerCase()) throw new Error('暂时无法确认这条随访。');
        result = [detail];
      } else {
        const context = await request('/health-records/patient-context');
        if (!isCurrent()) return;
        if (!sameSession(session)) throw new Error('登录状态已变化，请重新进入患者页面。');
        if (!context || !context.patient_id) throw new Error('无法确定当前患者档案，请联系系统管理员。');
        const statuses = statusGroups[this.data.followupFilter] || [];
        const statusQuery = statuses.map(status => '&status=' + encodeURIComponent(status)).join('');
        result = await request(`/health-records/followups?patient_id=${encodeURIComponent(context.patient_id)}&skip=${skip}&limit=${PAGE_SIZE}${statusQuery}`);
      }
      if (!isCurrent()) return;
      if (!sameSession(session)) return this.setData({ followups: [], loaded: true, hasMore: false, error: '登录状态已变化，请重新进入患者页面。' });
      this._sessionKey = sessionKey(session);
      const items = (Array.isArray(result) ? result : []).map(formatFollowup);
      const followups = reset ? items : this.data.followups.concat(items);
      this.setData({ followups, loaded: true, hasMore: items.length === PAGE_SIZE, error: '',
        ...(reset ? { replyError: '' } : {}) });
    } catch (error) {
      if (!isCurrent()) return;
      if (!sameSession(session)) return this.setData({ followups: [], loaded: true, hasMore: false, error: '登录状态已变化，请重新进入患者页面。' });
      if (detailMode && [403, 404, 410].includes(error.statusCode)) {
        this.setData({ followups: [], loaded: true, detailUnavailable: true, error: '这条随访已不可查看。' });
        return;
      }
      if (reset) this.setData({ followups: [], loaded: true, error: error.message || '暂时无法读取随访安排。' });
      else this.setData({ moreError: error.message || '加载更多失败，请重试。' });
    } finally {
      if (isCurrent()) this.setData({ [reset ? 'loading' : 'loadingMore']: false });
    }
  },
  loadMore() {
    if (!this.data.detailMode) return this.loadFollowups(false);
  },
  selectFilter(event) {
    const filter = event.currentTarget.dataset.filter;
    if (!['all', 'pending', 'completed'].includes(filter) || filter === this.data.followupFilter || this.data.replySaving) return;
    this._activeLoad = null;
    this.setData({ followupFilter: filter, followups: [], loading: false, loadingMore: false, loaded: false, hasMore: false,
      error: '', moreError: '', replyTargetId: '', replyEditorOpen: false, replyError: '' });
    return this.loadFollowups(true);
  },
  showAllFollowups() {
    wx.redirectTo({ url: '/pages/patient/followups/index' });
  },
  confirmAppointment(event) {
    const item = this.data.followups.find(row => row.id === event.currentTarget.dataset.id);
    if (item?.canConfirm) return this.saveAppointmentReply(item, { response: 'confirmed' });
  },
  openAppointmentRequest(event) {
    const item = this.data.followups.find(row => row.id === event.currentTarget.dataset.id);
    if (!item?.canRequest || this.data.replySaving) return;
    const session = getSession();
    if (!sameSession(session) || this._sessionKey !== sessionKey(session)) return;
    const saved = replyDrafts(session).get(item.id);
    this.setData({ replyTargetId: item.id, replyEditorOpen: true, originalTime: item.scheduledLabel || '',
      proposedDate: saved?.proposedDate || '', proposedTime: saved?.proposedTime || '', replyReason: saved?.replyReason || '',
      replyError: saved && saved.version !== item.mutation_version ? '随访已更新，请核对原安排后再提交。' : '' });
  },
  onReplyLeave() {
    if (this.data.replySaving) return this.setData({ replyEditorOpen: false });
    if (this.data.replyEditorOpen) this.closeAppointmentRequest();
  },
  closeAppointmentRequest() {
    if (!this.data.replySaving) this.setData({ replyTargetId: '', replyEditorOpen: false, replyError: '' });
  },
  updateReply(patch) {
    const session = getSession();
    const item = this.data.followups.find(row => row.id === this.data.replyTargetId);
    if (!item || !this.data.replyEditorOpen || this.data.replySaving || !sameSession(session) || sessionKey(session) !== this._sessionKey) return;
    this.setData({ ...patch, replyError: '' });
    const { proposedDate, proposedTime, replyReason } = this.data;
    replyDrafts(session).set(item.id, { proposedDate, proposedTime, replyReason, version: item.mutation_version });
  },
  onProposedDate(event) { this.updateReply({ proposedDate: event.detail.value }); },
  onProposedTime(event) { this.updateReply({ proposedTime: event.detail.value }); },
  onReplyReason(event) { this.updateReply({ replyReason: event.detail.value }); },
  sendAppointmentRequest() {
    const item = this.data.followups.find(row => row.id === this.data.replyTargetId);
    if (!item?.canRequest) return;
    const { proposedDate, proposedTime, replyReason } = this.data;
    const proposed = new Date(`${proposedDate}T${proposedTime}:00+08:00`);
    if (!proposedDate || !proposedTime || !(proposed.getTime() > Date.now()) || !replyReason.trim()) {
      return this.setData({ replyError: '请填写未来的建议时间和改期说明。' });
    }
    return this.saveAppointmentReply(item, { response: 'reschedule_requested', proposed_date: proposed.toISOString(), reason: replyReason.trim() });
  },
  async saveAppointmentReply(item, data) {
    const session = getSession() || {};
    if (!sameSession(session) || this._sessionKey !== sessionKey(session) || !OBJECT_ID.test(item.id) || this.data.replySaving || this.data.loading || this.data.loadingMore) return;
    const submission = this._activeReply = {};
    const submittedDraft = replyDrafts(session).get(item.id);
    const current = () => submission === this._activeReply && sameSession(session);
    this.setData({ replySaving: true, replyError: '', replyTargetId: item.id, replyEditorOpen: data.response === 'reschedule_requested' });
    try {
      const latest = await request(`/health-records/followups/${encodeURIComponent(item.id)}/appointment-response`, {
        method: 'POST', data: { ...data, expected_version: Number(item.mutation_version || 0) },
      });
      if (latest?.id !== item.id || latest.appointment_response?.state !== data.response) {
        throw new Error('暂时无法确认本次回复，请刷新查看。');
      }
      if (sameSession(session) && replyDrafts(session).get(item.id) === submittedDraft) replyDrafts(session).delete(item.id);
      if (!current()) return;
      this.setData({ followups: this.data.followups.map(row => row.id === item.id ? formatFollowup(latest) : row), replyTargetId: '', replyEditorOpen: false });
    } catch (error) {
      if (current()) this.setData({ replyError: error.message || '回复未保存，请刷新后重试。' });
    } finally {
      if (current()) this.setData({ replySaving: false });
    }
  },
});
