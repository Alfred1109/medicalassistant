const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const projectRoot = path.resolve(__dirname, '..');
const apiPath = path.join(projectRoot, 'miniprogram/services/api.js');

function loadPage(relativePath, { session, respond, upload, accessToken, wxStub = {}, pages = [] }) {
  let definition;
  const calls = [];
  const api = {
    getSession: () => typeof session === 'function' ? session() : session,
    getAccessToken: () => accessToken,
    request: async (url, options = {}) => {
      calls.push({ url, options });
      return respond ? respond(url, options, calls.length) : undefined;
    },
    uploadFile: async (url, filePath, name, progress) => upload ? upload(url, filePath, name, progress)
      : ({ id: 'a'.repeat(32), content_type: 'video/mp4', name: 'training.mp4' }),
  };
  const previousPage = global.Page;
  const previousWx = global.wx;
  const previousGetPages = global.getCurrentPages;
  global.Page = (page) => { definition = page; };
  global.wx = {
    showToast() {},
    showModal() {},
    stopPullDownRefresh() {},
    navigateTo() {},
    navigateBack() {},
    ...wxStub,
  };
  global.getCurrentPages = () => pages;
  require.cache[apiPath] = { id: apiPath, filename: apiPath, loaded: true, exports: api };
  const pagePath = path.join(projectRoot, 'miniprogram', relativePath);
  delete require.cache[pagePath];
  require(pagePath);
  delete require.cache[apiPath];
  global.Page = previousPage;
  global.wx = previousWx;
  global.getCurrentPages = previousGetPages;
  const instance = {
    data: structuredClone(definition.data || {}),
    setData(patch, callback) { Object.assign(this.data, patch); callback?.(); },
  };
  Object.keys(definition).forEach((key) => {
    if (typeof definition[key] === 'function') instance[key] = definition[key];
  });
  return { page: instance, calls };
}

const patientSession = (id = 'patient-1', sessionId = 1) => ({
  user: { id, role: 'patient' }, role: 'patient', identityConfirmed: true, sessionId,
});

test('patient confirms or proposes a follow-up time without replacing the scheduled appointment', async () => {
  const id = 'a'.repeat(24);
  const scheduled = '2999-01-01T01:00:00Z';
  const status = 'scheduled';
  const { page, calls } = loadPage('pages/patient/followups/index.js', {
    session: patientSession(),
    respond: (url, options) => {
      if (url.endsWith('/' + id)) return { id, status, scheduled_date: scheduled, mutation_version: 3 };
      const data = options.data;
      return { id, status, scheduled_date: scheduled, mutation_version: data.expected_version + 1,
        appointment_response: { state: data.response, original_date: scheduled, proposed_date: data.proposed_date, reason: data.reason } };
    },
  });
  const choose = { currentTarget: { dataset: { id } } };
  page.onLoad({ followupId: id });
  await page.loadFollowups();
  await page.confirmAppointment(choose);
  assert.equal(calls.at(-1).options.data.expected_version, 3);
  assert.equal(page.data.followups[0].appointmentReply.label, '已确认参加');
  page.openAppointmentRequest(choose);
  page.onProposedDate({ detail: { value: '2999-01-02' } });
  page.onProposedTime({ detail: { value: '09:00' } });
  page.onReplyReason({ detail: { value: '当日有其他安排' } });
  await page.sendAppointmentRequest();
  assert.equal(calls.at(-1).options.data.proposed_date, '2999-01-02T01:00:00.000Z');
  assert.equal(calls.at(-1).options.data.expected_version, 4);
  assert.equal(page.data.followups[0].scheduled_date, scheduled);
  assert.equal(page.data.followups[0].appointmentReply.label, '改期申请待处理');
  assert.equal(page.data.followups[0].canRequest, false);
});

test('patient education accepts assignment progress and feedback while plan guidance can retry independently', async () => {
  const course = {
    id: 'course', assignment_id: 'course-assignment', completed_count: 0, lesson_count: 1,
    lessons: [{ id: 'lesson', done: false, media: [] }],
  };
  const material = { assignment_id: 'material-assignment', status: 'assigned', title: '材料', feedback: '' };
  let planAttempts = 0;
  const { page, calls } = loadPage('pages/patient/education/index.js', {
    session: patientSession(),
    respond: (url, options) => {
      if (url === '/clinical/education') return { materials: [material], courses: [course] };
      if (url.startsWith('/rehabilitation/publications/my-plans')) {
        if (++planAttempts === 1) throw new Error('方案请求失败');
        return { items: [{ id: 'plan', content: { patient_instructions: '方案指导' } }], total: 1 };
      }
      if (url.endsWith('/read')) return { id: 'material-assignment', status: 'read', feedback: options.data.feedback };
      if (url.endsWith('/complete')) return { ...course, completed_count: 1, lessons: [{ ...course.lessons[0], done: true }] };
      throw new Error('unexpected request');
    },
  });
  await page.onShow();
  assert.equal(page.data.error, '方案请求失败');
  assert.equal(page.data.assignedError, '');
  assert.equal(page.data.courses[0].completed_count, 0);
  assert.equal(page.data.courses[0].nextLesson, 'lesson');
  page.selectLesson({ currentTarget: { dataset: { courseId: 'course-assignment', lessonId: 'lesson' } } });
  assert.equal(page.data.openLessonId, 'lesson');
  const materialEvent = { currentTarget: { dataset: { id: 'material-assignment' } }, detail: { value: '  想了解课时安排  ' } };
  page.onFeedback(materialEvent);
  await page.submitFeedback(materialEvent);
  await page.completeLesson({ currentTarget: { dataset: { id: 'course-assignment', lessonId: 'lesson' } } });
  assert.deepEqual(calls.filter(call => call.options.method === 'POST').map(call => [call.url, call.options.data]), [
    ['/clinical/education/assignments/material-assignment/read', { feedback: '想了解课时安排' }],
    ['/clinical/education/courses/assignments/course-assignment/lessons/lesson/complete', undefined],
  ]);
  assert.equal(page.data.materials[0].status, 'read');
  assert.equal(page.data.courses[0].nextLesson, '');
  assert.equal(page.data.courses[0].completed_count, 1);
  assert.equal(page.data.error, '方案请求失败');
  await page.loadEducation(true);
  assert.deepEqual(page.data.plans.map(plan => plan.id), ['plan']);
  assert.equal(page.data.courses[0].completed_count, 1);
});

test('patient education clears old protected media on session turnover and keeps new guidance', async () => {
  let session = patientSession();
  let download;
  let aborted = false;
  const removed = [];
  const { page } = loadPage('pages/patient/education/index.js', {
    session: () => session, accessToken: 'fake-test-token',
    respond: url => {
      if (url === '/clinical/education') {
        if (session.sessionId === 2) throw new Error('宣教暂不可用');
        return { materials: [], courses: [{ assignment_id: 'assignment', lessons: [{ id: 'lesson', media: [{ id: 'media' }] }] }] };
      }
      return { items: [{ id: `plan-${session.sessionId}`, content: { patient_instructions: '方案指导' } }], total: 1 };
    },
  });
  const previousWx = global.wx;
  global.wx = {
    downloadFile(options) { download = options; return { abort() { aborted = true; } }; },
    getFileSystemManager() { return { unlink({ filePath }) { removed.push(filePath); } }; },
  };
  try {
    await page.onShow();
    const pending = page.loadMedia({ currentTarget: { dataset: { id: 'media' } } });
    assert.match(download.url, /\/clinical\/education\/media\/media$/);
    assert.equal(download.header.Authorization, 'Bearer fake-test-token');
    assert.doesNotMatch(download.url, /fake-test-token/);
    session = patientSession('patient-2', 2);
    await page.onShow();
    assert.equal(aborted, true);
    download.success({ statusCode: 200, tempFilePath: '/private/old-session-media' });
    await pending;
    assert.deepEqual(removed, ['/private/old-session-media']);
    assert.deepEqual(page.data.mediaFiles, {});
    assert.deepEqual(page.data.courses, []);
    assert.deepEqual(page.data.plans.map(plan => plan.id), ['plan-2']);
    assert.equal(page.data.assignedError, '宣教暂不可用');
    assert.equal(page.data.error, '');
  } finally { global.wx = previousWx; }
});

test('patient questionnaire list only requests own assigned tasks and discards previous-session results', async () => {
  let current = patientSession('patient-1', 1), finish;
  const result = new Promise(resolve => { finish = resolve; });
  const { page, calls } = loadPage('pages/patient/questionnaires/index.js', {
    session: () => current, respond: () => result,
  });
  page.onLoad(); page.onShow();
  assert.equal(calls[0].url, '/integrations/forms/patient-self/tasks?skip=0&limit=50');
  current = patientSession('patient-1', 2);
  finish({ items: [{ id: 'old-task', status: 'assigned' }], total: 1 });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(page.data.items, []);
});

test('returning from an embedded patient questionnaire verifies that exact task and updates the visible row', async () => {
  const taskId = '0123456789abcdef01234567';
  const task = { id: taskId, status: 'active' };
  const baseUrl = require('../miniprogram/config').apiBaseUrl;
  const { page, calls } = loadPage('pages/patient/questionnaires/index.js', {
    session: patientSession(),
    respond: (url, options) => {
      if (options.method === 'POST') {
        return { taskId, webviewUrl: baseUrl + '/integrations/forms/patient-self/launch-bridge/local-test' };
      }
      if (url.endsWith(taskId)) return { ...task, status: 'submitted' };
      return { items: [task], total: 1 };
    },
  });
  const nav = [];
  const previousWx = global.wx;
  global.wx = { navigateTo: ({ url }) => nav.push(url) };
  try {
    page.onLoad();
    await page.onShow();
    await page.launch({ currentTarget: { dataset: { id: taskId } } });
    assert.match(nav[0], /questionnaires\/webview\/index/);
    await page.onShow();
    assert.equal(calls.at(-1).url, '/integrations/forms/patient-self/tasks/' + taskId);
    assert.equal(page.data.items[0].statusLabel, '已提交，待核实');
    assert.equal(page.data.items[0].canLaunch, false);
  } finally { global.wx = previousWx; }
});

