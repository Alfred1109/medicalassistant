const { request, getSession } = require('../../../services/api');
const { localRecordTime } = require('../../../utils/recordTime');
const { openCapture, openMetricHistory } = require('../../../services/navigation');
const sessionKey = (session) => `${String(session && session.user && (session.user.id || session.user.actor_id) || '')}|${String(session && session.sessionId || '')}`;
const sameSession = (expected) => {
  const current = getSession() || {};
  return !!(current.identityConfirmed && current.role === 'patient' && sessionKey(current) === sessionKey(expected));
};

const emptySections = {
  nextFollowup: null, followupError: '',
  todos: [], nextTodo: null, todoLoading: false, todoLoaded: false, todoError: '', todoWarning: '',
  metrics: [], metricsLoading: false, metricsLoaded: false, metricsError: '',
  plans: [], plansTotal: null, plansLoading: false, plansLoaded: false, plansError: '',
};

function resolveTodo(item) {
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
    taskView: false, userName: '', error: '', ...emptySections,
  },
  onLoad(options) { this.setData({ taskView: options?.view === 'tasks' }); },
  onShow() {
    const session = getSession() || {};
    if (!session.identityConfirmed || session.role !== 'patient') {
      this._sessionKey = '';
      this.setData({ ...emptySections, userName: '', error: '请先使用患者账号登录并确认身份。' });
      return;
    }
    const key = sessionKey(session);
    if (this._sessionKey !== key) this.setData(emptySections);
    this._sessionKey = key;
    this.setData({ userName: (session.user && (session.user.name || session.user.display_name || session.user.email)) || '患者', error: '' });
    const loads = [this.loadTodos(session)];
    if (!this.data.taskView) {
      loads.push(this.loadMetrics(session), this.loadPlans(session), this.loadUpcomingFollowup(session));
    }
    return Promise.all(loads);
  },
  async onPullDownRefresh() {
    try { await this.onShow(); } finally { wx.stopPullDownRefresh(); }
  },
  async loadTodos(expected = getSession() || {}) {
    if (!sameSession(expected)) return this.setData({ todos: [], nextTodo: null, todoLoaded: true, todoError: '请重新登录后查看。' });
    this.setData({ todoLoading: true, todoError: '', todoWarning: '' });
    try {
      const result = await request('/patients/todo-center');
      if (!sameSession(expected)) return;
      if (!Array.isArray(result?.items) || !Array.isArray(result?.source_errors)) throw new Error('待办接口响应有误。');
      let nextTodo = null;
      for (const item of result.items) {
        const action = resolveTodo(item);
        if (action) {
          nextTodo = { ...item, actionLabel: action.label };
          break;
        }
      }
      this.setData({ todos: result.items, nextTodo, todoLoaded: true,
        todoWarning: result.source_errors.length ? '部分待办来源暂时无法读取，以下为目前已加载的事项。' : '' });
    } catch (error) {
      if (!sameSession(expected)) return;
      this.setData({ todos: [], nextTodo: null, todoLoaded: true, todoError: error.message || '待办事项加载失败。', todoWarning: '' });
    } finally { if (sameSession(expected)) this.setData({ todoLoading: false }); }
  },
  openTodo(event) {
    const session = getSession();
    if (!sameSession(session) || sessionKey(session) !== this._sessionKey) return;
    const item = this.data.todos.find(row => row.id === event.currentTarget.dataset.id);
    const action = resolveTodo(item);
    if (!action) return wx.showToast({ title: '该事项暂不能从此处打开', icon: 'none' });
    wx.navigateTo({ url: action.url });
  },
  async loadUpcomingFollowup(session) {
    const revision = this._followupRevision = (this._followupRevision || 0) + 1;
    const current = () => sameSession(session) && revision === this._followupRevision;
    try {
      const rows = await request('/health-records/followups/upcoming?days=7');
      if (!current()) return;
      if (!Array.isArray(rows)) throw new Error('近期随访读取失败。');
      const row = rows[0];
      if (row && !/^[a-f0-9]{24}$/i.test(row.id || '')) throw new Error('无法核对随访编号。');
      const types = { phone: '电话随访', online: '线上随访', onsite: '门诊随访', home_visit: '家庭访视',
        remote_monitoring: '远程监测', group: '小组随访' };
      this.setData({ followupError: '', nextFollowup: row ? { id: row.id, title: types[row.follow_up_type] || '随访安排',
        time: localRecordTime(row.scheduled_date) || '时间待核对' } : null });
    } catch (error) {
      if (current()) this.setData({ nextFollowup: null, followupError: error.message || '近期随访读取失败。' });
    }
  },
  openUpcomingFollowup() {
    const session = getSession();
    if (sameSession(session) && sessionKey(session) === this._sessionKey && this.data.nextFollowup) {
      wx.navigateTo({ url: '/pages/patient/followups/index?followupId=' + this.data.nextFollowup.id });
    }
  },
  async loadMetrics(expected = getSession() || {}) {
    if (!sameSession(expected)) return this.setData({ metrics: [], metricsLoaded: true, metricsError: '请重新登录后查看。' });
    this.setData({ metricsLoading: true, metricsError: '' });
    try {
      const result = await request('/patients/health-metrics');
      if (!sameSession(expected)) return;
      if (!Array.isArray(result)) throw new Error('健康指标响应有误。');
      this.setData({ metrics: result, metricsLoaded: true, metricsError: '' });
    } catch (error) {
      if (!sameSession(expected)) return;
      this.setData({ metrics: [], metricsLoaded: true, metricsError: error.message || '健康指标加载失败。' });
    } finally { if (sameSession(expected)) this.setData({ metricsLoading: false }); }
  },
  async loadPlans(expected = getSession() || {}) {
    if (!sameSession(expected)) return this.setData({ plans: [], plansTotal: null, plansLoaded: true, plansError: '请重新登录后查看。' });
    this.setData({ plansLoading: true, plansError: '' });
    try {
      const result = await request('/rehabilitation/publications/my-plans?skip=0&limit=1');
      if (!sameSession(expected)) return;
      if (!result || !Array.isArray(result.items)) throw new Error('康复方案响应有误。');
      const total = Number.isSafeInteger(result.total) && result.total >= result.items.length ? result.total : null;
      const plans = result.items.map(plan => ({
        ...plan, hasExercise: plan.items?.some(item => item?.intervention_type === 'exercise') === true,
        completionDate: localRecordTime(plan.completion?.completed_at),
      }));
      this.setData({ plans, plansTotal: total, plansLoaded: true, plansError: '' });
    } catch (error) {
      if (!sameSession(expected)) return;
      this.setData({ plans: [], plansTotal: null, plansLoaded: true, plansError: error.message || '康复方案加载失败。' });
    } finally { if (sameSession(expected)) this.setData({ plansLoading: false }); }
  },
  retryBlock(event) {
    const block = event.currentTarget.dataset.block;
    const session = getSession() || {};
    if (block === 'todos') this.loadTodos(session);
    if (block === 'metrics') this.loadMetrics(session);
    if (block === 'plans') this.loadPlans(session);
    if (block === 'followup' && sameSession(session)) this.loadUpcomingFollowup(session);
  },
  openSection(event) {
    const session = getSession();
    if (!sameSession(session) || sessionKey(session) !== this._sessionKey) return;
    const key = event.currentTarget.dataset.key;
    const routes = {
      tasks: '/pages/patient/home/index?view=tasks',
      plans: '/pages/patient/plans/index',
      records: '/pages/patient/records/index',
      'daily-records': '/pages/patient/daily-records/index',
      assistant: '/pages/patient/assistant/index',
      education: '/pages/patient/education/index',
      messages: '/pages/messages/index/index',
      followups: '/pages/patient/followups/index',
      questionnaires: '/pages/patient/questionnaires/index',
      consents: '/pages/patient/consents/index',
    };
    if (routes[key]) wx.navigateTo({ url: routes[key] });
  },
  showMetric(event) {
    const session = getSession();
    if (sameSession(session) && this._sessionKey === sessionKey(session)) openMetricHistory(this.data.metrics, event.currentTarget.dataset.id);
  },
  openCapture(event) {
    const session = getSession();
    if (sameSession(session) && sessionKey(session) === this._sessionKey) {
      openCapture(undefined, event?.currentTarget.dataset.view);
    }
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
});
