const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');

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

test('completed plan opens only published rehab reports for its own plan', async (t) => {
  const plan = 'b'.repeat(24), id = 'c'.repeat(64), requests = [];
  const { page } = setup(t, { request: async url => {
    requests.push(url);
    if (url.includes('?')) return { items: [{ id, plan_id: plan, status: 'published', kind: 'outcome', plan_name: '康复方案' }], has_more: false };
    return { id, plan_id: plan, status: 'published', conclusion: '阶段完成', next_steps: '按医护建议随访' };
  } });
  page.onLoad({ view: 'rehab', plan_id: plan });
  await page.onShow();
  assert.equal(page.data.rehabReports[0].kindLabel, '康复结果报告');
  await page.openRehabReport({ currentTarget: { dataset: { id } } });
  assert.equal(page.data.rehabSelected.conclusion, '阶段完成');
  assert.deepEqual(requests, [`/rehabilitation/reports?skip=0&limit=20&plan_id=${plan}`, `/rehabilitation/reports/${id}`]);
});

test('rehab report refresh and account changes cannot restore a stale report detail', async (t) => {
  const plan = 'b'.repeat(24), id = 'c'.repeat(64);
  let resolveDetail;
  const { page, setSession } = setup(t, { request: url => url.includes('?')
    ? Promise.resolve({ items: [{ id, plan_id: plan, status: 'published' }], has_more: false })
    : new Promise(resolve => { resolveDetail = resolve; }) });
  page.onLoad({ view: 'rehab', plan_id: plan });
  await page.onShow();
  const detail = page.openRehabReport({ currentTarget: { dataset: { id } } });
  await page.loadRehabReports(true);
  resolveDetail({ id, plan_id: plan, status: 'published', conclusion: '旧内容' });
  await detail;
  assert.equal(page.data.rehabSelected, null);
  setSession({ role: 'doctor', identityConfirmed: true });
  await page.onShow();
  assert.deepEqual(page.data.rehabReports, []);
});

test('outcome detail preserves named paired values, zero, time and source limits', async (t) => {
  const plan = 'b'.repeat(24), id = 'c'.repeat(64);
  const { page } = setup(t, { request: async url => url.includes('?')
    ? { items: [{ id, plan_id: plan, status: 'published', kind: 'outcome' }], has_more: false }
    : { id, plan_id: plan, status: 'published', kind: 'outcome', snapshot: {
      comparisons: [
        { title: '身体功能', label: '疼痛', prior: 4, value: 0, change: '-4', source: 'plan',
          from: '2026-12-01T00:00:00+00:00', to: '2026-12-08T01:00:00+00:00' },
        { title: '身体功能', label: '体力', prior: 0, value: 0, change: '0', source: 'icf',
          from: '2026-12-01T00:00:00Z', to: '2026-12-01T00:00:00Z' },
        { title: '训练', label: '角度', prior: null, value: 45, change: '-5', source: 'video' },
        { label: '未标注来源', prior: 5, value: 3, source: 'unknown' },
      ],
    } } });
  page.onLoad({ view: 'rehab', plan_id: plan });
  await page.onShow();
  await page.openRehabReport({ currentTarget: { dataset: { id } } });
  const snapshot = page.data.rehabSelected.snapshot;
  assert.deepEqual(snapshot.comparisons[0], {
    heading: '身体功能 · 疼痛', priorText: '4', valueText: '0', changeText: '变化 -4',
    sourceText: '方案初评与复评', periodText: '2026-12-01 08:00 至 2026-12-08 09:00（北京时间）', isVideo: false,
  });
  assert.equal(snapshot.comparisons[1].heading, '身体功能 · 体力');
  assert.equal(snapshot.comparisons[1].priorText, '0');
  assert.equal(snapshot.comparisons[1].changeText, '两次同值');
  assert.equal(snapshot.comparisons[1].sourceText, '患者同期评估');
  assert.equal(snapshot.comparisons[2].priorText, '未记录');
  assert.equal(snapshot.comparisons[2].changeText, '变化未记录');
  assert.equal(snapshot.comparisons[2].periodText, '时间未记录');
  assert.equal(snapshot.comparisons[2].sourceText, '已核验训练视频');
  assert.equal(snapshot.comparisons[3].sourceText, '来源未记录');
  assert.equal(snapshot.hasVideoComparison, true);
  const template = readFileSync(path.join(path.dirname(pagePath), 'index.wxml'), 'utf8');
  for (const text of ['comparison.heading', 'comparison.priorText', 'comparison.valueText', 'comparison.changeText',
    'comparison.sourceText', 'comparison.periodText', '前后变化不能单独证明训练效果', '视频角度仅供参考，不替代临床测量']) {
    assert.ok(template.includes(text), text);
  }
});

