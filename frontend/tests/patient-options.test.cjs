const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { transformSync } = require('esbuild');

function fixture(filename, data, failure) {
  const file = path.resolve(__dirname, '../src/hooks', filename);
  const loaded = new Module(file, module);
  const calls = [];
  let resource;
  const get = async (url, options) => {
    calls.push([url, options]);
    if (failure) throw failure;
    return { data };
  };
  loaded.require = name => {
    if (name === 'react') return { useCallback: callback => callback };
    if (name === '../services/httpClient') return { get };
    if (name === '../services/api') return {
      assignedPatientsApi: role => ({ getPatients: (params, signal) => get(
        role === 'doctor' ? '/doctors/patients' : '/health-managers/patients', { params, signal }) }),
    };
    if (name === '../services/patientList') return { mergePatientBatches: items => items };
    if (name === './useAsyncResource') return { useAsyncResource: (load, enabled) => {
      resource = { load, enabled };
      return { data: null, loading: enabled, error: null };
    } };
    throw new Error(`Unexpected dependency: ${name}`);
  };
  loaded._compile(transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs' }).code, file);
  return { use: (...args) => {
    const hook = filename === 'usePatientDirectory.ts' ? 'usePatientDirectory' : 'useScopedPatientOption';
    loaded.exports[hook](...args);
    return resource;
  }, calls };
}

test('patient search delegates matching and paging to each role directory', async () => {
  for (const [role, endpoint] of [
    ['doctor', '/doctors/patients'],
    ['health_manager', '/health-managers/patients'],
    ['admin', '/admin/clinical-patients'],
  ]) {
    const data = [{ id: 'one', name: '第二批患者' }, { id: 'two', name: '下一页在用患者' }];
    const f = fixture('usePatientDirectory.ts', data);
    const resource = f.use(role, 'actor-one', '第二批', 3, 1);
    const signal = new AbortController().signal;
    assert.equal(resource.enabled, true);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(await resource.load(signal), { patients: [data[0]], hasMore: true });
    assert.deepEqual(f.calls, [[endpoint, { params: { q: '第二批', skip: 3, limit: 2 }, signal }]]);
  }
});

test('closed selectors and accounts outside a directory role never enable a request', () => {
  const f = fixture('usePatientDirectory.ts', []);
  for (const [role, id, open] of [['patient', 'patient-one', true], ['doctor', '', true], ['admin', 'admin-one', false]]) {
    assert.equal(f.use(role, id, '', 0, 20, open).enabled, false);
  }
  assert.deepEqual(f.calls, []);
});

test('directory failures and malformed responses remain distinguishable from zero matches', async () => {
  const signal = new AbortController().signal;
  const failure = { response: { status: 503, data: { error: 'PATIENT_DOMAIN_STATE_UNAVAILABLE' } } };
  const f = fixture('usePatientDirectory.ts', null, failure);
  await assert.rejects(f.use('doctor', 'actor', '', 0, 20).load(signal), error => error === failure);
  await assert.rejects(fixture('usePatientDirectory.ts', {})
    .use('doctor', 'actor', '', 0, 20).load(signal), /响应格式无效/);
  assert.deepEqual(await fixture('usePatientDirectory.ts', [])
    .use('doctor', 'actor', '', 0, 20).load(signal), { patients: [], hasMore: false });
});

test('detail links outside the initial directory page resolve through object authorization', async () => {
  const f = fixture('usePatientOptions.ts', { name: '第二批患者' });
  const resource = f.use('health_manager', 'actor', 'patient-102');
  const signal = new AbortController().signal;
  assert.equal(resource.enabled, true);
  assert.deepEqual(await resource.load(signal), { id: 'patient-102', name: '第二批患者' });
  assert.deepEqual(f.calls, [['/health-managers/health-records/patient-102', { signal }]]);
  assert.equal(f.use('health_manager', 'actor', '').enabled, false);
});

test('admin detail links never substitute an approximate directory match', async () => {
  const first = {id:'patient-1020',name:'同名患者'};
  const selected = {id:'patient-102',name:'同名患者'};
  const signal = new AbortController().signal;
  const f = fixture('usePatientOptions.ts', [first, selected]);
  const resource = f.use('admin','actor',selected.id);
  assert.equal(resource.enabled, true);
  assert.deepEqual(await resource.load(signal), selected);
  assert.deepEqual(f.calls,[['/admin/clinical-patients',{params:{q:selected.id,skip:0,limit:20},signal}]]);
  await assert.rejects(fixture('usePatientOptions.ts',[first]).use('admin','actor',selected.id).load(signal), /无法核实/);
});
