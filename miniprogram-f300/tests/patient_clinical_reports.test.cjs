const assert = require('node:assert/strict');
const test = require('node:test');

const apiPath = require.resolve('../miniprogram/services/api');
const pagePath = require.resolve('../miniprogram/pages/patient/reports/index');
const firstId = 'a'.repeat(24);
const file = { path: '/tmp/check.pdf', name: 'check.pdf', size: 300 };
const route = '/clinical/patient-reports';
const pickerEvent = { currentTarget: { dataset: { source: 'pdf' } } };

function setup(t, { request = async () => ({ reports: [] }), uploadFile = async () => undefined } = {}) {
  let session = { role: 'patient', identityConfirmed: true };
  let definition;
  const previousWx = global.wx;
  const previousPage = global.Page;
  const previousApi = require.cache[apiPath];
  global.Page = (page) => { definition = page; };
  global.wx = {
    chooseMessageFile(options) {
      assert.deepEqual(options.extension, ['pdf']);
      options.success({ tempFiles: [file] });
    },
  };
  require.cache[apiPath] = { exports: { getSession: () => session, request, uploadFile } };
  delete require.cache[pagePath];
  require(pagePath);
  t.after(() => {
    global.wx = previousWx;
    global.Page = previousPage;
    if (previousApi) require.cache[apiPath] = previousApi;
    else delete require.cache[apiPath];
    delete require.cache[pagePath];
  });
  const page = { ...definition, data: structuredClone(definition.data),
    setData(updates) { Object.assign(this.data, updates); } };
  return { page, setSession(value) { session = value; } };
}

test('submits an original to the self endpoint and refreshes the review status', async (t) => {
  let saved = false;
  const { page } = setup(t, {
    request: async (url) => {
      assert.equal(url, route);
      if (!saved) return { reports: [] };
      return { reports: [
        { id: firstId, review_status: 'pending', filename: file.name, report_date: '2026-12-01',
          findings: [{ label: '临时摘录' }] },
      ] };
    },
    uploadFile: async (url, path, name, progress, form) => {
      assert.equal(url, route);
      assert.equal(path, file.path);
      assert.equal(name, 'file');
      assert.deepEqual(form, { report_date: '2026-12-01' });
      progress(62);
      saved = true;
      return { id: firstId, review_status: 'pending' };
    },
  });
  await page.onShow();
  assert.equal(page.data.uploadOpen, false);
  page.toggleUpload();
  assert.equal(page.data.uploadOpen, true);
  page.changeDate({ detail: { value: '2026-12-01' } });
  await page.selectFile(pickerEvent);
  page.toggleUpload();
  assert.equal(page.data.uploadOpen, false);
  page.toggleUpload();
  assert.equal(page.data.fileName, file.name);
  await page.submitReport();
  assert.equal(page.data.fileName, '');
  assert.match(page.data.receipt, /等待医护审核/);
  assert.equal(page.data.reports[0].status.label, '待医护审核');
  assert.deepEqual(page.data.reports[0].findings, []);
});

test('does not retain another login’s reports or present obsolete findings as current', async (t) => {
  const { page, setSession } = setup(t, {
    request: async () => ({ reports: [
      { id: firstId, review_status: 'reviewed', review_current: false, findings: [{ label: '旧结论' }] },
    ] }),
  });
  await page.onShow();
  assert.equal(page.data.reports[0].status.label, '待重新审核');
  assert.deepEqual(page.data.reports[0].findings, []);
  setSession({ role: 'doctor', identityConfirmed: true });
  await page.onShow();
  assert.equal(page.data.patientAccess, false);
  assert.deepEqual(page.data.reports, []);
});

test('requires checking the list after transport failure before allowing another upload', async (t) => {
  let attempts = 0;
  const { page } = setup(t, {
    uploadFile: async () => { attempts += 1; throw new Error('网络中断'); },
  });
  await page.onShow();
  page.changeDate({ detail: { value: '2026-12-01' } });
  await page.selectFile(pickerEvent);
  await page.submitReport();
  assert.equal(page.data.needsRefresh, true);
  await page.submitReport();
  assert.equal(attempts, 1);
  await page.loadReports();
  assert.equal(page.data.needsRefresh, false);
  assert.equal(page.data.uploadError, '');
});