test('rehab pagination requests successive offsets and rejects a repeated page', async (t) => {
  const plan = 'b'.repeat(24), first = 'c'.repeat(64), second = 'd'.repeat(64), requests = [];
  let repeat = false;
  const { page } = setup(t, { request: async url => {
    requests.push(url);
    return url.includes('skip=0')
      ? { items: [{ id: first, plan_id: plan, status: 'published' }], has_more: true }
      : { items: [{ id: repeat ? first : second, plan_id: plan, status: 'published' }], has_more: false };
  } });
  page.onLoad({ view: 'rehab', plan_id: plan });
  await page.onShow();
  repeat = true;
  await page.loadMoreRehab();
  assert.match(page.data.rehabError, /列表已变化/);
  assert.equal(page.data.rehabReports.length, 1);
  repeat = false;
  await page.loadMoreRehab();
  assert.deepEqual(page.data.rehabReports.map(item => item.id), [first, second]);
  assert.equal(page.data.rehabHasMore, false);
  assert.deepEqual(requests, [
    `/rehabilitation/reports?skip=0&limit=20&plan_id=${plan}`,
    `/rehabilitation/reports?skip=1&limit=20&plan_id=${plan}`,
    `/rehabilitation/reports?skip=1&limit=20&plan_id=${plan}`,
  ]);
});

test('deep link displays the exact published outcome independently of list pagination', async (t) => {
  const plan = 'b'.repeat(24), id = 'c'.repeat(64), other = 'd'.repeat(64), requests = [];
  const { page } = setup(t, { request: async url => {
    requests.push(url);
    return url.includes('?')
      ? { items: [{ id: other, plan_id: plan, status: 'published', kind: 'progress' }], has_more: true }
      : { id, plan_id: plan, status: 'published', kind: 'outcome', conclusion: '已发布结论' };
  } });
  page.onLoad({ view: 'rehab', plan_id: plan, outcome_id: id });
  await page.onShow();
  assert.equal(page.data.focusedRehab.id, id);
  assert.equal(page.data.focusedRehab.conclusion, '已发布结论');
  assert.equal(page.data.rehabReports[0].id, other);
  assert.ok(requests.includes(`/rehabilitation/reports/${id}`));
  assert.ok(requests.includes(`/rehabilitation/reports?skip=0&limit=20&plan_id=${plan}`));
});

test('deep link refuses malformed or mismatched outcome and drops detail on account switch', async (t) => {
  const plan = 'b'.repeat(24), id = 'c'.repeat(64);
  let response = { id, plan_id: plan, status: 'published', kind: 'progress' };
  const { page, setSession } = setup(t, { request: async url => url.includes('?')
    ? { items: [], has_more: false } : response });
  page.onLoad({ view: 'rehab', plan_id: plan, outcome_id: id });
  await page.onShow();
  assert.equal(page.data.focusedRehab, null);
  assert.match(page.data.focusedRehabError, /无法核对/);
  for (const bad of [
    { ...response, kind: 'outcome', plan_id: 'd'.repeat(24) },
    { ...response, kind: 'outcome', status: 'draft' },
    { ...response, kind: 'outcome', id: 'd'.repeat(64) },
  ]) {
    response = bad;
    await page.loadFocusedOutcome();
    assert.equal(page.data.focusedRehab, null);
    assert.match(page.data.focusedRehabError, /无法核对/);
  }
  response = { ...response, id, plan_id: plan, kind: 'outcome', status: 'published' };
  await page.loadFocusedOutcome();
  assert.equal(page.data.focusedRehab.id, id);
  setSession({ role: 'doctor', identityConfirmed: true });
  await page.onShow();
  assert.equal(page.data.focusedRehab, null);
  page.onLoad({ view: 'rehab', outcome_id: id });
  assert.equal(page.data.invalidOutcome, true);
  assert.equal(page.data.outcomeId, '');
  page.onLoad({ view: 'rehab', plan_id: plan, outcome_id: '../invalid' });
  assert.equal(page.data.invalidOutcome, true);
});

test('late focused outcome cannot reappear after the patient session changes', async (t) => {
  const plan = 'b'.repeat(24), id = 'c'.repeat(64);
  let resolveFocused;
  const { page, setSession } = setup(t, { request: url => url.includes('?')
    ? Promise.resolve({ items: [], has_more: false })
    : new Promise(resolve => { resolveFocused = resolve; }) });
  page.onLoad({ view: 'rehab', plan_id: plan, outcome_id: id });
  const first = page.onShow();
  setSession({ role: 'doctor', identityConfirmed: true });
  await page.onShow();
  resolveFocused({ id, plan_id: plan, status: 'published', kind: 'outcome', conclusion: '过期数据' });
  await first;
  assert.equal(page.data.patientAccess, false);
  assert.equal(page.data.focusedRehab, null);
  assert.equal(page.data.focusedRehabLoading, false);
});
