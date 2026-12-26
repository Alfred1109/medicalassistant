const AUTH_HOME = '/pages/index/index';
const CAPTURE = '/pages/capture/index/index';
const PROFILE = { key: 'profile', label: '我的', url: '/pages/profile/index/index' };
const patientNavigation = [
  { key: 'home', label: '康复', url: '/pages/patient/home/index', showsUnread: true },
  { key: 'messages', label: '联系', url: '/pages/messages/index/index', showsUnread: true },
  { key: 'discover', label: '发现', url: '/pages/patient/home/index?view=discover' },
  PROFILE,
];
const clinicalNavigation = [
  { key: 'home', label: '工作台', url: '/pages/clinical/index/index?view=workbench' },
  { key: 'patients', label: '患者', url: '/pages/clinical/index/index?view=patients', showsUnread: true },
  { key: "discover", label: "发现", url: "/pages/clinical/index/index?view=discover" },
  PROFILE,
];
const adminNavigation = [
  { key: 'admin', label: '工作台', url: '/pages/admin/index/index' },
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

function returnToRoleHome(role, confirmedPages) {
  const home = getRoleHome(role);
  if (home === AUTH_HOME) wx.reLaunch({ url: home });
  else switchTopLevel(home, confirmedPages);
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
  if (query) return Object.keys(options).length === 1 && 'view=' + options.view === query;
  return Object.keys(options).length === 0;
}

let switchingTopLevel = false;

function switchTopLevel(url, confirmedPages) {
  if (switchingTopLevel) return;
  const complete = () => { switchingTopLevel = false; };
  const fail = () => wx.showToast?.({ title: '页面暂时无法切换，请重试', icon: 'none' });
  const redirect = () => wx.redirectTo({ url, fail, complete });
  const pages = getCurrentPages();
  const current = pages.length - 1;
  // A tab change can unload a parent form too (e.g. feedback → assistant → profile).
  let keep = current;
  while (keep > 0 && !matchesTopLevelPage(pages[keep], url)) keep--;
  const leaving = pages.slice(keep + 1);
  if (current === 0 && '/' + pages[0].route !== AUTH_HOME) leaving.push(pages[0]);
  const states = leaving.map(page => page.navigationState?.());
  if (states.includes('pending')) {
    wx.showToast({ title: '正在提交，请稍候', icon: 'none' });
    return;
  }
  if (states.includes('draft') && !confirmedPages) {
    switchingTopLevel = true;
    wx.showModal({
      title: '放弃未保存的内容？', content: '切换栏目会关闭正在填写的页面。', confirmText: '放弃填写', cancelText: '继续填写',
      success(result) {
        complete();
        const stack = getCurrentPages();
        if (result.confirm && stack.length === pages.length && stack.every((p, i) => p === pages[i])) {
          switchTopLevel(url, true);
        }
      },
      fail: complete,
    });
    return;
  }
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
