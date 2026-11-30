const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createClient } = require('../miniprogram/services/api');

async function createPage(actor, query) {
  const requests = [];
  const wx = {
    getStorageSync() { return ''; },
    removeStorageSync() {},
    request(options) {
      requests.push(options.url);
      let data = [];
      if (options.url.includes('/doctors/patients')) data = [
        { id: 'patient-1', name: '患者一' },
        { id: 'patient-2', name: '患者二' },
      ];
      if (options.url.includes('/admin/patients?q=admin-outside-list')) data = [{ id: 'admin-outside-list', name: '列表外授权患者' }];
      else if (options.url.includes('/admin/patients?q=')) data = [];
      else if (options.url.includes('/admin/patients')) data = [{ id: 'admin-patient', name: '管理员可见患者' }];
      if (options.url.includes('/doctors/health-records/patient-3')) data = { id: 'record-3', name: '目录外授权患者' };
      if (options.url.includes('/devices/')) data = [{ id: 'f300-1', model: 'Veepoo F300', name: 'F300' }];
      if (options.url.includes('/data?data_type=heart_rate')) data = [];
      options.success({ statusCode: 200, data });
    },
    navigateBack() {},
    reLaunch() {},
  };
  const api = createClient('https://test.invalid/api', () => wx);
  api.setSession(actor);
  let definition;
  const ble = {
    veepooWeiXinSDKStopSearchBleManager(callback) { callback(); },
    veepooWeiXinSDKloseBluetoothAdapterManager(callback) { callback(); },
  };
  const feature = {};
  const context = {
    wx,
    Page(value) { definition = value; },
    getCurrentPages() { return [{ route: 'pages/index/index' }, { route: 'pages/patient/home/index' }]; },
    Date, Promise, Number, String, Array, Math, Object, JSON,
    setTimeout() { return 1; },
    clearTimeout() {},
    require(name) {
      const paths = {
        '../../../config': { apiBaseUrl: 'https://test.invalid/api' },
        '../../../libs/veepoo/index': { veepooBle: ble, veepooFeature: feature },
        '../../../utils/readings': require('../miniprogram/utils/readings'),
        '../../../utils/veepooMeasurements': require('../miniprogram/utils/veepooMeasurements'),
        '../../../utils/veepooEcg': require('../miniprogram/utils/veepooEcg'),
        '../../../utils/veepooHistory': require('../miniprogram/utils/veepooHistory'),
        '../../../services/api': api,
        '../../../services/captureDraft': require('../miniprogram/services/captureDraft'),
        '../../../services/navigation': {
          getRoleHome() { return '/pages/patient/home/index'; },
        },
      };
      if (!paths[name]) throw new Error('Unexpected require: ' + name);
      return paths[name];
    },
  };
  const pagePath = path.join(__dirname, '../miniprogram/pages/capture/index/index.js');
  vm.runInNewContext(fs.readFileSync(pagePath, 'utf8'), context);
  definition.data = { ...definition.data };
  definition.setData = values => Object.assign(definition.data, values);
  await definition.onLoad(query);
  return { page: definition, requests };
}

async function run() {
  const doctor = await createPage({ id: 'doctor-1', role: 'doctor', identityConfirmed: true, user: { id: 'doctor-1', role: 'doctor' } },
    { patientId: 'patient-2', view: 'saved' });
  assert.equal(doctor.page.data.loggedIn, true);
  assert.equal(doctor.page.data.selectedPatientName, '患者二');
  assert.equal(doctor.page.data.captureTab, 'saved');
  assert.ok(doctor.requests.some(url => url.endsWith('/devices/?patient_id=patient-2')));

  const scopedDoctor = await createPage({ id: 'doctor-1', role: 'doctor', identityConfirmed: true, user: { id: 'doctor-1', role: 'doctor' } },
    { patientId: 'patient-3' });
  assert.equal(scopedDoctor.page.data.selectedPatientName, '目录外授权患者');
  assert.ok(scopedDoctor.requests.some(url => url.includes('/doctors/health-records/patient-3')));
  assert.ok(scopedDoctor.requests.some(url => url.endsWith('/devices/?patient_id=patient-3')));

  const admin = await createPage({ id: 'admin-1', role: 'admin', identityConfirmed: true, user: { id: 'admin-1', role: 'admin' } },
    { patientId: 'patient-outside-scope' });
  assert.equal(admin.page.data.patientIndex, -1);
  assert.equal(admin.page.data.selectedPatientName, '请选择患者');
  assert.match(admin.page.data.message, /无权访问该患者/);
  assert.equal(admin.requests.some(url => url.includes('/devices/')), false);

  const directAdmin = await createPage({ id: 'admin-1', role: 'admin', identityConfirmed: true, user: { id: 'admin-1', role: 'admin' } },
    { patientId: 'admin-outside-list' });
  assert.equal(directAdmin.page.data.selectedPatientName, '列表外授权患者');
  assert.ok(directAdmin.requests.some(url => url.includes('/admin/patients?q=admin-outside-list')));
  assert.ok(directAdmin.requests.some(url => url.endsWith('/devices/?patient_id=admin-outside-list')));
  console.log('PASS: capture route loads the selected authorized patient, saved view, and rejects an out-of-scope patient.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
