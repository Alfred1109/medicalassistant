const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const apiFactory = require('../miniprogram/services/api').createClient;

function harness(handler, { miniToken = 'test-token', storedToken = '' } = {}) {
  let page;
  const calls = [];
  const downloads = [];
  const scrollTargets = [];
  const wx = {
    getStorageSync(key) { return key === 'rehab_access_token' ? storedToken : ''; }, removeStorageSync() {}, stopPullDownRefresh() {},
    request(options) {
      calls.push({ url: options.url, method: options.method || 'GET', data: options.data });
      Promise.resolve(handler(options, calls.length - 1)).then(
        data => options.success({ statusCode: 200, data }),
        error => options.success({ statusCode: error.statusCode || 500, data: { detail: error.message } }),
      );
    },
    downloadFile(options) { downloads.push(options); return { abort() {} }; },
    showToast(options) { calls.push({ toast: options.title }); },
    setClipboardData(options) { calls.push({ clipboard: options.data }); options.success?.(); },
    pageScrollTo(options) { scrollTargets.push(options.selector); },
  };
  const api = apiFactory('https://rehab.example/api', () => wx);
  api.setSession({ id: 'doctor-1', role: 'doctor' });
  api.setMiniToken(miniToken);
  const context = {
    wx, Page(definition) { page = definition; }, Date, Promise, Number, String, Array, Math, Intl,
    encodeURIComponent, JSON,
    require(name) {
      if (name === '../../../services/leaveReminder') return require('../miniprogram/services/leaveReminder');
      if (name === '../../../services/api') return api;
      if (name === '../../../services/trainingCycles') return require('../miniprogram/services/trainingCycles');
      if (name === '../../../shared/contracts') return require('../miniprogram/shared/contracts');
      if (name === '../../../services/webNavigation') return require('../miniprogram/services/webNavigation');
      if (name === '../../../config') return { apiBaseUrl: 'https://rehab.example/api' };
      throw new Error(`Unexpected require: ${name}`);
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../miniprogram/pages/clinical/training/index.js'), 'utf8'), context);
  page.data = { ...page.data, patientId: 'patient-1' };
  page._generation = 0;
  page._identity = 'doctor:doctor-1:1';
  page.setData = (values, afterRender) => {
    for (const [key, value] of Object.entries(values)) {
      const parts = key.replace(/\[(\d+)\]/g, '.$1').split('.');
      let target = page.data;
      while (parts.length > 1) target = target[parts.shift()];
      target[parts[0]] = value;
    }
    afterRender?.();
  };
  return { page, api, calls, downloads, scrollTargets };
}

test('training page loads clinician-scoped plans, cycles and feedback videos', async () => {
  const cycle = { plan_id:'plan-1', id: 'cycle-1', title: '第一周期', start_date: '2026-01-01', end_date: '2026-01-31', status: 'open', revision: 0, feedback_count: 1, verified_count: 0, pending_reviews_count: 1 };
  const feedback = { plan_id:'plan-1', id: 'feedback-1', execution_status: 'completed', intervention_type: 'exercise', performed_at: '2026-01-15T00:00:00Z', attachments: [{ id: 'media-1', name: '训练.mp4', content_type: 'video/mp4' }], supplements: [{ note: '补充正面视角', submitted_at: '2026-01-16T00:00:00Z', attachments: [{ id: 'media-2', name: '补充.mp4', content_type: 'video/mp4' }] }], clinical_review: { status: 'pending', revision: 1 } };
  const { page, calls, downloads } = harness(request => {
    if (request.url.includes('/rehabilitation/plans?')) return [{ patient_id: 'patient-1', id: 'plan-1', name: '膝关节训练', status: 'active' }];
    if (request.url.endsWith('/training-cycles')) return { items: [cycle], total: 1, tracking: {goal:'测试疗程',pending:2} };
    if (request.url.includes('/patient-feedback?')) return { items: [feedback], total: 1 };
    throw new Error(`Unexpected API call: ${request.url}`);
  });
  await page.loadPlans();
  assert.equal(page.data.selectedPlanId, 'plan-1');
  assert.equal(page.data.tracking.pending, 2);
  assert.equal(page.data.cycles[0].canAccept, false);
  assert.equal(page.data.feedback[0].reviewLabel, '待核验');
  assert.equal(downloads.length, 0, 'private videos are loaded only after the clinician requests them');
  const loading = page.loadFeedbackVideos({ currentTarget: { dataset: { index: '0' } } });
  assert.equal(downloads.length, 1, 'video attachments are downloaded sequentially for the selected feedback');
  assert.match(downloads[0].url, /media\/media-1$/);
  assert.equal(downloads[0].header.Authorization, 'Bearer test-token');
  downloads[0].success({ statusCode: 200, tempFilePath: '/tmp/training.mp4' });
  while (downloads.length < 2) await new Promise(resolve => setTimeout(resolve, 0));
  assert.match(downloads[1].url, /media\/media-2$/);
  downloads[1].success({ statusCode: 200, tempFilePath: '/tmp/supplement.mp4' });
  await loading;
  assert.equal(page.data.feedback[0].videos[0].url, '/tmp/training.mp4');
  assert.equal(page.data.feedback[0].videos[1].supplementNote, '补充正面视角');
  assert.equal(page.data.feedback[0].videoReady, false, 'download alone does not establish playback');
  page.videoPlayable({detail:{currentTime:1},currentTarget:{dataset:{id:feedback.id,url:'/tmp/training.mp4'}}});
  assert.equal(page.data.feedback[0].videoReady, false, 'every video must be playable');
  page.videoPlayable({detail:{currentTime:1},currentTarget:{dataset:{id:feedback.id,url:'/tmp/supplement.mp4'}}});
  assert.equal(page.data.feedback[0].videoReady, true);
  page.videoUnavailable({currentTarget:{dataset:{id:feedback.id,url:'/tmp/supplement.mp4'}}});
  assert.equal(page.data.feedback[0].videoReady,false);
  assert.match(page.data.feedback[0].videoError,/无法播放/);
  const retry = page.loadFeedbackVideos({ currentTarget: { dataset: { index: '0' } } });
  assert.equal(downloads.length, 3, 'retry downloads only the failed video');
  assert.match(downloads[2].url, /media\/media-2$/);
  downloads[2].success({statusCode:200,tempFilePath:'/tmp/retry.mp4'});
  await retry;
  assert.equal(page.data.feedback[0].videoReady, false);
  page.videoPlayable({detail:{currentTime:1},currentTarget:{dataset:{id:feedback.id,url:'/tmp/retry.mp4'}}});
  assert.equal(page.data.feedback[0].videoReady, true);
  assert.ok(calls.some(call => call.url.includes('patient_id=patient-1')));
});

test('clinician can create a cycle and review feedback using revisioned API contracts', async () => {
  const requests = [];
  const { page, calls } = harness(request => {
    requests.push(request);
    if (request.url.endsWith('/review')) return {feedback:{id:'feedback-2',plan_id:'plan-1',clinical_review:{status:request.data.status,revision:5}}};
    if (['POST','PUT'].includes(request.method)) return {cycle:{...request.data, id:request.method === 'PUT' ? 'future-cycle' : 'created',
      status:'open', plan_id:'plan-1', revision:request.method === 'PUT' ? 4 : 0}};
    if (request.url.endsWith('/training-cycles')) return { items: [], total: 0 };
    if (request.url.includes('/patient-feedback?')) return { items: [], total: 0 };
    throw new Error(`Unexpected API call: ${request.url}`);
  });
  page.data = { ...page.data, plans: [{ id: 'plan-1', status: 'active' }], selectedPlanId: 'plan-1', cycles: [], feedback: [] };
  page.onCycleTitle({ detail: { value: '阶段一' } });
  page.onCycleStart({ detail: { value: '2026-11-01' } });
  page.onCycleEnd({ detail: { value: '2026-11-30' } });
  await page.createCycle();
  const create = requests.find(request => request.method === 'POST');
  assert.deepEqual(JSON.parse(JSON.stringify(create.data)), {
    request_id: create.data.request_id, title: '阶段一', start_date: '2026-11-01', end_date: '2026-11-30',
  });
  assert.match(create.data.request_id, /^[A-Za-z0-9_-]{8,128}$/);
  assert.equal(page.data.message, '训练周期已保存。', 'refresh preserves the mutation result for the clinician');

  page.data = { ...page.data, plans: [{ id: 'plan-1', name: '方案一' }, { id: 'plan-2', name: '方案二' }],
    cycleNotes: { 'cycle-1': '方案一的验收记录' }, editingCycle: { id: 'cycle-2' }, cycleTitle: '旧标题', cycleStart: '2999-01-01', cycleEnd: '2999-01-02' };
  await page.selectPlan({ currentTarget: { dataset: { id: 'plan-2' } } });
  assert.deepEqual(JSON.parse(JSON.stringify(page.data.cycleNotes)), {});
  assert.equal(page.data.editingCycle, null);
  assert.equal(page.data.cycleTitle, '');
  assert.equal(page.data.cycleStart, '');
  assert.equal(page.data.cycleEnd, '');

  page.data = { ...page.data, saving: false, selectedPlanId: 'plan-1', cycles: [{ id: 'future-cycle', title: '待开始', start_date: '2999-01-01', end_date: '2999-01-31', status: 'open', feedback_count: 0, revision: 3, canEdit: true }] };
  page.editCycle({ currentTarget: { dataset: { index: '0' } } });
  page.onCycleTitle({ detail: { value: '待开始周期调整' } });
  await page.createCycle();
  const update = requests.find(request => request.method === 'PUT');
  assert.deepEqual(JSON.parse(JSON.stringify(update.data)), {
    request_id: update.data.request_id, expected_revision: 3, title: '待开始周期调整', start_date: '2999-01-01', end_date: '2999-01-31',
  });

  page.data = { ...page.data, saving: false, selectedPlanId: 'plan-1', feedback: [{ id: 'feedback-2', clinical_review: { revision: 4 }, note: '动作幅度不清楚', videoReady: true, hasVideo: true }] };
  page.data.feedback[0].canReview = true;
  await page.reviewFeedback({ currentTarget: { dataset: { index: '0', status: 'return_for_supplement' } } });
  const review = requests.find(request => request.url.includes('/review'));
  assert.deepEqual(JSON.parse(JSON.stringify(review.data)), { expected_revision: 4, status: 'return_for_supplement', note: '动作幅度不清楚' });
  assert.ok(calls.some(call => call.method === 'POST' && call.url.includes('/patient-feedback/feedback-2/review')));
  assert.equal(page.data.saving, false);
});

test('clinician can verify feedback and accept an ended cycle with no pending reviews', async () => {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const ended = new Date(`${today}T00:00:00+08:00`);
  ended.setDate(ended.getDate() - 2);
  const endDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(ended);
  const requests = [];
  const { page } = harness(request => {
    requests.push(request);
    if (request.url.endsWith('/review')) return {feedback:{id:'feedback-3',plan_id:'plan-1',clinical_review:{status:'verified',revision:3}}};
    if (request.method === 'POST') return { cycle: { id:'cycle-9',plan_id:'plan-1',revision:7,status:'accepted',acceptance:{status:'accepted',note:request.data.note} } };
    if (request.url.endsWith('/training-cycles')) return { items: [], total: 0 };
    if (request.url.includes('/patient-feedback?')) return { items: [], total: 0 };
    throw new Error(`Unexpected API call: ${request.url}`);
  });
  page.data = { ...page.data, plans: [{ id: 'plan-1', status: 'active' }], selectedPlanId: 'plan-1',
    feedback: [{ id: 'feedback-3', clinical_review: { revision: 2 }, note: '', videoReady: false, canReview: true, hasVideo: true }],
    cycles: [{ id: 'cycle-9', status: 'open', end_date: endDate, pending_reviews_count: 0, revision: 6 }], cycleNotes: { 'cycle-9': '完成本周期复核' } };
  await page.reviewFeedback({ currentTarget: { dataset: { index: '0', status: 'verified' } } });
  assert.equal(requests.some(request => request.url.endsWith('/review')), false, 'downloaded but unplayable video cannot be verified');
  page.data.feedback[0].videoReady = true;
  await page.reviewFeedback({ currentTarget: { dataset: { index: '0', status: 'verified' } } });
  const review = requests.find(request => request.url.includes('/review'));
  assert.deepEqual(JSON.parse(JSON.stringify(review.data)), { expected_revision: 2, status: 'verified', note: '' });

  page.data = { ...page.data, saving: false, cycles: [{ id: 'cycle-9', status: 'open', end_date: endDate, pending_reviews_count: 0, revision: 6 }], cycleNotes: { 'cycle-9': '完成本周期复核' } };
  await page.acceptCycle({ currentTarget: { dataset: { index: '0' } } });
  const acceptance = requests.find(request => request.url.includes('/acceptance'));
  assert.deepEqual(JSON.parse(JSON.stringify(acceptance.data)), {
    request_id: acceptance.data.request_id, expected_revision: 6, note: '完成本周期复核',
  });
  assert.match(acceptance.data.request_id, /^[A-Za-z0-9_-]{8,128}$/);
});

test('training actions reject missing clinician identity and return reasons are required', async () => {
  const { page, api, calls } = harness(() => []);
  api.clearSession();
  assert.equal(page.identity(), '');
  page.data = { ...page.data, cycleTitle: '阶段一', cycleStart: '2026-01-01', cycleEnd: '2026-01-02', selectedPlanId: 'plan-1' };
  await page.createCycle();
  assert.equal(calls.length, 0);

  api.setSession({ id: 'doctor-1', role: 'doctor' });
  page._identity = page.identity();
  page.data = { ...page.data, plans: [{ id: 'plan-1', status: 'active' }], selectedPlanId: 'plan-1', feedback: [{ plan_id:'plan-1', id: 'feedback-1', clinical_review: { revision: 0 }, note: '', videoReady: false, hasVideo: false, canReview: true }] };
  await page.reviewFeedback({ currentTarget: { dataset: { index: '0', status: 'return_for_supplement' } } });
  assert.equal(calls.length, 0);
  assert.match(page.data.error, /填写原因/);
  page.onReviewNote({ currentTarget: { dataset: { index: '0' } }, detail: { value: '该历史记录没有视频，请补充训练视频。' } });
  await page.reviewFeedback({ currentTarget: { dataset: { index: '0', status: 'return_for_supplement' } } });
  const legacyReturn = calls.find(call => call.method === 'POST' && call.url.includes('/patient-feedback/feedback-1/review'));
  assert.equal(legacyReturn.data.status, 'return_for_supplement');
  assert.equal(legacyReturn.data.note, '该历史记录没有视频，请补充训练视频。');
});

test('revoked session blocks delayed private-video download from entering page state', async () => {
  const { page, api, downloads } = harness(request => {
    if (request.url.endsWith('/training-cycles')) return { items: [], total: 0 };
    if (request.url.includes('/patient-feedback?')) return { items: [{ plan_id:'plan-1', id: 'feedback-private', attachments: [{ id: 'private-media', name: 'private.mp4', content_type: 'video/mp4' }] }], total: 1 };
    if (request.url.includes('/rehabilitation/plans?')) return [{ patient_id: 'patient-1', id: 'plan-1', name: '测试方案', status: 'active' }];
    throw new Error(`Unexpected API call: ${request.url}`);
  });
  await page.loadPlans();
  const loading = page.loadFeedbackVideos({ currentTarget: { dataset: { index: '0' } } });
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].header.Authorization, 'Bearer test-token');
  api.clearSession();
  page.onShow();
  downloads[0].success({ statusCode: 200, tempFilePath: '/tmp/should-not-appear.mp4' });
  await loading;
  assert.equal(page.data.feedback.length, 0);
  assert.match(page.data.error, /身份已变化/);
});

