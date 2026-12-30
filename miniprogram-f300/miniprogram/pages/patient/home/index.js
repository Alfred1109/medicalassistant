const { request, getSession } = require('../../../services/api');
const { localRecordTime } = require('../../../utils/recordTime');
const { hasWalkingActivity } = require('../../../shared/contracts');
const { attachTab, restoreTab, openCapture: openWatchCapture } = require('../../../services/navigation');
const { webAppUrl } = require('../../../services/webNavigation');
const { apiBaseUrl } = require('../../../config');
const { browseLibrary, loadLibrary } = require('../../../shared/discovery');
function mediaUrl(url) {
  if (typeof url !== 'string') return '';
  if (/^\/api\/rehabilitation\/exercises\/media\/[a-f\d]{32}\.(?:mp4|webm|png|jpe?g|webp)$/i.test(url)) {
    return apiBaseUrl.replace(/\/$/, '') + url.slice(4);
  }
  return /^https:\/\//i.test(url) ? url : '';
}
const diaryUrl = '/pages/patient/daily-records/index';
const todayDiaryUrl = diaryUrl + '?action=today';
const sessionKey = (session) => `${String(session && session.user && (session.user.id || session.user.actor_id) || '')}|${String(session && session.sessionId || '')}`;
const sameSession = (expected) => {
  const current = getSession() || {};
  return !!(current.identityConfirmed && current.role === 'patient' && sessionKey(current) === sessionKey(expected));
};

const emptySections = {
  nextFollowup: null, followupError: '', followupLoading: true,
  assigned: [], todos: [], nextTodo: null, hasSuggestions: false, hasDiarySuggestion: false, careStage: '', outcomePlanId: '', outcomeReportId: '',
  todoLoading: false, todoLoaded: false, todoError: '', todoWarning: '',
  plans: [], planHint: '', plansTotal: null, plansLoading: false, plansLoaded: false, plansError: '',
};

function resolveTodo(item) {
  if (item?.type === 'intake' && item.id === 'intake') {
    return { label: '查看填写方式', guidance: true };
  }
  if (item?.type === 'diary' && /^diary:\d{4}-\d{2}-\d{2}$/.test(item.id || '')) {
    return { label: '记录今日感受', url: todayDiaryUrl };
  }
  if (item?.type === 'scheduled_training' && /^[a-f\d]{24}$/i.test(item.plan_id || '')) {
    return { label: '去训练', url: `/pages/patient/plan-detail/index?plan_id=${item.plan_id}&view=feedback` };
  }
  if (item?.type === 'training_supplement'
      && /^[a-f\d]{24}$/i.test(item.plan_id || '') && /^[a-f\d]{24}$/i.test(item.feedback_id || '')) {
    return { label: '去补交训练材料',
      url: `/pages/patient/plan-detail/index?plan_id=${item.plan_id}&feedback_id=${item.feedback_id}` };
  }
  const match = /^(questionnaire|consent):([0-9a-fA-F]{24})$/.exec(item?.id || '');
  if (!match || item.type !== match[1]) return null;
  const [_, kind, id] = match;
  return kind === 'consent'
    ? { label: '查看并处理同意书', url: `/pages/patient/consent-detail/index?document_id=${id}` }
    : { label: '去填写问卷', url: `/pages/patient/questionnaires/index?task_id=${id}` };
}

