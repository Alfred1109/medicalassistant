const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const embedSource = readFileSync(path.resolve(__dirname, '../src/pages/Integration/FormFillEmbedPage.tsx'), 'utf8');
const helper = embedSource.match(/export function resolveFormFillReturnTo\([\s\S]*?\n\}/)?.[0];
assert.ok(helper, 'return path validator must be exported for focused testing');
const compiled = ts.transpileModule(helper.replace('export function', 'function'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
});
const moduleRecord = { exports: {} };
vm.runInNewContext(`const FORM_FILL_STATUSES = ['session_created', 'waiting_fill', 'submitted', 'confirmed', 'cancelled', 'failed'];\n${compiled.outputText}\nmodule.exports = { resolveFormFillReturnTo };`, {
  module: moduleRecord, URL, URLSearchParams, Number, Set,
});
const { resolveFormFillReturnTo } = moduleRecord.exports;

test('staff return path keeps only the same role task list and supported list query', () => {
  assert.equal(
    resolveFormFillReturnTo('/app/doctor/form-fill?status=waiting_fill&page=3&pageSize=50', 'doctor'),
    '/app/doctor/form-fill?status=waiting_fill&page=3&pageSize=50',
  );
  assert.equal(
    resolveFormFillReturnTo('/app/admin/form-fill?page=2', 'admin'),
    '/app/admin/form-fill?page=2',
  );
  assert.equal(resolveFormFillReturnTo('/app/health-manager/form-fill', 'health-manager'), '/app/health-manager/form-fill');
});

test('return path rejects cross-role, external, malformed and unexpected query targets', () => {
  const fallback = '/app/doctor/form-fill';
  for (const target of [
    '/app/admin/form-fill?page=2',
    'https://attacker.invalid/app/doctor/form-fill',
    '/app/doctor/form-fill?next=https://attacker.invalid',
    '/app/doctor/form-fill?status=unknown',
    '/app/doctor/form-fill?page=1&page=2',
    '/app/doctor/form-fill?page=9007199254740991&pageSize=100',
    '/app/doctor/form-fill#outside',
  ]) assert.equal(resolveFormFillReturnTo(target, 'doctor'), fallback, target);
  assert.equal(resolveFormFillReturnTo('/app/admin/form-fill', 'unknown'), '/app/unknown/form-fill');
});

test('task list carries its canonical filtered page when continuing or creating a form task', () => {
  const listSource = readFileSync(path.resolve(__dirname, '../src/pages/Integration/FormFillTasksPage.tsx'), 'utf8');
  assert.match(listSource, /navigate\(`\/app\/\$\{rolePrefix\}\/form-fill\/\$\{task\.id\}`, \{ state: \{ returnTo: returnTo\(\) \} \}\)/);
  assert.match(listSource, /navigate\(`\/app\/\$\{rolePrefix\}\/form-fill\/\$\{id\}`, \{ state: \{ returnTo: returnTo\(\) \} \}\)/);
  assert.match(listSource, /setSearchParams\(params, \{ replace \}\)/);
});
