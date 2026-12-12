const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { base64Url, createPkcePair, miniProgramRandomBytes, sha256 } = require('../miniprogram/utils/miniAuth');

async function testPkce() {
  const rfcVerifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  assert.equal(base64Url(sha256(Buffer.from(rfcVerifier, 'ascii'))), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  const fixed = Uint8Array.from({ length: 32 }, (_, i) => i);
  const pair = await createPkcePair(async length => {
    assert.equal(length, 32);
    return fixed;
  });
  assert.equal(pair.verifier.length, 43);
  assert.equal(pair.challenge.length, 43);
  assert.match(pair.verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.match(pair.challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(pair.challenge, '6oZqdX5MOLq_qBJ8vppAnT4fk6AP8UiP9zX8-Rev_9A');
  await assert.rejects(createPkcePair(async () => new Uint8Array(31)), /invalid length/);

  const previousWx = global.wx;
  global.wx = { getRandomValues({ length, success }) { success({ randomValues: fixed.slice(0, length).buffer }); } };
  assert.equal(new Uint8Array(await miniProgramRandomBytes(32)).length, 32);
  global.wx = {};
  await assert.rejects(miniProgramRandomBytes(32), /不支持安全随机数/);
  global.wx = previousWx;
}

async function testMiniLoginFlow() {
  const calls = [];
  const storage = new Map();
  let exchangeAttempts = 0;
  let delayedPoll;
  let pages = [];
  const pollStatuses = ['oidc_started', 'awaiting_confirmation', 'ready'];
  const routes = {
    '/auth/config': { mode: 'oidc' },
    '/auth/mini/transactions': { transaction_id: 'txn_test_1', webview_url: 'https://system.test/oneid/mini/txn_test_1', expires_in: 300, poll_interval: 2 },
    '/auth/mini/transactions/txn_test_1/exchange': { access_token: 'opaque-mini-secret', token_type: 'Bearer', expires_in: 120, user: { id: 'actor-7', display_name: '测试账号', role: 'patient' } },
    '/auth/mini/transactions/txn_retry/exchange': { access_token: 'opaque-mini-secret-2', token_type: 'Bearer', expires_in: 120, user: { id: 'actor-7', display_name: '测试账号', role: 'patient' } },
    '/users/me': { id: 'actor-7', name: '测试账号', role: 'patient' },
    '/devices/': [],
    '/auth/mini/session/logout': {},
  };
  const wx = {
    getRandomValues({ length, success }) { success({ randomValues: Uint8Array.from({ length }, (_, i) => i).buffer }); },
    getStorageSync(key) { return storage.get(key); },
    setStorageSync(key, value) { storage.set(key, value); },
    removeStorageSync(key) { storage.delete(key); },
    navigateTo({ url, success, complete }) { navigations.push(url); success?.(); complete?.(); },
    reLaunch({ url, complete }) { navigations.push(url); complete?.(); },
    request(options) {
      const pathName = new URL(options.url).pathname.replace('/api', '');
      calls.push({ path: pathName, method: options.method, data: options.data, header: options.header });
      if (pathName.includes('/old-poll/poll')) { delayedPoll = options; return; }
      if (pathName.endsWith('/cancel')) return options.success({ statusCode: 200, data: {} });
      if (pathName.endsWith('/exchange') && exchangeAttempts++ === 0) {
        return options.fail({ errMsg: 'request:fail timeout' });
      }
      const data = pathName.endsWith('/poll')
        ? { status: pollStatuses.shift(), expires_in: 290, ...(pollStatuses.length === 0 ? { user: { id: 'actor-7', display_name: '测试账号', role: 'patient' } } : {}) }
        : routes[pathName];
      if (data === undefined) return options.fail({ errMsg: `unmocked route: ${pathName}` });
      if (pathName === '/users/me' && data === 'outage') return options.success({ statusCode: 503, data: {} });
      options.success({ statusCode: 200, data });
    },
  };
  const navigations = [];
  global.wx = wx;
  const apiConfig = { apiBaseUrl: 'https://system.test/api' };
  const source = fs.readFileSync(path.join(__dirname, '../miniprogram/pages/index/index.js'), 'utf8');
  let page;
  const context = {
    wx,
    getCurrentPages: () => pages,
    Page(definition) { page = definition; },
    setTimeout() { return 1; },
    clearTimeout() {},
    Date,
    Promise,
    Number,
    String,
    Array,
    Math,
    require(request) {
      if (request === '../../config') return apiConfig;
      if (request === '../../services/api') return require('../miniprogram/services/api').createClient(apiConfig.apiBaseUrl, () => wx);
      if (request === '../../services/captureDraft') return require('../miniprogram/services/captureDraft');
      if (request === '../../services/taskResume') return require('../miniprogram/services/taskResume');
      if (request === '../../services/navigation') return {
        AUTH_HOME: '/pages/index/index',
        getRoleHome(role) { return role === 'patient' ? '/pages/patient/home/index' : '/pages/index/index'; },
      };
      if (request === '../../libs/veepoo/index') return { veepooBle: {}, veepooFeature: {} };
      if (['../../utils/readings', '../../utils/veepooMeasurements', '../../utils/veepooEcg', '../../utils/veepooHistory'].includes(request)) {
        return require(request.replace('../../utils/', '../miniprogram/utils/'));
      }
      if (request === '../../utils/miniAuth') return require('../miniprogram/utils/miniAuth');
      throw new Error(`unexpected module: ${request}`);
    },
  };
  vm.runInNewContext(source, context, { filename: 'index.js' });
  page.data = { ...page.data };
  page.setData = updates => Object.assign(page.data, updates);
  await page.initializeAuthMode();
  await page.startOneIdLogin();
  assert.equal(page.data.oidcWebviewUrl, routes['/auth/mini/transactions'].webview_url);
  assert.equal(page._oidcTransaction.verifier.length, 43);
  await page.pollOneIdTransaction();
  assert.equal(page.data.oidcReadyUser, null, 'oidc_started remains in progress');
  await page.pollOneIdTransaction();
  assert.equal(page.data.oidcReadyUser, null, 'awaiting_confirmation remains in progress');
  const verifier = page._oidcTransaction.verifier;
  assert.equal(calls.some(call => call.path.endsWith('/exchange')), false, 'pending browser approval must not exchange the session');
  await page.pollOneIdTransaction();
  assert.equal(page.data.loggedIn, true);
  assert.equal(page.data.identityConfirmed, true, 'approved browser login automatically verifies the principal');
  assert.equal(Object.hasOwn(page.data, 'patients'), false, 'auth page does not load patient records before opening the role workspace');
  assert.equal(navigations.at(-1), '/pages/patient/home/index', 'confirmed identity opens its canonical role home');
  assert.equal(storage.has('rehab_access_token'), false, 'legacy credential must not be persisted in OIDC mode');
  assert.equal(storage.get('rehab_mini_token'), 'opaque-mini-secret', 'mini credential should be persisted across restarts');
  const planId = '0123456789abcdef01234567';
  const feedbackId = '1123456789abcdef01234567';
  pages = [{ route: 'pages/index/index' }, {
    route: 'pages/patient/plan-detail/index', options: { plan_id: planId, feedback_id: feedbackId },
  }];
  page.expireOneIdSession();
  assert.equal(page.data.identityConfirmed, false, 'expired identity returns to login');
  assert.equal(navigations.at(-1), '/pages/index/index');
  const resumedUser = { id: 'actor-7', display_name: '测试账号', role: 'patient' };
  page._oidcTransaction = { id: 'txn_retry', verifier, readyUser: resumedUser };
  page.data.oidcReadyUser = resumedUser;
  await page.exchangeOneIdTransaction(page._oidcTransaction);
  assert.deepEqual(navigations.slice(-2), ['/pages/patient/home/index',
    `/pages/patient/plan-detail/index?plan_id=${planId}&feedback_id=${feedbackId}`],
    'same authenticated account opens the exact training feedback after the workspace');
  pages = [];
  const start = calls.find(call => call.path === '/auth/mini/transactions');
  assert.equal(start.method, 'POST');
  assert.equal(start.data.code_challenge.length, 43);
  assert.equal(calls.some(call => call.path.includes(verifier)), false, 'verifier must never enter a URL');
  const exchange = calls.find(call => call.path.endsWith('/exchange'));
  assert.equal(exchange.method, 'POST');
  assert.equal(exchange.data.verifier.length, 43);
  assert.equal(exchange.header.Authorization, undefined);
  assert.equal(exchangeAttempts, 3, 'the first exchange retries its same PKCE transaction before same-user reauthentication');
  assert.equal(calls.filter(call => call.path.endsWith('/exchange')).slice(0, 2)
    .every(call => call.path.endsWith('/txn_test_1/exchange')), true);
  assert(calls.some(call => call.path === '/users/me' && call.header.Authorization === 'Bearer opaque-mini-secret'));
  assert.equal(calls.some(call => call.path.includes('password') || call.path.endsWith('/users/login')), false);
  await page.logout();
  const logout = calls.find(call => call.path === '/auth/mini/session/logout');
  assert.equal(logout.method, 'POST');
  assert.equal(logout.header.Authorization, 'Bearer opaque-mini-secret-2');
  assert(calls.filter(call => call.path.startsWith('/auth/mini/transactions/')).every(call => !call.header.Authorization),
    'transaction calls must not receive the mini session bearer');
  const beforeMismatch = calls.length;
  routes['/users/me'] = { id: 'actor-other', name: '其他账号', role: 'patient' };
  page._oidcTransaction = { id: 'txn_retry', verifier, readyUser: resumedUser };
  await page.exchangeOneIdTransaction(page._oidcTransaction);
  assert.equal(page.data.identityConfirmed, false);
  assert.equal(Object.hasOwn(page.data, 'patients'), false);
  assert.deepEqual(calls.slice(beforeMismatch).map(call => call.path),
    ['/auth/mini/transactions/txn_retry/exchange', '/users/me', '/auth/mini/session/logout']);
  assert.equal(page.data.loggedIn, false, 'mismatched identity must allow fresh sign-in');
  const old = { id: 'old-poll', verifier, expiresAt: Date.now() + 30000, pollInterval: 2 };
  page._oidcTransaction = old;
  const pollingOld = page.pollOneIdTransaction();
  await page.cancelOneIdLogin();
  await page.startOneIdLogin();
  const replacement = page._oidcTransaction;
  pollStatuses.push('ready');
  routes['/users/me'] = resumedUser;
  await page.pollOneIdTransaction();
  assert.equal(page.data.identityConfirmed, true, 'a replacement transaction can poll while its cancelled predecessor is pending');
  delayedPoll.success({ statusCode: 200, data: { status: 'denied' } });
  await pollingOld;
  assert.equal(page.data.identityConfirmed, true);
  assert.equal(page._oidcTransaction, null);
  assert.equal(page._oidcPollInFlight, null);
  assert.ok(replacement);
  assert.equal(storage.get('rehab_mini_token'), 'opaque-mini-secret');
  // Simulate cold start: a new index page instance restores the persisted mini session via /users/me.
  let relaunchedPage;
  vm.runInNewContext(source, { ...context, Page(definition) { relaunchedPage = definition; } }, { filename: 'index.js' });
  relaunchedPage.data = { ...relaunchedPage.data };
  relaunchedPage.setData = updates => Object.assign(relaunchedPage.data, updates);
  routes['/users/me'] = 'outage';
  await relaunchedPage.initializeAuthMode();
  assert.equal(relaunchedPage.data.loggedIn, false);
  assert.equal(storage.get('rehab_mini_token'), 'opaque-mini-secret');
  routes['/users/me'] = resumedUser;
  await relaunchedPage.initializeAuthMode();
  assert.equal(relaunchedPage.data.loggedIn, true, 'cold start restores persisted OIDC mini session');
  assert.equal(relaunchedPage.data.identityConfirmed, true);
  await relaunchedPage.logout();
  assert.equal(storage.has('rehab_mini_token'), false, 'logout clears persisted mini credential');
  delete global.wx;
}

(async () => {
  await testPkce();
  await testMiniLoginFlow();
  console.log('PASS: PKCE secure-random handling and mocked OneID transaction, consent gates, in-memory mini credential');
})().catch(error => { console.error(error); process.exitCode = 1; });
