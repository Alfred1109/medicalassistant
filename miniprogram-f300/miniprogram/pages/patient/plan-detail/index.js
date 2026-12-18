const { request, uploadFile, getSession } = require('../../../services/api');
const { returnToRoleHome, openCapture } = require('../../../services/navigation');
const { localRecordTime } = require('../../../utils/recordTime');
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
  supplementRows: [], supplementSkip: 0, supplementHasMore: false, supplementsLoading: false, supplementsError: '',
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

function preparePlan(plan) {
  if (!plan || !Array.isArray(plan.items)) return { plan, feedbackItems: [] };
  let feedbackIndex = 0;
  const items = plan.items.map(item => {
    if (!item) return item;
    const typeLabel = interventionLabels[item.intervention_type] || '其他处方';
    if (item.intervention_type !== 'questionnaire') {
      return { ...item, typeLabel, feedbackIndex: feedbackIndex++ };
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
  const preparedPlan = { ...plan, items, completionDate, exercises };
  return { plan: preparedPlan, feedbackItems: items.filter(isFeedbackItem) };
}

Page({
  data: {
    planId: '', plan: null, feedbackItems: [], feedback: [], ...emptySupplements, trainingCycles: [], currentTrainingCycle: null,
    cycleLoading: false, cycleError: '', loading: false, loaded: false, submitting: false, ...emptyUpload,
    error: '', feedbackError: '', submitError: '', feedbackSkip: 0, feedbackHasMore: false, feedbackLoading: false, selectedItemIndex: 0, selectedStatusIndex: 0,
    statusOptions: ['已完成', '部分完成', '未完成'], statusValues: ['completed', 'partial', 'not_done'], feelings: '',
    selectedVideoPath: '', selectedVideoName: '', requestedFeedbackStatus: '',
  },
  onLoad(options = {}) {
    this._openFeedback = options.view === 'feedback';
    this._openHistory = options.view === 'history';
    this._requestedFeedbackId = /^[a-f\d]{24}$/i.test(options.feedback_id || '') ? options.feedback_id.toLowerCase() : '';
    this.setData({ planId: String(options.plan_id || '') });
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    const session = getSession() || {};
    if (!session.identityConfirmed || session.role !== 'patient') {
      this._sessionKey = '';
      this._pendingFeedback = null;
      this._itemDrafts = new Map();
      this.resetSupplements();
      this.setData({ plan: null, feedbackItems: [], feedback: [], trainingCycles: [], currentTrainingCycle: null,
        cycleLoading: false, cycleError: '', loaded: true, loading: false, submitting: false, ...emptyUpload,
        feedbackLoading: false, feedbackSkip: 0, feedbackHasMore: false, selectedItemIndex: 0,
        error: '请先使用患者账号登录并确认身份。', feedbackError: '', feelings: '', selectedVideoPath: '', selectedVideoName: '' });
      return;
    }
    const key = sessionKey(session);
    if (this._sessionKey !== key) {
      this._pendingFeedback = null;
      this._itemDrafts = new Map();
      this.resetSupplements();
      this.setData({ plan: null, feedbackItems: [], feedback: [], trainingCycles: [], currentTrainingCycle: null,
        cycleLoading: false, cycleError: '', loaded: false, loading: false, submitting: false, ...emptyUpload,
        feedbackLoading: false, feedbackSkip: 0, feedbackHasMore: false, selectedItemIndex: 0, error: '',
        feedbackError: '', feelings: '', selectedVideoPath: '', selectedVideoName: '' });
    }
    this._sessionKey = key;
    return this.loadPlan(session);
  },
  onPullDownRefresh() { this.loadPlan().finally(() => wx.stopPullDownRefresh()); },
  retryPlan() { return this.loadPlan(); },
  goHome() { returnToRoleHome(getSession()?.role); },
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
        const selectedItemIndex = prepared.plan?.exercises?.[0]?.feedbackIndex ?? 0;
        this.setData({ selectedItemIndex, selectedStatusIndex: 0, feelings: '', selectedVideoPath: '', selectedVideoName: '',
          submitting: false, submitError: '', ...emptyUpload });
      } else if (currentIndex !== this.data.selectedItemIndex) {
        this.setData({ selectedItemIndex: currentIndex });
      }
      this.setData({ ...prepared, loaded: true });
      const cycleRead = this.loadTrainingCycles(session);
      await Promise.all([this.loadFeedback(session), this.loadSupplements(session)]);
      if (this._requestedFeedbackId && sameSession(session)) {
        await this.loadRequestedFeedback(session);
      }
      if (this._openFeedback && sameSession(session)) {
        this._openFeedback = false;
        // Show any returned training feedback before the new submission form.
        if (!plan.completion && prepared.feedbackItems.length && !this.data.supplementRows.length && !this.data.supplementsError) wx.pageScrollTo?.({ selector: '#execution-feedback', duration: 0 });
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
        this.setData({ plan: null, feedback: [], feedbackItems: [], trainingCycles: [], currentTrainingCycle: null,
          submitting: false, feelings: '', selectedVideoPath: '', selectedVideoName: '', ...emptyUpload });
      }
      this.setData({ loaded: true, error: error.message || '暂时无法读取康复方案。' });
    } finally { if (sameSession(session)) this.setData({ loading: false }); }
  },
  async loadTrainingCycles(session = getSession() || {}) {
    if (!this.data.planId || !session.identityConfirmed || session.role !== 'patient') return;
    this.setData({ cycleLoading: true, cycleError: '' });
    try {
      const result = await request(`/rehabilitation/plans/${encodeURIComponent(this.data.planId)}/training-cycles`);
      if (!sameSession(session)) return;
      if (!result || !Array.isArray(result.items) || typeof result.total !== 'number' || result.total < result.items.length) throw new Error('训练周期响应格式异常');
      this.setData({ trainingCycles: result.items, currentTrainingCycle: currentCycle(result.items), cycleError: '' });
    } catch (error) {
      if (!sameSession(session)) return;
      this.setData({ cycleError: error.message || '暂时无法读取训练周期。' });
    } finally { if (sameSession(session)) this.setData({ cycleLoading: false }); }
  },
  async loadFeedback(session = getSession() || {}, reset = true) {
    const plan = this.data.plan;
    if (!plan || !plan.version_id || this.data.feedbackLoading) return;
    const skip = reset ? 0 : this.data.feedbackSkip;
    this.setData({ feedbackLoading: true });
    try {
      const query = `skip=${skip}&limit=100`;
      const result = await request(`/rehabilitation/plans/${encodeURIComponent(this.data.planId)}/patient-feedback?${query}`);
      if (!sameSession(session) || this.data.plan?.version_id !== plan.version_id) return;
      if (!result || !Array.isArray(result.items) || typeof result.total !== 'number') throw new Error('反馈列表格式异常。');
      const rows = result.items.map(item => this.feedbackRow(item, plan));
      const feedback = reset ? rows : [...new Map(this.data.feedback.concat(rows).map(row => [row.id, row])).values()];
      this.setData({ feedback, feedbackSkip: skip + rows.length,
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
      ...item, canSupplement, needsTrainingReview, poseSummary: '',
      itemLabel: item.prescription_item_name || prescription?.name || '执行反馈',
      statusLabel: feedbackStatusLabels[item.execution_status] || item.execution_status || '未记录',
      reviewStatusLabel: needsTrainingReview ? reviewStatusLabels[item.clinical_review?.status] || '待医护核验' : '',
      supplements: (item.supplements || []).map(supplement => ({ ...supplement,
        attachmentNames: (supplement.attachments || []).map(attachment => attachment.name).filter(Boolean).join('、'),
      })),
    };
  },
  async loadPoseSummaries(session, rows) {
    const videoRows = (rows || []).filter(row => row.needsTrainingReview && (row.attachments || []).some(a => String(a.content_type || '').startsWith('video/')));
    for (const row of videoRows) {
      if (!sameSession(session)) return;
      try {
        const res = await request(`/rehabilitation/plans/${encodeURIComponent(this.data.planId)}/patient-feedback/${encodeURIComponent(row.id)}/pose-analyses`);
        if (!sameSession(session)) return;
        const latest = (res?.items || [])[0];
        if (!latest) continue;
        const poseSummary = latest.status === 'completed' && latest.evaluation
          ? `${latest.evaluation.summary || ''}（仅供参考）`
          : latest.status === 'processing' || latest.status === 'pending' ? '骨架分析排队中' : '';
        if (poseSummary) {
          const idx = this.data.feedback.findIndex(item => item.id === row.id);
          if (idx >= 0) this.setData({ [`feedback[${idx}].poseSummary`]: poseSummary });
        }
      } catch (_) {}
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
  async loadRequestedFeedback(session) {
    const id = this._requestedFeedbackId;
    let row = this.data.supplementRows.find(item => item.id === id) || this.data.feedback.find(item => item.id === id);
    try {
      if (!row || (row.canSupplement && !this.data.supplementRows.some(item => item.id === id))) {
        const result = await request(`/rehabilitation/plans/${encodeURIComponent(this.data.planId)}/patient-feedback?feedback_id=${id}&limit=1`);
        if (!sameSession(session)) return;
        const item = result?.items?.find(entry => entry.id === id);
        if (!item) {
          this.setData({ requestedFeedbackStatus: '没有找到这条训练反馈，请从待办列表重新确认。' });
          return;
        }
        row = this.feedbackRow(item, this.data.plan);
        if (!row.canSupplement) {
          const present = this.data.feedback.some(item => item.id === id);
          this.setData({ feedback: present ? this.data.feedback.map(item => item.id === id ? row : item) : [...this.data.feedback, row] });
        }
      }
      if (row.canSupplement) {
        this._pinnedSupplementId = id;
        if (!this.data.supplementRows.some(item => item.id === id)) {
          this.setData({ supplementRows: [...this.data.supplementRows, this.supplementRow(row)] });
        }
      }
      this._requestedFeedbackId = '';
      this.setData({ requestedFeedbackStatus: '' }, () => {
        if (!sameSession(session)) return;
        const section = row.canSupplement ? 'supplement' : 'feedback';
        wx.pageScrollTo?.({ selector: '#' + section + '-' + id, duration: 0 });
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
      });
      wx.showToast?.({ title: '材料已提交，待医护核验', icon: 'success' });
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
      values: { selectedStatusIndex, feelings, selectedVideoPath, selectedVideoName, submitError },
      pending: this._pendingFeedback,
    });
    const draft = this._itemDrafts.get(next);
    this._itemDrafts.delete(next);
    this._pendingFeedback = draft?.pending || null;
    this.setData({ selectedItemIndex: index, ...emptyUpload, selectedStatusIndex: 0, feelings: '',
      selectedVideoPath: '', selectedVideoName: '', submitError: '', ...draft?.values });
  },
  goToFeedback() { wx.pageScrollTo({ selector: '#execution-feedback', duration: 250 }); },
  locateExercise(event) {
    const index = Number(event.currentTarget.dataset.index);
    if (!Number.isInteger(index) || this.data.plan?.items?.[index]?.intervention_type !== 'exercise') return;
    if (!this.data.plan.completion && !this.data.submitting) this.selectFeedbackItem(this.data.plan.items[index].feedbackIndex);
    wx.pageScrollTo?.({ selector: '#instruction-' + index, duration: 0 });
  },
  goToPrescriptionItems() { wx.pageScrollTo?.({ selector: '#prescription-items', duration: 250 }); },
  goToHistory() { return this.scrollToHistory(250); },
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
  onStatusChange(event) {
    if (this.data.submitting) return;
    this._pendingFeedback = null;
    this.setData({ selectedStatusIndex: Number(event.detail.value) });
  },
  onFeelingsInput(event) { if (!this.data.submitting) this.setData({ feelings: event.detail.value }); },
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
        this.setData({ selectedVideoPath: file.tempFilePath, selectedVideoName: name });
      },
    });
  },
  async submitFeedback() {
    const session = getSession() || {};
    if (!session.identityConfirmed || session.role !== 'patient') return this.setData({ plan: null, feedback: [], error: '登录状态已失效，请重新登录。' });
    const plan = this.data.plan;
    if (this._planSessionKey && this._planSessionKey !== sessionKey(session)) return;
    if (plan?.completion) return wx.showToast({ title: '本阶段已完成，可查看历史记录', icon: 'none' });
    const item = (plan?.items || []).filter(isFeedbackItem)[this.data.selectedItemIndex];
    const feelings = String(this.data.feelings || '').trim();
    if (!item || !item.item_id) return wx.showToast({ title: '当前方案没有可反馈的处方项目', icon: 'none' });
    if (!feelings) return wx.showToast({ title: '请填写本次执行感受', icon: 'none' });
    if (this.data.submitting) return;
    const fields = { version_id: plan.version_id, prescription_item_id: item.item_id,
      execution_status: this.data.statusValues[this.data.selectedStatusIndex], feelings };
    const isExercise = item.intervention_type === 'exercise';
    if (isExercise && fields.execution_status !== 'not_done' && !this.data.selectedVideoPath) {
      return wx.showToast({ title: '已执行或部分执行，请上传训练视频', icon: 'none' });
    }
    const fingerprint = JSON.stringify([sessionKey(session), this.data.planId, fields, this.data.selectedVideoPath]);
    if (!this._pendingFeedback || this._pendingFeedback.fingerprint !== fingerprint) {
      this._pendingFeedback = { fingerprint, data: { ...fields, event_id: eventId(),
        performed_at: new Date().toISOString(), media_ids: [] }, uploadedPath: '' };
    }
    const pending = this._pendingFeedback;
    const current = () => sameSession(session) && this._pendingFeedback === pending && this.data.plan?.version_id === plan.version_id;
    this.setData({ submitting: true, submitError: '', uploadProgress: 0, submitPhase: 'submitting' });
    try {
      if (isExercise && fields.execution_status !== 'not_done' && !pending.data.media_ids.length) {
        if (!current()) return;
        this.setData({ submitPhase: 'uploading' });
        const media = await uploadFile(`/rehabilitation/plans/${encodeURIComponent(this.data.planId)}/patient-feedback/media`,
          this.data.selectedVideoPath, 'file', progress => {
            if (current()) this.setData({ uploadProgress: progress });
          });
        if (!current()) return;
        if (!media || !media.id || media.content_type !== 'video/mp4' && media.content_type !== 'video/webm') throw new Error('视频上传结果无效，请重新选择后重试。');
        pending.data.media_ids = [media.id];
        pending.uploadedPath = this.data.selectedVideoPath;
      }
      this.setData({ submitPhase: 'submitting' });
      await request(`/rehabilitation/plans/${encodeURIComponent(this.data.planId)}/patient-feedback`, {
        method: 'POST',
        data: pending.data,
        header: { 'content-type': 'application/json' },
      });
      if (!current()) return;
      this._pendingFeedback = null;
      this.setData({ feelings: '', selectedVideoPath: '', selectedVideoName: '', submitting: false, ...emptyUpload });
      wx.showToast({ title: '反馈已记录', icon: 'success' });
      this.loadTrainingCycles(session);
      await this.loadFeedback(session, true);
    } catch (error) {
      if (!current()) return;
      this.setData({ submitError: error.message || '反馈提交失败，请稍后重试。' });
    } finally { if (current()) this.setData({ submitting: false, ...emptyUpload }); }
  },
});