test('patient questionnaire filters before pagination and keeps the returned submission receipt visible', async () => {
  const taskId = '5'.repeat(24);
  const task = { id: taskId, status: 'active' };
  let taskSubmitted = false;
  const { page, calls } = loadPage('pages/patient/questionnaires/index.js', {
    session: patientSession(),
    respond(url) {
      if (url.endsWith(taskId)) {
        taskSubmitted = true;
        return { ...task, status: 'submitted', submittedAt: '2026-11-20T10:00:00Z' };
      }
      if (taskSubmitted) return { items: [], total: 0 };
      const params = new URL('https://care.example' + url).searchParams;
      return params.get('skip') === '1' ? { items: [{ id: 'older', status: 'assigned' }], total: 2 }
        : { items: [task], total: 2 };
    },
  });
  page.onLoad();
  await page.onShow();
  await page.selectStatus({ currentTarget: { dataset: { status: 'pending' } } });
  await page.loadMore();
  assert.match(calls[1].url, /skip=0&limit=50&status_group=pending/);
  assert.match(calls[2].url, /skip=1&limit=50&status_group=pending/);
  await page.refreshTask(taskId);
  assert.match(calls[4].url, /skip=0&limit=50&status_group=pending/);
  assert.equal(page.data.items.length, 0);
  assert.equal(page.data.recentTask.receipt.taskId, taskId);
  assert.equal(page.data.recentTask.receipt.timeLabel, '系统记录提交');
  assert.ok(page.data.recentTask.receipt.submittedAt);
});

test('feedback retry preserves the original submission identity and time after a timeout', async () => {
  let posts = 0;
  const session = patientSession();
  const { page, calls } = loadPage('pages/patient/plan-detail/index.js', {
    session,
    respond: async (url, options) => {
      if (options.method === 'POST' && ++posts === 1) throw new Error('网络超时');
      return options.method === 'POST' ? { created: false } : { items: [], total: 0 };
    },
  });
  page.data.planId = 'plan';
  page.data.plan = { version_id: 'v1', items: [{ item_id: 'i1' }] };
  page.data.feelings = '完成训练';
  const previousWx = global.wx;
  global.wx = { showToast() {} };
  try { await page.submitFeedback(); await page.submitFeedback(); }
  finally { global.wx = previousWx; }
  const bodies = calls.filter(call => call.options.method === 'POST').map(call => call.options.data);
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0], bodies[1]);
  assert.equal(page.data.feelings, '');
});

test('feedback history supports more than one page', async () => {
  const { page, calls } = loadPage('pages/patient/plan-detail/index.js', {
    session: patientSession(),
    respond: async url => url.includes('skip=0')
      ? { items: Array.from({ length: 100 }, (_, id) => ({ id })), total: 101 }
      : { items: [{ id: 100 }], total: 101 },
  });
  page.data.planId = 'plan'; page.data.plan = { version_id: 'v1', items: [] };
  await page.loadFeedback(); await page.loadMoreFeedback();
  assert.match(calls[1].url, /skip=100/);
  assert.equal(page.data.feedback.length, 101);
  assert.equal(page.data.feedbackHasMore, false);
});

test('exercise feedback uploads a selected video before submission and reuses it on retry', async () => {
  const session = patientSession();
  let uploads = 0, posts = 0;
  const { page, calls } = loadPage('pages/patient/plan-detail/index.js', {
    session,
    upload: async (url, filePath) => { uploads += 1; assert.match(url, /patient-feedback\/media$/); assert.equal(filePath, '/tmp/training.mp4'); return { id: 'b'.repeat(32), content_type: 'video/mp4', name: 'training.mp4' }; },
    respond: async (url, options) => {
      if (options.method === 'POST') { posts += 1; if (posts === 1) throw new Error('network timeout'); return { created: true, pose_binding_pending: true }; }
      return { items: [], total: 0 };
    },
  });
  page.data.planId = '0123456789abcdef01234567';
  page.data.plan = { version_id: 'v1', items: [{ item_id: 'i1', intervention_type: 'exercise' }] };
  page.data.selectedVideoPath = '/tmp/training.mp4'; page.data.selectedVideoName = 'training.mp4';
  page.data.feelings = '完成训练';
  const previousWx = global.wx; global.wx = { showToast() {} };
  try { await page.submitFeedback(); await page.submitFeedback(); } finally { global.wx = previousWx; }
  assert.equal(uploads, 1);
  const body = calls.filter(call => call.options.method === 'POST').map(call => call.options.data);
  assert.equal(body.length, 2);
  assert.deepEqual(body[0], body[1]);
  assert.deepEqual(body[0].media_ids, ['b'.repeat(32)]);
  assert.equal(page.data.receiptPosePending, true);
  assert.equal(page.data.feedbackSent, true);
});

test('exercise completed feedback cannot be submitted without a video', async () => {
  let posts = 0;
  const { page } = loadPage('pages/patient/plan-detail/index.js', {
    session: patientSession(), respond: async () => { posts += 1; return {}; },
  });
  page.data.planId = '0123456789abcdef01234567';
  page.data.plan = { version_id: 'v1', items: [{ item_id: 'i1', intervention_type: 'exercise' }] };
  page.data.feelings = '完成训练';
  const previousWx = global.wx; global.wx = { showToast() {} };
  try { await page.submitFeedback(); } finally { global.wx = previousWx; }
  assert.equal(posts, 0);
});

test('published questionnaire items open their own task and never enter execution feedback', async () => {
  let current = patientSession('patient-1', 1), publicationReads = 0;
  const taskId = 'ABCDEF0123456789ABCDEF01';
  const { page, calls } = loadPage('pages/patient/plan-detail/index.js', {
    session: () => current,
    respond: async (url, options) => {
      if (url.startsWith('/rehabilitation/publications/my-plans/')) {
        publicationReads += 1;
        return publicationReads === 1 ? {
          version_id: 'v1', items: [
            { item_id: 'questionnaire-item', name: '训练前问卷', intervention_type: 'questionnaire', questionnaire_task_id: taskId, questionnaire_status: 'active', questionnaire_phase: 'before_training' },
            { item_id: 'exercise-item', name: '呼吸训练', intervention_type: 'exercise' },
          ],
        } : {
          version_id: 'v2', items: [
            { item_id: 'questionnaire-only', name: '训练后问卷', intervention_type: 'questionnaire', questionnaire_task_id: '0123456789abcdef01234567', questionnaire_status: 'submitted', questionnaire_phase: 'after_training' },
          ],
        };
      }
      if (url.endsWith('/training-cycles')) return { items: [], total: 0 };
      if (url.includes('/patient-feedback?')) return { items: [], total: 0 };
      return { created: true };
    },
  });
  page.data.planId = '0123456789abcdef01234567';
  await page.loadPlan(current);
  assert.equal(page.data.plan.items[0].questionnaireStatusLabel, '填写中');
  assert.equal(page.data.plan.items[0].questionnairePhaseLabel, '训练前');
  assert.deepEqual(page.data.feedbackItems.map(item => item.item_id), ['exercise-item']);
  const previousWx = global.wx;
  global.wx = { navigateTo: ({ url }) => { page.openedUrl = url; }, showToast() {} };
  page.openQuestionnaire({ currentTarget: { dataset: { index: '0' } } });
  assert.equal(page.openedUrl, `/pages/patient/questionnaires/index?task_id=${taskId.toLowerCase()}`);

  page.data.selectedItemIndex = 0;
  page.data.selectedStatusIndex = 2;
  page.data.feelings = '完成情况';
  await page.submitFeedback();
  const feedbackPost = calls.find(call => call.options.method === 'POST' && call.url.endsWith('/patient-feedback'));
  assert.equal(feedbackPost.options.data.prescription_item_id, 'exercise-item');

  current = patientSession('patient-1', 2);
  page.data.selectedItemIndex = 8;
  page._pendingFeedback = { fingerprint: 'old-session' };
  await page.loadPlan(current);
  assert.equal(page.data.plan.version_id, 'v2');
  assert.equal(page.data.selectedItemIndex, 0);
  assert.deepEqual(page.data.feedbackItems, [], 'questionnaire-only plans have no execution feedback options');
  assert.equal(page._pendingFeedback, null);
  const postsBefore = calls.filter(call => call.options.method === 'POST' && call.url.endsWith('/patient-feedback')).length;
  await page.submitFeedback();
  assert.equal(calls.filter(call => call.options.method === 'POST' && call.url.endsWith('/patient-feedback')).length, postsBefore);
  global.wx = previousWx;
});

test('returned training feedback accepts a video supplement and sends the review request', async () => {
  const calls = [];
  const session = patientSession();
  const id = '1123456789abcdef01234567';
  const { page } = loadPage('pages/patient/plan-detail/index.js', {
    session,
    upload: async () => ({ id: 'c'.repeat(32), content_type: 'video/mp4', name: 'extra.mp4' }),
    respond: async (url, options) => {
      calls.push({ url, options });
      return options.method === 'POST'
        ? { created: true, pose_binding_pending: true, feedback: { id, clinical_review: { status: 'pending' } } }
        : { items: [], total: 0 };
    },
  });
  page.data.planId = '0123456789abcdef01234567';
  page.data.plan = { version_id: 'v1', items: [] };
  page.data.supplementRows = [{ id, canSupplement: true, clinical_review: { status: 'return_for_supplement', note: '请补拍完整动作' }, supplementNote: '已按要求补拍', supplementVideoPath: '/tmp/extra.mp4' }];
  const previousWx = global.wx;
  global.wx = { showToast() {} };
  try { await page.submitSupplement({ currentTarget: { dataset: { id } } }); }
  finally { global.wx = previousWx; }
  const submission = calls.find(call => call.options.method === 'POST');
  assert.match(submission.url, /patient-feedback\/1123456789abcdef01234567\/supplements$/);
  assert.deepEqual(submission.options.data.media_ids, ['c'.repeat(32)]);
  assert.equal(submission.options.data.note, '已按要求补拍');
  assert.equal(page.data.supplementPosePending, true);
  assert.deepEqual(page.data.supplementRows, []);
});

