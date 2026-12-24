const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const handoff = require('../miniprogram/services/assistantHandoff');
const contactId = 'a'.repeat(24);
const conversationId = 'b'.repeat(24);
const planVersion = 'c'.repeat(24);
const otherVersion = 'd'.repeat(24);
const contact = { id: contactId, name: '测试医生', role: 'doctor' };
const selected = { id: '2:assistant', role: 'assistant', content: '患者选中的康复说明', plan_version_id: planVersion };
const selection = id => ({ currentTarget: { dataset: { id } } });
const patientSession = (sessionId = 1) => ({
  identityConfirmed: true, role: 'patient', sessionId, user: { id: 'patient-' + sessionId, role: 'patient' },
});
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup({ otherUser = contact } = {}) {
  let session = patientSession();
  const requests = [];
  const navigation = [];
  const api = {
    getSession: () => session,
    async request(url, options) {
      requests.push({ url, ...options });
      if (url === '/communications/contacts') return [contact, { id: 'another-patient', role: 'patient', patient_id: 'entity' }];
      if (url === '/communications/authorized-conversations') return { id: conversationId };
      if (url === '/communications/conversations/' + conversationId) return {
        id: conversationId, can_send: true,
        participant1_id: session.user.id, participant2_id: otherUser.id, participant2: otherUser,
      };
      if (url.endsWith('/messages') && options?.method === 'POST') return {
        id: 'saved', sender_id: session.user.id, content: options.data.content,
      };
      if (url === '/notifications/unread/count') return 0;
      return [];
    },
  };
  const wx = { navigateTo(options) { navigation.push(options); } };
  function load(route) {
    let definition;
    const source = fs.readFileSync(path.join(__dirname, '../miniprogram/pages', route), 'utf8');
    vm.runInNewContext(source, {
      Page(value) { definition = value; }, wx,
      require(name) {
        if (name === './attachments') return require('../miniprogram/pages/messages/index/attachments');
        if (name.endsWith('/api')) return api;
        if (name.endsWith('/assistantHandoff')) return handoff;
        return require('../miniprogram/utils/miniAuth');
      },
    });
    return () => ({
      ...definition,
      data: structuredClone(definition.data),
      setData(patch, callback) { Object.assign(this.data, patch); callback?.(); },
    });
  }
  const assistant = load('patient/assistant/index.js')();
  assistant._owner = session.user.id + ':' + session.sessionId;
  assistant.setData({ messages: [selected, { id: '3:user', role: 'user', content: '没有方案的另一条对话' }], version: otherVersion });
  return {
    assistant, makeMessages: load('messages/index/index.js'), navigation, requests,
    setSession(value) { session = value; },
  };
}

test('referring an assistant reply requires an authorized contact and an explicit send of the edited draft', async () => {
  const { assistant, makeMessages, navigation, requests } = setup();
  assistant.askCareTeam(selection(selected.id));
  assistant.askCareTeam(selection('3:user'));
  assert.equal(navigation[0].url, '/pages/messages/index/index?from=assistant');
  assert.equal(navigation.length, 1, 'rapid taps preserve the first selection');
  const messages = makeMessages();
  messages.onLoad({ from: 'assistant' });
  await flush();
  assert.equal(messages.data.quotingContact, true);
  assert.deepEqual(Array.from(messages.data.contacts, row => row.id), [contactId]);
  assert.equal(requests.some(request => request.method === 'POST'), false);
  await messages.selectContact(selection(contactId));
  assert.equal(messages.data.activeId, conversationId);
  assert.ok(messages.data.draft.includes(selected.content));
  assert.ok(messages.data.draft.includes(planVersion));
  assert.ok(!messages.data.draft.includes(otherVersion));
  assert.deepEqual(requests.filter(request => request.method === 'POST').map(request => request.url), ['/communications/authorized-conversations']);
  messages.onDraftInput({ detail: { value: messages.data.draft + '\n我想了解如何执行。' } });
  await messages.sendMessage();
  const send = requests.find(request => request.method === 'POST' && request.url.endsWith('/messages'));
  assert.ok(send.data.content.endsWith('我想了解如何执行。'));
});

