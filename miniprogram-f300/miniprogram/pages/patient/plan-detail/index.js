const leaveReminder = require('../../../services/leaveReminder');
const { readTrainingCycles } = require('../../../services/trainingCycles');
const { emptyMeal, mealActions, mealLabels, mealTypes, diary } = require('./meal');
const { request, uploadFile, getSession, getAccessToken } = require('../../../services/api');
const { returnToRoleHome, openCapture } = require('../../../services/navigation');
const { localRecordTime, localRecordDate } = require('../../../utils/recordTime');
const sessionKey = (session) => `${String(session && session.user && (session.user.id || session.user.actor_id) || '')}|${String(session && session.sessionId || '')}`;
const sameSession = (expected) => {
  const current = getSession() || {};
  return !!(current.identityConfirmed && current.role === 'patient' && sessionKey(current) === sessionKey(expected));
};

function eventId() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const random = Math.floor(Math.random() * 16);
    return (char === 'x' ? random : ((random & 3) | 8)).toString(16);
  });
}
const feedbackStatusLabels = { completed: '已完成', partial: '部分完成', not_done: '未完成' };
const reviewStatusLabels = { pending: '待医护核验', verified: '核验通过', return_for_supplement: '请补充材料' };
const interventionLabels = {
  diet: '饮食',
  exercise: '运动',
  medication: '用药',
  psychology: '心理',
  questionnaire: '问卷',
  monitoring: '监测',
  education: '宣教',
  physiotherapy: '理疗护理',
};
const SUPPLEMENT_PAGE_SIZE = 20;
const emptyUpload = { submitPhase: '', uploadProgress: 0 };
const emptySupplements = {
  supplementSent: false, supplementPosePending: false, supplementRows: [], supplementSkip: 0, supplementHasMore: false, supplementsLoading: false, supplementsError: '',
};
const questionnaireStatusLabels = {
  assigned: '待填写', active: '填写中', submitted: '已提交，待医护核验', confirmed: '已核实',
  expired: '已过期', revoked: '已撤回', cancelled: '已取消',
  revoking: '正在撤回', revoke_failed: '撤回处理中', unavailable: '暂不可用',
};
const isQuestionnaireTaskId = (value) => /^[a-f\d]{24}$/i.test(String(value || ''));
const isFeedbackItem = (item) => item && item.intervention_type !== 'questionnaire';
const currentCycle = (cycles) => {
  // The training-cycle date boundaries are stored in the clinic's calendar (UTC+08:00).
  const today = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return cycles.find(cycle => /^\d{4}-\d{2}-\d{2}$/.test(cycle?.start_date)
    && /^\d{4}-\d{2}-\d{2}$/.test(cycle?.end_date)
    && cycle.start_date <= today && today <= cycle.end_date) || null;
};

function latestRecordIndexes(plan, rows) {
  const indexes = {};
  (plan.items || []).forEach((item, index) => {
    const found = rows.findIndex(row => row.version_id === plan.version_id && row.prescription_item_id === item.item_id);
    if (found >= 0) indexes[index] = found;
  });
  return indexes;
}

function preparePlan(plan) {
  if (!plan || !Array.isArray(plan.items)) return { plan, feedbackItems: [] };
  const labels = { pending: '待训练', submitted: '等待指导', verified: '已指导', return_for_supplement: '待补交' };
  const today = (plan.training_today?.items || []).map(row => ({ ...row, time: row.slot.slice(11), label: labels[row.status] }));
  let feedbackIndex = 0;
  const items = plan.items.map((item, instructionIndex) => {
    if (!item) return item;
    const typeLabel = interventionLabels[item.intervention_type] || '其他处方';
    if (item.intervention_type !== 'questionnaire') {
      const slots = today.filter(row => row.item_id === item.item_id && row.status === 'pending').map(row => row.slot);
      return { ...item, typeLabel, instructionIndex, feedbackIndex: feedbackIndex++, slots,
        slotLabels: slots.map(slot => slot.replace('T', ' ')), scheduleText: item.training_slots?.join('、').replace(/T/g, ' ') };
    }
    const taskId = String(item.questionnaire_task_id || '');
    const status = String(item.questionnaire_status || '');
    return {
      ...item, typeLabel,
      questionnaireTaskId: status !== 'unavailable' && isQuestionnaireTaskId(taskId) ? taskId.toLowerCase() : '',
      questionnaireStatusLabel: questionnaireStatusLabels[status] || status || '状态待同步',
      questionnairePhaseLabel: item.questionnaire_phase === 'before_training' ? '训练前'
        : item.questionnaire_phase === 'after_training' ? '训练后' : '',
    };
  });
  const completionDate = localRecordTime(plan.completion?.completed_at);
  const exercises = items.flatMap((item, index) => item?.intervention_type === 'exercise'
    ? [{ index, name: item.name, feedbackIndex: item.feedbackIndex }] : []);
  const preparedPlan = { ...plan, today, items, completionDate, exercises,
    startLabel: localRecordDate(plan.content?.start_date), endLabel: localRecordDate(plan.content?.end_date),
    publishedLabel: localRecordTime(plan.published_at), canAsk: /^[a-f0-9]{24}$/i.test(plan.version_id || '') };
  return { plan: preparedPlan, feedbackItems: items.filter(isFeedbackItem) };
}

