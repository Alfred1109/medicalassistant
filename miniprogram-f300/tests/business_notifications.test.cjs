const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const noticeId = 'f'.repeat(24);
const targetId = 'b'.repeat(24);
const navigationEvent = id => ({ currentTarget: { dataset: { id } } });
const activeSession = (role = 'patient', sessionId = 1) => ({
  identityConfirmed: true, role, sessionId, user: { id: String(sessionId), role },
});

function createPage(route, api, wx = {}) {
  let definition;
  const content = fs.readFileSync(path.join(__dirname, '../miniprogram/pages', route), 'utf8');
  vm.runInNewContext(content, {
    Page: page => { definition = page; },
    require(name) {
      if (name === './attachments') return require('../miniprogram/pages/messages/index/attachments');
      if (name === '../../../services/assistantHandoff') return require('../miniprogram/services/assistantHandoff');
      return api;
    },
    wx,
  });
  return {
    ...definition,
    data: JSON.parse(JSON.stringify(definition.data)),
    setData(patch, callback) { Object.assign(this.data, patch); callback?.(); },
  };
}

test('business inbox uses scoped count, marks the notice once, and opens the authorized destination', async () => {
  for (const [role, entityType, destination] of [
    ['patient', 'followup', `/pages/patient/followups/index?followupId=${targetId}`],
    ['doctor', 'health_alert', `/pages/clinical/index/index?alertId=${targetId}`],
    ['health_manager', 'health_alert', `/pages/clinical/index/index?alertId=${targetId}`],
  ]) {
    const requests = [];
    const navigated = [];
    const session = activeSession(role);
    let unread = 1;
    const page = createPage('messages/index/index.js', {
      getSession: () => session,
      async request(url, options = {}) {
        requests.push([url, options.method || 'GET']);
        if (url === '/notifications/unread/count?business_only=true') return unread;
        if (url === '/notifications/?business_only=true&limit=20&skip=0') {
          return [{ id: noticeId, read: false, related_entity_type: entityType, related_entity_id: targetId }];
        }
        if (url === `/notifications/${noticeId}/read`) unread -= 1;
        return [];
      },
    }, { navigateTo: ({ url }) => navigated.push(url) });
    page.loadSession();
    await page.openBusinessInbox();
    assert.equal(page.data.notificationCount, 1);
    await page.openNotification(navigationEvent(noticeId));
    await page.openNotification(navigationEvent(noticeId));
    assert.equal(page.data.notificationCount, 0);
    assert.equal(page.data.unreadRevision, 1);
    assert.equal(page.data.notifications[0].read, true);
    assert.equal(page.data.messageView, 'notifications');
    assert.deepEqual(navigated, [destination, destination]);
    assert.deepEqual(requests.filter(([, method]) => method === 'PUT'), [[`/notifications/${noticeId}/read`, 'PUT']]);
  }
});

test('opening a training notice carries the review revision without an eager read', async () => {
  const session = activeSession();
  const opens = [], writes = [];
  const page = createPage('messages/index/index.js', {
    getSession: () => session,
    async request(url, options = {}) {
      if (options.method) writes.push(url);
      if (url.includes('unread/count')) return 1;
      return [{id:noticeId,read:false,notification_type:'task',related_entity_type:'training_feedback',
        related_entity_id:targetId+':'+noticeId+':3'}];
    },
  }, { navigateTo: ({ url }) => opens.push(url) });
  page.loadSession();
  await page.openBusinessInbox();
  await page.openNotification(navigationEvent(noticeId));
  assert.deepEqual(opens,[`/pages/patient/plan-detail/index?plan_id=${targetId}&feedback_id=${noticeId}&revision=3`]);
  assert.deepEqual(writes,[]);
  assert.equal(page.data.notifications[0].read,false);
});

test('deleted business notification stays on the list and stale login cannot navigate', async () => {
  let session = activeSession();
  let readResponse;
  const navigated = [];
  const page = createPage('messages/index/index.js', {
    getSession: () => session,
    async request(url) {
      if (url.startsWith('/notifications/?')) return [{ id: noticeId, read: false,
        related_entity_type: 'followup', related_entity_id: targetId }];
      if (url.endsWith('/read')) {
        return new Promise((resolve, reject) => { readResponse = { resolve, reject }; });
      }
      return [];
    },
  }, { navigateTo: ({ url }) => navigated.push(url) });
  page.loadSession();
  await page.openBusinessInbox();
  const removed = page.openNotification(navigationEvent(noticeId));
  readResponse.reject(Object.assign(new Error('missing'), { statusCode: 404 }));
  await removed;
  assert.match(page.data.notificationsError, /已不存在/);
  assert.equal(page.data.notifications[0].read, false);
  const pending = page.openNotification(navigationEvent(noticeId));
  session = activeSession('patient', 2);
  page.loadSession();
  readResponse.resolve();
  await pending;
  assert.equal(page.data.messageView, 'conversations');
  assert.equal(page.data.notifications.length, 0);
  assert.deepEqual(navigated, []);
});

test('patient followup link rechecks exact record and hides it when access is lost', async () => {
  const requested = [];
  let status = 200;
  const page = createPage('patient/followups/index.js', {
    getSession: () => activeSession(),
    async request(url) {
      requested.push(url);
      if (status !== 200) throw Object.assign(new Error('forbidden'), { statusCode: status });
      return { id: targetId, status: 'canceled', follow_up_type: 'phone', description: 'synthetic private detail' };
    },
  });
  page.onLoad({ followupId: targetId });
  await page.loadFollowups(true);
  assert.deepEqual(requested, [`/health-records/followups/${targetId}`]);
  assert.equal(page.data.followups[0].status_label, '已取消');
  status = 403;
  await page.loadFollowups(true);
  assert.equal(page.data.followups.length, 0);
  assert.match(page.data.error, /不可查看/);
  assert.equal(page.data.detailUnavailable, true);
  page.onLoad({ followupId: '../upcoming' });
  await page.loadFollowups(true);
  assert.match(page.data.error, /入口已失效/);
  assert.equal(requested.length, 2);
});

test('patient rehab notification shortcut opens the business inbox, not a conversation', async () => {
  const session = activeSession();
  let returned = false;
  const page = createPage('messages/index/index.js', {
    getSession: () => session,
    request: async url => url.startsWith('/notifications/?') ? [{ id: noticeId }] : [],
  }, { navigateBack() { returned = true; } });
  await page.onLoad({view:'notifications'});
  assert.equal(page.data.messageView, 'notifications');
  assert.equal(page.data.notifications[0].id, noticeId);
  assert.equal(page.data.activeId, '');
  page.backFromNotification();
  assert.equal(returned, true);
});