test('partial download failure preserves prior videos and retries only missing media', async () => {
  const { page, downloads } = harness(request => {
    if (request.url.includes('/rehabilitation/plans?')) return [{ patient_id: 'patient-1', id: 'plan-1', status: 'active' }];
    if (request.url.endsWith('/training-cycles')) return { items: [], total: 0 };
    if (request.url.includes('/patient-feedback?')) return { total: 1, items: [{ id:'feedback-1', plan_id:'plan-1',
      intervention_type:'exercise', execution_status:'completed', clinical_review:{status:'pending',revision:0},
      attachments: [{id:'one',content_type:'video/mp4'}, {id:'two',content_type:'video/mp4'}] }] };
    throw new Error('Unexpected request');
  });
  await page.loadPlans();
  const first = page.loadFeedbackVideos({currentTarget:{dataset:{index:0}}});
  downloads[0].success({statusCode:200,tempFilePath:'/tmp/one.mp4'});
  while (downloads.length < 2) await new Promise(resolve => setTimeout(resolve, 0));
  downloads[1].fail({});
  await first;
  assert.match(page.data.feedback[0].videoError, /下载失败/);
  assert.equal(page.data.feedback[0].videoReady, false);
  assert.equal(page.data.feedback[0].videos[0].url, '/tmp/one.mp4');
  const retry = page.loadFeedbackVideos({currentTarget:{dataset:{index:0}}});
  assert.equal(downloads.length, 3);
  assert.match(downloads[2].url, /media\/two$/);
  downloads[2].success({statusCode:200,tempFilePath:'/tmp/two.mp4'});
  await retry;
  page.videoPlayable({detail:{currentTime:0},currentTarget:{dataset:{id:'feedback-1',url:'/tmp/one.mp4'}}});
  assert.equal(page.data.feedback[0].videoReady, false);
  page.videoPlayable({detail:{currentTime:1},currentTarget:{dataset:{id:'feedback-1',url:'/tmp/one.mp4'}}});
  page.videoPlayable({detail:{currentTime:1},currentTarget:{dataset:{id:'feedback-1',url:'/tmp/two.mp4'}}});
  assert.equal(page.data.feedback[0].videoReady, true);
});

