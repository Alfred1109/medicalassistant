const AUTH_HOME = '/pages/index/index';
const CAPTURE = '/pages/capture/index/index';
const PROFILE = { key: 'profile', label: '我的', url: '/pages/profile/index/index' };
const MESSAGES = { key: 'messages', label: '消息', url: '/pages/messages/index/index', showsUnread: true };

const patientNavigation = [
  { key: 'home', label: '首页', url: '/pages/patient/home/index' },
  { key: 'todos', label: '待办', url: '/pages/patient/home/index?view=tasks' },
  { key: 'plans', label: '方案', url: '/pages/patient/plans/index' },
  { key: 'messages', label: '消息', url: '/pages/messages/index/index', showsUnread: true },
  PROFILE,
];
const doctorNavigation = [
  { key: 'home', label: '工作台', url: '/pages/clinical/index/index?view=workbench', showsUnread: true },
  { key: 'patients', label: '患者', url: '/pages/clinical/index/index?view=patients' },
  { key: 'assistant', label: 'AI 助手', url: '/pages/clinical/assistant/index' },
  { key: 'knowledge', label: '知识中心', url: '/pages/clinical/knowledge/index' },
  PROFILE,
];
const clinicalNavigation = [
  { key: 'home', label: '工作台', url: '/pages/clinical/index/index?view=workbench' },
  { key: 'patients', label: '患者', url: '/pages/clinical/index/index?view=patients' },
  { key: 'followups', label: '随访', url: '/pages/clinical/index/index?view=followups' },
  MESSAGES, PROFILE,
];
const adminNavigation = [
  { key: 'admin', label: '工作台', url: '/pages/admin/index/index' },
  PROFILE,
];

function getRoleNavigation(role) {
  if (role === 'patient') return patientNavigation;
  if (role === 'doctor') return doctorNavigation;
  if (role === 'health_manager') return clinicalNavigation;
  if (role === 'admin') return adminNavigation;
  return [];
}

function getRoleHome(role) {
  return getRoleNavigation(role)[0]?.url || AUTH_HOME;
}

function returnToRoleHome(role) {
  const home = getRoleHome(role);
  if (home === AUTH_HOME) wx.reLaunch({ url: home });
  else switchTopLevel(home);
}

function openMetricHistory(metrics, id) {
  const metric = metrics.find(item => item.id === id);
  if (metric?.type) wx.navigateTo({ url: '/pages/metrics/history/index?type=' + encodeURIComponent(metric.type) });
}

function openCapture(patientId, view) {
  const query = [];
  if (patientId) query.push('patientId=' + encodeURIComponent(patientId));
  if (view === 'saved') query.push('view=saved');
  if (view === 'ecg-history' || view === 'ecg-live') query.push('intent=' + view);
  wx.navigateTo({ url: CAPTURE + (query.length ? '?' + query.join('&') : '') });
}

function matchesTopLevelPage(page, url) {
  const [route, query] = url.split('?');
  if ('/' + page.route !== route) return false;
  const options = page.options || {};
  if (query) return 'view=' + options.view === query;
  return Object.keys(options).length === 0;
}

let switchingTopLevel = false;

function switchTopLevel(url) {
  if (switchingTopLevel) return;
  const complete = () => { switchingTopLevel = false; };
  const fail = () => wx.showToast?.({ title: '页面暂时无法切换，请重试', icon: 'none' });
  const redirect = () => wx.redirectTo({ url, fail, complete });
  const pages = getCurrentPages();
  const current = pages.length - 1;
  for (let index = current; index > 0; index -= 1) {
    if (!matchesTopLevelPage(pages[index], url)) continue;
    if (index !== current) {
      switchingTopLevel = true;
      wx.navigateBack({ delta: current - index, fail, complete });
    } else pages[index].onSelectTopLevel?.();
    return;
  }
  // Keep the authenticated root page available for logout and OneID renewal.
  switchingTopLevel = true;
  if (!pages.length || '/' + pages[0].route !== AUTH_HOME || current === 1) redirect();
  else if (current === 0) wx.navigateTo({ url, fail, complete });
  else wx.navigateBack({ delta: current - 1, success: redirect, fail: () => { complete(); fail(); } });
}

module.exports = { AUTH_HOME, getRoleHome, getRoleNavigation, returnToRoleHome, openCapture, openMetricHistory, switchTopLevel };
