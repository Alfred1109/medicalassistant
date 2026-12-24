const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

function loadPage(name, request = async () => []) {
  let definition;
  let session = { identityConfirmed: true, role: 'doctor', user: { id: 'doctor-1' } };
  const clipboard = [];
  const opened = [];
  const source = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/clinical', name, 'index.js'), 'utf8');
  vm.runInNewContext(source, {
    Page(value) { definition = value; },
    require(name) {
      if (name === '../../../services/api') return { getSession: () => session, request };
      if (name === '../../../services/webNavigation') return require('../miniprogram/services/webNavigation');
      if (name === '../../../config') return { apiBaseUrl: 'https://example.test/medical/api' };
      throw new Error(name);
    },
    wx: {
      setClipboardData(options) { clipboard.push(options.data); options.success(); },
      showToast() {},
      navigateTo(options) { opened.push(options.url); },
    },
  });
  const page = { ...definition, data: { ...definition.data }, setData(data) { Object.assign(this.data, data); } };
  return { page, clipboard, opened, setSession(value) { session = value; } };
}

test('doctor AI and knowledge links use separate web login and recheck current role', () => {
  const assistant = loadPage('assistant');
  assistant.page.onShow();
  assistant.page.copyAssistantLink();
  assert.deepEqual(assistant.clipboard, ['https://example.test/medical/app/agents']);
  assistant.setSession({ identityConfirmed: true, role: 'patient', user: { id: 'patient-1' } });
  assistant.page.copyAssistantLink();
  assert.equal(assistant.page.data.authorized, false);
  assert.equal(assistant.clipboard.length, 1);

  const knowledge = loadPage('knowledge');
  knowledge.page.onShow();
  knowledge.page.openQuestionnaires();
  assert.deepEqual(knowledge.opened, ['/pages/clinical/tasks/index?section=home']);
  knowledge.page.copyLink({ currentTarget: { dataset: { key: 'education' } } });
  knowledge.page.copyLink({ currentTarget: { dataset: { key: 'exercise' } } });
  knowledge.page.copyLink({ currentTarget: { dataset: { key: 'https://other.test/' } } });
  assert.deepEqual(knowledge.clipboard, [
    'https://example.test/medical/app/doctor/clinical?tab=education',
    'https://example.test/medical/app/exercises',
  ]);
  knowledge.setSession(null);
  knowledge.page.openQuestionnaires();
  knowledge.page.copyLink({ currentTarget: { dataset: { key: 'education' } } });
  assert.equal(knowledge.opened.length, 1);
  assert.equal(knowledge.page.data.authorized, false);
  assert.equal(knowledge.clipboard.length, 2);
});

test('clinical assistant scopes follow-up questions and ignores late replies after user changes', async () => {
  const agents = [{ id: 'builtin-training', name: '训练' }, { id: 'builtin-review', name: '回顾' }];
  const sent = [];
  let resolve;
  const { page, setSession } = loadPage('assistant', async (path, options) => {
    if (path === '/agents/mini/catalog') return agents;
    sent.push(options.data);
    if (sent.length === 3) throw Error();
    if (sent.length === 4) return new Promise(done => { resolve = done; });
    return { response: '答', metadata: { agent_id: agents[0].id, turn_id: 'a'.repeat(24) } };
  });
  setSession({ role: 'health_manager', user: { id: 'staff' }, identityConfirmed: true });
  await page.onShow();
  const ask = () => { page.onInput({ detail: { value: '问题' } }); return page.send(); };
  await ask(); await ask();
  assert.equal(sent[1].previous_id, 'a'.repeat(24));
  page.selectAgent({ detail: { value: '1' } });
  await ask();
  assert.equal(sent[2].previous_id, undefined);
  assert.equal(page.navigationState(), 'draft');
  const pending = page.send();
  assert.equal(page.navigationState(), 'pending');
  setSession(null); page.onShow();
  resolve({ response: '旧答', metadata: { agent_id: agents[1].id, turn_id: 'b'.repeat(24) } });
  await pending;
  assert.equal(page.data.turns.length, 0);
  assert.equal(page.data.draft, '');
});

test('example only fills a blank question; it never sends or replaces edited text', async () => {
  const calls = [];
  const { page } = loadPage('assistant', async path => {
    calls.push(path);
    return [{id:'builtin-followup', name:'随访准备助手'}];
  });
  await page.onShow();
  page.useExample();
  assert.match(page.data.draft, /随访/);
  page.onInput({detail:{value:'我自己的问题'}});
  page.useExample();
  assert.equal(page.data.draft, '我自己的问题');
  assert.deepEqual(calls, ['/agents/mini/catalog']);
});
