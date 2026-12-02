const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/metrics/history/index.js'), 'utf8');
const { localRecordTime } = require('../miniprogram/utils/recordTime');
const physician = { role: 'doctor', identityConfirmed: true };
const patient = { role: 'patient', identityConfirmed: true };
const query = url => new URL(url, 'https://rehab.test').searchParams;
const day = 86400000;
const item = (id, patientId, type = 'heart_rate', value = 77, unit = 'bpm') => ({
  id, patient_id: patientId, data_type: 'vital_sign', data_content: { type, value, unit },
  recorded_at: '2026-12-01T12:00:00Z',
});

function loadPage({ session = physician, respond }) {
  let page;
  const requests = [];
  vm.runInNewContext(source, {
    Page(definition) { page = definition; },
    require(name) {
      if (name.endsWith('/recordTime')) return { localRecordTime };
      return {
        getSession: () => session,
        async request(url) { requests.push(url); return respond(url); },
      };
    },
  });
  page.setData = patch => Object.assign(page.data, patch);
  return { page, requests, setSession(next) { session = next; } };
}

test('patient metric history resolves the authenticated patient entity and rejects data from another patient', async () => {
  const { page, requests } = loadPage({
    session: patient,
    respond(url) {
      if (url === '/health-records/patient-context') return { patient_id: 'self-clinical-id' };
      return [item('foreign', 'different-clinical-id'), item('own', 'self-clinical-id')];
    },
  });
  await page.onLoad({ type: 'heart_rate', patientId: 'attempted-override' });
  assert.equal(requests[0], '/health-records/patient-context');
  assert.equal(query(requests[1]).get('patient_id'), 'self-clinical-id');
  assert.equal(query(requests[1]).get('data_type'), 'vital_sign');
  assert.equal(query(requests[1]).get('vital_type'), 'heart_rate');
  assert.equal(page.data.rows.length, 0);
  assert.match(page.data.error, /查询条件/);
});

test('switching time windows discards the older response and clears records on login change', async () => {
  let finishInitial;
  const slowInitial = new Promise(resolve => { finishInitial = resolve; });
  const { page, requests, setSession } = loadPage({
    respond(url) {
      const params = query(url);
      const days = (Date.parse(params.get('end_date')) - Date.parse(params.get('start_date'))) / day;
      return days === 7 ? slowInitial : [item('new-filter', 'assigned-patient')];
    },
  });
  const first = page.onLoad({ type: 'heart_rate', patientId: 'assigned-patient' });
  await page.selectDays({ currentTarget: { dataset: { days: '30' } } });
  finishInitial([item('old-filter', 'assigned-patient')]);
  await first;
  assert.equal(query(requests[0]).get('patient_id'), 'assigned-patient');
  assert.equal(page.data.days, 30);
  assert.deepEqual(Array.from(page.data.rows, row => row.id), ['new-filter']);
  assert.equal(page.data.loading, false);
  setSession({ ...physician, sessionId: 2 });
  page.onShow();
  assert.equal(page.data.rows.length, 0);
  assert.match(page.data.error, /登录身份已变化/);
});

test('a request that expires the login clears the displayed records without a second page show', async () => {
  const { page, setSession } = loadPage({
    respond(url) {
      if (query(url).get('skip') === '0') {
        return Array.from({ length: 31 }, (_, index) => item(String(index), 'assigned-patient'));
      }
      setSession(null);
      throw Object.assign(new Error('登录已失效'), { statusCode: 401 });
    },
  });
  await page.onLoad({ type: 'heart_rate', patientId: 'assigned-patient' });
  assert.equal(page.data.rows.length, 30);
  await page.more();
  assert.equal(page.data.rows.length, 0);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.hasMore, false);
  assert.match(page.data.error, /登录身份已变化/);
});

test('the next records keep the same date boundaries and compare only adjacent scalar readings in the same unit', async () => {
  const allRows = Array.from({ length: 33 }, (_, index) => item(String(index), 'assigned-patient', 'blood_pressure', 150 - index, 'mmHg'));
  allRows[0] = item('0', 'assigned-patient', 'blood_pressure', { systolic: 122, diastolic: 80 }, 'mmHg');
  allRows[2] = item('2', 'assigned-patient', 'blood_pressure', 16, 'kPa');
  allRows[3] = item('3', 'assigned-patient', 'blood_pressure', 16, '');
  const { page, requests } = loadPage({
    respond(url) {
      const params = query(url);
      const skip = Number(params.get('skip'));
      return allRows.slice(skip, skip + Number(params.get('limit')));
    },
  });
  await page.onLoad({ type: 'blood_pressure', patientId: 'assigned-patient' });
  assert.equal(page.data.rows.length, 30);
  assert.equal(page.data.hasMore, true);
  assert.deepEqual(JSON.parse(page.data.rows[0].value), { systolic: 122, diastolic: 80 });
  for (const index of [0, 1, 2, 3]) assert.equal(page.data.rows[index].change, '');
  assert.equal(page.data.rows[4].change, '较上次 +1 mmHg');
  await page.more();
  assert.equal(page.data.rows.length, 33);
  assert.equal(page.data.rows[29].change, '较上次 +1 mmHg');
  assert.equal(page.data.rows[32].change, '');
  assert.equal(page.data.hasMore, false);
  const [first, next] = requests.map(query);
  for (const key of ['patient_id', 'vital_type', 'start_date', 'end_date', 'limit']) {
    assert.equal(first.get(key), next.get(key));
  }
  assert.equal(first.get('skip'), '0');
  assert.equal(next.get('skip'), '30');
  assert.equal(new Set(page.data.rows.map(row => row.id)).size, page.data.rows.length);
});
