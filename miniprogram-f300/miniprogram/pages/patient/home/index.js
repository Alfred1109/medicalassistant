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
  trendRows: [], trendTitle: '', trendSummary: '', trendRange: '', trendError: '', trendLoading: false, trendLoaded: false,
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
    taskView: false, checkinTab: 'tasks', userName: '', error: '', ...emptySections,
  },
  onLoad(options) {
    const taskView = options?.view === 'tasks';
    this.setData({ taskView });
    if (typeof wx !== 'undefined') wx.setNavigationBarTitle?.({ title: taskView ? '智能随访' : 'AI 健康' });
  },
  selectCheckinTab(event) {
    const tab = event.currentTarget.dataset.tab;
    if (['tasks', 'daily', 'metrics'].includes(tab)) this.setData({ checkinTab: tab });
  },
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
      loads.push(this.loadMetrics(session).then(() => this.loadTrend(session)), this.loadPlans(session));
    }
    loads.push(this.loadUpcomingFollowup(session));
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
      const metrics = result.map(metric => ({ ...metric, timeLabel: localRecordTime(metric.timestamp) }));
      this.setData({ metrics, metricsLoaded: true, metricsError: '' });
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
  async loadTrend(expected = getSession() || {}) {
    const revision = this._trendRevision = (this._trendRevision || 0) + 1;
    const current = () => sameSession(expected) && revision === this._trendRevision;
    const metric = this.data.metrics.find(item => typeof item.type === 'string' && item.type.trim());
    if (!current()) return;
    if (!metric) return this.setData({ trendRows: [], trendTitle: '', trendSummary: '', trendRange: '', trendError: '', trendLoading: false, trendLoaded: true });
    this.setData({ trendRows: [], trendTitle: metric.name || metric.type, trendSummary: '', trendRange: '', trendError: '', trendLoading: true, trendLoaded: false });
    try {
      const end = Date.now();
      const start = end - 7 * 86400000;
      const context = await request('/health-records/patient-context');
      if (!current()) return;
      if (!context?.patient_id) throw new Error('无法确认当前患者档案。');
      const query = 'patient_id=' + encodeURIComponent(context.patient_id) + '&data_type=vital_sign&vital_type='
        + encodeURIComponent(metric.type) + '&start_date=' + encodeURIComponent(new Date(start).toISOString())
        + '&end_date=' + encodeURIComponent(new Date(end).toISOString()) + '&skip=0&limit=101';
      const data = await request('/health-records/health-data?' + query);
      if (!current()) return;
      if (!Array.isArray(data) || !data.every(row => row.patient_id === context.patient_id &&
          row.data_type === 'vital_sign' && row.data_content?.type === metric.type)) throw new Error('指标记录与查询条件不符。');
      const sample = data.slice(0, 100).map(row => {
        const raw = row.recorded_at || '';
        const timestamp = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : raw + 'Z').getTime();
        return { id: row.id, timestamp, time: localRecordTime(raw), value: row.data_content.value,
          unit: row.data_content.unit || '', flags: row.metadata?.quality_flags == null ? [] : row.metadata.quality_flags };
      }).filter(row => Number.isFinite(row.timestamp) && row.timestamp >= start && row.timestamp <= end)
        .sort((a, b) => b.timestamp - a.timestamp);
      const unit = sample[0]?.unit || '';
      const comparable = sample.filter(row => unit && row.unit === unit && typeof row.value === 'number' &&
        Number.isFinite(row.value) && Array.isArray(row.flags) && row.flags.length === 0);
      const latest = comparable[0];
      const previous = comparable[1];
      const difference = latest && previous && unit ? Number((latest.value - previous.value).toPrecision(6)) : null;
      const summary = difference === null ? '可比较的数据不足' : difference === 0 ? '最近两次可比较记录数值相同' :
        '最近两次可比较记录相差 ' + (difference > 0 ? '+' : '') + difference + ' ' + unit;
      const shown = comparable.slice(0, 5).reverse();
      const values = shown.map(row => row.value);
      const min = Math.min(...values), max = Math.max(...values);
      const trendRows = shown.map(row => ({ ...row, position: max === min ? 50 : 8 + (row.value - min) / (max - min) * 84 }));
      this.setData({ trendRows, trendSummary: sample.length ? summary : '近 7 天暂无记录',
        trendRange: '近 7 天' + (data.length > 100 ? '最新 100 条' : '共 ' + sample.length + ' 条'), trendLoaded: true });
    } catch (error) {
      if (current()) this.setData({ trendRows: [], trendError: error.message || '近 7 天指标读取失败。', trendLoaded: true });
    } finally { if (current()) this.setData({ trendLoading: false }); }
  },
  retryBlock(event) {
    const block = event.currentTarget.dataset.block;
    const session = getSession() || {};
    if (block === 'todos') this.loadTodos(session);
    if (block === 'metrics') this.loadMetrics(session).then(() => this.loadTrend(session));
    if (block === 'trend') this.loadTrend(session);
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