test('patient home opens the exact training supplement and the plan focuses it even outside the first history page', async () => {
  const planId = '0123456789abcdef01234567';
  const feedbackId = '1123456789abcdef01234567';
  const todo = { id: 'training-supplement:' + feedbackId, type: 'training_supplement', plan_id: planId, feedback_id: feedbackId };
  const home = loadPage('pages/patient/home/index.js', {
    session: patientSession(),
    respond: (url) => url === '/patients/todo-center?routine=true' ? { items: [todo], source_errors: [] }
      : url.includes('my-plans') ? { items: [], total: 0 } : [],
  });
  const details = loadPage('pages/patient/plan-detail/index.js', {
    session: patientSession(),
    respond: (url) => {
      if (url.includes('my-plans')) return { id: planId, version_id: 'v1', items: [] };
      if (url.includes('feedback_id=')) return { items: [{ id: feedbackId, version_id: 'v1', execution_status: 'partial',
        intervention_type: 'exercise', clinical_review: { status: 'return_for_supplement' } }], total: 1 };
      return { items: [], total: 0 };
    },
  });
  const previousWx = global.wx;
  const opened = [];
  const scrolls = [];
  global.wx = { navigateTo: ({ url }) => opened.push(url), pageScrollTo: ({ selector }) => scrolls.push(selector) };
  try {
    await home.page.onShow();
    assert.equal(home.page.data.nextTodo.actionLabel, '去补交训练材料');
    home.page.openTodo({ currentTarget: { dataset: { id: todo.id } } });
    assert.equal(opened[0], `/pages/patient/plan-detail/index?plan_id=${planId}&feedback_id=${feedbackId}`);
    details.page.onLoad({ plan_id: planId, feedback_id: feedbackId });
    await details.page.loadPlan();
    assert.deepEqual(scrolls, ['#supplement-' + feedbackId]);
    assert.equal(details.page.data.supplementRows[0].id, feedbackId);
    assert.equal(details.page.data.feedbackSkip, 0);
    details.page.onSupplementNoteInput({ currentTarget: { dataset: { id: feedbackId } }, detail: { value: '已录入补交说明' } });
    await details.page.loadPlan();
    assert.equal(details.page.data.supplementRows[0].supplementNote, '已录入补交说明', 'a filtered deep link can remain pinned on refresh without changing either offset');
  } finally { global.wx = previousWx; }
});

test('normal plan entry pages older returns independently of history and preserves unsent inputs after a supplement', async () => {
  const planId = '0123456789abcdef01234567';
  const item = { item_id: 'training-item', intervention_type: 'exercise' };
  const history = Array.from({ length: 105 }, (_, index) => ({ id: `history-${index}`, version_id: 'v1',
    execution_status: 'completed', prescription_item_id: item.item_id, clinical_review: { status: 'verified' } }));
  const returned = Array.from({ length: 21 }, (_, index) => ({ id: `older-${index}`, version_id: 'previous',
    execution_status: 'partial', intervention_type: 'exercise', clinical_review: { status: 'return_for_supplement', revision: 2 } }));
  let failSupplements = false;
  const { page, calls } = loadPage('pages/patient/plan-detail/index.js', {
    session: patientSession(),
    respond(url, options) {
      if (url.includes('/my-plans/')) return { id: planId, version_id: 'v1', items: [item] };
      if (url.endsWith('/training-cycles')) return { items: [], total: 0 };
      if (options.method === 'POST') {
        assert.match(url, /\/older-0\/supplements$/);
        const feedback = returned.shift();
        return { created: true, feedback: { ...feedback, clinical_review: { status: 'pending', revision: 3 } } };
      }
      const query = new URL(url, 'https://system.test').searchParams;
      const isSupplement = query.has('review_status');
      if (isSupplement && failSupplements) throw new Error('待补交暂时不可用');
      const source = isSupplement ? returned : history;
      const skip = Number(query.get('skip'));
      const limit = Number(query.get('limit'));
      return { items: source.slice(skip, skip + limit), total: source.length };
    },
  });
  const previousWx = global.wx;
  global.wx = { showToast() {} };
  try {
    page.onLoad({ plan_id: planId });
    await page.onShow();
    assert.equal(page.data.plan.items[0].typeLabel, '运动');
    assert.equal(page.data.feedbackSkip, 100);
    assert.equal(page.data.supplementRows[0].id, 'older-0', 'older returned items appear on the normal plan detail');
    assert.equal(page.data.supplementRows.length, 20);
    assert.equal(page.data.supplementHasMore, true);
    assert.ok(calls.some(call => call.url.includes('review_status=return_for_supplement')));
    await page.loadMoreFeedback();
    await page.loadMoreSupplements();
    assert.equal(page.data.feedbackSkip, 105);
    assert.equal(page.data.supplementRows.at(-1).id, 'older-20');
    page.onSupplementNoteInput({ currentTarget: { dataset: { id: 'older-20' } }, detail: { value: '保留此条草稿' } });
    page.updateSupplementRow('older-0', { supplementNote: '已重新拍摄', supplementVideoPath: '/tmp/test.mp4' });
    await page.submitSupplement({ currentTarget: { dataset: { id: 'older-0' } } });
    assert.equal(page.data.supplementRows.some(row => row.id === 'older-0'), false);
    assert.equal(page.data.supplementRows.at(-1).supplementNote, '保留此条草稿');
    assert.equal(page.data.feedbackSkip, 105, 'supplement updates do not reset history pagination');
    failSupplements = true;
    await page.retrySupplements();
    assert.equal(page.data.supplementsError, '待补交暂时不可用');
    assert.equal(page.data.feedbackError, '');
    assert.equal(page.data.supplementRows.at(-1).supplementNote, '保留此条草稿');
    failSupplements = false;
    returned.length = 0;
    await page.retrySupplements();
    assert.equal(page.data.supplementsError, '');
    assert.deepEqual(page.data.supplementRows, []);
    assert.equal(page.data.feedbackSkip, 105);
  } finally { global.wx = previousWx; }
});

test('patient plan reads cycle status and discards cycles from a previous login session', async () => {
  let current = patientSession('patient-1', 1), finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const { page, calls } = loadPage('pages/patient/plan-detail/index.js', {
    session: () => current, respond: () => pending,
  });
  page.data.planId = '0123456789abcdef01234567';
  const loading = page.loadTrainingCycles(current);
  assert.equal(calls[0].url, '/rehabilitation/plans/0123456789abcdef01234567/training-cycles');
  current = patientSession('patient-1', 2);
  finish({ items: [{ id: 'cycle-1', status: 'accepted', acceptance: { status: 'accepted', note: '周期完成', accepted_at: '2026-01-01T00:00:00Z' }, feedback_count: 2, verified_count: 2, pending_reviews_count: 0 }], total: 1 });
  await loading;
  assert.deepEqual(page.data.trainingCycles, []);
});

test('published plan records open history directly and show only a cycle that covers the current clinic date', async () => {
  const planId = '0123456789abcdef01234567';
  const plan = { id: planId, version_id: 'b'.repeat(24), items: [{item_id:'one',intervention_type:'exercise'}], content: { name: '测试方案' } };
  const today = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const cycles = [
    { id: 'past', status: 'accepted', start_date: '2000-01-01', end_date: '2000-02-01' },
    { id: 'current', start_date: today, end_date: today, pending_reviews_count: 2 },
    { id: 'future', start_date: '2300-01-01', end_date: '2300-02-01' },
  ];
  const list = loadPage('pages/patient/plans/index.js', {
    session: patientSession(), respond: async () => ({ items: [{...plan,id:"old",completion:{note:"done"}},plan], total: 2 }),
  });
  const detail = loadPage('pages/patient/plan-detail/index.js', {
    session: patientSession(),
    respond(url) {
      if (url.includes('/my-plans/')) return plan;
      if (url.endsWith('/training-cycles')) return { items: cycles, total: cycles.length };
      return { items: [], total: 0 };
    },
  });
  const opened = [], scrolled = [];
  const previousWx = global.wx;
  global.wx = { navigateTo: ({ url }) => opened.push(url), pageScrollTo: ({ selector }) => scrolled.push(selector) };
  try {
    list.page.onShow();
    await new Promise(setImmediate);
    assert.deepEqual(list.page.data.plans.map(p => [p.section,p.canTrain]), [['当前方案',true],['历史方案',false]]);
    list.page.openPlan({ currentTarget: { dataset: { id: planId, view: 'feedback' } } });
    assert.equal(opened.pop(), '/pages/patient/plan-detail/index?plan_id=' + planId + '&view=feedback');
    list.page.openPlan({ currentTarget: { dataset: { id: 'unknown', view: 'history' } } });
    list.page.openPlan({ currentTarget: { dataset: { id: planId, view: 'history' } } });
    assert.deepEqual(opened, [`/pages/patient/plan-detail/index?plan_id=${planId}&view=history`]);
    detail.page.onLoad({ plan_id: planId, view: 'history' });
    await detail.page.onShow();
    assert.deepEqual(scrolled, ['#execution-history']);
    assert.equal(detail.page.data.currentTrainingCycle.id, 'current');
    assert.equal(detail.page.data.trainingCycles.length, 3);
    assert.equal(detail.page.data.acceptedCount, 1);
    assert.equal(detail.page.data.plan.canAsk, true);
  } finally { global.wx = previousWx; }
});

test('training feedback reports upload progress and then the separate submission stage', async () => {
  let finishUpload, finishSubmission;
  const uploading = new Promise(resolve => { finishUpload = resolve; });
  const submitting = new Promise(resolve => { finishSubmission = resolve; });
  const { page, calls } = loadPage('pages/patient/plan-detail/index.js', {
    session: patientSession(),
    upload(_url, _path, _name, progress) { progress(42); return uploading; },
    respond(_url, options) { return options.method === 'POST' ? submitting : { items: [], total: 0 }; },
  });
  page.data.planId = '0123456789abcdef01234567';
  page.data.plan = { version_id: 'v1', items: [{ item_id: 'exercise', intervention_type: 'exercise' }] };
  page.data.feelings = '已按方案执行';
  page.data.selectedVideoPath = '/tmp/training.mp4';
  const previousWx = global.wx;
  global.wx = { showToast() {} };
  try {
    const flow = page.submitFeedback();
    assert.equal(page.data.submitPhase, 'uploading');
    assert.equal(page.data.uploadProgress, 42);
    assert.equal(calls.length, 0);
    finishUpload({ id: 'a'.repeat(32), content_type: 'video/mp4' });
    await new Promise(setImmediate);
    assert.equal(page.data.submitPhase, 'submitting');
    assert.deepEqual(calls[0].options.data.media_ids, ['a'.repeat(32)]);
    finishSubmission({ created: true });
    await flow;
    assert.equal(page.data.submitting, false);
    assert.equal(page.data.submitPhase, '');
  } finally { global.wx = previousWx; }
});

test('a withdrawn publication clears the cached prescription and cannot open its feedback history', async () => {
  const planId = '0123456789abcdef01234567';
  let withdrawn = false;
  const { page, calls } = loadPage('pages/patient/plan-detail/index.js', {
    session: patientSession(),
    respond(url) {
      if (url.includes('/my-plans/')) {
        if (withdrawn) throw Object.assign(new Error('该康复方案已停止展示'), { statusCode: 404 });
        return { id: planId, version_id: 'v1', items: [{ item_id: 'training', intervention_type: 'exercise' }] };
      }
      return { items: [], total: 0 };
    },
  });
  page.onLoad({ plan_id: planId });
  await page.onShow();
  assert.equal(page.data.feedbackItems.length, 1);
  withdrawn = true;
  const requestCount = calls.length;
  await page.retryPlan();
  assert.equal(calls.length, requestCount + 1);
  assert.equal(page.data.plan, null);
  assert.equal(page.data.feedbackItems.length, 0);
  assert.equal(page.data.feedback.length, 0);
  assert.match(page.data.error, /停止展示/);
});