test('video download resolves the legacy access token through the shared API client', async () => {
  const { page, downloads } = harness(request => {
    if (request.url.includes('/rehabilitation/plans?')) return [{ patient_id: 'patient-1', id: 'plan-1', name: '方案一', status: 'active' }];
    if (request.url.endsWith('/training-cycles')) return { items: [], total: 0 };
    if (request.url.includes('/patient-feedback?')) return { items: [{ plan_id:'plan-1', id: 'f1', intervention_type: 'exercise', execution_status: 'completed',
      attachments: [{ id: 'legacy-media', name: 'legacy.mp4', content_type: 'video/mp4' }] }], total: 1 };
    throw new Error(`Unexpected API call: ${request.url}`);
  }, { miniToken: '', storedToken: 'legacy-token' });
  await page.loadPlans();
  const loading = page.loadFeedbackVideos({ currentTarget: { dataset: { index: '0' } } });
  assert.equal(downloads[0].header.Authorization, 'Bearer legacy-token');
  downloads[0].success({ statusCode: 200, tempFilePath: '/tmp/legacy.mp4' });
  await loading;
  assert.equal(page.data.feedback[0].videoReady, false);
  page.videoPlayable({detail:{currentTime:1},currentTarget:{dataset:{id:'f1',url:'/tmp/legacy.mp4'}}});
  assert.equal(page.data.feedback[0].videoReady, true);
});

