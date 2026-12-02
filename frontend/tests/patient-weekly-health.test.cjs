const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const Module = require('node:module');
const { buildSync } = require('esbuild');

const filename = path.join(__dirname, '.patient-weekly-health.compiled.cjs');
const compiled = buildSync({
  entryPoints: [path.join(__dirname, '../src/pages/Patient/WeeklyHealthSummary.tsx')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  write: false,
  logLevel: 'silent',
  define: { 'import.meta.env.VITE_API_URL': 'undefined', 'import.meta.env.VITE_API_PREFIX': 'undefined' },
}).outputFiles[0].text;
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(__dirname);
loaded._compile(compiled, filename);

const { weeklyHealthWindow, summarizeWeeklyHealth, weeklyTimelineLimit } = loaded.exports;

function record(id, timestamp, item_type = 'health_data_vital_sign', view = 'current') {
  return { id, timestamp, item_type, data: { source: { view } } };
}

test('uses seven UTC+8 calendar days and the actual query time as the upper bound', () => {
  assert.deepEqual(weeklyHealthWindow(new Date('2026-12-01T16:04:00Z')), {
    firstDay: '2026-11-26', lastDay: '2026-12-02',
    start: '2026-11-25T16:00:00.000Z', end: '2026-12-01T16:04:00.000Z',
  });
});

test('counts current facts and distinct local dates without including copies or historical snapshots', () => {
  const window = weeklyHealthWindow(new Date('2026-12-01T16:04:00Z'));
  const summary = summarizeWeeklyHealth([
    record('before', '2026-11-25T15:59:59Z'),
    record('first', '2026-11-25T16:00:00'),
    record('first', '2026-11-25T16:00:00'),
    record('same-day', '2026-11-26T23:30:00+08:00'),
    record('last', '2026-12-01T16:04:00Z'),
    record('after', '2026-12-01T16:04:01Z'),
    record('previous', '2026-11-30T16:00:00Z', 'health_data_vital_sign', 'history'),
    record('medication-record', '2026-12-01T08:00:00Z', 'health_data_medication'),
    record('invalid', 'unknown'),
  ], window);

  const vitals = summary.groups.find(group => group.category.en === 'Vital signs');
  assert.equal(vitals.count, 3);
  assert.equal(vitals.days, 2);
  assert.equal(vitals.latest, '2026-12-02');
  const medication = summary.groups.find(group => group.category.en === 'Medication records');
  assert.equal(medication.count, 1);
  assert.equal(summary.limited, false);
});

test('marks the dataset as potentially partial when the existing endpoint reaches its limit', () => {
  const window = weeklyHealthWindow(new Date('2026-12-01T16:04:00Z'));
  const items = Array.from({ length: weeklyTimelineLimit }, (_, index) => record(String(index), window.end));
  assert.equal(summarizeWeeklyHealth(items, window).limited, true);
});