test('video verification state is shown only for completed exercise feedback', async () => {
  const { page } = loadPage('pages/patient/plan-detail/index.js', {
    session: patientSession(),
    respond: async () => ({ items: [
      { id: 'exercise-feedback', version_id: 'v1', prescription_item_id: 'exercise-item', execution_status: 'completed', clinical_review: { status: 'pending', note: '' } },
      { id: 'diet-feedback', version_id: 'v1', prescription_item_id: 'diet-item', execution_status: 'completed', clinical_review: { status: 'pending', note: '' } },
      { id: 'not-done-exercise', version_id: 'v1', prescription_item_id: 'exercise-item', execution_status: 'not_done', clinical_review: { status: 'pending', note: '' } },
      { id: 'old-exercise-feedback', version_id: 'old-version', intervention_type: 'exercise', prescription_item_id: 'old-item', execution_status: 'partial', clinical_review: { status: 'return_for_supplement', note: '请补充' } },
      { id: 'old-unknown-feedback', version_id: 'old-version', prescription_item_id: 'exercise-item', execution_status: 'completed', clinical_review: { status: 'pending', note: '' } },
    ], total: 3 }),
  });
  page.data.planId = '0123456789abcdef01234567';
  page.data.plan = { version_id: 'v1', items: [
    { item_id: 'exercise-item', intervention_type: 'exercise' },
    { item_id: 'diet-item', intervention_type: 'diet' },
  ] };
  await page.loadFeedback();
  assert.equal(page.data.feedback[0].needsTrainingReview, true);
  assert.equal(page.data.feedback[0].reviewStatusLabel, '待医护核验');
  assert.equal(page.data.feedback[1].needsTrainingReview, false);
  assert.equal(page.data.feedback[1].reviewStatusLabel, '');
  assert.equal(page.data.feedback[2].needsTrainingReview, false);
  assert.equal(page.data.feedback[3].needsTrainingReview, true, 'historical feedback uses its API intervention type');
  assert.equal(page.data.feedback[3].reviewStatusLabel, '请补充材料');
  assert.equal(page.data.feedback[4].needsTrainingReview, false, 'never infer an old version type from current plan items');
});

test('patient pages load canonical self-scoped health records and follow-ups with more-page offsets', async () => {
  const recordRows = Array.from({ length: 100 }, (_, index) => ({ id: `record-${index}` }));
  let recordPage = 0;
  const records = loadPage('pages/patient/records/index.js', {
    session: patientSession(),
    respond: async (url) => {
      if (url === '/health-records/patient-context') return { patient_id: 'clinical-patient-1' };
      if (url.includes('skip=0')) { recordPage += 1; return recordRows; }
      return [{ id: 'record-100' }];
    },
  });
  await records.page.loadRecords(true);
  assert.match(records.calls[1].url, /patient_id=clinical-patient-1&skip=0&limit=100/);
  assert.equal(records.page.data.hasMore, true);
  await records.page.loadMore();
  assert.match(records.calls[3].url, /skip=100&limit=100/);
  assert.equal(records.page.data.records.length, 101);

  const followupRows = Array.from({ length: 100 }, (_, index) => ({ id: `followup-${index}`, status: 'scheduled' }));
  const followups = loadPage('pages/patient/followups/index.js', {
    session: patientSession(),
    respond: async (url) => {
      if (url === '/health-records/patient-context') return { patient_id: 'clinical-patient-1' };
      return url.includes('skip=0') ? followupRows : [{ id: 'followup-100', status: 'scheduled' }];
    },
  });
  await followups.page.loadFollowups(true);
  await followups.page.loadMore();
  assert.match(followups.calls[3].url, /skip=100&limit=100/);
  assert.equal(followups.page.data.followups.length, 101);
});

test('published-plan list follows total pagination and clears data on same-user session replacement', async () => {
  const firstPage = Array.from({ length: 100 }, (_, index) => ({ id: `plan-${index}` }));
  const plans = loadPage('pages/patient/plans/index.js', {
    session: patientSession('same-patient', 1),
    respond: async (url) => url.includes('skip=0')
      ? { items: firstPage, total: 101 }
      : { items: [{ id: 'plan-100' }], total: 101 },
  });
  await plans.page.loadPlans(true);
  assert.equal(plans.page.data.hasMore, true);
  await plans.page.loadMore();
  assert.match(plans.calls[1].url, /skip=100&limit=100/);
  assert.equal(plans.page.data.plans.length, 101);

  const newSession = patientSession('same-patient', 2);
  const refresh = loadPage('pages/patient/plans/index.js', {
    session: newSession,
    respond: async () => ({ items: [], total: 0 }),
  });
  refresh.page.data.plans = [{ id: 'old-session-secret' }];
  refresh.page._sessionKey = 'same-patient|1';
  refresh.page.onShow();
  assert.deepEqual(refresh.page.data.plans, []);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(refresh.page.data.plans.length, 0);
});

test('late patient response from previous same-account session is discarded', async () => {
  let currentSession = patientSession('same-patient', 11);
  let resolveRequest;
  const plans = loadPage('pages/patient/plans/index.js', {
    session: () => currentSession,
    respond: () => new Promise((resolve) => { resolveRequest = resolve; }),
  });
  const pending = plans.page.loadPlans(true);
  currentSession = patientSession('same-patient', 12);
  resolveRequest({ items: [{ id: 'old-session-plan' }], total: 1 });
  await pending;
  assert.deepEqual(plans.page.data.plans, []);
  assert.match(plans.page.data.error, /登录状态已变化/);
});

test('consent list resolves patient context and confirmation gates signature before re-reading', async () => {
  const list = loadPage('pages/patient/consents/index.js', {
    session: patientSession(),
    respond: async (url) => url === '/health-records/patient-context'
      ? { patient_id: 'clinical-patient-1' }
      : { documents: [{ id: 'consent-1', title: '治疗说明', body: '全文', status: 'pending' }] },
  });
  await list.page.loadDocuments();
  assert.equal(list.calls[1].url, '/consent/documents?patient_id=clinical-patient-1');
  assert.equal(list.page.data.documents[0].status_label, '待阅读与回应');

  let modal;
  const listPage = { loadDocuments: async () => { listPage.reloaded = true; } };
  let submitPromise;
  const detail = loadPage('pages/patient/consent-detail/index.js', {
    session: patientSession(),
    respond: async (url, options) => {
      if (options.method === 'POST') return { status: 'signed' };
      return { id: 'consent-1', title: '治疗说明', body: '请完整阅读', status: 'signed', signed_name: '张某' };
    },
    wxStub: { showModal: (options) => { modal = options; } },
    pages: [{}, listPage, {}],
  });
  detail.page.data.documentId = 'consent-1';
  detail.page.data.document = { id: 'consent-1', title: '治疗说明', body: '请完整阅读', status: 'pending' };
  detail.page.data.signedName = '张某';
  const originalSubmit = detail.page.submitDecision.bind(detail.page);
  detail.page.submitDecision = (...args) => { submitPromise = originalSubmit(...args); return submitPromise; };
  global.wx = { showModal: (options) => { modal = options; }, showToast() {} };
  global.getCurrentPages = () => [{}, listPage, {}];
  detail.page.confirmAccept();
  assert.equal(detail.calls.length, 0, 'must not write before modal confirmation');
  assert.match(modal.content, /已阅读/);
  await modal.success({ confirm: true });
  await submitPromise;
  assert.equal(detail.calls[0].url, '/consent/documents/consent-1/signature');
  assert.equal(detail.calls[0].options.data.accepted, true);
  assert.equal(detail.calls[1].url, '/consent/documents/consent-1');
  assert.equal(detail.page.data.document.status, 'signed');
  assert.equal(listPage.reloaded, true);
  delete global.wx;
  delete global.getCurrentPages;
});

test('patient home prioritizes the next todo and the current published plan while retaining partial todo results', async () => {
  const navigation = [];
  const { page, calls } = loadPage('pages/patient/home/index.js', {
    session: patientSession(),
    wxStub: { navigateTo: ({ url }) => navigation.push(url) },
    respond: async (url) => {
      if (url === '/patients/todo-center?routine=true') return {
        items: [{ id: 'questionnaire:0123456789abcdef01234567', type: 'questionnaire', title: '出院随访问卷', description: '请在本周完成' },
          {id:'diary', type:'diary', title:'日常记录'}, {id:'intake', type:'intake', title:'完善资料'}],
        source_errors: ['consents_unavailable'],
      };
      if (url.startsWith('/rehabilitation/publications/my-plans')) return { total: 6, items: [{ id: 'plan-1', version_id: 'a'.repeat(24), content: { name: '膝关节训练', goal: '改善活动度' }, items: [{ item_id: 'exercise-1' }] }] };
      return {};
    },
  });
  page.onShow();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.map(call => call.url), [
    '/patients/todo-center?routine=true', '/rehabilitation/publications/my-plans?skip=0&limit=5', '/health-records/followups/upcoming?days=7',
  ]);
  assert.equal(page.data.todos[0].title, '出院随访问卷');
  assert.equal(page.data.assigned.length, 1);
  assert.equal(page.data.assigned[0].type, 'questionnaire');
  assert.equal(page.data.todos.length, 3);
  assert.match(page.data.todoWarning, /以下为目前已加载的事项/);
  assert.equal(page.data.plans[0].content.name, '膝关节训练');
  assert.equal(page.data.plans[0].canAsk, true);
  assert.equal(page.data.plansTotal, 6);

  const previousWx = global.wx;
  global.wx = { navigateTo: ({ url }) => navigation.push(url), showToast() {} };
  try {
    page.openTodo({ currentTarget: { dataset: { id: page.data.todos[0].id } } });
    page.openPlan({ currentTarget: { dataset: { id: 'plan-1' } } });
    page.openCapture();
    for (const key of ['assistant', 'education', 'messages']) {
      page.openSection({ currentTarget: { dataset: { key } } });
    }
  } finally { global.wx = previousWx; }
  assert.equal(navigation[0], '/pages/patient/questionnaires/index?task_id=0123456789abcdef01234567');
  assert.equal(navigation[1], '/pages/patient/plan-detail/index?plan_id=plan-1');
  assert.equal(navigation[2], '/pages/capture/index/index');
  assert.deepEqual(navigation.slice(3), [
    '/pages/patient/assistant/index', '/pages/patient/education/index', '/pages/messages/index/index',
  ]);
});

