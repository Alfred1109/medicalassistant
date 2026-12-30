const leaveReminder = require('../../../services/leaveReminder');
const { readTrainingCycles } = require('../../../services/trainingCycles');
const { request, getSession, getAccessToken } = require('../../../services/api');
const { matchesTrainingReview, matchesTrainingCycle } = require('../../../shared/contracts');
const { webAppUrl } = require('../../../services/webNavigation');
const { apiBaseUrl } = require('../../../config');

const statusLabels = { completed: '已执行', partial: '部分执行', not_done: '未执行' };
const reviewLabels = { pending: '待核验', verified: '核验通过', return_for_supplement: '退回补充' };
const reviewFilters = [
  { id: 'all', label: '全部' },
  { id: 'pending', label: '待核验' },
  { id: 'return_for_supplement', label: '已退回' },
  { id: 'verified', label: '已核验' },
];
const PLAN_PAGE_SIZE = 20;
function planOptions(rows) {
  const history = { completed: '已结案', cancelled: '已取消', canceled: '已取消', archived: '已归档' };
  const unique = new Map();
  for (const plan of rows) {
    const id = idOf(plan);
    if (!id || (plan.status === 'draft' && !plan.published_version_id)) continue;
    const state = history[plan.status] || (plan.has_publication_history && !plan.published_version_id ? '已撤回' : '');
    const name = plan.name || plan.content?.name || '康复方案';
    unique.set(id, { ...plan, historical: Boolean(state), displayName: state ? name + '（' + state + '）' : name });
  }
  return [...unique.values()].sort((a,b) => Number(a.historical) - Number(b.historical));
}

