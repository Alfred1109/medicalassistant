const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

function loadPage(name) {
  let definition;
  let session = { identityConfirmed: true, role: 'doctor', user: { id: 'doctor-1' } };
  const clipboard = [];
  const opened = [];
  const source = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/clinical', name, 'index.js'), 'utf8');
  vm.runInNewContext(source, {
    Page(value) { definition = value; },
    require(name) {
      if (name === '../../../services/api') return { getSession: () => session };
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