Page({
  data: {
    discover: false,
    toolQuery: '', filteredGroups: null,
    toolGroups: [
      ['我的康复', [['plans','康复方案'], ['followups','我的随访'], ['education','健康教育']]],
      ['我的任务', [['tasks','待办中心'], ['questionnaires','问卷任务'], ['consents','知情同意'], ['notifications','通知']]],
      ['健康管理', [['daily-records','日常记录'], ['records','健康档案'], ['reports','检查报告'], ['capture','设备采集'], ['devices','我的设备']]],
      ['咨询与帮助', [['messages','医患沟通'], ['assistant','康复助手'], ['profile','我的']]],
    ].map(([title, entries]) => ({ title, tools: entries.map(([key, label]) => ({key, label})) })),
    taskView: false, userName: '', error: '', ...emptySections,
  },
  onLoad(options) {
    const taskView = options?.view === 'tasks';
    const discover = options?.view === 'discover';
    this.setData({ taskView, discover });
    if (!taskView) {
      const tab = attachTab?.(this, getSession(), discover ? 'discover' : 'home');
      if (discover) { this._filters = tab?.libraryFilters || {}; this.refreshLibrary(); }
      if (discover && tab?.query) this.searchTools({ detail: { value: tab.query } });
    }
    if (typeof wx !== 'undefined') wx.setNavigationBarTitle?.({ title: discover ? '发现' : taskView ? '待办' : '康复' });
  },
  onPageScroll({ scrollTop }) { if (this._tab) this._tab.scrollTop = scrollTop; },
  onReady() {
    this._tabReady = true;
    if (this.data.discover) return this.loadLibrary();
    if (this._loadedTab) restoreTab?.(this);
  },
  onUnload() { this._libraryRevision = null; },
  async loadLibrary() {
    const session = getSession();
    if (!this.data.discover || !session || !sameSession(session) || sessionKey(session) !== this._sessionKey) return;
    const revision = this._libraryRevision = {};
    const current = () => this._libraryRevision === revision && sameSession(session);
    this.setData({ libraryLoading: true, libraryError: false });
    try {
      const rows = await loadLibrary(data => {
        if (!current()) throw new Error('Session changed');
        return request('/rehabilitation/exercises/list', { method: 'POST', data });
      });
      if (!current()) return;
      this._exercises = rows.map(row => ({
        ...row, image_url: mediaUrl(row.image_url), video_url: mediaUrl(row.video_url),
      }));
    } catch {
      if (!current()) return;
      this._exercises = [];
      this.setData({ libraryError: true });
    }
    this.setData({ libraryLoading: false });
    this.refreshLibrary(true);
    if (!this._loadedTab) {
      this._loadedTab = true;
      restoreTab?.(this);
    }
  },
  refreshLibrary(keepOpen = false) {
    const filters = this._filters || {};
    const catalog = browseLibrary(this._exercises || [], { ...filters, query: this.data.toolQuery });
    this._items = catalog.items;
    const { part, level, type = 'all', video, latest } = filters;
    const partIndex = catalog.parts.findIndex(option => option.value === (part || 'all'));
    const levelIndex = catalog.levels.findIndex(option => option.value === (level || 'all'));
    const filtered = !!(video || type !== 'all' || partIndex || levelIndex);
    const items = catalog.items.map(({ id, name, tags, timestamp }) => ({
      id, name, tags: latest && timestamp ? tags + ' · ' + new Date(timestamp).toISOString().slice(0,10) : tags,
    }));
    const open = keepOpen && this._items.find(row => row.id === this.data.expanded);
    this.setData({ catalog: { ...catalog, items }, partIndex, levelIndex, filtered, type,
      video: !!video, latest: !!latest, ...this.exerciseDetail(open) });
  },
  filterLibrary(event) {
    const { field, value } = event.currentTarget.dataset;
    const filters = { ...this._filters };
    if (field === 'level' || field === 'part') {
      filters[field] = this.data.catalog[field + 's'][Number(event.detail.value)].value;
    } else if (field === 'type') filters.type = value;
    else if (field === 'video' || field === 'latest') filters[field] = !filters[field];
    this._filters = field === 'reset' ? { latest: filters.latest } : filters;
    if (this._tab) this._tab.libraryFilters = this._filters;
    this.refreshLibrary();
  },
  toggleExercise(event) {
    const session = getSession();
    if (!session || !sameSession(session) || sessionKey(session) !== this._sessionKey) return;
    const id = event.currentTarget.dataset.id;
    const item = this._items.find(row => row.id === id);
    this.setData(this.exerciseDetail(this.data.expanded === id ? null : item));
  },
  exerciseDetail(item) {
    if (!item) return { expanded: '', detail: null };
    const { description, image, video, sourceUrl, record } = item;
    return { expanded: item.id, mediaError: false, detail: {
      description, image: image || '', video: video || '', sourceUrl: sourceUrl || '',
      steps: record?.instructions || [], warnings: record?.contraindications || [],
    } };
  },
  mediaFailed() { this.setData({ mediaError: true }); },
  copySource() {
    const url = this.data.detail?.sourceUrl;
    if (url) wx.setClipboardData({ data: url });
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    const session = getSession() || {};
    if (!session.identityConfirmed || session.role !== 'patient') {
      this._sessionKey = '';
      this._libraryRevision = null; this._exercises = []; this._items = [];
      this.setData({ ...emptySections, userName: '', error: '请先使用患者账号登录并确认身份。' });
      return;
    }
    const key = sessionKey(session);
    if (this._sessionKey !== key) {
      if (this.data.discover && this._tabReady) {
        attachTab?.(this, session, 'discover');
        this._exercises = []; this._filters = {}; this.clearToolSearch();
      }
      this.setData(emptySections);
      if (typeof getApp === 'function') getApp()?.watchSync?.refresh?.();
    }
    this._sessionKey = key;
    this.setData({ userName: (session.user && (session.user.name || session.user.display_name || session.user.email)) || '患者', error: '' });
    if (this.data.discover) return this._tabReady ? this.loadLibrary() : undefined;
    const loads = [this.loadTodos(session)];
    if (!this.data.taskView) loads.push(this.loadPlans(session));
    loads.push(this.loadUpcomingFollowup(session));
    return Promise.all(loads).then(() => {
      if (!sameSession(session)) return;
      this._loadedTab = true;
      this.setData({ userName: this.data.userName }, () => restoreTab?.(this));
    });
  },
  async onPullDownRefresh() {
    try { await this.onShow(); } finally { wx.stopPullDownRefresh(); }
  },
  async loadTodos(expected = getSession() || {}) {
    if (!sameSession(expected)) return this.setData({ assigned: [], todos: [], nextTodo: null, todoLoaded: true, todoError: '请重新登录后查看。' });
    const revision = this._todoRevision = (this._todoRevision || 0) + 1;
    const current = () => sameSession(expected) && revision === this._todoRevision;
    this.setData({ todoLoading: true, todoError: '', todoWarning: '' });
    try {
      const result = await request('/patients/todo-center?routine=true');
      if (!current()) return;
      if (!Array.isArray(result?.items) || !Array.isArray(result?.source_errors)) throw new Error('待办接口响应有误。');
      const todos = result.items.map(item => ({ ...item, isSuggestion: item.type === 'intake' || item.type === 'diary' }));
      const stages = { intake_review: '入组资料已提交，等待医护核对', awaiting_assessment: '资料已核对，等待初评',
        awaiting_plan: '评估已完成，等待医护安排方案' };
      let nextTodo = null;
      for (const item of todos) {
        const action = resolveTodo(item);
        if (action) {
          nextTodo = { ...item, actionLabel: action.label };
          break;
        }
      }
      const assigned = todos.filter(item => !item.isSuggestion).map(item => ({
        ...item, actionLabel: resolveTodo(item)?.label || '查看详情',
      }));
      this.setData({ assigned, todos, nextTodo, hasSuggestions: todos.some(item => item.isSuggestion),
        hasDiarySuggestion: todos.some(item => item.type === 'diary' && resolveTodo(item)),
        careStage: todos.some(item => item.type === 'intake') ? '' : (stages[result.care_stage] || ''),
        outcomePlanId: /^[a-f\d]{24}$/i.test(result.outcome_plan_id || '') ? result.outcome_plan_id : '', todoLoaded: true,
        outcomeReportId: /^[a-f\d]{64}$/i.test(result.outcome_report_id || '') ? result.outcome_report_id : '',
        todoWarning: result.source_errors.length ? '部分待办来源暂时无法读取，以下为目前已加载的事项。' : '' });
    } catch (error) {
      if (!current()) return;
      this.setData({ assigned: [], todos: [], nextTodo: null, hasSuggestions: false, hasDiarySuggestion: false, careStage: '', outcomePlanId: '', outcomeReportId: '', todoLoaded: true, todoError: error.message || '待办事项加载失败。', todoWarning: '' });
    } finally { if (current()) this.setData({ todoLoading: false }); }
  },
  openTodo(event) {
    const session = getSession();
    if (!sameSession(session) || sessionKey(session) !== this._sessionKey) return;
    const item = this.data.todos.find(row => row.id === event.currentTarget.dataset.id);
    const action = resolveTodo(item);
    if (!action) return wx.showToast({ title: '该事项暂不能从此处打开', icon: 'none' });
    if (action.guidance) {
      const url = webAppUrl(apiBaseUrl, '/app/patient/clinical?action=intake');
      const canCopy = !!url && typeof wx.setClipboardData === 'function';
      return wx.showModal({ title: '填写入组资料',
        content: canCopy ? '请将链接粘贴到浏览器，使用同一 MedVault 账号登录后填写。'
          : '请在浏览器打开康复平台，使用同一 MedVault 账号登录，从康复首页补充入组资料。',
        showCancel: canCopy, confirmText: canCopy ? '复制链接' : '知道了',
        success: result => {
          if (canCopy && result.confirm && sameSession(session)) wx.setClipboardData({ data: url,
            fail: () => wx.showToast({title:'复制失败，请从浏览器的康复首页进入', icon:'none'}) });
        } });
    }
    wx.navigateTo({ url: action.url });
  },
  async loadUpcomingFollowup(session) {
    const revision = this._followupRevision = (this._followupRevision || 0) + 1;
    const current = () => sameSession(session) && revision === this._followupRevision;
    this.setData({ followupLoading: true, followupError: '', nextFollowup: null });
    try {
      const rows = await request('/health-records/followups/upcoming?days=7');
      if (!current()) return;
      if (!Array.isArray(rows)) throw new Error('近期随访读取失败。');
      const row = rows[0];
      if (rows.length && (!/^[a-f0-9]{24}$/i.test(row?.id || '') || !localRecordTime(row.scheduled_date))) {
        throw new Error('无法核对随访安排。');
      }
      const types = { phone: '电话随访', online: '线上随访', onsite: '门诊随访', home_visit: '家庭访视',
        remote_monitoring: '远程监测', group: '小组随访' };
      this.setData({ followupError: '', nextFollowup: row ? { id: row.id, title: types[row.follow_up_type] || '随访安排',
        time: localRecordTime(row.scheduled_date) || '时间待核对' } : null });
    } catch (error) {
      if (current()) this.setData({ nextFollowup: null, followupError: error.message || '近期随访读取失败。' });
    } finally { if (current()) this.setData({ followupLoading: false }); }
  },
  openUpcomingFollowup() {
    const session = getSession();
    if (sameSession(session) && sessionKey(session) === this._sessionKey && this.data.nextFollowup) {
      wx.navigateTo({ url: '/pages/patient/followups/index?followupId=' + this.data.nextFollowup.id });
    }
  },
  async loadPlans(expected = getSession() || {}) {
    const revision = this._planRevision = (this._planRevision || 0) + 1;
    const current = () => sameSession(expected) && revision === this._planRevision;
    if (!sameSession(expected)) return this.setData({ plans: [], planHint: '', plansTotal: null, plansLoaded: true, plansLoading: false, plansError: '请重新登录后查看。' });
    this.setData({ plansLoading: true, plansError: '' });
    try {
      const result = await request('/rehabilitation/publications/my-plans?skip=0&limit=5');
      if (!current()) return;
      if (!result || !Array.isArray(result.items)) throw new Error('康复方案响应有误。');
      const total = Number.isSafeInteger(result.total) && result.total >= result.items.length ? result.total : null;
      const active = result.items.filter(plan => !plan.completion);
      const count = result.status_counts?.active;
      const known = Number.isSafeInteger(count) && count >= active.length;
      const preview = (active.length > 0 || (known && count > 0)) ? active.slice(0, 2) : result.items.slice(0, 1);
      const planHint = known && count > preview.length
        ? '另有 ' + (count - preview.length) + ' 份进行中方案，请查看全部。'
        : !known && (active.length > preview.length || total > result.items.length) ? '还有其他方案，请查看全部。' : '';
      const plans = preview.map(plan => ({
        ...plan, walking: hasWalkingActivity(plan), canAsk: /^[a-f0-9]{24}$/i.test(plan.version_id || ''), hasExercise: plan.items?.some(item => item?.intervention_type === 'exercise') === true,
        completionDate: localRecordTime(plan.completion?.completed_at),
      }));
      this.setData({ plans, planHint, plansTotal: total, plansLoaded: true, plansError: '' });
    } catch (error) {
      if (!current()) return;
      this.setData({ plans: [], planHint: '', plansTotal: null, plansLoaded: true, plansError: error.message || '康复方案加载失败。' });
    } finally { if (current()) this.setData({ plansLoading: false }); }
  },
  retryBlock(event) {
    const block = event.currentTarget.dataset.block;
    const session = getSession() || {};
    if (block === 'todos') this.loadTodos(session);
    if (block === 'plans') this.loadPlans(session);
    if (block === 'followup' && sameSession(session)) this.loadUpcomingFollowup(session);
  },
  searchTools(event) {
    const toolQuery = String(event.detail.value || '').slice(0, 64);
    const query = toolQuery.trim().toLowerCase();
    const aliases = {
      plans:'训练 打卡 执行记录 运动 训练记录 康复计划 饮食记录', tasks:'补交 补充材料',
      messages:'联系医护 消息', assistant:'ai 智能助手 智能问答', devices:'设备绑定',
      followups:'回访', education:'宣教材料 健康课堂', questionnaires:'我的问卷 填写问卷',
    };
    const filteredGroups = query ? this.data.toolGroups.map(group => ({
      title: group.title, tools: group.tools.filter(tool =>
        [group.title, tool.label, aliases[tool.key] || ''].some(value => value.includes(query))),
    })).filter(group => group.tools.length) : null;
    if (this._tab) this._tab.query = toolQuery;
    this.setData({ toolQuery, filteredGroups });
    this.refreshLibrary();
  },
  clearToolSearch() {
    if (this._tab) this._tab.query = '';
    this.setData({ toolQuery: '', filteredGroups: null });
    this.refreshLibrary();
  },
  openSection(event) {
    const session = getSession();
    if (!sameSession(session) || sessionKey(session) !== this._sessionKey) return;
    const key = event.currentTarget.dataset.key;
    if (key === 'capture') return this.openCapture();
    const routes = {
      notifications: '/pages/messages/index/index?view=notifications',
      reports: '/pages/patient/reports/index',
      devices: '/pages/profile/index/index?view=devices',
      profile: '/pages/profile/index/index',
      tasks: '/pages/patient/home/index?view=tasks',
      plans: '/pages/patient/plans/index',
      records: '/pages/patient/records/index',
      'daily-records': this.data.discover ? diaryUrl : todayDiaryUrl,
      assistant: '/pages/patient/assistant/index',
      education: '/pages/patient/education/index',
      messages: '/pages/messages/index/index',
      followups: '/pages/patient/followups/index',
      questionnaires: '/pages/patient/questionnaires/index',
      consents: '/pages/patient/consents/index',
    };
    if (routes[key]) wx.navigateTo({ url: routes[key] });
  },
  openCapture() {
    const session = getSession();
    if (sameSession(session) && sessionKey(session) === this._sessionKey) openWatchCapture();
  },
  openPlan(event) {
    const session = getSession();
    if (!sameSession(session) || sessionKey(session) !== this._sessionKey) return;
    const id = String(event.currentTarget.dataset.id || '');
    const plan = this.data.plans.find(item => item.id === id);
    if (!plan) return;
    const view = event.currentTarget.dataset.view === 'feedback' && !plan.completion ? '&view=feedback' : '';
    wx.navigateTo({ url: `/pages/patient/plan-detail/index?plan_id=${encodeURIComponent(id)}${view}` });
  },
  openPlanReport(event) {
    const session = getSession();
    const id = String(event.currentTarget.dataset.id || '');
    if (!sameSession(session) || sessionKey(session) !== this._sessionKey || !/^[a-f\d]{24}$/i.test(id)) return;
    const outcome = this.data.outcomePlanId === id && this.data.outcomeReportId ? '&outcome_id=' + this.data.outcomeReportId : '';
    // Task view has no plan list. Only the authenticated to-do response may supply its destination.
    if (this.data.taskView ? !outcome || this.data.todoLoading || this.data.todoError
      : !this.data.plans.some(plan => plan.id === id && plan.completion)) return;
    wx.navigateTo({ url: `/pages/patient/reports/index?view=rehab&plan_id=${encodeURIComponent(id)}${outcome}` });
  },
});
