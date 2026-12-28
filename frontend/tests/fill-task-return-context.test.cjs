const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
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

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');

test('an expired source questionnaire links back to the task list and never launches an iframe', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 15000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const origin = 'https://expired-questionnaire.example.test';
  const id = 'a'.repeat(24);
  const taskBase = '/api/integrations/forms/fill-tasks';
  let launches = 0;
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url()).pathname.replace(/^\/medical/, '');
    let json = [];
    if (url === '/api/auth/config') json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
    else if (url === '/api/auth/session') json = { authenticated: true, clinical_access: true, identity_state: 'bound',
      user: { id: 'doctor', role: 'doctor', name: '演示医生', is_active: true } };
    else if (url === `${taskBase}/${id}`) json = { id, status: 'waiting_fill',
      remoteStatus: 'expired', session: { sessionUuid: 'source-expired' } };
    else if (url === `${taskBase}/${id}/launch`) launches += 1;
    else if (url === taskBase) json = { items: [], total: 0, skip: 0, limit: 20 };
    else if (url.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, url) });
    else if (!url.startsWith('/api/')) return route.fulfill({ path: path.join(dist, 'index.html') });
    return route.fulfill({ json });
  });
  await page.goto(origin + '/medical/app/doctor/form-fill/' + id);
  await page.getByText('来源问卷会话已失效。请返回任务列表，为同一患者新建填报任务。').waitFor();
  assert.equal(await page.getByRole('button', { name: '打开或继续填写' }).count(), 0);
  assert.equal(await page.locator('iframe[title="问卷填报表单"]').count(), 0);
  assert.equal(launches, 0);
  await page.getByRole('button', { name: '返回任务列表新建' }).click();
  await page.waitForURL('**/app/doctor/form-fill');
});

test('confirmed form tasks retain the receipt and surface changes to the source response', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 35000,
}, async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome',
    args:['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:320,height:780}});
  page.setDefaultTimeout(8000);
  const origin = 'https://confirmed-form.test';
  const id = 'a'.repeat(24);
  const task = {id, status:'confirmed', visitName:'随访核对', remoteRefs:{questionnaire_id:108},
    confirmation:{response_id:321}};
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname.replace(/^\/medical/,'');
    if (p === '/api/auth/config') return route.fulfill({ json: { mode:'oidc', login_url:origin+'/medical/api/auth/oidc/start' } });
    if (p === '/api/auth/session') return route.fulfill({ json: { authenticated:true, clinical_access:true, identity_state:'bound',
      user:{id:'doctor',role:'doctor',name:'演示医生',is_active:true} } });
    if (p === '/api/integrations/forms/fill-tasks/'+id) return route.fulfill({json:task});
    if (p.startsWith('/api/')) return route.fulfill({json:[]});
    return route.fulfill({path:path.join(dist,p.startsWith('/assets/')?p:'index.html')});
  });
  await page.goto(origin+'/medical/app/doctor/form-fill/'+id);
  await page.getByText('答卷已核实提交，等待医护审阅。').waitFor();
  await page.getByText('问卷编号 108').waitFor();
  await page.getByText('答卷标识 321').waitFor();
  task.sourceAttention = {eventType:'response.returned',status:'pending_review'};
  await page.reload();
  await page.getByText(/来源已退回，原提交已保留/).waitFor();
  await page.getByText('答卷标识 321').waitFor();
  assert.equal(await page.getByText(/已核实|已核实提交/).count(),0);
  assert.equal(await page.getByRole('button',{name:'打开或继续填写'}).count(),0);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
});

test('return to a patient questionnaire keeps the single validated patient on clinical routes', () => {
  for (const role of ['doctor','health-manager']) {
    const base = '/app/'+role+'/form-fill';
    const url = base+'?patientId=sample-1&status=submitted&page=2';
    assert.equal(resolveFormFillReturnTo(url,role),url);
    for (const bad of ['../a','a&patientId=b','','%2F']) assert.equal(resolveFormFillReturnTo(base+'?patientId='+bad,role),base);
  }
  assert.equal(resolveFormFillReturnTo('/app/admin/form-fill?patientId=a','admin'),'/app/admin/form-fill');
});