test('a training queue link resolves a plan outside the first page and opens the exact feedback', async () => {
  const planId = 'b'.repeat(24);
  const feedbackId = 'c'.repeat(24);
  const { page, calls } = harness(request => {
    if (request.url.includes('/rehabilitation/plans?')) return [{ patient_id: 'patient-1', id: 'older-plan', status: 'completed' }];
    if (request.url.endsWith(planId)) return { id: planId, name: '待核验方案', status: 'active', patient_id: 'patient-1' };
    if (request.url.endsWith('/training-cycles')) return { items: [], total: 0 };
    if (request.url.includes('/patient-feedback?')) return {
      items: [{ id: feedbackId, plan_id: planId, intervention_type: 'exercise', execution_status: 'completed' }], total: 1,
    };
    throw new Error(`Unexpected API call: ${request.url}`);
  });
  page.onLoad({ patientId: 'patient-1', patientName: '示例患者', planId, feedbackId, section: 'home' });
  await new Promise(setImmediate);
  assert.equal(page.data.selectedPlanId, planId);
  assert.equal(page.data.section, 'home');
  assert.equal(page.data.feedback[0].id, feedbackId);
  assert.match(calls.at(-1).url, new RegExp(`feedback_id=${feedbackId}$`));
  await page.showAllFeedback();
  assert.equal(page.data.focusFeedbackId, '');
  assert.match(calls.at(-1).url, /patient-feedback\?skip=0&limit=20$/);
});

