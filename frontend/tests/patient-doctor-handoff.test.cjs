const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function loadChatService() {
  const calls = [];
  const api = {
    async get(url, options) {
      calls.push({ method: 'GET', url, options });
      return { data: [{ id: 'doctor-1', name: '指定医生', role: 'doctor' }] };
    },
    async post(url, body) {
      calls.push({ method: 'POST', url, body });
      return { data: { id: 'conversation-1', created: false } };
    },
  };
  const filename = path.resolve(__dirname, '../src/services/chatService.ts');
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  });
  const module = { exports: {} };
  vm.runInNewContext(compiled.outputText, {
    module, exports: module.exports,
    require(name) {
      if (name === './api') return { default: api, __esModule: true };
      throw new Error(`Unexpected import: ${name}`);
    },
  }, { filename });
  return { chatApi: module.exports.chatApi, calls };
}

test('handoff loads the scoped contact list and creates or reuses only the selected authorized chat', async () => {
  const { chatApi, calls } = loadChatService();
  const contacts = await chatApi.getCareContacts();
  const conversation = await chatApi.createAuthorizedConversation('doctor-1');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, '/communications/contacts');
  assert.deepEqual(contacts[0], { id: 'doctor-1', name: '指定医生', role: 'doctor' });
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].url, '/communications/authorized-conversations');
  assert.equal(calls[1].body.participant_id, 'doctor-1');
  assert.equal(calls[1].body.type, 'chat');
  assert.deepEqual(Object.keys(calls[1].body).sort(), ['participant_id', 'type']);
  assert.equal(conversation.id, 'conversation-1');
});

test('communication deep-link errors leave the selected ID active and expose a retry through openConversation', () => {
  const filename = path.resolve(__dirname, '../src/pages/Communication/CommunicationPage.tsx');
  const source = readFileSync(filename, 'utf8');
  assert.match(source, /setActiveId\(conversationId\);/);
  assert.match(source, /setMessages\(\[\]\);\s*setMessagesError\(null\);/);
  assert.match(source, /if \(revision !== openRevision\.current\) return;/);
  assert.match(source, /const requestedConversationId = patientId \? null : searchParams\.get\('conversation'\);/);
  assert.match(source, /void openConversation\(requestedConversationId\);/);
  assert.match(source, /onClick=\{\(\) => activeId && openConversation\(activeId\)\}/);
  assert.match(source, /重新选择联系人/);
});

test('contact selection filters doctors and clearly labels health managers as a backup', () => {
  const filename = path.resolve(__dirname, '../src/components/Communication/PatientDoctorHandoff.tsx');
  const source = readFileSync(filename, 'utf8');
  assert.match(source, /contacts\.filter\(contact => contact\.role === 'doctor'\)/);
  assert.match(source, /contacts\.filter\(contact => contact\.role === 'health_manager'\)/);
  assert.match(source, /康复治疗师（备选联系人）/);
  assert.match(source, /已授权康复治疗师/);
  assert.match(source, /apiErrorMessage\(loadError/);
  assert.doesNotMatch(source, /response\?\.data\?\.detail/);
});

test('patient inbox and assistant reuse the authorized contact picker', () => {
  const filename = path.resolve(__dirname, '../src/pages/Communication/CommunicationPage.tsx');
  const source = readFileSync(filename, 'utf8');
  assert.match(source, /<PatientDoctorHandoff compact \/>/);
  const assistant = readFileSync(path.resolve(__dirname, '../src/pages/Patient/PatientAssistant.tsx'), 'utf8');
  assert.match(assistant, /<PatientDoctorHandoff compact \/>/);
  assert.doesNotMatch(source, /系统暂无患者可用的联系人目录接口/);
});