Page({
  ...mealActions({ getSession, sameSession, sessionKey, uploadFile }),
  data: {
    mealLabels, meal: emptyMeal(), recognizing: false,
    journal: false, week: null, day: '', categoryIndex: 0, recordId: '',
    journalLabels: ['全部类型', '运动', '饮食', '用药', '心理'],
    expandedId: '', receiptId: '', receiptPosePending: false, latestRows: {}, planId: '', plan: null, feedbackItems: [], feedback: [], ...emptySupplements, trainingCycles: [], cycleTotal: 0, cyclesLoadingMore: false, currentTrainingCycle: null,
    cycleLoading: false, cycleError: '', loading: false, loaded: false, submitting: false, ...emptyUpload,
    error: '', feedbackError: '', submitError: '', feedbackSkip: 0, feedbackHasMore: false, feedbackLoading: false, selectedItemIndex: 0, selectedStatusIndex: 0,
    statusOptions: ['已完成', '部分完成', '未完成'], statusValues: ['completed', 'partial', 'not_done'], feelings: '',
    selectedVideoPath: '', selectedVideoName: '', requestedFeedbackStatus: '',
  },
  ...leaveReminder,
  navigationState() {
    if (this.data.submitting || [...this.data.feedback, ...this.data.supplementRows].some(row => row.supplementSubmitting)) return 'pending';
    const filled = row => row.meal?.photo || row.meal?.food || row.meal?.type >= 0 || row.meal?.time || row.feelings || row.alternateNote || row.selectedVideoPath || row.selectedStatusIndex;
    if (filled(this.data) || this._pendingFeedback ||
        Array.from(this._itemDrafts?.values() || []).some(row => row.pending || filled(row.values)) ||
        Array.from(this._supplementDrafts?.values() || []).some(row => row.supplementNote || row.supplementVideoPath)) return 'draft';
  },
  returnToSource() {
    const state = this.navigationState();
    if (state === 'pending') return;
    const back = () => {
      if (this._leaveState) wx.disableAlertBeforeUnload?.();
      this._leaveState = undefined;
      wx.navigateBack({ fail: () => this.goHome() });
    };
    if (!state) return back();
    wx.showModal({ title: '放弃其他未提交的反馈？', confirmText: '放弃填写', cancelText: '继续填写',
      success: result => { if (result.confirm && this.navigationState() !== 'pending') back(); } });
  },
  onLoad(options = {}) {
    this._requestedItem = String(options.item_id || '');
    this._openFeedback = options.view === 'feedback';
    this._openHistory = options.view === 'history';
    this._requestedRevision = String(options.revision || '');
    this._requestedFeedbackId = /^[a-f\d]{24}$/i.test(options.feedback_id || '') ? options.feedback_id.toLowerCase() : '';
    this._notificationFeedbackId = this._requestedRevision ? this._requestedFeedbackId : '';
    if (this._openHistory) wx.setNavigationBarTitle?.({ title: '执行记录' });
    this.setData({ planId: String(options.plan_id || ''), journal: this._openHistory,
      recordId: this._openHistory && /^[a-f0-9]{24}$/i.test(options.record || '') ? options.record : '' });
  },
  onShow() {
    this._visible = true;
    if (this.data.recordingOpen) this.closeRecorder();
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    const session = getSession() || {};
    if (!session.identityConfirmed || session.role !== 'patient') {
      this._sessionKey = '';
      this._pendingFeedback = null;
      this._itemDrafts = new Map();
      this.resetSupplements();
      this.setData({ guided: null, slotChoices: {}, meal: emptyMeal(), recognizing: false, plan: null, week: null, feedbackItems: [], feedback: [], trainingCycles: [], cycleTotal: 0, cyclesLoadingMore: false, acceptedCount: 0, currentTrainingCycle: null, receiptPosePending: false, receiptId: '',
        cycleLoading: false, cycleError: '', loaded: true, loading: false, submitting: false, ...emptyUpload,
        feedbackLoading: false, feedbackSkip: 0, feedbackHasMore: false, selectedItemIndex: 0,
        error: '请先使用患者账号登录并确认身份。', feedbackError: '', feelings: '', alternateNote: '', selectedVideoPath: '', selectedVideoName: '' });
      return;
    }
    const key = sessionKey(session);
    if (this._sessionKey !== key) {
      this._pendingFeedback = null;
      this._itemDrafts = new Map();
      this.resetSupplements();
      this.setData({ guided: null, slotChoices: {}, meal: emptyMeal(), recognizing: false, plan: null, week: null, feedbackItems: [], feedback: [], trainingCycles: [], cycleTotal: 0, cyclesLoadingMore: false, acceptedCount: 0, currentTrainingCycle: null, receiptPosePending: false, receiptId: '',
        cycleLoading: false, cycleError: '', loaded: false, loading: false, submitting: false, ...emptyUpload,
        feedbackLoading: false, feedbackSkip: 0, feedbackHasMore: false, selectedItemIndex: 0, error: '',
        feedbackError: '', feelings: '', alternateNote: '', selectedVideoPath: '', selectedVideoName: '' });
    }
    this._sessionKey = key;
    this.syncLeaveReminder();
    return this.loadPlan(session);
  },
  onPullDownRefresh() { if (this.data.recordingOpen) return wx.stopPullDownRefresh(); this.loadPlan().finally(() => wx.stopPullDownRefresh()); },
  retryPlan() { return this.loadPlan(); },
  goHome() { returnToRoleHome(getSession()?.role); },
  openPlanReport() {
    const session = getSession();
    const id = String(this.data.planId || '');
    if (!sameSession(session) || this._planSessionKey !== sessionKey(session) || !this.data.plan?.completion || !/^[a-f\d]{24}$/i.test(id)) return;
    wx.navigateTo({ url: `/pages/patient/reports/index?view=rehab&plan_id=${encodeURIComponent(id)}` });
  },
  retryTrainingCycles() { return this.loadTrainingCycles(); },
  async loadPlan(session = getSession() || {}) {
    if (!session.identityConfirmed || session.role !== 'patient') return this.setData({ plan: null, feedback: [], loaded: true, error: '请先使用患者账号登录并确认身份。' });
    if (this.data.loading) return;
    if (!this.data.planId) return this.setData({ loaded: true, error: '方案标识缺失，请返回列表重试。' });
    this.setData({ loading: true, error: '', feedbackError: '' });
    try {
      const plan = await request(`/rehabilitation/publications/my-plans/${encodeURIComponent(this.data.planId)}`);
      if (!sameSession(session)) return;
      const prepared = preparePlan(plan);
      const key = sessionKey(session);
      const versionChanged = this._planSessionKey !== key || this.data.plan?.version_id !== plan?.version_id;
      this._planSessionKey = key;
      const previous = this.data.feedbackItems[this.data.selectedItemIndex]?.item_id;
      const currentIndex = prepared.feedbackItems.findIndex(item => item.item_id && item.item_id === previous);
      if (versionChanged || currentIndex < 0 || plan?.completion) {
        this._pendingFeedback = null;
        this._itemDrafts = new Map();
        // A training shortcut cannot target an earlier diet, medication or questionnaire item.
        const next = prepared.plan?.today?.find(row => row.status === 'pending');
        const selectedItemIndex = prepared.feedbackItems.find(item => item.item_id === next?.item_id)?.feedbackIndex
          ?? prepared.plan?.exercises?.[0]?.feedbackIndex ?? 0;
        this.setData({ slotChoices: {}, guided: null, expandedId: '', receiptId: '', latestRows: {}, feedbackSent: false, meal: emptyMeal(), recognizing: false, selectedItemIndex, selectedStatusIndex: 0, feelings: '', alternateNote: '', selectedVideoPath: '', selectedVideoName: '',
          submitting: false, submitError: '', ...emptyUpload });
      } else if (currentIndex !== this.data.selectedItemIndex) {
        this.setData({ selectedItemIndex: currentIndex });
      }
      const slotChoices = versionChanged ? {} : { ...this.data.slotChoices };
      for (const item of prepared.feedbackItems) {
        if (!item.training_slots) continue;
        const previousSlot = slotChoices[item.item_id];
        if (!previousSlot) slotChoices[item.item_id] = item.slots[0] || '';
        item.slotIndex = item.slots.indexOf(slotChoices[item.item_id]);
        item.slotLabel = item.slotLabels[item.slotIndex] || '场次已变化，请重新选择';
      }
      this.setData({ ...prepared, slotChoices, loaded: true });
      const cycleRead = this.loadTrainingCycles(session);
      await Promise.all([this.loadFeedback(session), this.loadSupplements(session)]);
      if (this._requestedFeedbackId && sameSession(session)) {
        await this.loadRequestedFeedback(session);
      }
      if ((this._openFeedback || this._requestedItem) && sameSession(session)) {
        this._openFeedback = false;
        // Show any returned training feedback before the new submission form.
        const direct = this._requestedItem;
        this._requestedItem = '';
        if (direct) this.expandItem(plan.items.findIndex(item => item.item_id === direct));
        else if (!plan.completion && prepared.feedbackItems.length && !this.data.supplementRows.length && !this.data.supplementsError) this.goToFeedback();
      }
      if (this._openHistory) await cycleRead;
      if (this._openHistory && sameSession(session)) {
        this._openHistory = false;
        this.setData({ loaded: true }, () => {
          if (sameSession(session)) this.scrollToHistory(0);
        });
      }
    } catch (error) {
      if (!sameSession(session)) return;
      if ([403, 404].includes(error.statusCode)) {
        this._pendingFeedback = null;
        this._itemDrafts = new Map();
        this.resetSupplements();
        this.setData({ guided: null, meal: emptyMeal(), recognizing: false, plan: null, feedback: [], feedbackItems: [], trainingCycles: [], cycleTotal: 0, cyclesLoadingMore: false, acceptedCount: 0, currentTrainingCycle: null, receiptPosePending: false, receiptId: '',
          submitting: false, feelings: '', alternateNote: '', selectedVideoPath: '', selectedVideoName: '', ...emptyUpload });
      }
      this.setData({ loaded: true, error: error.message || '暂时无法读取康复方案。' });
      if (error.statusCode === 404 && this._notificationFeedbackId) {
        this._requestedFeedbackId = this._notificationFeedbackId;
        await this.loadRequestedFeedback(session, true);
        if (!sameSession(session)) return;
      }
    } finally { if (sameSession(session)) this.setData({ loading: false }); }
  },
  async loadTrainingCycles(session = getSession() || {}) {
    if (!this.data.planId || !session.identityConfirmed || session.role !== 'patient') return;
    return this.readCyclePage(session, false);
  },
  async loadMoreCycles() {
    const session = getSession() || {};
    if (!session.identityConfirmed || session.role !== 'patient' || !this.data.planId || this.data.cycleLoading ||
        this.data.cyclesLoadingMore || this.data.trainingCycles.length >= this.data.cycleTotal) return;
    return this.readCyclePage(session, true);
  },
  async readCyclePage(session, more) {
    const { trainingCycles, cycleTotal, planId } = this.data;
    const ticket = this._cycleRead = (this._cycleRead || 0) + 1;
    const current = () => sameSession(session) && this.data.planId === planId && this._cycleRead === ticket;
    this.setData({ cycleLoading: !more, cyclesLoadingMore: more, cycleError: '' });
    try {
      const result = await readTrainingCycles(request, planId, current,
        more ? trainingCycles : [], more ? cycleTotal : undefined);
      if (current()) this.setData({ trainingCycles: result.items, cycleTotal: result.total,
        acceptedCount: result.items.filter(cycle => cycle.status === 'accepted').length,
        currentTrainingCycle: currentCycle(result.items) });
    } catch (error) {
      if (current()) this.setData({ cycleError: error.message || '暂时无法读取训练周期。' });
    } finally {
      if (current()) this.setData({ cycleLoading: false, cyclesLoadingMore: false });
    }
  },
  async loadFeedback(session = getSession() || {}, reset = true) {
    const plan = this.data.plan;
    if (!plan || !plan.version_id || this.data.feedbackLoading) return;
    const skip = reset ? 0 : this.data.feedbackSkip;
    this.setData({ feedbackLoading: true });
    try {
      const { journal, categoryIndex, day, recordId } = this.data;
      let query = 'skip=' + skip + '&limit=' + (journal ? 20 : 100);
      if (journal) {
        query += '&journal=true';
        if (day) query += '&day=' + encodeURIComponent(day);
        if (categoryIndex) query += '&category=' + ['','exercise','diet','medication','psychology'][categoryIndex];
        if (recordId) query += '&feedback_id=' + recordId;
      }
      const result = await request(`/rehabilitation/plans/${encodeURIComponent(this.data.planId)}/patient-feedback?${query}`);
      if (!sameSession(session) || this.data.plan?.version_id !== plan.version_id) return;
      if (!result || !Array.isArray(result.items) || typeof result.total !== 'number') throw new Error('反馈列表格式异常。');
      const rows = result.items.map(item => this.feedbackRow(item, plan));
      const feedback = reset ? rows : [...new Map(this.data.feedback.concat(rows).map(row => [row.id, row])).values()];
      this.setData({ feedback, week: result.week || null, latestRows: latestRecordIndexes(plan, feedback), feedbackSkip: skip + rows.length,
        feedbackHasMore: skip + rows.length < result.total, feedbackError: '' });
      this.loadPoseSummaries(session, rows);
    } catch (error) {
      if (!sameSession(session)) return;
      this._feedbackRetryReset = reset;
      this.setData({ feedbackError: error.message || '暂时无法读取执行反馈。' });
    } finally { if (sameSession(session)) this.setData({ feedbackLoading: false }); }
  },
  feedbackRow(item, plan) {
    const currentVersion = item.version_id === plan.version_id;
    const prescription = currentVersion && (plan.items || []).find(entry => entry.item_id === item.prescription_item_id);
    const interventionType = item.intervention_type || (currentVersion && prescription && prescription.intervention_type);
    const needsTrainingReview = interventionType === 'exercise' && ['completed', 'partial'].includes(item.execution_status);
    const canSupplement = needsTrainingReview && item.clinical_review?.status === 'return_for_supplement';
    return {
      ...item, slotLabel: item.training_slot?.replace('T', ' '), performedLabel: localRecordTime(item.performed_at),
      mealLabel: mealLabels[mealTypes.indexOf(item.diet_log?.meal_type)] || '', canSupplement, needsTrainingReview, poseSummary: '',
      itemLabel: item.prescription_item_name || prescription?.name || '执行反馈',
      statusLabel: feedbackStatusLabels[item.execution_status] || item.execution_status || '未记录',
      reviewStatusLabel: needsTrainingReview ? reviewStatusLabels[item.clinical_review?.status] || '待医护核验' : '',
      supplements: (item.supplements || []).map(supplement => ({ ...supplement, createdLabel: localRecordTime(supplement.created_at),
        attachmentNames: (supplement.attachments || []).map(attachment => attachment.name).filter(Boolean).join('、'),
      })),
    };
  },
  refreshPose(event) {
    const row = this.data.feedback.find(item => item.id === event.currentTarget.dataset.id);
    if (row) return this.loadPoseSummaries(getSession(), [row]);
  },
  async togglePosePreview(event) {
    const session = getSession();
    const row = this.data.feedback.find(item => item.id === event.currentTarget.dataset.id);
    if (!row?.previewId || !session || !sameSession(session) || sessionKey(session) !== this._planSessionKey) return;
    try {
      const result = row.preview ? null : await request('/rehabilitation/plans/' + encodeURIComponent(this.data.planId) +
        '/patient-feedback/media/' + encodeURIComponent(row.previewId) + '/pose-preview');
      if (!sameSession(session)) return;
      const index = this.data.feedback.findIndex(item => item.id === row.id && item.previewId === row.previewId);
      if (index >= 0) this.setData({ ['feedback[' + index + '].preview']: result?.image || '' });
    } catch (_) { wx.showToast({ title: '暂时无法显示骨架画面', icon: 'none' }); }
  },
  async loadPoseSummaries(session, rows) {
    const videoRows = (rows || []).filter(row => row.needsTrainingReview &&
      ((row.attachments || []).some(a => String(a.content_type || '').startsWith('video/')) || row.supplements?.length));
    for (const row of videoRows) {
      if (!session || !sameSession(session)) return;
      const version = this.data.plan?.version_id;
      let latest, bindingPending;
      try {
        const res = await request('/rehabilitation/plans/' + encodeURIComponent(this.data.planId) +
          '/patient-feedback/' + encodeURIComponent(row.id) + '/pose-analyses');
        bindingPending = res?.pose_binding_pending;
        latest = bindingPending ? null : res?.items?.[res.items.length - 1];
      } catch (_) { /* Keep the clinical review visible and allow refresh. */ }
      if (!sameSession(session) || version !== this.data.plan?.version_id) return;
      const idx = this.data.feedback.findIndex(item => item.id === row.id);
      if (idx < 0) continue;
      const pending = !latest || ['processing', 'pending'].includes(latest.status);
      const done = latest?.status === 'completed';
      const joints = done ? Object.values(latest.joint_rom || {}).sort((a,b) => b.range_deg - a.range_deg).slice(0, 3) : [];
      const meta = done && latest.video_meta;
      const gaps = latest?.quality?.paired_angle_gaps || {};
      const labels = { shoulder: '肩', elbow: '肘', hip: '髋', knee: '膝' };
      const main = joints.find(j => j.motion_cycles);
      const patch = {
        paired: done ? Object.keys(labels).filter(key => gaps[key]?.samples >= 3).map(key =>
          labels[key] + ' ' + gaps[key].mean_abs_deg + '°（' + gaps[key].samples + ' 帧）') : [],
        sampleEnd: meta?.sample_limit_reached ? '仅分析到视频第 ' + meta.last_sample_sec + ' 秒，未覆盖全程' : '',
        poseCoverage: meta?.sampled_frames && Number.isInteger(meta.detected_frames)
          ? '服务器采样 ' + meta.sampled_frames + ' 帧，其中 ' + meta.detected_frames + ' 帧检测到人体' : '',
        poseDetails: done ? Array.from(new Set([...(latest.quality?.warnings || []), ...(latest.evaluation?.key_findings || [])])).slice(1) : [],
        posePending: pending, previewId: done && latest.has_preview ? latest.media_id : '', preview: '',
        poseSummary: bindingPending ? '反馈已保存，视频分析尚未关联，请稍后刷新。' : done ? latest.evaluation?.summary || '请查看医护意见' :
          !latest ? '暂未取得结果' : pending ? '骨架分析排队中' : '未能分析，请联系医护核对。',
        poseHint: done ? latest.quality?.warnings?.[0] || latest.evaluation?.key_findings?.[0] || '' : '',
        joints: joints.map(j => j.label + ' ' + j.min_deg + '°–' + j.max_deg + '°'),
        cycles: done && latest.quality?.person_detected && main?.motion_cycles ?
          main.label + '约 ' + main.motion_cycles + ' 次往返（仅采样片段，不代表完成次数）' : '',
      };
      this.setData({ ['feedback[' + idx + ']']: { ...this.data.feedback[idx], ...patch } });
    }
  },
  resetSupplements() {
    this._supplementVersion = (this._supplementVersion || 0) + 1;
    this._pendingSupplements = null;
    this._supplementDrafts = null;
    this._pinnedSupplementId = '';
    this.setData(emptySupplements);
  },
  supplementRow(row) {
    const draft = this._supplementDrafts?.get(row.id);
    return draft && draft.revision === row.clinical_review?.revision ? { ...row, ...draft } : row;
  },
  async loadSupplements(session = getSession() || {}, reset = true) {
    const plan = this.data.plan;
    if (!plan?.version_id || !sameSession(session) || (!reset && (this.data.supplementsLoading || !this.data.supplementHasMore))) return;
    const version = this._supplementVersion = (this._supplementVersion || 0) + 1;
    const current = () => sameSession(session) && this._supplementVersion === version;
    const coverage = reset ? Math.max(SUPPLEMENT_PAGE_SIZE, this.data.supplementSkip) : 0;
    let skip = reset ? 0 : this.data.supplementSkip;
    let total;
    const rows = [];
    this.setData({ supplementsLoading: true, supplementsError: '' });
    try {
      do {
        const query = `review_status=return_for_supplement&skip=${skip}&limit=${SUPPLEMENT_PAGE_SIZE}`;
        const result = await request(`/rehabilitation/plans/${encodeURIComponent(this.data.planId)}/patient-feedback?${query}`);
        if (!current()) return;
        if (!Array.isArray(result?.items) || !Number.isSafeInteger(result.total) || result.total < 0
            || (!result.items.length && skip < result.total)) throw new Error('补交列表格式异常。');
        total = result.total;
        skip += result.items.length;
        rows.push(...result.items.map(item => this.feedbackRow(item, plan)).filter(row => row.canSupplement));
      } while (skip < coverage && skip < total);
      const pinnedId = this._pinnedSupplementId;
      if (reset && pinnedId && !rows.some(row => row.id === pinnedId)) {
        const result = await request(`/rehabilitation/plans/${encodeURIComponent(this.data.planId)}/patient-feedback?review_status=return_for_supplement&feedback_id=${pinnedId}&limit=1`);
        if (!current()) return;
        const item = result?.items?.find(row => row.id === pinnedId);
        const pinned = item && this.feedbackRow(item, plan);
        if (pinned?.canSupplement) rows.push(pinned);
        else this._pinnedSupplementId = '';
      }
      const previous = reset ? [] : this.data.supplementRows;
      const supplementRows = [...new Map(previous.concat(rows.map(row => this.supplementRow(row))).map(row => [row.id, row])).values()];
      this.setData({ supplementRows, supplementSkip: skip, supplementHasMore: skip < total });
    } catch (error) {
      if (current()) this.setData({ supplementsError: error.message || '暂时无法读取待补交材料。' });
    } finally {
      if (current()) this.setData({ supplementsLoading: false });
    }
  },
  loadMoreSupplements() { return this.loadSupplements(getSession() || {}, false); },
  retrySupplements() { return this.loadSupplements(); },
  loadMoreFeedback() { return this.loadFeedback(getSession() || {}, false); },
  retryFeedback() { return this.loadFeedback(getSession() || {}, this._feedbackRetryReset); },
  retryRequestedFeedback() {
    const session = getSession() || {};
    if (this._requestedFeedbackId && sameSession(session)) return this.loadRequestedFeedback(session);
  },
  async loadRequestedFeedback(session, archived = false) {
    const id = this._requestedFeedbackId;
    let row = this.data.supplementRows.find(item => item.id === id) || this.data.feedback.find(item => item.id === id);
    try {
      if (this._requestedRevision || !row || (row.canSupplement && !this.data.supplementRows.some(item => item.id === id))) {
        const result = await request(`/rehabilitation/plans/${encodeURIComponent(this.data.planId)}/patient-feedback?feedback_id=${id}&limit=1`);
        if (!sameSession(session)) return;
        const item = result?.items?.find(entry => entry.id === id);
        if (!item) {
          this.setData({ requestedFeedbackStatus: '没有找到这条训练反馈，请从待办列表重新确认。' });
          return;
        }
        row = this.feedbackRow(item, this.data.plan || {});
        if (!row.canSupplement) {
          const present = this.data.feedback.some(item => item.id === id);
          this.setData({ feedback: present ? this.data.feedback.map(item => item.id === id ? row : item) : [...this.data.feedback, row] });
        }
      }
      if (this._requestedRevision && String(row.clinical_review?.revision) !== this._requestedRevision) {
        const previous = row.review_history?.find(entry => String(entry.revision) === this._requestedRevision);
        if (!previous) throw new Error('未找到对应的历史指导意见，请重试。');
        row = { ...row, clinical_review: previous, reviewStatusLabel: reviewStatusLabels[previous.status], canSupplement: false, historical: true };
      }
      if (archived) row = { ...row, canSupplement: false, archived: true };
      if (row.canSupplement) {
        this._pinnedSupplementId = id;
        if (!this.data.supplementRows.some(item => item.id === id)) {
          this.setData({ supplementRows: [...this.data.supplementRows, this.supplementRow(row)] });
        }
      }
      this._requestedFeedbackId = '';
      const guided = row.needsTrainingReview && (archived || row.historical || row.clinical_review?.status === 'verified') ? row : null;
      this.setData({ requestedFeedbackStatus: '', guided }, () => {
        if (!sameSession(session)) return;
        const section = row.canSupplement ? 'supplement' : 'feedback';
        wx.pageScrollTo?.({ selector: '#' + section + '-' + id, duration: 0 });
        const revision = row.clinical_review?.revision;
        if (!this.data.journal && (guided || row.canSupplement) && Number.isSafeInteger(revision) && revision > 0) {
          request(`/rehabilitation/plans/${this.data.planId}/patient-feedback/${id}/reviews/${revision}/read`, { method: 'POST' })
            .catch(() => {
              if (!sameSession(session)) return;
              this._requestedFeedbackId = id;
              this.setData({ requestedFeedbackStatus: '已读状态同步失败，可重试。' });
            });
        }
      });
    } catch (error) {
      if (sameSession(session)) this.setData({ requestedFeedbackStatus: error.message || '暂时无法读取这条训练反馈。' });
    }
  },
  updateSupplementRow(id, patch) {
    const row = this.data.supplementRows.find(item => item.id === id);
    if (!row) return;
    this._supplementDrafts = this._supplementDrafts || new Map();
    const previous = this._supplementDrafts.get(id);
    const revision = row.clinical_review?.revision;
    this._supplementDrafts.set(id, { ...(previous?.revision === revision ? previous : null), ...patch, revision });
    this.setData({ supplementRows: this.data.supplementRows.map(item => item.id === id ? { ...item, ...patch } : item) });
    this.syncLeaveReminder();
  },
  chooseSupplementVideo(event) {
    const id = event.currentTarget.dataset.id;
    const selected = this.data.supplementRows.find(item => item.id === id);
    const session = getSession() || {};
    if (!sameSession(session) || !selected || selected.supplementSubmitting) return;
    if (!wx.chooseMedia) return wx.showToast({ title: '当前微信版本不支持选择视频', icon: 'none' });
    wx.chooseMedia({ count: 1, mediaType: ['video'], sourceType: ['album', 'camera'], maxDuration: 300,
      success: result => {
        const current = this.data.supplementRows.find(item => item.id === id);
        if (!sameSession(session) || !current || current.clinical_review?.revision !== selected.clinical_review?.revision) return;
        const file = result.tempFiles && result.tempFiles[0];
        if (!file || !file.tempFilePath) return;
        const name = String(file.tempFilePath).split('/').pop() || '补充训练视频';
        if (!['mp4', 'webm'].includes(name.split('.').pop().toLowerCase())) return wx.showToast({ title: '请选取 MP4 或 WebM 视频', icon: 'none' });
        if (Number(file.size) > 20 * 1024 * 1024) return wx.showToast({ title: '视频不能超过 20 MB', icon: 'none' });
        this._pendingSupplements = this._pendingSupplements || {};
        delete this._pendingSupplements[id];
        this.updateSupplementRow(id, { supplementVideoPath: file.tempFilePath, supplementVideoName: name, supplementError: '' });
      },
    });
  },
  onSupplementNoteInput(event) { this.updateSupplementRow(event.currentTarget.dataset.id, { supplementNote: event.detail.value }); },
  async submitSupplement(event) {
    const id = event.currentTarget.dataset.id;
    const feedback = this.data.supplementRows.find(item => item.id === id);
    const session = getSession() || {};
    if (!feedback?.canSupplement || feedback.supplementSubmitting || !session.identityConfirmed || session.role !== 'patient') return;
    const note = String(feedback.supplementNote || '').trim();
    if (!note) return wx.showToast({ title: '请填写补充说明', icon: 'none' });
    if (!feedback.supplementVideoPath) return wx.showToast({ title: '请选择补充训练视频', icon: 'none' });
    this._pendingSupplements = this._pendingSupplements || {};
    const fingerprint = JSON.stringify([sessionKey(session), this.data.planId, id, feedback.clinical_review?.revision, note, feedback.supplementVideoPath]);
    let pending = this._pendingSupplements[id];
    if (!pending || pending.fingerprint !== fingerprint) {
      pending = { fingerprint, event_id: eventId(), media_ids: [] };
      this._pendingSupplements[id] = pending;
    }
    const current = () => sameSession(session) && this._pendingSupplements?.[id] === pending
      && this.data.supplementRows.some(row => row.id === id && row.clinical_review?.revision === feedback.clinical_review?.revision);
    this.updateSupplementRow(id, { supplementSubmitting: true, supplementError: '', supplementPhase: 'submitting', supplementProgress: 0 });
    try {
      if (!pending.media_ids.length) {
        this.updateSupplementRow(id, { supplementPhase: 'uploading' });
        const media = await uploadFile(`/rehabilitation/plans/${encodeURIComponent(this.data.planId)}/patient-feedback/media`,
          feedback.supplementVideoPath, 'file', progress => {
            if (current()) this.updateSupplementRow(id, { supplementProgress: progress });
          });
        if (!current()) return;
        if (!media || !media.id || !['video/mp4', 'video/webm'].includes(media.content_type)) throw new Error('视频上传结果无效，请重新选择后重试。');
        pending.media_ids = [media.id];
      }
      this.updateSupplementRow(id, { supplementPhase: 'submitting' });
      const result = await request(`/rehabilitation/plans/${encodeURIComponent(this.data.planId)}/patient-feedback/${encodeURIComponent(id)}/supplements`, {
        method: 'POST', data: { event_id: pending.event_id, note, media_ids: pending.media_ids },
        header: { 'content-type': 'application/json' },
      });
      if (!current()) return;
      if (result?.feedback?.id !== id) throw new Error('未能确认补交结果，请重试。');
      delete this._pendingSupplements[id];
      this._supplementDrafts?.delete(id);
      if (this._pinnedSupplementId === id) this._pinnedSupplementId = '';
      const row = this.feedbackRow({ ...result.feedback, intervention_type: result.feedback.intervention_type || feedback.intervention_type }, this.data.plan);
      this.setData({
        feedback: this.data.feedback.map(item => item.id === id ? row : item),
        supplementRows: this.data.supplementRows.filter(item => item.id !== id),
        supplementSent: true, supplementPosePending: !!result.pose_binding_pending,
      });
      this.syncLeaveReminder();
      wx.showToast?.({ title: '材料已提交，待医护核验', icon: 'success' });
      this.loadPoseSummaries(session, [row]);
      await this.loadSupplements(session);
    } catch (error) {
      if (!current()) return;
      this.updateSupplementRow(id, { supplementSubmitting: false, supplementPhase: '',
        supplementError: error.message || '补充材料提交失败，请重试。' });
    }
  },
  onItemChange(event) { this.selectFeedbackItem(Number(event.detail.value)); },
  selectFeedbackItem(index) {
    if (!this.data.feedbackItems[index] || this.data.submitting || index === this.data.selectedItemIndex) return;
    const { feedbackItems, selectedItemIndex, selectedStatusIndex, feelings, selectedVideoPath, selectedVideoName, submitError } = this.data;
    const previous = feedbackItems[selectedItemIndex]?.item_id;
    const next = feedbackItems[index]?.item_id;
    if (!next || this._planSessionKey !== sessionKey(getSession() || {})) return;
    // Page memory only. Retain the retry key together with the original item and video.
    if (previous) this._itemDrafts.set(previous, {
      values: { meal: this.data.meal, alternateNote: this.data.alternateNote, selectedStatusIndex, feelings, selectedVideoPath, selectedVideoName, submitError },
      pending: this._pendingFeedback,
    });
    const draft = this._itemDrafts.get(next);
    this._itemDrafts.delete(next);
    this._pendingFeedback = draft?.pending || null;
    this.setData({ feedbackSent: false, meal: emptyMeal(), recognizing: false, selectedItemIndex: index, ...emptyUpload, selectedStatusIndex: 0, feelings: '', alternateNote: '',
      selectedVideoPath: '', selectedVideoName: '', submitError: '', ...draft?.values });
      this.syncLeaveReminder();
  },
  toggleDrawer(event) {
    const index = Number(event.currentTarget.dataset.index);
    const item = this.data.plan?.items?.[index];
    if (!item || this.data.submitting || this.data.recognizing || this.data.recordingOpen) return;
    if (this.data.expandedId === item.item_id) return this.setData({ expandedId: '' });
    this.expandItem(index);
  },
  expandItem(index, target) {
    const item = this.data.plan?.items?.[index];
    if (!item || this.data.submitting || this.data.recognizing || this.data.recordingOpen ||
        this._planSessionKey !== sessionKey(getSession() || {})) return;
    if (!this.data.plan.completion && item.feedbackIndex !== undefined) this.selectFeedbackItem(item.feedbackIndex);
    this.setData({ expandedId: item.item_id, receiptId: '', feedbackSent: false }, () => {
      wx.pageScrollTo?.({ selector: target || '#instruction-' + index, duration: 0 });
    });
  },
  showRecord(event) {
    const row = this.data.feedback[Number(event.currentTarget.dataset.row)];
    if (row && row.version_id === this.data.plan.version_id && row.prescription_item_id === this.data.expandedId)
      this.openJournal(row.id);
  },
  goToFeedback() {
    const item = this.data.feedbackItems[this.data.selectedItemIndex];
    if (item) this.expandItem(item.instructionIndex, '#execution-feedback');
  },
  locateExercise(event) {
    const index = Number(event.currentTarget.dataset.index);
    if (this.data.plan?.items?.[index]?.intervention_type === 'exercise') this.expandItem(index);
  },
  goToPrescriptionItems() { wx.pageScrollTo?.({ selector: '#prescription-items', duration: 250 }); },
  previewAttachment(event) {
    const session = getSession() || {};
    const token = getAccessToken();
    const id = event.currentTarget.dataset.id;
    if (!sameSession(session) || this._planSessionKey !== sessionKey(session) || !this.data.journal ||
        this._download || !/^[a-f0-9]{32}$/.test(id)) return;
    const attachment = this.data.feedback.flatMap(row => [
      ...(row.attachments || []), ...(row.supplements || []).flatMap(entry => entry.attachments || []),
    ]).find(entry => entry.id === id);
    if (!attachment) return;
    const fail = () => wx.showToast({ title: '附件打开失败，请重试', icon: 'none' });
    if (!token || !wx.previewMedia || !wx.downloadFile) return fail();
    const base = require('../../../config').apiBaseUrl.replace(/\/+$/, '');
    this.setData({ downloading: id });
    this._download = wx.downloadFile({
      url: base + '/rehabilitation/plans/' + encodeURIComponent(this.data.planId) + '/patient-feedback/media/' + id,
      header: { Authorization: 'Bearer ' + token },
      success: result => {
        if (!sameSession(session) || !this._download) return;
        if (result.statusCode !== 200 || !result.tempFilePath) return fail();
        const type = attachment.content_type.startsWith('video/') ? 'video' : 'image';
        wx.previewMedia({ sources: [{ url: result.tempFilePath, type }], fail });
      },
      fail: () => { if (this._download && sameSession(session)) fail(); },
      complete: () => { this._download = null; this.setData({ downloading: '' }); },
    });
  },
  onUnload() { this.onHide(); const task = this._download; this._download = null; task?.abort?.(); },
  goToHistory() { this.openJournal(); },
  openJournal(record) {
    if (this._planSessionKey !== sessionKey(getSession() || {})) return;
    wx.navigateTo({ url: '/pages/patient/plan-detail/index?plan_id=' + encodeURIComponent(this.data.planId)
      + '&view=history' + (record ? '&record=' + encodeURIComponent(record) : '') });
  },
  filterJournal(event) {
    if (!this.data.journal || this.data.feedbackLoading || this._planSessionKey !== sessionKey(getSession() || {})) return;
    const field = event.currentTarget.dataset.field;
    const filter = field === 'day' ? { day: event.detail.value } :
      field === 'category' ? { categoryIndex: Number(event.detail.value) } : { categoryIndex: 0, day: '' };
    this.setData({ ...filter, recordId: '', week: null, feedback: [], feedbackHasMore: false });
    return this.loadFeedback();
  },
  askAction(event) {
    const item = this.data.plan?.items[Number(event.currentTarget.dataset.index)];
    if (!this.data.plan?.canAsk || item?.intervention_type !== 'exercise' ||
        this._planSessionKey !== sessionKey(getSession() || {})) return;
    const version = this.data.plan.version_id;
    wx.navigateTo({ url: '/pages/patient/assistant/index?version=' + version,
      success: ({eventChannel}) => eventChannel.emit('askAction', { version, name: item.name }) });
  },
  scrollToHistory(duration) { wx.pageScrollTo?.({ selector: '#execution-history', duration }); },
  goToCycles() { wx.pageScrollTo?.({ selector: '#training-cycles', duration: 250 }); },
  openItemFeedback(event) {
    const index = Number(event.currentTarget.dataset.index);
    if (!this.data.feedbackItems[index] || this.data.submitting) return;
    this.selectFeedbackItem(index);
    this.goToFeedback();
  },
  openQuestionnaire(event) {
    const session = getSession() || {};
    if (!sameSession(session) || this._planSessionKey !== sessionKey(session)) return;
    const index = Number(event.currentTarget.dataset.index);
    const item = this.data.plan && this.data.plan.items && this.data.plan.items[index];
    if (!item || item.intervention_type !== 'questionnaire' || !isQuestionnaireTaskId(item.questionnaireTaskId)) {
      return wx.showToast({ title: '问卷任务不可用，请联系医护人员', icon: 'none' });
    }
    wx.navigateTo({ url: `/pages/patient/questionnaires/index?task_id=${encodeURIComponent(item.questionnaireTaskId)}` });
  },
  openMonitoringCapture() {
    const session = getSession() || {};
    if (sameSession(session) && this._planSessionKey === sessionKey(session)) openCapture();
  },
  openDailyRecords() {
    const session = getSession() || {};
    if (sameSession(session) && this._planSessionKey === sessionKey(session)) {
      wx.navigateTo({ url: '/pages/patient/daily-records/index' });
    }
  },
  openEducation() {
    const session = getSession() || {};
    if (sameSession(session) && this._planSessionKey === sessionKey(session)) {
      wx.navigateTo({ url: '/pages/patient/education/index' });
    }
  },
  restartTraining() {
    if (!this.data.submitting) this.setData({ feedbackSent: false, trainingResult: '' });
  },
  pickTrainingStatus(event) {
    const index = Number(event.currentTarget.dataset.index);
    if (!this.data.statusValues[index] || this.data.submitting || index === this.data.selectedStatusIndex) return;
    const { selectedStatusIndex, feelings, alternateNote } = this.data;
    const changeNote = (index === 2) !== (selectedStatusIndex === 2);
    this._pendingFeedback = null;
    this.setData({ selectedStatusIndex: index, submitError: '',
      ...(changeNote ? { feelings: alternateNote || '', alternateNote: feelings } : {}) });
      this.syncLeaveReminder();
    wx.pageScrollTo?.({ selector: '#execution-feedback', duration: 180 });
  },
  previewTraining() {
    const { selectedVideoPath, submitting } = this.data;
    if (!selectedVideoPath || submitting || this._planSessionKey !== sessionKey(getSession() || {})) return;
    const fail = () => wx.showToast({ title: '无法预览，请重新选择视频', icon: 'none' });
    if (!wx.previewMedia) return fail();
    wx.previewMedia({ sources: [{ url: selectedVideoPath, type: 'video' }], fail });
  },
  onStatusChange(event) {
    if (this.data.submitting) return;
    this._pendingFeedback = null;
    this.setData({ selectedStatusIndex: Number(event.detail.value) });
    this.syncLeaveReminder();
  },
  onFeelingsInput(event) { if (!this.data.submitting) this.setData({ feelings: event.detail.value }); this.syncLeaveReminder(); },
  openRecorder() {
    const session = getSession() || {};
    const item = this.data.feedbackItems[this.data.selectedItemIndex];
    if (!sameSession(session) || this._planSessionKey !== sessionKey(session) || this.data.loading || this.data.submitting ||
        this.data.recordingOpen || this.data.plan?.completion || item?.intervention_type !== 'exercise' ||
        this.data.statusValues[this.data.selectedStatusIndex] === 'not_done') return;
    this._capture = { key: sessionKey(session), version: this.data.plan.version_id, item: item.item_id };
    this.setData({ recordingOpen: true });
  },
  closeRecorder() {
    this._capture = null;
    this.setData({ recordingOpen: false });
  },
  acceptRecording(event) {
    const captured = this._capture;
    this.closeRecorder();
    const session = getSession() || {};
    const path = event.detail.path;
    if (!captured || !sameSession(session) || captured.key !== sessionKey(session) ||
        this.data.submitting || this.data.plan?.completion || captured.version !== this.data.plan?.version_id ||
        this.data.statusValues[this.data.selectedStatusIndex] === 'not_done' ||
        captured.item !== this.data.feedbackItems[this.data.selectedItemIndex]?.item_id || !path) return;
    this._pendingFeedback = null;
    this.setData({ selectedVideoPath: path, selectedVideoName: '本次训练录像', submitError: '' });
    this.syncLeaveReminder();
  },
  chooseTrainingVideo() {
    const session = getSession() || {};
    if (!session.identityConfirmed || session.role !== 'patient') return wx.showToast({ title: '请先使用患者账号登录', icon: 'none' });
    if (this.data.submitting) return;
    const version = this.data.plan?.version_id;
    const itemIndex = this.data.selectedItemIndex;
    if (!wx.chooseMedia) return wx.showToast({ title: '当前微信版本不支持选择视频', icon: 'none' });
    wx.chooseMedia({ count: 1, mediaType: ['video'], sourceType: ['album', 'camera'], maxDuration: 300,
      success: result => {
        if (!sameSession(session) || this.data.submitting || this.data.plan?.version_id !== version
            || this.data.selectedItemIndex !== itemIndex) return;
        const file = result.tempFiles && result.tempFiles[0];
        if (!file || !file.tempFilePath) return;
        const name = String(file.tempFilePath).split('/').pop() || '训练视频';
        const ext = name.split('.').pop().toLowerCase();
        if (!['mp4', 'webm'].includes(ext)) return wx.showToast({ title: '请选取 MP4 或 WebM 视频', icon: 'none' });
        if (Number(file.size) > 20 * 1024 * 1024) return wx.showToast({ title: '视频不能超过 20 MB', icon: 'none' });
        if (file.duration && Number(file.duration) < 2) wx.showToast({ title: '视频较短，建议至少录制 3 秒完整动作', icon: 'none' });
        this._pendingFeedback = null;
        this.setData({ selectedVideoPath: file.tempFilePath, selectedVideoName: name, submitError: '' });
        this.syncLeaveReminder();
      },
    });
  },
  chooseTrainingSlot(event) {
    const item = this.data.feedbackItems[this.data.selectedItemIndex];
    if (this.data.submitting || !item?.slots[event.detail.value]) return;
    const index = Number(event.detail.value);
    const slot = item.slots[index];
    const current = this.data.slotChoices[item.item_id];
    if (current === slot) return;
    const { selectedStatusIndex, feelings, selectedVideoPath, selectedVideoName, submitError, alternateNote } = this.data;
    this._itemDrafts.set(item.item_id + current, { values: { selectedStatusIndex, feelings, selectedVideoPath, selectedVideoName, submitError, alternateNote }, pending: this._pendingFeedback });
    const draft = this._itemDrafts.get(item.item_id + slot);
    this._itemDrafts.delete(item.item_id + slot);
    this._pendingFeedback = draft?.pending || null;
    this.setData({ slotChoices: { ...this.data.slotChoices, [item.item_id]: slot },
      [`plan.items[${item.instructionIndex}].slotIndex`]: index,
      [`plan.items[${item.instructionIndex}].slotLabel`]: item.slotLabels[index],
      selectedStatusIndex: 0, feelings: '', selectedVideoPath: '', selectedVideoName: '', submitError: '', alternateNote: '',
      ...emptyUpload, ...draft?.values });
    this.syncLeaveReminder();
  },
  async submitFeedback() {
    if (this.data.recordingOpen) return;
    const session = getSession() || {};
    if (!session.identityConfirmed || session.role !== 'patient') return this.setData({ plan: null, feedback: [], error: '登录状态已失效，请重新登录。' });
    const plan = this.data.plan;
    if (this._planSessionKey && this._planSessionKey !== sessionKey(session)) return;
    if (plan?.completion) return wx.showToast({ title: '本阶段已完成，可查看历史记录', icon: 'none' });
    const item = (plan?.items || []).filter(isFeedbackItem)[this.data.selectedItemIndex];
    const feelings = String(this.data.feelings || '').trim();
    if (!item || !item.item_id) return wx.showToast({ title: '当前方案没有可反馈的处方项目', icon: 'none' });
    const isDiet = item.intervention_type === 'diet';
    const meal = this.data.meal;
    if (this.data.recognizing) return;
    if (isDiet && meal.draft && !meal.accepted) return wx.showToast({ title: '请确认估算或放弃估算', icon: 'none' });
    if (isDiet && !diary(meal)) return wx.showToast({ title: '请选择餐次并填写食物及份量', icon: 'none' });
    if (!isDiet && !feelings) return wx.showToast({ title: item.intervention_type === 'exercise' && this.data.selectedStatusIndex === 2 ? '请填写未执行原因' : '请填写本次执行感受', icon: 'none' });
    if (this.data.submitting) return;
    const fields = { version_id: plan.version_id, prescription_item_id: item.item_id,
      execution_status: this.data.statusValues[this.data.selectedStatusIndex], feelings };
    if (item.training_slots) {
      const selected = this.data.slotChoices?.[item.item_id];
      fields.training_slot = item.slots.includes(selected) ? selected : undefined;
      if (!fields.training_slot) return wx.showToast({ title: '请刷新今天的训练安排', icon: 'none' });
    }
    if (isDiet) fields.diet_log = diary(meal);
    const performed = new Date();
    if (isDiet && meal.time) {
      const [hour, minute] = meal.time.split(':').map(Number);
      performed.setHours(hour, minute, 0, 0);
      if (performed > new Date()) return wx.showToast({ title: '用餐时间不能晚于现在', icon: 'none' });
    }
    const isExercise = item.intervention_type === 'exercise';
    if (isExercise && fields.execution_status !== 'not_done' && !this.data.selectedVideoPath) {
      return wx.showToast({ title: '已执行或部分执行，请上传训练视频', icon: 'none' });
    }
    const fingerprint = JSON.stringify([sessionKey(session), this.data.planId, fields, isDiet ? [meal.photo, meal.time] : this.data.selectedVideoPath]);
    if (!this._pendingFeedback || this._pendingFeedback.fingerprint !== fingerprint) {
      this._pendingFeedback = { fingerprint, data: { ...fields, event_id: eventId(),
        performed_at: performed.toISOString(), media_ids: [] }, uploadedPath: '' };
    }
    const pending = this._pendingFeedback;
    const current = () => sameSession(session) && this._pendingFeedback === pending && this.data.plan?.version_id === plan.version_id;
    this.setData({ submitting: true, submitError: '', uploadProgress: 0, submitPhase: 'submitting' });
    try {
      if (((isExercise && fields.execution_status !== 'not_done') || (isDiet && meal.photo)) && !pending.data.media_ids.length) {
        if (!current()) return;
        this.setData({ submitPhase: 'uploading' });
        const media = await uploadFile(`/rehabilitation/plans/${encodeURIComponent(this.data.planId)}/patient-feedback/media`,
          isDiet ? meal.photo : this.data.selectedVideoPath, 'file', progress => {
            if (current()) this.setData({ uploadProgress: progress });
          });
        if (!current()) return;
        if (!media?.id || !(isDiet ? media.content_type?.startsWith('image/') : ['video/mp4', 'video/webm'].includes(media.content_type))) {
          throw new Error('附件上传结果无效，请重新选择后重试。');
        }
        pending.data.media_ids = [media.id];
        pending.uploadedPath = isDiet ? meal.photo : this.data.selectedVideoPath;
      }
      this.setData({ submitPhase: 'submitting' });
      const receipt = await request(`/rehabilitation/plans/${encodeURIComponent(this.data.planId)}/patient-feedback`, {
        method: 'POST',
        data: pending.data,
        header: { 'content-type': 'application/json' },
      });
      if (!current()) return;
      const saved = receipt?.feedback;
      if (fields.training_slot && (!saved || saved.plan_id !== this.data.planId || saved.version_id !== plan.version_id ||
          saved.prescription_item_id !== item.item_id || saved.training_slot !== fields.training_slot ||
          saved.event_id !== pending.data.event_id || saved.execution_status !== fields.execution_status)) {
        throw new Error('未收到匹配的训练回执，请保留视频并重试。');
      }
      this._pendingFeedback = null;
      this.setData({ feedbackSent: true, trainingResult: isExercise ? fields.execution_status : '', meal: emptyMeal(), selectedStatusIndex: 0, feelings: '', alternateNote: '', selectedVideoPath: '', selectedVideoName: '', submitting: false, ...emptyUpload });
      this.syncLeaveReminder();
      const index = plan.items.findIndex(entry => entry.item_id === item.item_id);
      const nextIndex = plan.items.findIndex((entry, i) => i > index && entry.item_id);
      this.setData({ expandedId: '', receiptId: item.item_id, receiptName: item.name || '执行反馈',
        receiptPosePending: !!receipt?.pose_binding_pending, receiptReview: isExercise && fields.execution_status !== 'not_done', nextIndex }, () => {
        wx.pageScrollTo?.({ selector: '#instruction-' + index, duration: 0 });
      });
      wx.showToast({ title: '反馈已记录', icon: 'success' });
      if (fields.training_slot) {
        const nextSlot = item.slots.find(slot => slot !== fields.training_slot);
        const draft = this._itemDrafts.get(item.item_id + nextSlot);
        this._itemDrafts.delete(item.item_id + nextSlot);
        this._pendingFeedback = draft?.pending || null;
        this.setData({ slotChoices: { ...this.data.slotChoices, [item.item_id]: nextSlot || '' }, ...draft?.values });
        await this.loadPlan(session);
        return;
      }
      this.loadTrainingCycles(session);
      await this.loadFeedback(session, true);
    } catch (error) {
      if (!current()) return;
      this.setData({ submitError: error.message || '反馈提交失败，请稍后重试。' });
    } finally { if (current()) { this.setData({ submitting: false, ...emptyUpload }); this.syncLeaveReminder(); } }
  },
});