test('computer handoff keeps the exact patient, plan and feedback and rejects stale identity', () => {
  const { page, api, calls } = harness(() => []);
  const planId = 'b'.repeat(24), feedbackId = 'c'.repeat(24);
  page.data = { ...page.data, patientId:'patient-1', selectedPlanId:planId, feedback:[{id:feedbackId}] };
  page.copyWebReview({currentTarget:{dataset:{index:0}}});
  assert.equal(calls.find(call => call.clipboard)?.clipboard,
    `https://rehab.example/app/rehab-progress?patientId=patient-1&planId=${planId}&feedbackId=${feedbackId}`);
  api.setSession({id:'different',role:'doctor'});
  page.copyWebReview({currentTarget:{dataset:{index:0}}});
  assert.equal(calls.filter(call => call.clipboard).length, 1);
});

test('training status filters use server totals and review continues across the current page boundary', async () => {
  const rows = Array.from({ length: 23 }, (_, index) => ({
    id: `f-${index}`, plan_id:'plan-1', execution_status: 'completed', intervention_type: 'exercise',
    clinical_review: { status: 'pending', revision: 0 },
  }));
  rows.push({ ...rows[0], id: 'verified-history', clinical_review: { status: 'verified', revision: 1 } });
  const { page, calls, scrollTargets } = harness(request => {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/rehabilitation/plans')) return [{ patient_id: 'patient-1', id: 'plan-1', status: 'active' }];
    if (url.pathname.endsWith('/training-cycles')) return { items: [], total: 0 };
    if (request.method === 'POST' && url.pathname.endsWith('/review')) {
      const reviewed = rows.find(row => url.pathname.includes(`/${row.id}/review`));
      reviewed.clinical_review = { status: request.data.status, revision: 1 };
      return { feedback: reviewed };
    }
    if (url.pathname.endsWith('/patient-feedback')) {
      const filter = url.searchParams.get('review_status');
      const matches = filter ? rows.filter(row => row.clinical_review.status === filter) : rows;
      const skip = Number(url.searchParams.get('skip'));
      const limit = Number(url.searchParams.get('limit'));
      return { items: matches.slice(skip, skip + limit), total: matches.length };
    }
    throw new Error(`Unexpected API call: ${request.url}`);
  });
  await page.loadPlans();
  const filterBy = filter => page.selectReviewFilter({ currentTarget: { dataset: { filter } } });
  await filterBy('pending');
  assert.equal(page.data.feedback.length, 20);
  assert.equal(page.data.feedbackTotal, 23);
  assert.equal(page.data.feedbackHasMore, true);
  page.data.feedback[19].note = '请补拍';
  await page.reviewFeedback({ currentTarget: { dataset: { index: 19, status: 'return_for_supplement' } } });
  assert.equal(page.data.reviewFilter, 'pending');
  assert.equal(page.data.feedbackTotal, 22);
  assert.equal(page.data.nextFeedbackId, 'f-20');
  assert.equal(scrollTargets.at(-1), '#feedback-f-20');
  assert.equal(page.data.feedback.some(row => row.id === 'f-19'), false);
  await page.loadMoreFeedback();
  assert.match(calls.at(-1).url, /skip=21&limit=20&review_status=pending$/);
  assert.equal(page.data.feedbackHasMore, false);
  await filterBy('return_for_supplement');
  assert.deepEqual(Array.from(page.data.feedback, row => row.id), ['f-19']);
  assert.equal(page.data.feedback[0].canReview, false);
  await filterBy('verified');
  assert.deepEqual(Array.from(page.data.feedback, row => row.id), ['verified-history']);
  assert.equal(page.data.feedbackTotal, 1);
});