test('patient home routes a completed plan to its history instead of the feedback form', async () => {
  const navigation = [];
  const { page } = loadPage('pages/patient/home/index.js', {
    session: patientSession(),
    respond: async (url) => {
      if (url.startsWith('/rehabilitation/publications/my-plans')) return { total: 1, items: [{
        id: 'plan-1', content: { name: '阶段康复方案' },
        items: [{ intervention_type: 'exercise' }],
        completion: { completed_at: '2026-12-02T02:00:00Z' },
      }] };
      if (url === '/patients/todo-center?routine=true') return { items: [], source_errors: [] };
      return [];
    },
  });
  await page.onShow();
  assert.match(page.data.plans[0].completionDate, /^2026-12-0[12] \d{2}:\d{2}$/);
  const previousWx = global.wx;
  global.wx = { navigateTo: ({ url }) => navigation.push(url) };
  try {
    page.openPlan({ currentTarget: { dataset: { id: 'plan-1', view: 'feedback' } } });
  } finally { global.wx = previousWx; }
  assert.deepEqual(navigation, ['/pages/patient/plan-detail/index?plan_id=plan-1']);
});

test('full task view shows the canonical to-do feed and upcoming follow-up', async () => {
  const { page, calls } = loadPage('pages/patient/home/index.js', {
    session: patientSession(), respond: async url => url.includes('todo-center')
      ? { items: [], source_errors: [] }
      : [{ id: '123456789abcdef012345678', follow_up_type: 'phone', scheduled_date: '2026-12-02T02:00:00Z' }],
  });
  page.onLoad({ view: 'tasks' });
  page.onShow();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.todoLoaded, true);
  assert.deepEqual(calls.map(call => call.url), ['/patients/todo-center?routine=true', '/health-records/followups/upcoming?days=7']);
  assert.equal(page.data.nextFollowup.title, '电话随访');
});

test('follow-up status tabs query each category and retain the all-records route', async () => {
  const { page, calls } = loadPage('pages/patient/followups/index.js', {
    session: patientSession(), respond: async url => url === '/health-records/patient-context' ? { patient_id: 'patient-1' } : [],
  });
  await page.loadFollowups(true);
  await page.selectFilter({ currentTarget: { dataset: { filter: 'pending' } } });
  assert.match(calls.at(-1).url, /status=scheduled/);
  assert.match(calls.at(-1).url, /status=awaiting_fill/);
  await page.selectFilter({ currentTarget: { dataset: { filter: 'completed' } } });
  assert.match(calls.at(-1).url, /status=completed/);
  await page.selectFilter({ currentTarget: { dataset: { filter: 'all' } } });
  assert.doesNotMatch(calls.at(-1).url, /&status=/);
});

test('patient ECG shortcuts open their selected task only for the current account', async () => {
  let session = patientSession();
  const { page: home } = loadPage('pages/patient/home/index.js', {
    session: () => session,
    respond: url => url.includes('todo-center') ? { items: [], source_errors: [] } : url.includes('my-plans') ? { items: [] } : [],
  });
  const { page: records } = loadPage('pages/patient/records/index.js', {
    session: () => session,
    respond: () => { throw new Error('档案服务暂不可用'); },
  });
  const navigate = [];
  const previousWx = global.wx;
  global.wx = { navigateTo: ({ url }) => navigate.push(url) };
  const ecg = { currentTarget: { dataset: { view: 'ecg-history' } } };
  try {
    await home.onShow();
    records.onShow();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(records.data.patientAccess, true);
    assert.equal(records.data.error, '档案服务暂不可用');
    home.openCapture();
    home.openCapture(ecg);
    records.openDeviceHistory(ecg);
    records.openDeviceHistory();
    records.openSavedEcg();
    session = patientSession('another-patient', 2);
    home.openCapture(ecg);
    records.openDeviceHistory(ecg);
    records.openSavedEcg();
  } finally { global.wx = previousWx; }
  assert.deepEqual(navigate, [
    '/pages/capture/index/index',
    '/pages/capture/index/index',
    '/pages/capture/index/index?intent=ecg-history',
    '/pages/capture/index/index?view=saved',
    '/pages/capture/ecg/index',
  ]);
});

