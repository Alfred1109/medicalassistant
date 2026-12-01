const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function run() {
  let pageDefinition;
  let session = { role: 'doctor', identityConfirmed: true, sessionId: 1, user: { id: 'clinician' } };
  const calls = [];
  const navigation = [];
  const context = {
    Page(definition) { pageDefinition = definition; },
    wx: { stopPullDownRefresh() {}, navigateTo(options) { navigation.push(options.url); } },
    Promise, Array, String, Number,
    require(name) {
      if (name === '../../../services/api') return {
        getSession: () => session,
        request(url, options) {
          calls.push([url, options]);
          if (url.startsWith('/admin/patients')) return Promise.resolve([
            { id: 'patient-1', name: '张三' }, { id: 'patient-2', name: '李四' },
          ]);
          if (url.startsWith('/auth/access-applications?')) return Promise.resolve({ applications: [] });
          return Promise.resolve({ status: 'approved' });
        },
      };
      if (name === '../../../services/navigation') return {
        openCapture(patientId, intent) { calls.push(intent ? ['capture', patientId, intent] : ['capture', patientId]); },
      };
      throw new Error(name);
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/admin/index/index.js'), 'utf8'), context);
  const page = {
    ...pageDefinition,
    data: { ...pageDefinition.data },
    setData(values) { Object.assign(this.data, values); },
  };

  page.onLoad();
  assert.equal(page.data.error, '请使用已确认的管理员账号登录。');
  assert.equal(calls.length, 0);

  session = { role: 'admin', identityConfirmed: true, sessionId: 2, user: { id: 'admin-1' } };
  page._identityKey = 'admin:admin-1:2';
  page.setData({ actorId: 'admin-1' });
  page.data.patientLimit = 1;
  page._patientGeneration += 1;
  await page.loadPatients(true);
  assert.equal(calls.at(-1)[0], '/admin/patients?skip=0&limit=2&q=');

  page.setData({ patients: [{ id: 'patient-1', status: '正常' }] });
  page.startCapture({ currentTarget: { dataset: { patientId: 'patient-1' } } });
  assert.deepEqual(calls.at(-1), ['capture', 'patient-1']);
  page.startCapture({ currentTarget: { dataset: { patientId: 'patient-1', intent: 'ecg-history' } } });
  assert.deepEqual(calls.at(-1), ['capture', 'patient-1', 'ecg-history']);
  page.startCapture({ currentTarget: { dataset: { patientId: 'unlisted', intent: 'ecg-history' } } });
  assert.equal(calls.at(-1)[1], 'patient-1', 'wearable history still requires a patient in the current list');

  page.onPatientQuery({ detail: { value: '新患者' } });
  assert.equal(page.data.patients.length, 0, 'typing a new search removes selectable previous results');
  const beforeSearch = calls.length;
  await page.loadMorePatients();
  assert.equal(calls.length, beforeSearch, 'cannot paginate from an older search');
  await page.searchPatients();
  assert.equal(calls.at(-1)[0], '/admin/patients?skip=0&limit=2&q=' + encodeURIComponent('新患者'));

  page.setView('applications');
  await page.loadApplications();
  assert.equal(calls.at(-1)[0], '/auth/access-applications?status=pending');

  page.onSelectTopLevel();
  assert.equal(page.data.view, 'overview', 'the management tab returns to its overview');
  await new Promise(setImmediate);
  assert.equal(page.data.applicationsLoaded, true, 'the home queue shows the current pending count');
  page.onViewChange({ currentTarget: { dataset: { view: 'patients', intent: 'ecg-history' } } });
  assert.equal(page.data.captureIntent, 'ecg-history');
  page.onSelectTopLevel();
  assert.equal(page.data.captureIntent, '');

  page.openQuestionnaires();
  assert.deepEqual(navigation, ['/pages/clinical/tasks/index']);

  session = { role: 'doctor', identityConfirmed: true, sessionId: 3, user: { id: 'clinician' } };
  page.setData({ error: '' });
  assert.equal(page.syncIdentity(), false);
  assert.equal(page.data.applications.length, 0);
  console.log('PASS: admin workbench requires admin session and scopes patient, access, questionnaire and capture operations');
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