test('rejects cross-plan and off-target feedback; wrong receipts cannot clear notes or claim success', async () => {
  let row = {id:'f',plan_id:'other',execution_status:'partial',intervention_type:'exercise',clinical_review:{status:'pending',revision:0}};
  const {page,calls} = harness(({url,method}) => {
    if (method === 'POST') return {feedback:{...row,id:'other',clinical_review:{revision:1,status:'return_for_supplement'}}};
    if (url.includes('/plans?')) return [{id:'plan-1',patient_id:'patient-1',status:'active'}];
    return url.includes('/patient-feedback?') ? {items:[row],total:1} : {items:[],total:0};
  });
  await page.loadPlans();
  assert.equal(page.data.feedback.length,0);
  row.plan_id = 'plan-1';
  page.data.focusFeedbackId='not-this';
  await page.retryFeedback();
  assert.equal(page.data.feedback.length,0);
  page.data.focusFeedbackId='';
  await page.retryFeedback();
  page.data.feedback[0].note='补视频';
  const event = {currentTarget:{dataset:{index:0,status:'return_for_supplement'}}};
  await page.reviewFeedback(event);
  assert.match(page.data.error,/核实/);
  assert.equal(page.data.message,'');
  assert.equal(page.data.feedback[0].note,'补视频');
  await page.reviewFeedback(event);
  assert.equal(calls.filter(r=>r.method==='POST').length,1);
  await page.reconcilePlan();
  assert.equal(page.data.feedback[0].note, '补视频');
  assert.equal(page.data.uncertain, false);
  row.clinical_review = {revision:1,status:'pending'};
  await page.reconcilePlan();
  assert.equal(page.data.feedback[0].note, '');
});

