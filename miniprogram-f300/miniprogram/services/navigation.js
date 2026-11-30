const AUTH_HOME = '/pages/index/index';
const CAPTURE = '/pages/capture/index/index';
const PROFILE = { key: 'profile', label: '我的', url: '/pages/profile/index/index' };
const MESSAGES = { key: 'messages', label: '消息', url: '/pages/messages/index/index' };

const patientNavigation = [
  { key: 'home', label: '首页', url: '/pages/patient/home/index' },
  { key: 'plans', label: '康复', url: '/pages/patient/plans/index' },
  { key: 'health', label: '健康', url: '/pages/patient/records/index' },
  MESSAGES, PROFILE,
];
const clinicalNavigation = [
  { key: 'home', label: '工作台', url: '/pages/clinical/index/index?view=workbench' },
  { key: 'patients', label: '患者', url: '/pages/clinical/index/index?view=patients' },
  { key: 'followups', label: '随访', url: '/pages/clinical/index/index?view=followups' },
  MESSAGES, PROFILE,
];
const adminNavigation = [
  { key: 'admin', label: '管理', url: '/pages/admin/index/index' },
  PROFILE,
];

function getRoleNavigation(role) {
  if (role === 'patient') return patientNavigation;
  if (role === 'doctor' || role === 'health_manager') return clinicalNavigation;
  if (role === 'admin') return adminNavigation;
  return [];
}

function getRoleHome(role) {
  return getRoleNavigation(role)[0]?.url || AUTH_HOME;
}

function openCapture(patientId, view) {
  const query = [];
  if (patientId) query.push('patientId=' + encodeURIComponent(patientId));
  if (view === 'saved') query.push('view=saved');
  wx.navigateTo({ url: CAPTURE + (query.length ? '?' + query.join('&') : '') });
}

function matchesTopLevelPage(page, url) {
  const [route, query] = url.split('?');
  if ('/' + page.route !== route) return false;
  const options = page.options || {};
  if (query) return 'view=' + options.view === query;
  return Object.keys(options).length === 0;
}

function switchTopLevel(url) {
  const pages = getCurrentPages();
  const current = pages.length - 1;
  for (let index = current; index > 0; index -= 1) {
    if (!matchesTopLevelPage(pages[index], url)) continue;
    if (index !== current) wx.navigateBack({ delta: current - index });
    else pages[index].onSelectTopLevel?.();
    return;
  }
  // Keep the authenticated root page available for logout and OneID renewal.
  if (!pages.length || '/' + pages[0].route !== AUTH_HOME) wx.redirectTo({ url });
  else if (current === 0) wx.navigateTo({ url });
  else if (current === 1) wx.redirectTo({ url });
  else wx.navigateBack({ delta: current - 1, success: () => wx.redirectTo({ url }) });
}

module.exports = { AUTH_HOME, getRoleHome, getRoleNavigation, openCapture, switchTopLevel };