test('patient home surfaces todo failures for retry and leaves other sections independent', async () => {
  let todoRequests = 0;
  const { page, calls } = loadPage('pages/patient/home/index.js', {
    session: patientSession(),
    respond: async (url) => {
      if (url === '/patients/todo-center?routine=true' && todoRequests++ === 0) throw new Error('服务暂不可用');
      if (url === '/patients/todo-center?routine=true') return { items: [], source_errors: [] };
      if (url.startsWith('/rehabilitation/publications/my-plans')) return { items: [] };
      return {};
    },
  });
  page.onShow();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(page.data.todoError, /服务暂不可用/);
  assert.equal(page.data.plansLoaded, true);
  page.retryBlock({ currentTarget: { dataset: { block: 'todos' } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.todoError, '');
  assert.equal(page.data.todoLoaded, true);
  assert.equal(calls.filter(call => call.url === '/patients/todo-center?routine=true').length, 2);
});

test('patient home ignores stale section results after switching accounts', async () => {
  let current = patientSession('patient-1', 1);
  let finishFirstSession;
  const firstSession = new Promise(resolve => { finishFirstSession = resolve; });
  const { page } = loadPage('pages/patient/home/index.js', {
    session: () => current,
    respond: async (url) => {
      const owner = current.user.id;
      if (owner === 'patient-1') await firstSession;
      if (url === '/patients/todo-center?routine=true') return { items: [{ id: owner }], source_errors: [] };
      return { items: [{ id: owner }], total: 1 };
    },
  });
  page.onShow();
  current = patientSession('patient-2', 2);
  page.onShow();
  await new Promise(resolve => setImmediate(resolve));
  finishFirstSession();
  await new Promise(resolve => setImmediate(resolve));
  for (const section of ['todos', 'plans']) assert.equal(page.data[section][0].id, 'patient-2');
  assert.equal(page.data.plansError, '');
});

test('patient assistant reuses an interrupted turn and drops replies after account change', async () => {
  let session = patientSession();
  let sends = 0;
  let finish;
  const {page, calls} = loadPage('pages/patient/assistant/index.js', {
    session: () => session,
    respond: (url, opts) => {
      if (!opts.method) return { messages: [], next_before: null };
      if (++sends === 1) throw Error('timeout');
      return new Promise(resolve => { finish = resolve; });
    },
  });
  const saved = global.wx;
  global.wx = { getRandomValues: ({length,success}) => success({randomValues: new Uint8Array(length).fill(7)}) };
  try {
    page.onLoad({version:'a'.repeat(24)});
    await page.onShow();
    page.input({detail:{value:'安排在哪一天？'}});
    await page.send();
    assert.equal(page.data.error, 'timeout');
    const reply = page.send();
    assert.deepEqual(calls[1].options.data, calls[2].options.data);
    assert.equal(calls[1].options.data.plan_version_id, 'a'.repeat(24));
    session = patientSession('different-patient',2);
    await page.onShow();
    finish({messages:[{id:'old',role:'assistant',content:'old reply'}]});
    await reply;
    assert.deepEqual(page.data.messages, []);
    assert.equal(page.data.version, '');
    assert.equal(page.data.draft, '');
  } finally { global.wx = saved; }
});

test('assistant shortcuts stay available during service failure and reject a stale patient session', async () => {
  let session = patientSession();
  const { page } = loadPage('pages/patient/assistant/index.js', {
    session: () => session,
    respond: () => { throw new Error('服务暂不可用'); },
  });
  const previousWx = global.wx;
  const opened = [];
  global.wx = { navigateTo: ({ url }) => opened.push(url) };
  try {
    page.onLoad({});
    await page.onShow();
    const choose = key => page.openShortcut({ currentTarget: { dataset: { key } } });
    choose('education');
    choose('ecg');
    choose('doctor');
    session = patientSession('another-patient', 2);
    choose('ecg');
    assert.deepEqual(opened, ['/pages/patient/education/index',
      '/pages/capture/index/index?intent=ecg-history', '/pages/messages/index/index']);
  } finally { global.wx = previousWx; }
});

test('patient home sets the native page title for the home and todo views', () => {
  const { page } = loadPage('pages/patient/home/index.js', { session: patientSession() });
  const titles = [];
  const previousWx = global.wx;
  global.wx = { setNavigationBarTitle: ({ title }) => titles.push(title) };
  try {
    page.onLoad({});
    page.onLoad({ view: 'tasks' });
    assert.deepEqual(titles, ['康复', '待办']);
  } finally { global.wx = previousWx; }
});

test('home prioritizes active plans and signals active plans beyond the preview', async () => {
  const done = { id: 'done', completion: { completed_at: '2026-12-01T00:00:00Z' } };
  const result = { total: 4, status_counts: { active: 3 }, items: [done, { id: 'a' }, { id: 'b' }, { id: 'c' }] };
  const { page } = loadPage('pages/patient/home/index.js', {
    session: patientSession(), respond: async url => url.includes('my-plans') ? result : { items: [] },
  });
  await page.onShow();
  assert.deepEqual(Array.from(page.data.plans, item => item.id), ['a', 'b']);
  assert.match(page.data.planHint, /另有 1 份/);
  result.items = Array.from({ length: 5 }, (_, i) => ({ ...done, id: String(i) }));
  result.total = 8;
  await page.loadPlans();
  assert.equal(page.data.plans.length, 0);
  assert.match(page.data.planHint, /另有 3 份/);
});

test('a late home plan response cannot replace a newer refresh', async () => {
  let finish;
  const older = new Promise(resolve => { finish = resolve; });
  const { page } = loadPage('pages/patient/home/index.js', {
    session: patientSession(), respond: (_, __, n) => n === 1 ? older : { items: [{ id: 'new' }] },
  });
  const previous = page.loadPlans();
  await page.loadPlans();
  finish({ items: [{ id: 'old' }] });
  await previous;
  assert.equal(page.data.plans[0].id, 'new');
  assert.equal(page.data.plansLoading, false);
});

test('only newest patient todo response can publish items, errors or loading state', async () => {
  const pending = [];
  const {page} = loadPage('pages/patient/home/index.js', {session:patientSession(),
    respond: () => new Promise((resolve,reject) => pending.push({resolve,reject}))});
  const old = page.loadTodos(), newer = page.loadTodos(), latest = page.loadTodos();
  pending[1].reject(Error('old')); await newer;
  assert.equal(page.data.todoLoading,true);
  assert.equal(page.data.todoError,'');
  pending[2].resolve({items:[],source_errors:[]}); await latest;
  pending[0].resolve({items:[{id:'stale'}],source_errors:[]}); await old;
  assert.equal(page.data.todos.length,0);
  const stale = page.loadTodos(), fresh = page.loadTodos();
  pending[4].reject(Error('new')); await fresh;
  pending[3].resolve({items:[],source_errors:[]}); await stale;
  assert.equal(page.data.todoError,'new');
});

test('a visit is an appointment, not a to-do; pending, unavailable and empty are distinct', async () => {
  let resolve;
  const {page} = loadPage('pages/patient/home/index.js', {session:patientSession(),
    respond: url => url.includes('/upcoming') ? new Promise(done => { resolve = done; }) : {items:[],total:0,source_errors:[]}});
  const initial = page.onShow();
  assert.equal(page.data.followupLoading,true);
  resolve([null]); await initial;
  assert.equal(page.data.followupLoading,false);
  assert.ok(page.data.followupError);
  const retry = page.loadUpcomingFollowup(patientSession());
  resolve([]); await retry;
  assert.equal(page.data.nextFollowup,null);
  assert.equal(page.data.followupError,'');
  const reload = page.onShow();
  resolve([{id:'c'.repeat(24),scheduled_date:'2026-12-13T02:00:00Z',follow_up_type:'phone'}]);
  await reload;
  assert.equal(page.data.todos.length,0);
  assert.equal(page.data.nextFollowup.title,'电话随访');
});

test('mixed prescriptions keep each exercise draft, media and retry identifier with its own item only', async () => {
  const session = patientSession();
  let version = 'v1';
  const {page} = loadPage('pages/patient/plan-detail/index.js', {
    session,
    respond: url => url.includes('/my-plans/') ? {
      id: 'plan', version_id: version, content: {name:'示例方案'}, items: [
        {item_id:'diet',intervention_type:'diet'}, {item_id:'q',intervention_type:'questionnaire'},
        {item_id:'first',intervention_type:'exercise'}, {item_id:'second',intervention_type:'exercise'},
      ],
    } : {items:[], total:0},
  });
  const wx = global.wx;
  const scroll = [];
  global.wx = {pageScrollTo: options => scroll.push(options.selector)};
  try {
    page.onLoad({plan_id:'plan',view:'feedback'});
    await page.onShow();
    assert.equal(page.data.feedbackItems[page.data.selectedItemIndex].item_id, 'first');
    assert.equal(scroll.at(-1), '#execution-feedback');
    page.locateExercise({currentTarget:{dataset:{index:3}}});
    assert.equal(scroll.at(-1), '#instruction-3');
    assert.equal(page.data.selectedItemIndex, 2);
    page.selectFeedbackItem(1);
    page.setData({feelings:'第一项', selectedStatusIndex:1, selectedVideoPath:'first.mp4'});
    const attempt = page._pendingFeedback = { fingerprint:'first' };
    page.openItemFeedback({currentTarget:{dataset:{index:2}}});
    assert.equal(page.data.feelings, '');
    assert.equal(page.data.selectedVideoPath, '');
    assert.equal(page.data.selectedStatusIndex, 0);
    assert.equal(page._pendingFeedback, null);
    page.setData({feelings:'第二项'});
    page.selectFeedbackItem(1);
    assert.equal(page.data.feelings, '第一项');
    assert.equal(page.data.selectedVideoPath, 'first.mp4');
    assert.equal(page.data.selectedStatusIndex, 1);
    assert.equal(page._pendingFeedback, attempt);
    version = 'v2';
    await page.onShow();
    assert.equal(page.data.feelings,'');
    assert.equal(page._pendingFeedback,null);
    page.selectFeedbackItem(2);
    assert.equal(page.data.feelings,'');
  } finally { global.wx = wx; }
});

test('assistant suggestions only prepare a question and cannot replace a draft or cross sessions', async () => {
  let session = patientSession();
  const {page,calls} = loadPage('pages/patient/assistant/index.js', {
    session: () => session, respond: () => ({messages:[],next_before:null}),
  });
  page.onLoad({version:'c'.repeat(24)});
  await page.onShow();
  const pick = index => page.prepareQuestion({currentTarget:{dataset:{index}}});
  pick(1);
  assert.equal(page.data.draft,page.data.questions[1]);
  pick(0);
  assert.equal(page.data.draft,page.data.questions[1]);
  session = patientSession('another',2);
  await page.onShow();
  pick(0);
  assert.equal(page.data.draft,'');
  assert.equal(calls.some(call => call.options.method === 'POST'),false);
});

test('Discover uses registered patient destinations without loading health data and rejects a stale identity', async () => {
  let current = patientSession();
  const {page, calls} = loadPage('pages/patient/home/index.js', {session: () => current});
  const registered = require('../miniprogram/app.json').pages;
  const previous = global.wx, opened = [];
  global.wx = { navigateTo: ({url}) => opened.push(url) };
  try {
    page.onLoad({view:'discover'});
    await page.onShow();
    assert.equal(page.data.discover, true);
    assert.equal(calls.length, 0);
    const open = key => page.openSection({currentTarget:{dataset:{key}}});
    const tools = page.data.toolGroups.flatMap(group => group.tools);
    assert.equal(tools.length, 15);
    for (const [value,key] of [['打卡','plans'],['执行记录','plans'],['补交','tasks'],['AI','assistant']]) {
      page.searchTools({detail:{value}});
      assert.deepEqual(page.data.filteredGroups.flatMap(group=>group.tools.map(tool=>tool.key)),[key]);
    }
    page.searchTools({detail:{value:'不存在'}});
    assert.equal(page.data.filteredGroups.length,0);
    page.clearToolSearch();
    assert.equal(page.data.filteredGroups,null);
    assert.equal(calls.length,0);
    for (const {key} of tools) {
      assert.ok(require('node:fs').existsSync(path.join(projectRoot,'miniprogram/pages/patient/home/icons',key+'.svg')));
      open(key);
      assert.ok(registered.includes(opened.at(-1).slice(1).split('?')[0]), key);
    }
    assert.equal(new Set(opened).size, tools.length);
    assert.ok(opened.includes('/pages/messages/index/index?view=notifications'));
    assert.ok(opened.includes('/pages/profile/index/index?view=devices'));
    current = patientSession('another');
    open('reports');
    assert.equal(opened.length, tools.length);
  } finally { global.wx = previous; }
});

test('meal recognition is a draft, edits invalidate estimates and retries preserve the meal event', async () => {
  const session = patientSession();
  const plan = { version_id: 'b'.repeat(24), items: [
    { item_id: 'c'.repeat(24), intervention_type: 'diet', name: '午餐' },
    { item_id: 'd'.repeat(24), intervention_type: 'exercise', name: '练习' },
  ] };
  let uploads = 0;
  const saved = [];
  const estimate = { kcal: 400, protein_g: 20, fat_g: 12, carbs_g: 53 };
  const { page } = loadPage('pages/patient/plan-detail/index.js', {
    session,
    respond(url, options) {
      if (url.includes('my-plans/')) return plan;
      if (options.method === 'POST') {
        saved.push(structuredClone(options.data));
        if (saved.length === 1) throw new Error('retry');
      }
      return { items: [], total: 0 };
    },
    upload(url) {
      if (url.endsWith('/meal-draft')) return { food_and_portions: '示例一份', estimate };
      uploads++;
      return { id: 'e'.repeat(32), content_type: 'image/jpeg' };
    },
  });
  const prev = global.wx;
  global.wx = { showToast() {}, chooseMedia({success}) { success({tempFiles:[{tempFilePath:'demo.jpg',size:1024}]}); } };
  try {
    page.onLoad({ plan_id: 'a'.repeat(24) });
    await page.onShow();
    page.selectFeedbackItem(0);
    page.onMealType({detail:{value:1}});
    page.chooseMealPhoto();
    await page.recognizeMeal();
    await page.submitFeedback();
    assert.equal(saved.length, 0);
    page.acceptMeal();
    page.onFood({detail:{value:'修改后半份'}});
    assert.equal(page.data.meal.draft, null);
    page.selectFeedbackItem(1);
    assert.equal(page.data.meal.photo, '');
    page.selectFeedbackItem(0);
    assert.equal(page.data.meal.food, '修改后半份');
    await page.recognizeMeal();
    page.acceptMeal();
    await page.submitFeedback();
    await page.submitFeedback();
    assert.equal(uploads, 1);
    assert.equal(saved.length, 2);
    assert.deepEqual(saved[1], saved[0]);
    assert.deepEqual(saved[0].diet_log, {meal_type:'lunch',food_and_portions:'示例一份',estimate,estimate_confirmed:true});
    assert.equal(page.data.meal.photo, '');
  } finally { global.wx = prev; }
});

test('training capture stays local and cannot cross a plan revision, item or login', () => {
  let current = patientSession();
  const { page, calls } = loadPage('pages/patient/plan-detail/index.js', { session: () => current });
  page._planSessionKey = 'patient-1|1';
  page.setData({ plan: {version_id:'v1'}, feedbackItems: [{ item_id:'a', intervention_type:'exercise' },
    { item_id:'b', intervention_type:'exercise' }], selectedVideoPath:'old.mp4' });
  const accept = () => page.acceptRecording({ detail:{path:'new.mp4'} });
  page.openRecorder();
  page.closeRecorder();
  accept();
  assert.equal(page.data.selectedVideoPath, 'old.mp4');
  page.openRecorder();
  page.data.plan.version_id = 'v2';
  accept();
  assert.equal(page.data.selectedVideoPath, 'old.mp4');
  page.openRecorder();
  page.data.selectedItemIndex = 1;
  accept();
  assert.equal(page.data.selectedVideoPath, 'old.mp4');
  page.openRecorder();
  current = patientSession('patient-1', 2);
  accept();
  assert.equal(page.data.selectedVideoPath, 'old.mp4');
  current = patientSession();
  page.openRecorder();
  accept();
  assert.equal(page.data.selectedVideoPath, 'new.mp4');
  assert.equal(calls.length, 0);
});

test('training preview is local; skipping sends only the reason and allows another training', async t => {
  const oldWx = global.wx;
  t.after(() => { global.wx = oldWx; });
  let preview, uploads = 0;
  global.wx = { previewMedia({sources}) { preview = sources; }, showToast() {} };
  const { page, calls } = loadPage('pages/patient/plan-detail/index.js', {
    session: patientSession(),
    upload: async () => { uploads++; },
    respond: async () => ({items:[], total:0}),
  });
  page._planSessionKey = 'patient-1|1';
  page.setData({ planId:'p', plan:{version_id:'v1',items:[{item_id:'a',intervention_type:'exercise'}]},
    selectedVideoPath:'local.mp4',selectedVideoName:'训练录像' });
  page.previewTraining();
  assert.deepEqual(preview,[{url:'local.mp4',type:'video'}]);
  assert.equal(calls.length,0);
  page.pickTrainingStatus({currentTarget:{dataset:{index:2}}});
  page.onFeelingsInput({detail:{value:'临时有事'}});
  page.pickTrainingStatus({currentTarget:{dataset:{index:1}}});
  assert.equal(page.data.feelings,'');
  page.onFeelingsInput({detail:{value:'完成两组'}});
  page.pickTrainingStatus({currentTarget:{dataset:{index:2}}});
  assert.equal(page.data.feelings,'临时有事');
  await page.submitFeedback();
  const submission = calls.find(call => call.options.method === 'POST').options.data;
  assert.equal(submission.execution_status,'not_done');
  assert.equal(submission.feelings,'临时有事');
  assert.deepEqual(submission.media_ids,[]);
  assert.equal(uploads,0);
  assert.equal(page.data.feedbackSent,true);
  assert.equal(page.data.trainingResult,'not_done');
  page.restartTraining();
  assert.equal(page.data.feedbackSent,false);
  assert.equal(page.data.selectedVideoPath,'');
});

test('invalid upload leaves the training ready for correction, not marked submitted', async t => {
  const oldWx = global.wx;
  t.after(() => { global.wx = oldWx; });
  global.wx = { showToast() {} };
  const { page, calls } = loadPage('pages/patient/plan-detail/index.js', {
    session: patientSession(), upload: async () => ({ id: 'bad', content_type: 'image/jpeg' }),
  });
  page.setData({ planId:'p', plan:{version_id:'v1',items:[{item_id:'a',intervention_type:'exercise'}]},
    selectedVideoPath:'local.mp4', feelings:'手臂有些酸', selectedStatusIndex:1 });
  await page.submitFeedback();
  assert.match(page.data.submitError, /附件上传结果无效/);
  assert.equal(page.data.selectedVideoPath,'local.mp4');
  assert.equal(page.data.feelings,'手臂有些酸');
  assert.equal(page.data.submitting,false);
  assert.ok(!page.data.feedbackSent);
  assert.equal(calls.length,0);
});

test('plan drawers isolate drafts and records by item and version, then offer the next item', async t => {
  const previousWx = global.wx;
  t.after(() => { global.wx = previousWx; });
  const { page } = loadPage('pages/patient/plan-detail/index.js', {
    session: patientSession(),
    respond: async url => url.includes('/my-plans/') ? {
      id: 'p', version_id: 'v1', content: {}, items: [
        { item_id: 'a', intervention_type: 'exercise' },
        { item_id: 'q', intervention_type: 'questionnaire' },
        { item_id: 'b', intervention_type: 'exercise' },
      ],
    } : url.includes('patient-feedback?skip=') ? { items: [
      { id: 'old', version_id: 'v0', prescription_item_id: 'a', execution_status: 'not_done' },
      { id: 'now', version_id: 'v1', prescription_item_id: 'b', execution_status: 'not_done' },
    ], total: 2 } : { items: [], total: 0 },
  });
  global.wx = { pageScrollTo() {}, showToast() {} };
  page.onLoad({ plan_id: 'p' });
  await page.onShow();
  assert.equal(page.data.expandedId, '');
  assert.equal(page.data.latestRows[0], undefined);
  assert.equal(page.data.latestRows[2], 1);
  const toggle = index => page.toggleDrawer({ currentTarget: { dataset: { index } } });
  toggle(0);
  page.setData({ feelings: '本次未训练', selectedStatusIndex: 2 });
  toggle(1);
  assert.equal(page.data.expandedId, 'q');
  toggle(2);
  assert.equal(page.data.feelings, '');
  toggle(0);
  assert.equal(page.data.feelings, '本次未训练');
  toggle(0);
  assert.equal(page.data.expandedId, '');
  toggle(0);
  await page.submitFeedback();
  assert.equal(page.data.expandedId, '');
  assert.equal(page.data.receiptId, 'a');
  assert.equal(page.data.nextIndex, 1);
  toggle(page.data.nextIndex);
  assert.equal(page.data.expandedId, 'q');
});

test('journal opens separately, scopes filters to the plan and sends no question automatically', async t => {
  const original = global.wx;
  t.after(() => { global.wx = original; });
  let navigation;
  global.wx = { navigateTo(options) { navigation = options; }, pageScrollTo() {} };
  const version = 'a'.repeat(24);
  const { page, calls } = loadPage('pages/patient/plan-detail/index.js', {
    session: patientSession(),
    respond: async url => url.includes('/my-plans/') ? {
      id: 'p', version_id: version, content: {}, items: [
        { item_id: 'a', name: '坐站训练', intervention_type: 'exercise' },
      ],
    } : { items: [], total: 0 },
  });
  page.onLoad({ plan_id: 'p' });
  await page.onShow();
  page.goToHistory();
  assert.equal(navigation.url, '/pages/patient/plan-detail/index?plan_id=p&view=history');
  page.askAction({ currentTarget: { dataset: { index: 0 } } });
  assert.equal(navigation.url, '/pages/patient/assistant/index?version=' + version);
  const {page: assistant} = loadPage('pages/patient/assistant/index.js', { session: patientSession() });
  let receive;
  assistant.getOpenerEventChannel = () => ({ on(key, fn) { receive = fn; } });
  assistant.onLoad({version});
  navigation.success({eventChannel:{emit(key, data){receive(data);}}});
  assert.match(assistant.data.draft,/坐站训练/);
  page.onLoad({ plan_id: 'p', view: 'history' });
  await page.onShow();
  assert.ok(page.data.journal);
  for (const [field,value] of [['day','2026-11-02'],['category',1]]) {
    await page.filterJournal({currentTarget:{dataset:{field}},detail:{value}});
  }
  assert.match(calls.at(-1).url,/skip=0&limit=20&journal=true&day=2026-11-02&category=exercise/);
  assert.ok(calls.every(call=>!call.options.method || call.options.method === 'GET'));
});

test('plan list formats API timestamps locally without shifting calendar-only dates', async () => {
  const start = '2026-12-24T21:53:08.329000Z';
  const {page} = loadPage('pages/patient/plans/index.js', {
    session: patientSession('test-patient', 1),
    respond: () => ({items: [{id: 'plan', content: {start_date: start, end_date: '2027-01-07'}}], total: 1}),
  });
  await page.loadPlans(true);
  const plan = page.data.plans[0];
  assert.equal(plan.startLabel, new Date(start).getDate() === 25 ? '2026-12-25' : '2026-12-24');
  assert.equal(plan.endLabel, '2027-01-07');
  assert.equal(plan.content.start_date, start);
});

test('patient routine suggestions route only known types and never auto-open a web page', async () => {
  const navigation = [], dialogs = [], toasts = [];
  const { page } = loadPage('pages/patient/home/index.js', {
    session: patientSession(),
    respond: url => url.includes('todo-center') ? { items: [
      { id: 'intake', type: 'intake', title: '补充入组资料' },
      { id: 'diary:2026-12-26', type: 'diary', title: '今日记录' },
      { id: 'diary:bad', type: 'diary' },
    ], source_errors: [], care_stage: 'awaiting_plan' } : url.includes('my-plans') ? { items: [], total: 0 } : [],
  });
  await page.onShow();
  assert.equal(page.data.nextTodo.isSuggestion, true);
  assert.equal(page.data.hasDiarySuggestion, true);
  assert.equal(page.data.careStage, '');
  const previous = global.wx;
  global.wx = { navigateTo: ({ url }) => navigation.push(url), showModal: value => dialogs.push(value), showToast: value => toasts.push(value) };
  try {
    for (const id of ['intake', 'diary:2026-12-26', 'diary:bad']) page.openTodo({ currentTarget: { dataset: { id } } });
    const diary = { currentTarget: { dataset: { key: 'daily-records' } } };
    page.openSection(diary);
    page.setData({ discover: true });
    page.openSection(diary);
  } finally { global.wx = previous; }
  assert.match(dialogs[0].content, /浏览器/);
  assert.equal(dialogs[0].showCancel, false);
  assert.deepEqual(navigation, [
    '/pages/patient/daily-records/index?action=today',
    '/pages/patient/daily-records/index?action=today',
    '/pages/patient/daily-records/index',
  ]);
  assert.equal(toasts.length, 1);
});

test('intake handoff copies only the configured patient form on confirmation', async () => {
  const copies = [], dialogs = [];
  let session = patientSession();
  const { page } = loadPage('pages/patient/home/index.js', { session: () => session,
    respond: url => url.includes('todo-center') ? {items:[{id:'intake',type:'intake',href:'https://untrusted.test/'}],source_errors:[]}
      : url.includes('my-plans') ? {items:[],total:0} : [] });
  await page.onShow();
  const previous = global.wx;
  global.wx = { showModal: modal => dialogs.push(modal), setClipboardData: ({data}) => copies.push(data) };
  try {
    const open = () => page.openTodo({ currentTarget: { dataset: { id: 'intake' } } });
    open();
    assert.equal(copies.length, 0);
    dialogs[0].success({confirm:false});
    assert.equal(copies.length, 0);
    open();
    dialogs[1].success({confirm:true});
    assert.deepEqual(copies, [require('../miniprogram/config').apiBaseUrl.replace(/\/api\/?$/, '') + '/app/patient/clinical?action=intake']);
    open();
    session = patientSession('other');
    dialogs[2].success({confirm:true});
    assert.equal(copies.length, 1);
  } finally { global.wx = previous; }
});

test('patient home shows only recognised care stages and links completed plan report with matching context', async () => {
  const id = 'a'.repeat(24), navigated = [];
  const { page } = loadPage('pages/patient/home/index.js', { session: patientSession(),
    respond: url => url.includes('todo-center') ? { items: [], source_errors: [], care_stage: 'awaiting_assessment', outcome_plan_id: id, outcome_report_id: 'a'.repeat(64) }
      : url.includes('my-plans') ? { items: [{ id, content: {}, items: [], completion: {} }], total: 1 } : [] });
  await page.onShow();
  assert.equal(page.data.careStage, '资料已核对，等待初评');
  assert.equal(page.data.outcomePlanId, id);
  const previous = global.wx;
  global.wx = { navigateTo: ({ url }) => navigated.push(url) };
  try { page.openPlanReport({ currentTarget: { dataset: { id } } }); } finally { global.wx = previous; }
  assert.deepEqual(navigated, [`/pages/patient/reports/index?view=rehab&plan_id=${id}&outcome_id=${'a'.repeat(64)}`]);
});

test('patient task view opens only the reported outcome without loading a second plan list', async () => {
  const id = 'b'.repeat(24), report = 'e'.repeat(64), navigated = [];
  const { page, calls } = loadPage('pages/patient/home/index.js', { session: patientSession(),
    respond: url => url.includes('todo-center') ? {items:[],source_errors:[],outcome_plan_id:id,outcome_report_id:report} : [] });
  page.onLoad({view:'tasks'});
  await page.onShow();
  assert.equal(calls.some(call => call.url.includes('my-plans')),false);
  const previous = global.wx;
  global.wx = {navigateTo: ({url}) => navigated.push(url)};
  try {
    const open = id => page.openPlanReport({currentTarget:{dataset:{id}}});
    open('a'.repeat(24));
    open(id);
    page.setData({outcomeReportId:''});
    open(id);
    assert.deepEqual(navigated,[`/pages/patient/reports/index?view=rehab&plan_id=${id}&outcome_id=${report}`]);
  } finally { global.wx = previous; }
});

test('timed training separates videos, preserves an uncertain receipt and resumes the remaining slot', async () => {
  const planId = 'a'.repeat(24), itemId = 'c'.repeat(24);
  const times = ['2026-12-30T09:00','2026-12-30T15:00'];
  const todo = { id:'scheduled-training:' + planId, type:'scheduled_training', plan_id:planId };
  const home = loadPage('pages/patient/home/index.js', { session:patientSession(),
    respond:url=>url.includes('todo-center') ? {items:[todo],source_errors:[]} : {items:[],total:0} });
  const posts = [], uploads = [];
  const { page } = loadPage('pages/patient/plan-detail/index.js', {
    session:patientSession(), upload:async (_,file) => {
      uploads.push(file);
      return {id:'b'.repeat(32), content_type:'video/mp4', name:'training.mp4'};
    },
    respond:(url,opts) => {
      if (url.includes('my-plans')) return { id:planId, version_id:'v1',
        items:[{item_id:itemId, intervention_type:'exercise', name:'步行', training_slots:times}],
        training_today:{items:times.map((slot,i)=>({slot,item_id:itemId,status:i && posts.length===2?'submitted':'pending'}))} };
      if (opts.method === 'POST') {
        posts.push(opts.data);
        return posts.length === 1 ? {} : { feedback:{...opts.data,plan_id:planId} };
      }
      return {items:[],total:0};
    },
  });
  const prior = global.wx;
  const opened = [];
  global.wx = {showToast(){},navigateTo:({url})=>opened.push(url),pageScrollTo(){}};
  try {
    await home.page.onShow();
    home.page.openTodo({currentTarget:{dataset:{id:todo.id}}});
    assert.equal(opened[0], '/pages/patient/plan-detail/index?plan_id='+planId+'&view=feedback');
    page.onLoad({plan_id:planId,view:'feedback'});
    await page.loadPlan();
    page.setData({feelings:'上午',selectedVideoPath:'morning.mp4'});
    page.chooseTrainingSlot({detail:{value:1}});
    assert.equal(page.data.selectedVideoPath,'');
    page.setData({feelings:'下午',selectedVideoPath:'afternoon.mp4'});
    await page.submitFeedback();
    assert.match(page.data.submitError,/未收到匹配/);
    assert.equal(page.data.selectedVideoPath,'afternoon.mp4');
    await page.submitFeedback();
    assert.deepEqual(uploads,['afternoon.mp4']);
    assert.equal(posts.length,2);
    assert.equal(posts[0].training_slot,times[1]);
    assert.equal(posts[0].event_id,posts[1].event_id);
    assert.equal(page.data.selectedVideoPath,'morning.mp4');
    assert.equal(page.data.slotChoices[itemId],times[0]);
  } finally { global.wx = prior; }
});

test('withdrawn plans show the exact historical opinion read-only, forbidden plans stay closed', async () => {
  const id = 'f'.repeat(24), planId = 'a'.repeat(24);
  for (const statusCode of [403,404]) {
    const {page,calls} = loadPage('pages/patient/plan-detail/index.js', { session:patientSession(),
      respond:url=>{
        if (url.includes('my-plans')) throw Object.assign(new Error('不可用'),{statusCode});
        if (url.includes('feedback_id=')) return {items:[{id,plan_id:planId,intervention_type:'exercise',execution_status:'completed',
          clinical_review:{status:'verified',revision:3,note:'本次指导'},
          review_history:[{status:'return_for_supplement',revision:1,note:'上次指导'}]}]};
        return {read:true};
      } });
    const prior=global.wx;
    global.wx={pageScrollTo(){}};
    try {
      page.onLoad({plan_id:planId,feedback_id:id,revision:'1'});
      await page.loadPlan();
      assert.equal(page.data.plan,null);
      if (statusCode===403) assert.equal(calls.length,1);
      else {
        assert.equal(page.data.guided.clinical_review.note,'上次指导');
        assert.equal(page.data.guided.canSupplement,false);
        assert.ok(calls.at(-1).url.endsWith('/reviews/1/read'));
        await page.retryPlan();
        assert.equal(page.data.guided.clinical_review.note,'上次指导');
        await page.onShow();
        assert.equal(page.data.guided.clinical_review.note,'上次指导');
      }
    } finally { global.wx=prior; }
  }
});

test('project consent refuses mismatched documents and receipts and clears names on revoked retry', async () => {
  const session=patientSession();
  const valid={id:'paper',title:'随访同意书',body:'演示正文',version:'v1',status:'signed',signed_name:'演示',sync_status:'pending'};
  let response=valid;
  const {page}=loadPage('pages/patient/consent-detail/index.js',{session,respond:async url=>{
    if(url.endsWith('/sync'))throw Object.assign(Error('gone'),{statusCode:404});
    return response;
  }});
  page.onLoad({document_id:'paper'});
  page.onShow();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(page.data.signedName,'演示');
  await page.retrySync();
  assert.equal(page.data.document,null);
  assert.equal(page.data.signedName,'');
  for(const mismatch of [{id:'wrong'},{version:'other'},{sync_status:'synced'},{sync_status:'synced',receipt_id:' '}]) {
    response={...valid,...mismatch};
    await page.loadDocument();
    assert.equal(page.data.document,null);
  }
  response={...valid,sync_status:'synced',receipt_id:'demo-1'};
  await page.loadDocument();
  assert.equal(page.data.document.receipt_id,'demo-1');
});

test('health refresh keeps previous readings on network failure, never on access denial', async () => {
  let status=0;
  const {page}=loadPage('pages/patient/records/index.js',{session:patientSession(),respond:async ()=>{
    if(status)throw Object.assign(Error('failure'),{statusCode:status});
    return [{id:'demo',type:'heart_rate',value:72,source:'device',measurement_source:'veepoo_wechat',
      timestamp:'2026-12-30T00:15:00Z',synced_at:'2026-12-30T00:20:00Z'}];
  }});
  await page.loadMetrics();
  assert.equal(page.data.metrics[0].origin,'手表');
  assert.notEqual(page.data.metrics[0].collected,page.data.metrics[0].synced);
  status=503;
  await page.loadMetrics();
  assert.equal(page.data.metrics[0].value,72);
  assert.match(page.data.metricsError,/上次读取/);
  status=403;
  await page.loadMetrics();
  assert.equal(page.data.metrics.length,0);
});

test('device completion during metrics read queues one fresh read only for the same account', async t=>{
  const oldApp=global.getApp;
  t.after(()=>{global.getApp=oldApp;});
  let watcher;
  global.getApp=()=>({watchSync:{subscribe(callback){watcher=callback;return ()=>{watcher=null;};}}});
  for(const switched of [false,true]){
    let session=patientSession(), finish, reads=0;
    const {page}=loadPage('pages/patient/records/index.js',{session:()=>session,respond:url=>{
      if(url==='/health-records/patient-context')return {patient_id:'demo'};
      if(url!=='/patients/health-metrics')return [];
      if(++reads===1)return new Promise(resolve=>{finish=resolve;});
      return [{id:'new',type:'heart_rate',value:72}];
    }});
    page.onLoad({view:'metrics'});
    const loading=page.onShow();
    for(let n=0;n<2;n++){watcher({running:true});watcher({running:false});}
    if(switched)session={...session,sessionId:101};
    finish([{id:'old',type:'heart_rate',value:65}]);
    await loading;
    assert.equal(reads,switched ? 1 : 2);
    assert.deepEqual(page.data.metrics.map(m=>m.value),switched ? [] : [72]);
    page.onUnload();
  }
});

test('Discover retains the open guide through slow clinic results, failures and retry, not across identities', async () => {
  let current = patientSession();
  let complete, fail;
  const {page, calls} = loadPage('pages/patient/home/index.js', {
    session: () => current, respond: () => new Promise((resolve,reject) => { complete=resolve; fail=reject; }),
  });
  page.onLoad({view:'discover'});
  await page.onShow();
  const loading = page.onReady();
  assert.equal(calls[0].url, '/rehabilitation/exercises/list');
  assert.equal(calls[0].options.method,'POST');
  const choose = dataset => ({currentTarget:{dataset}});
  page.toggleExercise(choose({id:'guide-turn'}));
  const original = page.data.detail;
  assert.match(original.sourceUrl,/sitting-exercises/);
  complete([]);
  await loading;
  assert.deepEqual(page.data.detail,original);
  const reload = page.loadLibrary();
  fail(new Error('unavailable'));
  await reload;
  assert.equal(page.data.libraryError,true);
  assert.deepEqual(page.data.detail,original);
  const retry = page.loadLibrary();
  const video = '/api/rehabilitation/exercises/media/' + 'a'.repeat(32) + '.mp4';
  const row = { _id:'knee', name:'坐位伸膝', body_part:'knee', difficulty:'Easy', video_url:video };
  complete([row]);
  await retry;
  assert.equal(page.data.libraryError,false);
  assert.deepEqual(page.data.detail,original);
  page.filterLibrary(choose({field:'video'}));
  assert.equal(page.data.detail,null);
  assert.equal(page.data.catalog.items.length,1);
  page.toggleExercise(choose({id:'knee'}));
  assert.ok(page.data.detail.video.endsWith(video));
  page.filterLibrary(choose({field:'reset'}));
  page.filterLibrary(choose({field:'type',value:'balance'}));
  assert.equal(page.data.catalog.items.length,2);
  page.searchTools({detail:{value:'无匹配'}});
  assert.equal(page.data.catalog.items.length,0);
  page.clearToolSearch();
  assert.equal(page.data.catalog.items.length,2);
  page.toggleExercise(choose({id:'guide-step'}));
  const stale = page.loadLibrary();
  const staleComplete = complete;
  current = patientSession('next',2);
  const fresh = page.onShow();
  assert.equal(page.data.detail,null);
  complete([]);
  await fresh;
  staleComplete([row]);
  await stale;
  assert.equal(page.data.catalog.hasVideo,false);
  assert.equal(page.data.catalog.items.length,8);
});
