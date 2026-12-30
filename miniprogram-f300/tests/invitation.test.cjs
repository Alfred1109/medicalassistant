const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const invitations = require('../miniprogram/services/invitations');
const { apiBaseUrl } = require('../miniprogram/config');
const code = 'a'.repeat(32);
const url = apiBaseUrl.replace(/\/api\/?$/, '') + '/invite?code=' + code;
const info = { project_name:'康复项目', inviter_name:'示例邀请人', role:'health_manager' };
const tick = () => new Promise(resolve => setImmediate(resolve));
const action = action => ({currentTarget:{dataset:{action}}});

function harness(role, responses = []) {
  let page;
  const requests = [], navigations = [];
  const api = {
    session:role ? { role, identityConfirmed:true } : null,
    getSession:() => api.session,
    async request(endpoint, options) {
      requests.push({endpoint, options});
      const reply=responses.shift();
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/pages/invitation/index.js'),'utf8'), {
    wx: { reLaunch:({url}) => navigations.push(url), setNavigationBarTitle() {} },
    require: name => name.endsWith('/api') ? api : name.endsWith('/invitations') ? invitations
      : require('../miniprogram/utils/recordTime'),
    Page:definition=>{page=definition;},
  });
  page.setData=values=>Object.assign(page.data,values);
  return {page,api,requests,navigations};
}

test('guest QR opens only the configured HTTPS invitation without credentials', () => {
  assert.equal(invitations.parse(url), code);
  assert.equal(invitations.parse(encodeURIComponent(url)), code);
  for (const fake of [url+'&code='+code, url+'#', 'https://example.org/?redirect='+url, url.replace('https:','http:'), '%', '']) {
    assert.equal(invitations.parse(fake),'');
  }
  const {page,requests}=harness('');
  page.onLoad({q:encodeURIComponent(url)});
  assert.equal(page.data.url,url);
  assert.deepEqual(requests,[]);
});

test('patient explicitly checks own record, conflict and outage do not open home', async () => {
  const error = statusCode => Object.assign(new Error('private'), {statusCode});
  const {page,requests,navigations}=harness('patient',[error(503),info,error(409)]);
  page.onLoad({code});
  await tick();
  assert.equal(page.data.retry,true);
  await page.load();
  assert.equal(page.data.info,info);
  assert.ok(requests.every(item=>item.endpoint.startsWith('/auth/invitations/preview?code=')));
  await page.load(action('check'));
  assert.equal(requests.at(-1).options.data.code,code);
  assert.match(page.data.error,/信息待核验/);
  assert.equal(page.data.info,null);
  page.home();
  assert.deepEqual(navigations,[]);
  const approved=harness('patient',[info,{status:'linked'}]);
  approved.page.onLoad({code});
  await tick();
  await approved.page.load(action('check'));
  approved.page.home();
  assert.deepEqual(approved.navigations,['/pages/patient/home/index']);
});

test('badge requires deliberate generation and repeated taps do not rotate twice', async () => {
  const {page,requests}=harness('doctor',[{...info,image:'data:image/png;base64,abc',expires_at:'2026-12-29T10:00:00Z'}]);
  page.onLoad({mode:'badge'});
  assert.equal(requests.length,0);
  await Promise.all([page.load(),page.load()]);
  assert.equal(requests.length,1);
  assert.equal(requests[0].options.method,'POST');
  assert.ok(page.data.badge.expires);
  const wrong=harness('patient');
  wrong.page.onLoad({mode:'badge'});
  assert.equal(wrong.requests.length,0);
  assert.match(wrong.page.data.error,/待核验/);
});

test('a previous session cannot reveal history, even with the same role', async () => {
  const data = {items:[{title:'private',confirmed_at:'2026-12-29T10:00:00Z'}],more:true};
  const {page,api,requests}=harness('patient',[data,data]);
  page.onLoad({mode:'history'});
  await tick();
  assert.equal(page.data.items.length,1);
  const next=page.load(action('next'));
  api.session={...api.session};
  await next;
  assert.equal(requests.at(-1).endpoint,'/auth/my-assessments?skip=10');
  assert.equal(page.data.items.length,0);
  assert.match(page.data.error,/登录状态/);
});