test('cycle receipt must match the operation before success or clearing fields', async () => {
  const {page} = harness(() => ({cycle:{id:'other',plan_id:'wrong',status:'accepted',revision:1}}));
  Object.assign(page.data,{selectedPlanId:'plan-1',cycleTitle:'阶段一',cycleStart:'2099-01-01',cycleEnd:'2099-01-30'});
  await page.createCycle();
  assert.match(page.data.error,/核实/);
  assert.equal(page.data.cycleTitle,'阶段一');
  assert.equal(page.data.message,'');
});

test('uncertain cycle creation reuses the operation id after reconciliation without automatic replay', async () => {
  const submissions = [];
  const {page} = harness(({url,method,data}) => {
    if (method === 'POST') {
      submissions.push(data);
      return submissions.length === 1 ? {} :
        {cycle:{...data,plan_id:'plan',id:'cycle',status:'open',revision:0}};
    }
    if (url.includes('/plans?')) return [{id:'plan',patient_id:'patient-1',status:'active'}];
    return {items:[],total:0};
  });
  await page.loadPlans();
  Object.assign(page.data,{cycleTitle:'阶段一',cycleStart:'2099-01-01',cycleEnd:'2099-01-30'});
  await page.createCycle();
  assert.equal(page.data.uncertain,true);
  await page.reconcilePlan();
  assert.equal(page.data.cycleTitle,'阶段一');
  assert.equal(submissions.length,1);
  await page.createCycle();
  assert.equal(submissions[1].request_id,submissions[0].request_id);
  assert.equal(page.data.message,'训练周期已保存。');
});

