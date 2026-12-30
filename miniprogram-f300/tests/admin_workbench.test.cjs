const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function run() {
  let pageDefinition;
  let session = { role: 'doctor', identityConfirmed: true, sessionId: 1, user: { id: 'clinician' } };
  const calls = [];
  const navigation = [];
  const clipboard = [];
  const context = {
    Page(definition) { pageDefinition = definition; },
    wx: { stopPullDownRefresh() {}, navigateTo(options) { navigation.push(options.url); }, setClipboardData({ data }) { clipboard.push(data); } },
    Promise, Array, String, Number,
    require(name) {
      if (name === '../../../services/webNavigation') return require('../miniprogram/services/webNavigation');
      if (name === '../../../config') return { apiBaseUrl: 'https://demo.invalid/medical/api' };
      if (name === '../../../services/api') return {
        getSession: () => session,
        request(url, options) {
          calls.push([url, options]);
          if (url.startsWith('/admin/clinical-patients')) return Promise.resolve([
            { id: 'patient-1', name: '张三' }, { id: 'patient-2', name: '李四' },
          ]);
          if (url.endsWith('/change-sync')) return Promise.resolve({initialized:true,automatic:{status:'attention_required'}});
          if (url.endsWith('/change-sync/reconciliation')) return Promise.resolve({status:'ready'});
          if (url === '/auth/access-applications/summary') return Promise.resolve({ pending_count: 1 });
          if (url.startsWith('/auth/access-applications?')) return Promise.resolve({ applications: [{ id: 'app-1', status: new URLSearchParams(url.split('?')[1]).get('status') }] });
          if (url.includes('/candidates?')) return Promise.resolve({ items: [{ id: 'actor-a', name: '合成账号' }], more: false });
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
  assert.equal(calls.at(-1)[0], '/admin/clinical-patients?skip=0&limit=2&q=');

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
  assert.equal(calls.at(-1)[0], '/admin/clinical-patients?skip=0&limit=2&q=' + encodeURIComponent('新患者'));

  page.setView('applications');
  await page.loadApplications();
  assert.equal(calls.at(-1)[0], '/auth/access-applications?status=pending&skip=0&limit=21');
  await page.openReview({ currentTarget: { dataset: { id: 'app-1' } } });
  const selectDecision = decision => page.selectReviewDecision({ currentTarget: { dataset: { decision } } });
  assert.equal(page.data.reviewDecision, '');
  const beforeDecision = calls.length;
  await page.approveApplication();
  await selectDecision('reject');
  await page.rejectApplication();
  assert.equal(calls.length, beforeDecision, 'rejecting does not fetch the account list and requires a reason');
  await selectDecision('approve');
  assert.equal(calls.at(-1)[0], '/auth/access-applications/app-1/candidates?q=&skip=0&limit=20');
  page.selectCandidate({ currentTarget: { dataset: { id: 'forged' } } });
  await page.approveApplication();
  assert.match(page.data.applicationError, /请选择/);
  page.selectCandidate({ currentTarget: { dataset: { id: 'actor-a' } } });
  page.onReviewInput({ currentTarget: { dataset: { field: 'evidenceReference' } }, detail: { value: '演示核验依据' } });
  page.changeCandidate();
  assert.equal(page.data.evidenceReference, '');
  page.selectCandidate({ currentTarget: { dataset: { id: 'actor-a' } } });
  page.onReviewInput({ currentTarget: { dataset: { field: 'evidenceReference' } }, detail: { value: '演示核验依据' } });
  const beforeSwitch = calls.length;
  await selectDecision('reject');
  await page.approveApplication();
  await selectDecision('approve');
  assert.equal(calls.length, beforeSwitch, 'switching the decision keeps the previously loaded account list');
  assert.equal(page.data.selectedCandidate.id, 'actor-a');
  await page.approveApplication();
  const decision = calls.find(([url]) => url.endsWith('/decision'))[1].data;
  assert.deepEqual(JSON.parse(JSON.stringify(decision)), { approved: true, local_user_id: 'actor-a', evidence_reference: '演示核验依据' });

  await page.selectApplicationStatus({ currentTarget: { dataset: { status: 'rejected' } } });
  assert.equal(calls.at(-1)[0], '/auth/access-applications?status=rejected&skip=0&limit=21');
  page.openReview({ currentTarget: { dataset: { id: 'app-1' } } });
  assert.equal(page.data.reviewApplication, null);
  page.onSelectTopLevel();
  assert.equal(page.data.view, 'overview', 'the management tab returns to its overview');
  await new Promise(setImmediate);
  assert.equal(page.data.applicationsLoaded, true, 'the home queue shows the current pending count');
  assert.equal(page.data.syncAttention, true);
  assert.equal(page.data.reconciliationAttention, true);
  page.copyWebOperation({currentTarget:{dataset:{path:'/app/admin/integration-runs#answer-reconciliation'}}});
  assert.equal(clipboard.pop(), 'https://demo.invalid/medical/app/admin/integration-runs#answer-reconciliation');
  page.onViewChange({ currentTarget: { dataset: { view: 'patients', intent: 'ecg-history' } } });
  assert.equal(page.data.captureIntent, 'ecg-history');
  page.onSelectTopLevel();
  assert.equal(page.data.captureIntent, '');

  page.showBusinessSearch();
  assert.equal(page.data.searchOpen, true);
  page.onBusinessQuery({ detail: { value: '审批' } });
  page.hideBusinessSearch();
  assert.equal(page.data.searchOpen, false);
  assert.equal(page.data.businessQuery, '');
  assert.equal(page.data.businessSearching, false);
  page.showBusinessSearch();
  page.onBusinessQuery({ detail: { value: '心电' } });
  assert.equal(page.data.view, 'overview', 'business search works directly on the workbench');
  assert.equal(page.data.businessSearching, true);
  assert.equal(page.data.matchingMobileOperations.length, 1);
  assert.equal(page.data.matchingMobileOperations[0].intent, 'ecg-history');
  assert.equal(page.data.webOperations.length, 0);
  assert.equal(page.data.mobileOperations.length, 6, 'business search does not hide workbench shortcuts');
  page.openMobileOperation({ currentTarget: { dataset: { view: 'patients', intent: 'ecg-history' } } });
  assert.equal(page.data.captureIntent, 'ecg-history');
  await page.clearPatientQuery();
  assert.equal(calls.at(-1)[0], '/admin/clinical-patients?skip=0&limit=2&q=');
  page.startCapture({ currentTarget: { dataset: { patientId: 'patient-1' } } });
  assert.deepEqual(calls.at(-1), ['capture', 'patient-1', 'ecg-history']);
  page.setView('business');
  assert.equal(page.data.businessQuery, '心电', 'revisiting business restores the current search');
  page.onBusinessQuery({ detail: { value: '数据接入与人员导入' } });
  assert.equal(page.data.webOperations.length, 1);
  assert.equal(page.data.webOperations[0].links.length, 2, 'the category name finds all of its business links');
  page.clearBusinessQuery();
  assert.equal(page.data.webOperations.length, 6);
  assert.equal(new Set(page.data.webOperations.flatMap(group => group.links.map(item => item.path))).size, 20);
  page.onBusinessQuery({ detail: { value: '关联账号' } });
  assert.equal(page.data.webOperations[0].links[0].path, '/app/admin/patient-links');
  page.clearBusinessQuery();
  assert.equal(page.data.businessSearching, false);

  page.copyWebOperation({ currentTarget: { dataset: { path: 'https://unapproved.invalid' } } });
  page.copyWebOperation({ currentTarget: { dataset: { path: '/app/admin/organizations' } } });
  page.copyWebOperation({ currentTarget: { dataset: { path: '/app/rehab-progress' } } });
  page.copyWebOperation({ currentTarget: { dataset: { path: '/app/exercise-recommendations' } } });
  assert.deepEqual(clipboard, [
    'https://demo.invalid/medical/app/admin/organizations',
    'https://demo.invalid/medical/app/exercise-recommendations',
  ]);
  page.openQuestionnaires();
  page.openMobileOperation({ currentTarget: { dataset: { view: 'diagnostics' } } });
  assert.deepEqual(navigation, ['/pages/clinical/tasks/index', '/pages/capture/diagnostics/index']);

  session = { role: 'doctor', identityConfirmed: true, sessionId: 3, user: { id: 'clinician' } };
  page.setData({ error: '' });
  assert.equal(page.syncIdentity(), false);
  assert.equal(page.data.applications.length, 0);
  console.log('PASS: admin workbench requires admin session and scopes patient, access, questionnaire and capture operations');
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