test('a selected quote never overwrites an existing conversation draft and uses only the source message version', async () => {
  const { assistant, makeMessages, requests } = setup();
  const existing = makeMessages();
  existing.onLoad();
  await flush();
  existing.setConversations([{ id: conversationId, can_send: true, other_user: contact }]);
  await existing.selectConversation(selection(conversationId));
  existing.onDraftInput({ detail: { value: '保留原草稿' } });
  assistant.askCareTeam(selection('3:user'));
  const messages = makeMessages();
  messages.onLoad({ from: 'assistant' });
  await flush();
  await messages.selectContact(selection(contactId));
  assert.equal(messages.data.draft, '保留原草稿');
  assert.equal(messages.data.quoteRecipient, conversationId);
  messages.appendQuote();
  assert.match(messages.data.draft, /^保留原草稿\n\n/);
  assert.match(messages.data.draft, /没有方案的另一条对话/);
  assert.doesNotMatch(messages.data.draft, /关联康复方案/);
  assert.equal(requests.some(request => request.method === 'POST' && request.url.endsWith('/messages')), false);
});

test('an account change or a mismatched contact never imports the selected message', async () => {
  const switched = setup();
  switched.assistant.askCareTeam(selection(selected.id));
  switched.setSession(patientSession(2));
  const next = switched.makeMessages();
  next.onLoad({ from: 'assistant' });
  await flush();
  assert.equal(next.data.contactPickerOpen, false);
  assert.equal(next.data.draft, '');
  assert.match(next.data.notice, /已过期/);

  const mismatch = setup({ otherUser: { ...contact, id: 'different-contact' } });
  mismatch.assistant.askCareTeam(selection(selected.id));
  const messages = mismatch.makeMessages();
  messages.onLoad({ from: 'assistant' });
  await flush();
  await messages.selectContact(selection(contactId));
  assert.equal(messages.data.activeId, '');
  assert.equal(messages.data.draft, '');
  assert.match(messages.data.contactsError, /刷新联系人/);
});

test('clinical contact selection uses the verified entity link, never the account ID', async () => {
  for (const role of ['doctor','health_manager']) {
    const { makeMessages, requests, setSession } = setup();
    setSession({ identityConfirmed:true, role, sessionId:2, user:{id:'staff', role} });
    const page = makeMessages();
    await page.onLoad({ patientId:'entity' });
    assert.equal(page.data.contacts.length, 1);
    assert.equal(page.data.contacts[0].id, 'another-patient');
    const missing = makeMessages();
    await missing.onLoad({ patientId:'another-patient' });
    assert.equal(missing.data.contacts.length, 0);
    assert.equal(requests.some(request => request.method === 'POST'), false);
    setSession(patientSession(3));
    page.loadSession();
    assert.equal(page.data.contactPickerOpen, false);
    assert.equal(page.data.contacts.length, 0);
  }
});

test('patient shortcut reuses only a unique authorized conversation without creating one', () => {
  const { makeMessages, setSession, requests } = setup();
  const session = {sessionId: 1, role: 'doctor', user: {id:'staff'}, identityConfirmed: true};
  setSession(session);
  const page = makeMessages();
  page._sessionStamp = page.sessionStamp(session);
  const chat = { id: conversationId, other_user: {id:'account'}, can_send: true };
  page.setData({ session, contactPatientId: 'entity', contactPickerOpen: true,
    contacts: [{id:'account', patient_id:'entity'}], conversations: [chat, chat] });
  let id;
  page.selectConversation = event => { id = event.currentTarget.dataset.id; };
  assert.equal(page.openExistingPatientChat(), false);
  page.setData({ conversations: [chat], contactPatientId: 'different' });
  assert.equal(page.openExistingPatientChat(), false);
  page.setData({ contactPatientId: 'entity' });
  assert.equal(page.openExistingPatientChat(), true);
  assert.equal(id, conversationId);
  assert.equal(requests.length, 0);
});
