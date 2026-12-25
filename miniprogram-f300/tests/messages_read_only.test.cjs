const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let definition;
let session = {
  identityConfirmed: true,
  role: 'patient',
  sessionId: 1,
  user: { id: 'patient-1', role: 'patient' },
};
const requests = [];
let latestPage = [];
const api = {
  getSession: () => session,
  clearSession() { session = null; },
  async request(url) {
    requests.push(url);
    return url.includes('before_id=') ? [{ id: 'earlier', read: true }] : latestPage;
  },
};
const titles = [];
const context = {
  wx: { setNavigationBarTitle: ({ title }) => titles.push(title) },
  Page(value) { definition = value; },
  require(name) {
    if (name === './attachments') return require('../miniprogram/pages/messages/index/attachments');
    if (name === '../../../services/api') return api;
    if (name === '../../../services/assistantHandoff') return require('../miniprogram/services/assistantHandoff');
    throw new Error(`Unexpected dependency: ${name}`);
  },
  console,
  Date,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
};

vm.runInNewContext(
  fs.readFileSync(path.join(__dirname, '../miniprogram/pages/messages/index/index.js'), 'utf8'),
  context,
);

function createPage() {
  return {
    ...definition,
    data: JSON.parse(JSON.stringify(definition.data)),
    setData(values) { Object.assign(this.data, values); },
  };
}

async function flush() {
  await new Promise(resolve => setImmediate(resolve));
}

(async () => {
  const page = createPage();
  page.loadSession();
  await flush();
  page._visible = true;
  page.syncNavigationTitle();
  page.setView({ messageView: 'notifications' });
  page.setView({ messageView: 'notice-detail' });
  page.setView({ messageView: 'conversations' });
  assert.deepEqual(titles, ['联系', '业务通知', '通知详情', '联系']);
  page.onHide();
  page.setView({ messageView: 'conversations' });
  assert.equal(titles.length, 4, 'hidden inbox must not overwrite the active page title');
  page.setData({ activeId: 'conversation-1', sendAllowed: true });
  page.onDraftInput({ detail: { value: 'unsent text' } });
  page.setActiveConversation({
    id: 'conversation-1',
    can_send: false,
    send_block_reason: 'care_relationship_ended',
  });

  assert.equal(page.data.sendAllowed, false);
  assert.equal(page.data.canSend, false);
  assert.equal(page.data.draft, '', 'revocation clears a draft typed before the status refresh');
  assert.match(page.data.activeConversation.send_status_text, /历史消息仍可查看/);
  const requestCount = requests.length;
  await page.sendMessage();
  assert.equal(requests.length, requestCount, 'client does not issue a send for a read-only conversation');
  page.setActiveConversation({ id: 'conversation-1' });
  assert.equal(page.data.sendAllowed, false, 'missing authorization status must fail closed');

  page.setData({ messages: [{ id: 'first' }, { id: 'latest' }], messageAnchor: 'message-latest' });
  await page.loadEarlier();
  assert.deepEqual(Array.from(page.data.messages, row => row.id), ['earlier', 'first', 'latest']);
  assert.equal(page.data.messageAnchor, 'message-first', 'prepend preserves the prior boundary instead of scrolling to latest');
  latestPage = [{ id: 'latest', read: true }, { id: 'newest', read: true }];
  await page.loadMessages('conversation-1', true);
  assert.deepEqual(Array.from(page.data.messages, row => row.id), ['earlier', 'first', 'latest', 'newest']);
  assert.equal(page.data.messageAnchor, 'message-first', 'background updates must preserve the history reading position');
  latestPage = [];
  const rows = [{ id: 'conversation-1', can_send: true, other_user: { name: '张医生' } },
    { id: 'conversation-2', can_send: true, other_user: { name: '刘医生' } }];
  page.setConversations(rows);
  page.setActiveConversation(rows[0]);
  page.onDraftInput({ detail: { value: 'private draft for the first recipient' } });
  const open = (target, id) => target.selectConversation({ currentTarget: { dataset: { id } } });
  await open(page, 'conversation-2');
  assert.equal(page.data.draft, '', 'switching does not copy a draft to the new recipient');
  assert.equal(page.data.canSend, false);
  page.onDraftInput({ detail: { value: 'a different draft' } });
  await open(page, 'conversation-1');
  assert.equal(page.data.draft, 'private draft for the first recipient');
  page.toggleConversationList();
  await open(page, 'conversation-1');
  assert.equal(page.data.draft, 'private draft for the first recipient');
  page.onSearchInput({ detail: { value: '刘'} });
  assert.deepEqual(Array.from(page.data.visibleConversations, row => row.id), ['conversation-2']);

  page.onUnload();
  const returned = createPage();
  returned.loadSession();
  await flush();
  returned.setConversations(rows);
  await open(returned, 'conversation-2');
  assert.equal(returned.data.draft, 'a different draft', 'switching top-level tabs retains each draft within this login');

  session = {
    identityConfirmed: true,
    role: 'doctor',
    sessionId: 2,
    user: { id: 'doctor-2', role: 'doctor' },
  };
  returned.loadSession();
  await flush();
  assert.equal(returned.data.session.user.id, 'doctor-2');
  assert.equal(returned.data.activeId, '', 'a new session cannot inherit the previous conversation');
  assert.equal(returned.data.activeConversation, null);
  assert.equal(returned.data.sendAllowed, false);
  assert.equal(returned.data.messages.length, 0);
  returned.setConversations(rows);
  await open(returned, 'conversation-2');
  assert.equal(returned.data.draft, '', 'a new login never restores an old recipient draft');

  const template = fs.readFileSync(
    path.join(__dirname, '../miniprogram/pages/messages/index/index.wxml'), 'utf8');
  assert.match(template, /activeConversation\.can_send === false/);
  assert.match(template, /activeConversation\.send_status_text/);
  console.log('PASS: revoked care conversations are read-only and state is session-scoped');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
