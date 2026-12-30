const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const capture = require('./review-evidence.cjs');
const origin = 'https://applications.example.test';

test('access review keeps account searches across pagination and handles completed decisions', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45000,
}, async t => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'approval-fixture', url: origin, secure: true }]);
  const applications = [
    { id: 'a', requested_role: 'doctor', status: 'pending', note: '医生接入测试' },
    { id: 'b', requested_role: 'patient', status: 'pending', note: '患者接入测试' },
  ];
  const searches = [];
  let decision, wrongReceipt = true;
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const endpoint = url.pathname.replace(/^\/medical/, '');
    let json;
    if (endpoint === '/api/auth/config') json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
    else if (endpoint === '/api/auth/session') json = { authenticated: true, clinical_access: true, identity_state: 'bound',
      user: { id: 'admin', role: 'admin', name: '管理员', is_active: true } };
    else if (endpoint === '/api/auth/access-applications') {
      json = { applications: applications.filter(row => row.status === url.searchParams.get('status')) };
    } else if (endpoint.endsWith('/candidates')) {
      const query = url.searchParams.get('q');
      const skip = url.searchParams.get('skip');
      searches.push([query, skip]);
      json = { items: skip === '0' ? [{ id: 'first', name: '首批候选' }] : [{ id: 'second', name: '第二批候选' }],
        more: skip === '0' };
    } else if (endpoint.endsWith('/a/decision')) {
      decision = request.postDataJSON();
      if (wrongReceipt) {
        wrongReceipt = false;
        return route.fulfill({json:{...applications[0],status:'approved',local_user_id:'first'}});
      }
      applications[0].status = 'approved';
      applications[0].local_user_id = decision.local_user_id;
      json = applications[0];
    } else if (endpoint.endsWith('/b/decision')) {
      applications[1].status = 'rejected';
      applications[1].reason = '原申请已经由同事审核';
      return route.fulfill({ status: 404, json: { detail: { code: 'APPLICATION_NOT_PENDING' } } });
    } else if (endpoint.startsWith('/api/')) json = [];
    else if (endpoint.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, endpoint) });
    else return route.fulfill({ path: path.join(dist, 'index.html') });
    return route.fulfill({ json });
  });

  await page.goto(origin + '/medical/app/admin/access-applications');
  await page.getByRole('button', { name: /医生接入测试/ }).click();
  const dialog = page.getByRole('dialog');
  const account = dialog.getByRole('combobox');
  await account.fill('候选');
  await page.getByRole('option', { name: /首批候选/ }).waitFor();
  await account.press('Escape');
  await dialog.getByRole('button', { name: '更多匹配人员' }).click();
  await account.click();
  await page.getByRole('option', { name: /第二批候选/ }).click();
  assert.ok(searches.some(([query, skip]) => query === '候选' && skip === '20'));

  await dialog.getByRole('tab', { name: '拒绝申请' }).click();
  assert.equal(await dialog.getByRole('combobox').count(), 0);
  assert.equal(await dialog.getByRole('button', { name: '拒绝', exact: true }).isDisabled(), true);
  await dialog.getByRole('tab', { name: '核实并通过' }).click();
  assert.match(await account.inputValue(), /第二批候选/);
  await dialog.getByLabel('通过时的核实依据').fill('已核验的测试记录');
  await account.click();
  await page.getByRole('option',{name:/首批候选/}).click();
  assert.equal(await dialog.getByLabel('通过时的核实依据').inputValue(),'');
  assert.ok(await dialog.getByRole('button',{name:'通过',exact:true}).isDisabled());
  await account.click();
  await page.getByRole('option',{name:/第二批候选/}).click();
  await capture(page, 'access');
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'继续填写'}).press('Enter');
  assert.equal(await dialog.getByLabel('通过时的核实依据').inputValue(),'已核验的测试记录');
  await dialog.getByRole('button', { name: '通过', exact: true }).click();
  await dialog.getByText(/处理结果未确认/).waitFor();
  assert.equal(await page.getByText('审批结果已保存。').count(),0);
  await dialog.getByRole('button', { name: '通过', exact: true }).click();
  await page.getByText('审批结果已保存。').waitFor();
  assert.equal(decision.local_user_id, 'second');
  assert.equal(await page.getByRole('button', { name: /医生接入测试/ }).count(), 0);

  await page.getByRole('button', { name: /患者接入测试/ }).click();
  await dialog.getByRole('tab', { name: '拒绝申请' }).click();
  await dialog.getByLabel('拒绝原因').fill('复查测试');
  await dialog.getByRole('button', { name: '拒绝', exact: true }).click();
  await dialog.getByText('该申请已离开待审核队列。').waitFor();
  await dialog.getByRole('button', { name: '返回并刷新列表' }).click();
  await page.getByText('没有待审核的申请。').waitFor();
  const id = 'ab'.repeat(12);
  applications.push({ id, requested_role:'patient', status:'pending',
    invitation:{project_name:'示例康复项目',project_id:12,inviter_name:'示例邀请人'} });
  await page.reload();
  await page.getByRole('button', { name: /示例康复项目/ }).press('Enter');
  await dialog.getByText(/示例邀请人/).waitFor();
  assert.ok((await dialog.innerText()).includes(id));
  await capture(page, 'invitation-approval-');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await page.getByRole('tab', { name: '已拒绝' }).click();
  await page.reload();
  await page.getByRole('tab', {name:'已拒绝',selected:true}).waitFor();
  await page.getByRole('button', { name: /患者接入测试/ }).click();
  await dialog.getByText('原申请已经由同事审核').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});
