const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readTrainingCycles } = require('../miniprogram/services/trainingCycles');

test('cycle paging reaches an unaccepted 201st cycle and requests only on demand', async () => {
  const calls = [];
  const all = Array.from({length: 201}, (_, i) => ({ id: `cycle-${i + 1}`, status: i === 200 ? 'open' : 'accepted' }));
  const request = async url => { calls.push(url); const skip = Number(new URL(url, 'https://local').searchParams.get('skip') || 0); return {items: all.slice(skip, skip + 200), total: all.length}; };
  const first = await readTrainingCycles(request, 'plan', () => true);
  assert.equal(first.items.length, 200);
  assert.equal(calls.length, 1);
  const second = await readTrainingCycles(request, 'plan', () => true, first.items, first.total);
  assert.equal(second.items.length, 201);
  assert.equal(second.items[200].status, 'open');
  assert.match(calls[1], /skip=200&limit=200/);
});

test('cycle paging rejects changed totals, duplicated rows and a stale login', async () => {
  const rows = [{id:'one'}];
  await assert.rejects(readTrainingCycles(async () => ({items:[{id:'two'}],total:3}), 'plan', () => true, rows, 2), /已变化/);
  await assert.rejects(readTrainingCycles(async () => ({items:[{id:'one'}],total:2}), 'plan', () => true, rows, 2), /已变化/);
  let current = true;
  await assert.rejects(readTrainingCycles(async () => { current = false; return {items:[],total:0}; }, 'plan', () => current), /已变化/);
});
