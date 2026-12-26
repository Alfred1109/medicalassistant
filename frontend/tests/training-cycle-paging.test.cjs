const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const source = readFileSync(path.join(__dirname, '../src/services/trainingCycles.ts'), 'utf8');
const compiled = transformSync(source, { loader: 'ts', format: 'cjs' }).code;
const moduleObject = { exports: {} };
vm.runInNewContext(compiled, { module: moduleObject, exports: moduleObject.exports });
const { readTrainingCycles } = moduleObject.exports;

test('cycle list loads the hidden 201st item only after another request', async () => {
  const items = Array.from({length:201}, (_, i) => ({ id: `cycle-${i+1}`, status: i===200 ? 'open':'accepted' }));
  const calls = [];
  const load = async skip => { calls.push(skip); return { items: items.slice(skip, skip+200), total: items.length }; };
  const first = await readTrainingCycles(load);
  assert.equal(first.items.length, 200);
  assert.deepEqual(calls, [0]);
  const second = await readTrainingCycles(load, first.items, first.total);
  assert.equal(second.items.length, 201);
  assert.equal(second.items[200].status, 'open');
  assert.deepEqual(calls, [0,200]);
});

test('cycle list detects changes or duplicate records across pages', async () => {
  const first = [{id:'one'}];
  await assert.rejects(readTrainingCycles(async () => ({items:[{id:'two'}],total:3}), first, 2), /已变化/);
  await assert.rejects(readTrainingCycles(async () => ({items:[{id:'one'}],total:2}), first, 2), /已变化/);
});