test('more plans preserve the current patient and selection; analysis requires a complete response', async () => {
  const plans = Array.from({length: 22}, (_, i) => ({patient_id: 'patient-1', id: 'plan-' + i, status: 'active'}));
  const items = ['chart','assessment','plan','execution','followup','quality'].map(code =>
    ({code, attention:false, title:'核对', evidence:'证据', action:'复核'}));
  const {page, calls} = harness(req => {
    if (req.url.includes('/plans?')) {
      const params = new URL(req.url).searchParams;
      const skip = Number(params.get('skip'));
      return plans.slice(skip, skip + Number(params.get('limit')));
    }
    if (req.url.endsWith('/plan-0/episode/agent')) return {run:'a'.repeat(24), source:'rules', items, references:[]};
    return {items:[], total:0};
  });
  await page.loadPlans();
  assert.equal(page.data.morePlans, true);
  assert.equal(page.data.plans.length, 20);
  await page.loadMorePlans();
  assert.equal(page.data.plans.length, 22);
  assert.equal(page.data.selectedPlanId, 'plan-0');
  assert.equal(page.data.morePlans, false);
  await page.analyzePlan();
  assert.equal(calls.at(-1).method, 'POST');
  assert.equal(page.data.advice.source, 'rules');
  items.pop();
  await page.analyzePlan();
  assert.equal(page.data.advice, null);
  assert.ok(page.data.adviceError);
});

test('clinician loads and reaches a 201st unaccepted cycle while keeping existing notes', async () => {
  const planId = 'plan-1';
  const history = Array.from({length:200}, (_, i) => ({plan_id:planId,id:`old-${i}`,title:`已验收 ${i}`,
    start_date:'2025-01-01',end_date:'2025-01-02',status:'accepted',revision:0,feedback_count:0,verified_count:0,pending_reviews_count:0}));
  const pending = {plan_id:planId,id:'last',title:'待验收的第 201 周期',start_date:'2025-01-03',end_date:'2025-01-04',
    status:'open',revision:0,feedback_count:0,verified_count:0,pending_reviews_count:0};
  const { page, calls } = harness(request => {
    if (request.url.includes('/rehabilitation/plans?')) return [{patient_id:'patient-1',id:planId,name:'合成方案',status:'active'}];
    if (request.url.includes('/training-cycles')) {
      const skip = Number(new URL(request.url).searchParams.get('skip') || 0);
      return {items:[...history,pending].slice(skip,skip+200),total:201};
    }
    if (request.url.includes('/patient-feedback?')) return {items:[],total:0};
    throw new Error('unexpected request');
  });
  await page.loadPlans();
  assert.equal(page.data.cycles.length, 200);
  assert.equal(page.data.cycleTotal, 201);
  page.setData({ cycleNotes:{'old-1':'仍保留的草稿'} });
  await page.loadMoreCycles();
  assert.equal(page.data.cycles.length, 201);
  assert.equal(page.data.cycles[0].id, 'last');
  assert.equal(page.data.cycles[0].canAccept, true);
  assert.equal(page.data.cycleNotes['old-1'], '仍保留的草稿');
  assert.ok(calls.some(call => call.url.includes('skip=200&limit=200')));
});