const FEEDBACK_PAGE_SIZE = 20;
const idOf = (row) => String(row && (row.id || row._id) || '');
const requestId = () => `cycle-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
const reviewAttachments = (row) => [
  ...(row.attachments || []).map(attachment => ({ ...attachment, sourceLabel: '患者训练视频' })),
  ...(row.supplements || []).flatMap(supplement => (supplement.attachments || []).map(attachment => ({
    ...attachment, sourceLabel: `补充材料${supplement.submitted_at ? ` · ${supplement.submitted_at}` : ''}`, supplementNote: supplement.note || '',
  }))),
].filter(attachment => String(attachment.content_type || '').startsWith('video/'));
const otherAttachments = (row) => [
  ...(row.attachments || []), ...(row.supplements || []).flatMap(supplement => supplement.attachments || []),
].filter(attachment => !String(attachment.content_type || '').startsWith('video/')).map(attachment => attachment.name).filter(Boolean).join('、');

function feedbackRow(row) {
  const attachments = reviewAttachments(row);
  const reviewable = row.intervention_type === 'exercise' && ['completed', 'partial'].includes(row.execution_status);
  const status = row.clinical_review?.status || 'pending';
  return { ...row, reviewAttachments: attachments, otherAttachmentNames: otherAttachments(row), hasVideo: attachments.length > 0,
    canReview: reviewable && status === 'pending' && (!row.training_slot || getSession()?.role === 'health_manager'),
    executionLabel: statusLabels[row.execution_status] || '执行情况未知',
    reviewLabel: reviewable ? reviewLabels[status] : '无需视频核验',
    note: '', videos: [], videoReady: false, videoLoading: false, videoError: '', poseAnalysis: null };
}

Page({
  data: {
    patientId: '', patientName: '', section: 'patients', plans: [], advice: null, analyzing: false, adviceError: '', morePlans: false, loadingPlans: false, selectedPlanId: '', selectedPlanName: '', selectedPlanIndex: 0,
    tracking: null, cycles: [], cycleTotal: 0, cyclesLoadingMore: false, feedback: [], feedbackSkip: 0, feedbackHasMore: false, feedbackTotal: null,
    reviewFilters, reviewFilter: 'all', focusFeedbackId: '', nextFeedbackId: '',
    loading: false, saving: false, uncertain: false, error: '', message: '', cycleTitle: '', cycleStart: '', cycleEnd: '',
    cycleNotes: {}, editingCycle: null,
  },
  onLoad(options) {
    this._generation = 0;
    this._identity = this.identity();
    const patientId = String(options.patientId || '');
    if (!this._identity) return this.setData({ error: '请先使用已确认的医生或康复治疗师账号登录。' });
    if (!patientId) return this.setData({ error: '缺少患者信息，请从授权患者档案进入。' });
    let patientName = String(options.patientName || '');
    try { patientName = decodeURIComponent(patientName); } catch (_) {}
    const section = ['home', 'patients', 'followups', 'discover'].includes(options.section) ? options.section : 'patients';
    this._requestedPlanId = /^[0-9a-f]{24}$/i.test(options.planId || '') ? options.planId : '';
    const focusFeedbackId = this._requestedPlanId && /^[0-9a-f]{24}$/i.test(options.feedbackId || '') ? options.feedbackId : '';
    this.setData({ patientId, patientName, section, focusFeedbackId });
    this.loadPlans();
  },
  onShow() {
    this._visible = true;
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    if (!this._identity || this.identity() !== this._identity) this.clearForIdentityChange();
    this.syncLeaveReminder();
  },
  onUnload() { this.onHide(); this.abortVideoDownloads(); this._generation += 1; },
  abortVideoDownloads() {
    (this._videoDownloads || []).forEach(task => { if (task && typeof task.abort === 'function') task.abort(); });
    this._videoDownloads = [];
  },
  identity() {
    const session = getSession();
    if (!session || !session.identityConfirmed || !['doctor', 'health_manager'].includes(session.role)) return '';
    const user = session.user || {};
    const actorId = String(user.id || user.actor_id || '');
    return actorId ? `${session.role}:${actorId}:${session.sessionId || ''}` : '';
  },
  clearForIdentityChange() {
    this.abortVideoDownloads();
    this._generation += 1;
    this._identity = '';
    this._requestedPlanId = '';
    this._cycleAttempt = null;
    this.setData({ uncertain: false, patientId: '', patientName: '', plans: [], advice: null, analyzing: false, adviceError: '', morePlans: false, loadingPlans: false, tracking: null, cycles: [], feedback: [], selectedPlanId: '', selectedPlanName: '', selectedPlanIndex: 0, feedbackSkip: 0, feedbackHasMore: false,
      feedbackTotal: null, focusFeedbackId: '', nextFeedbackId: '', cycleNotes: {}, editingCycle: null, cycleTitle: '', cycleStart: '', cycleEnd: '', loading: false, saving: false, message: '', error: '登录身份已变化，请返回并重新进入。' });
  },
  current(generation) {
    return !!this._identity && this.identity() === this._identity && generation === this._generation;
  },
  ...leaveReminder,
  navigationState() {
    const d = this.data;
    if (d.saving || d.analyzing) return 'pending';
    if (d.cycleTitle || d.cycleStart || d.cycleEnd || Object.values(d.cycleNotes).some(Boolean) || d.feedback.some(row => row.note)) return 'draft';
  },
  async analyzePlan() {
    const { selectedPlanId, loading, saving, analyzing } = this.data;
    const generation = this._generation;
    if (!selectedPlanId || loading || saving || analyzing || !this.current(generation)) return;
    this.setData({ analyzing: true, adviceError: '', advice: null });
    try {
      const result = await request('/rehabilitation/publications/plans/' + encodeURIComponent(selectedPlanId) + '/episode/agent',
        { method: 'POST', data: {}, timeout: 30000 });
      if (!this.current(generation)) return;
      const codes = ['chart','assessment','plan','execution','followup','quality'];
      if (!/^[a-f0-9]{24}$/.test(result?.run || '') || !['rules','model'].includes(result.source)
          || !Array.isArray(result.items) || result.items.length !== codes.length
          || !codes.every(code => result.items.some(row => row?.code === code))
          || result.items.some(row => typeof row.attention !== 'boolean' ||
            [row.title,row.evidence,row.action].some(value => typeof value !== 'string' || !value.trim()))
          || !Array.isArray(result.references) || result.references.some(ref => typeof ref?.title !== 'string' || typeof ref.version !== 'string')) {
        throw new Error('协作结果不完整');
      }
      this.setData({ advice: { source: result.source, items: result.items, references: result.references } });
    } catch {
      if (this.current(generation)) this.setData({ adviceError: '未能获取完整分析，请核对当前方案和权限后重试。' });
    } finally {
      if (this.current(generation)) this.setData({ analyzing: false });
    }
  },
  async loadPlans(append = false) {
    if (this.data.loadingPlans || this.data.saving || this.data.analyzing) return;
    const more = append === true;
    const skip = more ? this._planSkip : 0;
    if (!more) this.setData({ advice: null, adviceError: '' });
    const generation = ++this._generation;
    this.setData({ loadingPlans: true, loading: true, error: '', message: '' });
    try {
      const plans = await request(`/rehabilitation/plans?patient_id=${encodeURIComponent(this.data.patientId)}&skip=${skip}&limit=${PLAN_PAGE_SIZE + 1}`);
      if (!this.current(generation)) return;
      if (!Array.isArray(plans) || plans.some(plan => plan?.patient_id !== this.data.patientId)) throw new Error('康复方案响应格式异常。');
      const morePlans = plans.length > PLAN_PAGE_SIZE;
      const batch = plans.slice(0, PLAN_PAGE_SIZE);
      const wanted = this.data.selectedPlanId || this._requestedPlanId;
      if (!more && wanted && !batch.some(plan => idOf(plan) === wanted)) {
        const requested = await request(`/rehabilitation/plans/${encodeURIComponent(wanted)}`);
        if (!this.current(generation)) return;
        if (!requested || idOf(requested) !== wanted || requested.patient_id !== this.data.patientId) {
          throw new Error('无法核对当前患者的康复方案。');
        }
        batch.unshift(requested);
      }
      this._planSkip = skip + PLAN_PAGE_SIZE;
      const visiblePlans = planOptions(more ? [...this.data.plans, ...batch] : batch);
      if (more && this.data.selectedPlanId) {
        const selectedPlanIndex = visiblePlans.findIndex(row => idOf(row) === wanted);
        this.setData({ plans: visiblePlans, morePlans, selectedPlanIndex });
        return;
      }
      this.setData({ plans: visiblePlans, morePlans, selectedPlanId: '', selectedPlanName: '', selectedPlanIndex: 0, tracking: null, cycles: [], feedback: [], advice: null });
      const requestedPlan = wanted ? visiblePlans.find(plan => idOf(plan) === wanted) : visiblePlans[0];
      if (requestedPlan) await this.selectPlan({ currentTarget: { dataset: { id: idOf(requestedPlan) } } });
      else this.setData({ message: morePlans ? '本页暂无可核验方案，请继续加载。' : '该患者暂无可管理的康复方案。' });
    } catch (error) {
      if (this.current(generation)) this.setData({ error: error.message || '康复方案加载失败，请重试。' });
    } finally {
      if (this.current(generation)) this.setData({ loading: false, loadingPlans: false });
    }
  },
  loadMorePlans() { if (this.data.morePlans && !this.data.loading) return this.loadPlans(true); },
  async selectPlan(event, { continuation = null, windowSize } = {}) {
    const planId = String(event.currentTarget.dataset.id || '');
    const plan = this.data.plans.find(row => idOf(row) === planId);
    if (!plan) return;
    const focusFeedbackId = planId === this._requestedPlanId ? this.data.focusFeedbackId : '';
    this.abortVideoDownloads();
    const generation = ++this._generation;
    this.setData({ selectedPlanId: planId, loadingPlans: false, advice: null, adviceError: '', analyzing: false, focusFeedbackId, selectedPlanName: plan.displayName || plan.name || '康复方案', selectedPlanIndex: this.data.plans.findIndex(row => idOf(row) === planId), tracking: null, cycles: [], cycleTotal: 0, cyclesLoadingMore: false,
      feedback: [], feedbackSkip: 0, feedbackHasMore: false, feedbackTotal: null, nextFeedbackId: '',
      loading: true, uncertain: false, error: '', message: '', cycleNotes: {}, editingCycle: null, cycleTitle: '', cycleStart: '', cycleEnd: '' });
    try {
      const [cycles, feedback] = await Promise.all([
        readTrainingCycles(request, planId, () => this.current(generation)),
        this.fetchFeedbackWindow(generation, continuation?.size || windowSize),
      ]);
      if (!this.current(generation)) return;
      if (!cycles || !Array.isArray(cycles.items) || cycles.items.some(cycle => !cycle?.id || cycle.plan_id !== planId || !Number.isSafeInteger(cycle.revision))) throw new Error('训练周期响应格式异常。');
      const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
      const cycleRows = cycles.items.sort((a, b) => Number(a.status === 'accepted') - Number(b.status === 'accepted')).map(cycle => ({ ...cycle,
        canAccept: cycle.status === 'open' && cycle.end_date < today && !(cycle.pending_reviews_count > 0),
        canEdit: cycle.status === 'open' && cycle.start_date > today && cycle.feedback_count === 0,
      }));
      this.setData({ tracking: cycles.tracking || null, cycles: cycleRows, cycleTotal: cycles.total, ...this.feedbackPageData(feedback.items.map(feedbackRow), feedback.items.length, feedback.total), error: '' });
      if (continuation) this.focusNextFeedback(continuation);
    } catch (error) {
      if (this.current(generation)) this.setData({ error: error.message || '训练记录加载失败，请重试。' });
    } finally {
      if (this.current(generation)) this.setData({ loading: false });
    }
  },
  async loadMoreCycles() {
    const { selectedPlanId: planId, cycles, cycleTotal, cyclesLoadingMore, loading, saving } = this.data;
    const generation = this._generation;
    if (!planId || loading || saving || cyclesLoadingMore || cycles.length >= cycleTotal) return;
    this.setData({ cyclesLoadingMore: true });
    try {
      const page = await readTrainingCycles(request, planId, () => this.current(generation) && this.data.selectedPlanId === planId, cycles, cycleTotal);
      if (!this.current(generation)) return;
      if (page.items.some(cycle => cycle.plan_id !== planId || !Number.isSafeInteger(cycle.revision))) throw new Error('训练周期响应格式异常。');
      const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
      this.setData({ cycles: page.items.sort((a, b) => Number(a.status === 'accepted') - Number(b.status === 'accepted')).map(cycle => ({ ...cycle,
        canAccept: cycle.status === 'open' && cycle.end_date < today && !(cycle.pending_reviews_count > 0),
        canEdit: cycle.status === 'open' && cycle.start_date > today && cycle.feedback_count === 0,
      })), cycleTotal: page.total, error: '' });
    } catch (error) {
      if (this.current(generation)) this.setData({ error: error.message || '训练周期加载失败，请重新读取。' });
    } finally { if (this.current(generation)) this.setData({ cyclesLoadingMore: false }); }
  },
  onPlanChange(event) {
    if (this.data.loading || this.data.saving || this.data.analyzing) return;
    const plan = this.data.plans[Number(event.detail.value)];
    if (!plan || idOf(plan) === this.data.selectedPlanId) return;
    const generation = this._generation;
    const open = () => this.current(generation) && this.selectPlan({ currentTarget: { dataset: { id: idOf(plan) } } });
    if (this.navigationState() !== 'draft') return open();
    wx.showModal({ title: '切换方案？', content: '未保存的核验意见和周期编辑将被清除。', confirmText: '放弃填写', cancelText: '继续填写',
      success: result => { if (result.confirm) open(); } });
  },
  showAllFeedback() {
    return this.changeFeedbackFilter('all');
  },
  selectReviewFilter(event) {
    return this.changeFeedbackFilter(event.currentTarget.dataset.filter);
  },
  changeFeedbackFilter(filter) {
    if (!reviewFilters.some(item => item.id === filter) || this.data.loading || this.data.saving
        || (!this.data.focusFeedbackId && this.data.reviewFilter === filter)) return;
    if (this.data.analyzing) return;
    const generation = this._generation;
    const apply = () => {
      if (!this.current(generation) || this.data.loading || this.data.saving || this.data.analyzing) return;
      this.setData({ reviewFilter: filter, focusFeedbackId: '' });
      return this.loadFeedback(true);
    };
    if (!this.data.feedback.some(row => row.note)) return apply();
    wx.showModal({ title: '切换筛选？', content: '未保存的核验意见将被清除。', confirmText: '放弃填写',
      cancelText: '继续填写', success: result => { if (result.confirm) apply(); } });
  },
  retryFeedback() { return this.loadFeedback(true); },
  async fetchFeedbackWindow(generation, size = FEEDBACK_PAGE_SIZE) {
    const items = [];
    let total = 0;
    do {
      const page = await this.fetchFeedbackPage(items.length, Math.min(size - items.length, 100));
      if (!this.current(generation)) return null;
      total = page.total;
      if (!page.items.length) break;
      items.push(...page.items);
    } while (items.length < Math.min(size, total));
    return { items, total };
  },
  async fetchFeedbackPage(skip, limit = FEEDBACK_PAGE_SIZE) {
    const { selectedPlanId, reviewFilter, focusFeedbackId } = this.data;
    const filter = focusFeedbackId ? `&feedback_id=${encodeURIComponent(focusFeedbackId)}`
      : reviewFilter === 'all' ? '' : `&review_status=${encodeURIComponent(reviewFilter)}`;
    const page = await request(`/rehabilitation/plans/${encodeURIComponent(selectedPlanId)}/patient-feedback?skip=${skip}&limit=${limit}${filter}`);
    if (!page || !Array.isArray(page.items) || !Number.isInteger(page.total) || page.total < page.items.length
        || page.items.some(row => !row?.id || row.plan_id !== selectedPlanId || (focusFeedbackId && row.id !== focusFeedbackId))) {
      throw new Error('训练反馈响应格式异常。');
    }
    return page;
  },
  feedbackPageData(rows, skip, total) {
    return { feedback: rows, feedbackSkip: skip, feedbackHasMore: skip < total, feedbackTotal: total };
  },
  focusNextFeedback({ nextId, startIndex, reviewedId }) {
    const rows = this.data.feedback;
    const next = rows.find(row => row.id === nextId && row.canReview)
      || rows.slice(startIndex).find(row => row.id !== reviewedId && row.canReview)
      || rows.find(row => row.id !== reviewedId && row.canReview);
    if (next) this.setData({ nextFeedbackId: next.id }, () => {
      wx.pageScrollTo?.({ selector: `#feedback-${next.id}`, offsetTop: -12, duration: 220 });
    });
  },
  async loadFeedbackVideos(event) {
    const index = Number(event.currentTarget.dataset.index);
    const row = this.data.feedback[index];
    if (!row || row.videoLoading || !row.reviewAttachments.length) return;
    const generation = this._generation;
    const token = getAccessToken();
    if (!token) return this.markVideoError(generation, index, '登录状态已失效，请重新登录后核验视频。');
    this.setData({ [`feedback[${index}].videoLoading`]: true, [`feedback[${index}].videoError`]: '' });
    const videos = (row.videos || []).slice();
    try {
      for (const [attachmentIndex, attachment] of row.reviewAttachments.entries()) {
        if (videos[attachmentIndex]?.url) continue;
        const url = await this.downloadVideo(generation, this.data.selectedPlanId, attachment, token);
        if (!this.current(generation)) return;
        videos[attachmentIndex] = { ...attachment, url, playable: false };
        this.setData({ [`feedback[${index}].videos`]: videos.slice() });
      }
      this.setData({ [`feedback[${index}].videos`]: videos, [`feedback[${index}].videoReady`]: videos.length === row.reviewAttachments.length && videos.every(video => video?.playable),
        [`feedback[${index}].videoLoading`]: false, [`feedback[${index}].videoError`]: '' });
      this.loadPoseAnalysis(generation, index, row);
    } catch (error) {
      this.markVideoError(generation, index, error.message || '训练视频加载失败，暂不能核验。');
    }
  },
  async loadPoseAnalysis(generation, index, row) {
    if (!row?.id || !this.data.selectedPlanId) return;
    const labels = { adequate: '动作基本到位', partial: '部分到位', inadequate: '幅度偏小', unverified_quality: '画面待改善' };
    try {
      const res = await request(`/rehabilitation/plans/${encodeURIComponent(this.data.selectedPlanId)}/patient-feedback/${encodeURIComponent(row.id)}/pose-analyses`);
      if (!this.current(generation)) return;
      const latest = res?.items?.[res.items.length - 1];
      if (!latest) return;
      const poseAnalysis = latest.status === 'completed' && latest.evaluation
        ? { badge: `${labels[latest.evaluation.assessment] || '已完成'}${typeof latest.evaluation.score === 'number' ? `(${latest.evaluation.score}分)` : ''}`, summary: latest.evaluation.summary || '' }
        : { badge: latest.status === 'failed' ? '分析失败' : '分析中', summary: latest.error || '骨架识别处理中，可稍后刷新查看。' };
      this.setData({ [`feedback[${index}].poseAnalysis`]: poseAnalysis });
    } catch (_) {}
  },
  downloadVideo(generation, planId, attachment, token) {
    if (!attachment || !attachment.id) return Promise.reject(new Error('训练视频附件信息无效。'));
    const base = require('../../../config').apiBaseUrl.replace(/\/+$/, '');
    return new Promise((resolve, reject) => {
      const task = wx.downloadFile({
        url: `${base}/rehabilitation/plans/${encodeURIComponent(planId)}/patient-feedback/media/${encodeURIComponent(attachment.id)}`,
        header: { Authorization: `Bearer ${token}` },
        success: result => {
          if (!this.current(generation)) return reject(new Error('登录状态已变化，视频未加载。'));
          if (result.statusCode !== 200 || !result.tempFilePath) return reject(new Error('训练视频下载失败，暂不能核验。'));
          resolve(result.tempFilePath);
        },
        fail: () => reject(new Error('训练视频下载失败，暂不能核验。')),
      });
      if (task) (this._videoDownloads || (this._videoDownloads = [])).push(task);
    });
  },
  markVideoError(generation, index, message) {
    if (!this.current(generation)) return;
    const feedback = this.data.feedback.slice();
    if (!feedback[index]) return;
    feedback[index] = { ...feedback[index], videoLoading: false, videoReady: false, videoError: message };
    this.setData({ feedback });
  },
  videoPlayable(event) {
    if (!(Number(event.detail?.currentTime) > 0)) return;
    const { id, url } = event.currentTarget.dataset;
    const index = this.data.feedback.findIndex(row => row.id === id && row.videos.some(video => video?.url === url));
    if (index < 0 || !this.current(this._generation) || this.data.feedback[index].videoLoading) return;
    const row = this.data.feedback[index];
    if (row.videos.find(video => video?.url === url)?.playable) return;
    const videos = row.videos.map(video => video?.url === url ? { ...video, playable: true } : video);
    this.setData({ [`feedback[${index}].videos`]: videos,
      [`feedback[${index}].videoReady`]: !row.videoLoading && videos.length === row.reviewAttachments.length && videos.every(video => video?.playable) });
  },
  videoUnavailable(event) {
    const { id, url } = event.currentTarget.dataset;
    const index = this.data.feedback.findIndex(row => row.id === id && row.videos.some(video => video?.url === url));
    if (index < 0 || !this.current(this._generation) || this.data.feedback[index].videoLoading) return;
    const videos = this.data.feedback[index].videos.map(video => video?.url === url ? { ...video, url: '', playable: false } : video);
    this.setData({ [`feedback[${index}].videos`]: videos });
    this.markVideoError(this._generation, index, '视频无法播放，暂不能核验。');
  },
  loadMoreFeedback() { return this.loadFeedback(false); },
  async loadFeedback(reset) {
    if (this.data.loading || this.data.saving || !this.data.selectedPlanId
        || !this.current(this._generation) || (!reset && !this.data.feedbackHasMore)) return;
    if (reset) this.abortVideoDownloads();
    if (reset) this.setData({ analyzing: false, advice: null, adviceError: '' });
    const generation = reset ? ++this._generation : this._generation;
    const skip = reset ? 0 : this.data.feedbackSkip;
    this.setData({ loading: true, error: '', ...(reset ? {
      feedback: [], feedbackSkip: 0, feedbackHasMore: false, feedbackTotal: null, nextFeedbackId: '', message: '',
    } : {}) });
    try {
      const page = await this.fetchFeedbackPage(skip);
      if (!this.current(generation)) return;
      const seen = new Set(this.data.feedback.map(row => row.id));
      const additions = page.items.filter(row => !seen.has(row.id)).map(feedbackRow);
      const feedback = this.data.feedback.concat(additions);
      this.setData(this.feedbackPageData(feedback, skip + page.items.length, page.total));
    } catch (error) {
      if (this.current(generation)) this.setData({ error: error.message || '加载更多训练反馈失败。' });
    } finally { if (this.current(generation)) this.setData({ loading: false }); }
  },
  onCycleTitle(event) { this.setData({ cycleTitle: event.detail.value }); this.syncLeaveReminder(); },
  onCycleStart(event) { this.setData({ cycleStart: event.detail.value }); this.syncLeaveReminder(); },
  onCycleEnd(event) { this.setData({ cycleEnd: event.detail.value }); this.syncLeaveReminder(); },
  editCycle(event) {
    const cycle = this.data.cycles[Number(event.currentTarget.dataset.index)];
    if (!cycle || !cycle.canEdit) return;
    this.setData({ editingCycle: cycle, cycleTitle: cycle.title, cycleStart: cycle.start_date, cycleEnd: cycle.end_date, error: '', message: '' });
  },
  cancelCycleEdit() { this.setData({ editingCycle: null, cycleTitle: '', cycleStart: '', cycleEnd: '' }); this.syncLeaveReminder(); },
  async createCycle() {
    const { cycleTitle, cycleStart, cycleEnd, selectedPlanId } = this.data;
    if (!cycleTitle.trim() || !cycleStart || !cycleEnd || cycleEnd < cycleStart) return this.setData({ error: '请填写周期名称和有效的起止日期。' });
    if (this.data.editingCycle) {
      const cycle = this.data.editingCycle;
      await this.mutate(`/rehabilitation/plans/${encodeURIComponent(selectedPlanId)}/training-cycles/${encodeURIComponent(cycle.id)}`, {
        method: 'PUT', data: { request_id: requestId(), expected_revision: cycle.revision, title: cycleTitle.trim(), start_date: cycleStart, end_date: cycleEnd },
      }, '训练周期已调整。', { editingCycle: null, cycleTitle: '', cycleStart: '', cycleEnd: '' }, null, cycle.id);
      return;
    }
    await this.mutate(`/rehabilitation/plans/${encodeURIComponent(selectedPlanId)}/training-cycles`, {
      method: 'POST', data: { request_id: requestId(), title: cycleTitle.trim(), start_date: cycleStart, end_date: cycleEnd },
    }, '训练周期已保存。', { cycleTitle: '', cycleStart: '', cycleEnd: '' });
  },
  onReviewNote(event) { this.setData({ [`feedback[${Number(event.currentTarget.dataset.index)}].note`]: event.detail.value }); this.syncLeaveReminder(); },
  copyWebReview(event) {
    if (!this.current(this._generation)) return;
    const row = this.data.feedback[Number(event.currentTarget.dataset.index)];
    const { patientId, selectedPlanId } = this.data;
    if (!row || !/^[A-Za-z0-9_-]{1,128}$/.test(patientId) || !/^[a-f\d]{24}$/i.test(selectedPlanId) || !/^[a-f\d]{24}$/i.test(row.id)) {
      return wx.showToast({ title: '当前上下文无法生成链接', icon: 'none' });
    }
    const url = webAppUrl(apiBaseUrl, `/app/rehab-progress?patientId=${encodeURIComponent(patientId)}&planId=${encodeURIComponent(selectedPlanId)}&feedbackId=${encodeURIComponent(row.id)}`);
    if (!url || typeof wx.setClipboardData !== 'function') return wx.showToast({ title: '无法生成电脑端链接', icon: 'none' });
    wx.setClipboardData({ data: url, success: () => wx.showToast({ title: '已复制，请在电脑端登录', icon: 'none' }) });
  },
  async reviewFeedback(event) {
    const index = Number(event.currentTarget.dataset.index);
    const row = this.data.feedback[index];
    const status = String(event.currentTarget.dataset.status || '');
    const note = String(row && row.note || '').trim();
    if (!row || !['verified', 'return_for_supplement'].includes(status)) return;
    if (!row.canReview || (row.clinical_review?.status && row.clinical_review.status !== 'pending')) return this.setData({ error: '此反馈当前不处于待核验状态，请刷新后查看。' });
    if (status === 'verified' && (!row.videoReady || !row.hasVideo)) return this.setData({ error: '核验通过前请先加载并确认训练视频。' });
    if (row.training_slot && !note) return this.setData({ error: '请填写本次训练的指导意见。' });
    if (status === 'return_for_supplement' && !note) return this.setData({ error: '退回补充时请填写原因。' });
    const following = this.data.feedback.slice(index + 1).find(item => item.canReview);
    const continuation = { reviewedId: row.id, nextId: following?.id,
      startIndex: this.data.reviewFilter === 'all' ? index + 1 : index,
      size: Math.max(FEEDBACK_PAGE_SIZE, this.data.feedbackSkip + (this.data.feedbackHasMore ? 1 : 0)) };
    await this.mutate(`/rehabilitation/plans/${encodeURIComponent(this.data.selectedPlanId)}/patient-feedback/${encodeURIComponent(row.id)}/review`, {
      method: 'POST', data: { expected_revision: Number(row.clinical_review?.revision || 0), status, note },
    }, status === 'verified' ? '视频已核验。' : '已退回患者补充。', {}, continuation);
  },
  onCycleNote(event) { this.setData({ [`cycleNotes.${event.currentTarget.dataset.id}`]: event.detail.value }); this.syncLeaveReminder(); },
  async acceptCycle(event) {
    const cycle = this.data.cycles[Number(event.currentTarget.dataset.index)];
    if (!cycle || cycle.status !== 'open') return;
    const cycleNote = String(this.data.cycleNotes[cycle.id] || '').trim();
    if (!cycleNote) return this.setData({ error: '请填写周期验收记录。' });
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
    if (cycle.end_date >= today) return this.setData({ error: '周期最后一天结束后才能统一验收。' });
    if (cycle.pending_reviews_count > 0) return this.setData({ error: '请先核验周期内所有训练视频。' });
    await this.mutate(`/rehabilitation/plans/${encodeURIComponent(this.data.selectedPlanId)}/training-cycles/${encodeURIComponent(cycle.id)}/acceptance`, {
      method: 'POST', data: { request_id: requestId(), expected_revision: cycle.revision, note: cycleNote },
    }, '训练周期已验收。', { [`cycleNotes.${cycle.id}`]: '' }, null, cycle.id);
  },
  async mutate(path, options, message, cleared = {}, continuation = null, cycleId = '') {
    if (!this._identity || this.identity() !== this._identity) { this.clearForIdentityChange(); return; }
    if (this.data.saving || this.data.loading || this.data.uncertain || !this.data.selectedPlanId) return;
    const planId = this.data.selectedPlanId;
    const generation = this._generation;
    this.setData({ saving: true, error: '', message: '' });
    this.syncLeaveReminder();
    try {
      if (!continuation) {
        const key = JSON.stringify([path, { ...options.data, request_id: undefined }]);
        if (this._cycleAttempt?.key === key) options.data.request_id = this._cycleAttempt.id;
        else this._cycleAttempt = { key, id: options.data.request_id };
      }
      const result = await request(path, options);
      if (!this.current(generation)) return;
      const confirmed = continuation
        ? matchesTrainingReview(result?.feedback, planId, continuation.reviewedId, options.data.expected_revision, options.data.status)
        : matchesTrainingCycle(result?.cycle, planId, cycleId, options.data);
      if (!confirmed) {
        this.setData({ uncertain: true, error: '无法核实保存结果，请重新读取当前方案，勿重复提交。' });
        return;
      }
      if (!continuation) this._cycleAttempt = null;
      if (Object.keys(cleared).length) this.setData(cleared);
      if (continuation && this.data.focusFeedbackId) {
        this.setData({ focusFeedbackId: '', reviewFilter: 'pending' });
        continuation.startIndex = 0;
      }
      await this.selectPlan({ currentTarget: { dataset: { id: this.data.selectedPlanId } } }, { continuation });
      if (!this.current(generation + 1) || this.data.selectedPlanId !== planId || this.data.error) return;
      if (continuation && this.data.feedback.some(row => row.id === continuation.reviewedId
          && !matchesTrainingReview(row, planId, continuation.reviewedId, options.data.expected_revision, options.data.status))) {
        this.setData({ uncertain: true, error: '刷新结果与核验回执不一致，请重新读取当前方案。' });
        return;
      }
      this.setData({ message });
    } catch (error) {
      if (this.current(generation)) this.setData({ uncertain: !error.statusCode || error.statusCode >= 500 || error.statusCode === 409,
        error: error.message || '无法核实保存结果，请重新读取当前方案。' });
    } finally { if (this.current(generation) || this.identity() === this._identity) this.setData({ saving: false }); this.syncLeaveReminder(); }
  },
  async reconcilePlan() {
    if (this.data.loading || this.data.saving || !this.current(this._generation)) return;
    const generation = this._generation + 1;
    const { selectedPlanId, feedback, feedbackSkip, cycles, cycleNotes, editingCycle, cycleTitle, cycleStart, cycleEnd } = this.data;
    await this.selectPlan({ currentTarget: { dataset: { id: selectedPlanId } } },
      { windowSize: Math.max(feedbackSkip, FEEDBACK_PAGE_SIZE) });
    if (!this.current(generation) || selectedPlanId !== this.data.selectedPlanId) return;
    if (this.data.error) {
      this.setData({ uncertain: true, feedback, feedbackSkip, cycles, cycleNotes, editingCycle, cycleTitle, cycleStart, cycleEnd });
      return;
    }
    const unchanged = cycle => cycles.some(old => old.id === cycle.id && old.revision === cycle.revision);
    const notes = {};
    for (const cycle of this.data.cycles) {
      if (unchanged(cycle) && cycle.status === 'open' && cycleNotes[cycle.id]) notes[cycle.id] = cycleNotes[cycle.id];
    }
    const canRestore = editingCycle
      ? this.data.cycles.some(row => row.id === editingCycle.id && row.canEdit && unchanged(row))
      : !this.data.cycles.some(row => row.title === cycleTitle.trim() && row.start_date === cycleStart && row.end_date === cycleEnd);
    const priorFeedback = new Map(feedback.map(row => [row.id, row]));
    this.setData({ cycleNotes: notes, ...(canRestore ? { editingCycle, cycleTitle, cycleStart, cycleEnd } : {}),
      feedback: this.data.feedback.map(row => {
        const prior = priorFeedback.get(row.id);
        return prior && row.canReview && prior.clinical_review?.revision === row.clinical_review?.revision
          ? { ...row, note: prior.note } : row;
      }) });
  },
  onPullDownRefresh() {
    if (this.navigationState() && !this.data.uncertain) {
      wx.showToast({ title: '请先处理当前编辑或分析', icon: 'none' });
      return wx.stopPullDownRefresh();
    }
    const refresh = this.data.uncertain ? this.reconcilePlan() : this.loadPlans();
    refresh.finally(() => wx.stopPullDownRefresh());
  },
});
