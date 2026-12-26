const assert = require('node:assert/strict');
const { existsSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://alert-workspace.example.test';
const screenshots = process.env.REHAB_FOLLOWUP_SCREENSHOT_DIR;

test('clinician retries an unconfirmed alert disposition and finds the receipt in history', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45000,
}, async t => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  if (screenshots) mkdirSync(screenshots, { recursive: true });
  await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'test-csrf', url: origin, secure: true }]);
  const rows = Array.from({ length: 4 }, (_, index) => ({
    id: String(index).repeat(24), patient_id: 'patient-' + index, data_type: 'heart_rate',
    value: 145 - index, unit: 'bpm', alert_level: 'warning', recorded_at: '2026-12-01T06:00:00Z',
    status: 'active', version: 0,
  }));
  const submitted = [];
  const followUpQueries = [];
  const followUps = [];
  const followUpRequests = [];
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const pathname = url.pathname.replace(/^\/medical/, '');
    const alertsPath = '/api/health/alerts/alerts';
    if (pathname === '/api/auth/config') return route.fulfill({ json: {
      mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start',
    } });
    if (pathname === '/api/auth/session') return route.fulfill({ json: {
      authenticated: true, clinical_access: true, identity_state: 'bound',
      user: { id: 'doctor', role: 'doctor', name: '演示医生', is_active: true },
    } });
    if (pathname === alertsPath) {
      const params = url.searchParams;
      const matching = rows.filter(row => row.status === params.get('status'));
      const skip = Number(params.get('skip'));
      return route.fulfill({ json: matching.slice(skip, skip + Number(params.get('limit'))) });
    }
    if (pathname.startsWith(alertsPath + '/') && request.method() === 'PUT') {
      assert.equal(url.search, '');
      const body = request.postDataJSON();
      submitted.push(body);
      const row = rows.find(candidate => candidate.id === pathname.split('/').at(-1));
      if (row.id === rows[1].id) {
        Object.assign(row, {status:'resolved', version:1, resolution_notes:'另一位医生已处理',
          resolved_at:'2026-12-01T07:00:00Z', resolved_by:'other-doctor'});
        return route.fulfill({status:409, json:{detail:{code:'ALERT_VERSION_CONFLICT'}}});
      }
      Object.assign(row, { status: body.status, version: 1, resolution_notes: body.resolution_notes,
        resolved_at: '2026-12-01T07:00:00Z', resolved_by: 'doctor' });
      if (submitted.length === 1) return route.abort('failed');
      return route.fulfill({ json: row });
    }
    if (pathname === '/api/health-records/followups' && request.method() === 'POST') {
      const body = request.postDataJSON();
      followUpRequests.push(body);
      const now = '2026-12-01T08:00:00Z';
      let record = followUps.find(item => item.request_id === body.request_id);
      if (record && JSON.stringify(followUpRequests[0]) !== JSON.stringify(body)) {
        return route.fulfill({status:409, json:{error:'FOLLOWUP_CREATE_REQUEST_CONFLICT'}});
      }
      if (!record) {
        record = { ...body, id: 'c'.repeat(24), status: 'scheduled', mutation_version: 0,
        created_at: now, updated_at: now };
        followUps.push(record);
      }
      if (followUpRequests.length === 1) return route.abort('failed');
      return route.fulfill({ json: record });
    }
    if (pathname.endsWith('/health-records/patient-2')) {
      return route.fulfill({ json: { id: 'record-2', name: '合成患者二' } });
    }
    if (pathname.includes('followup-workbench')) {
      const params = Object.fromEntries(url.searchParams);
      followUpQueries.push(params);
      const items = followUps.filter(row => row.patient_id === params.patient_id && row.source_alert_id === params.source_alert_id);
      return route.fulfill({ json: { items, total: items.length, skip: Number(params.skip), limit: Number(params.limit) } });
    }
    if (pathname.endsWith('/training-review-queue')) return route.fulfill({ json: { items: [], total: 0 } });
    if (pathname.startsWith('/api/')) return route.fulfill({ json: [] });
    if (pathname.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, pathname) });
    return route.fulfill({ path: path.join(dist, 'index.html') });
  });

  await page.goto(origin + '/medical/app/doctor');
  const active = page.getByRole('region', { name: '待处置监测预警' });
  await active.getByRole('button', { name: '下一页' }).click();
  await active.getByText('心率监测 · 142 bpm', { exact: true }).waitFor();
  await active.getByRole('button', { name: '查看预警' }).click();
  const detail = page.getByRole('dialog');
  const resolve = detail.getByRole('button', { name: '标记解决' });
  assert.equal(await resolve.isDisabled(), true);
  await detail.getByRole('textbox', { name: '处置意见' }).fill('核对设备读数及复测记录');
  await resolve.click();
  await detail.getByText('处置结果未确认，请重试同一操作。').waitFor();
  await resolve.click();
  await active.getByText('已标记解决。').waitFor();
  assert.equal(submitted.length, 2);
  assert.deepEqual(submitted[0], submitted[1]);
  assert.equal(submitted[1].expected_version, 0);
  await active.getByText('心率监测 · 145 bpm', { exact: true }).waitFor();
  assert.equal(await active.getByText('心率监测 · 142 bpm', { exact: true }).count(), 0);

  await active.getByRole('button', { name: '处置历史' }).click();
  const history = page.getByRole('dialog', { name: '预警处置历史' });
  await history.getByText('核对设备读数及复测记录').waitFor();
  await history.getByText('处置人编号 · doctor').waitFor();
  await history.getByRole('tab', { name: '已忽略' }).click();
  await history.getByText('此状态下暂无预警。').waitFor();
  await history.getByRole('button', { name: '关闭' }).click();

  const openReading = value => active.getByText('心率监测 · ' + value + ' bpm', { exact:true })
    .locator('../..').getByRole('button', { name: '查看预警' }).click();
  await openReading(145);
  await detail.getByRole('textbox', { name: '处置意见' }).fill('重复预警，已合并处理');
  await detail.getByRole('button', { name: '忽略预警' }).click();
  await active.getByText('已忽略预警。').waitFor();
  assert.equal(await active.getByText('心率监测 · 145 bpm', { exact:true }).count(), 0);

  await openReading(144);
  await detail.getByRole('textbox', { name: '处置意见' }).fill('旧页面准备标记解决');
  await resolve.click();
  await detail.getByText('预警已变化或权限已更新，请刷新列表。').waitFor();
  assert.equal(await resolve.count(), 0);
  await detail.getByRole('button', { name: '刷新预警列表' }).click();
  await active.getByRole('button', { name: '处置历史' }).click();
  const processed = history.getByText('另一位医生已处理');
  await processed.waitFor();
  assert.match(await processed.locator('..').getByRole('link', {name:'查看关联随访'}).getAttribute('href'),
    /patientId=patient-1&sourceAlertId=111111111111111111111111$/);
  await history.getByRole('tab', { name: '已忽略' }).click();
  await history.getByText('重复预警，已合并处理').waitFor();
  await history.getByRole('button', { name: '关闭' }).click();

  await openReading(143);
  await detail.getByRole('link', { name: '查看关联随访' }).click();
  await page.getByText('当前显示此预警的随访。新建随访时将同时保存来源预警。').waitFor();
  assert.match(page.url(), /\/doctor\/follow-ups\?patientId=patient-2&sourceAlertId=222222222222222222222222$/);
  assert.equal(followUpQueries.at(-1).patient_id, 'patient-2');
  assert.equal(followUpQueries.at(-1).source_alert_id, rows[2].id);
  await page.getByRole('button', { name: '新建随访' }).click();
  const create = page.getByRole('dialog', { name: '新建随访' });
  await create.getByText('来源预警 · ' + rows[2].id).waitFor();
  assert.equal(await create.getByRole('combobox', { name: '患者' }).isDisabled(), true);
  await create.getByRole('textbox', { name: '随访说明' }).fill('核对来源预警后随访');
  await create.getByRole('button', { name: '创建' }).click();
  await create.getByText('创建结果未确认，请重试同一操作或先刷新列表核对。').waitFor();
  if (screenshots) await page.screenshot({path:path.join(screenshots, 'unconfirmed.png'), animations:'disabled'});
  await create.getByRole('textbox', { name: '随访说明' }).fill('修改后的随访说明');
  await create.getByRole('button', { name: '创建' }).click();
  await create.getByText('本次随访请求有冲突，请先刷新列表核对。').waitFor();
  if (screenshots) await page.screenshot({path:path.join(screenshots, 'conflict.png'), animations:'disabled'});
  await create.getByRole('textbox', { name: '随访说明' }).fill('核对来源预警后随访');
  await create.getByRole('button', { name: '创建' }).click();
  await page.getByText('随访创建成功').waitFor();
  if (screenshots) await page.screenshot({path:path.join(screenshots, 'created.png'), animations:'disabled'});
  assert.equal(followUpRequests.length, 3);
  assert.equal(followUpRequests[0].request_id, followUpRequests[1].request_id);
  assert.deepEqual(followUpRequests[0], followUpRequests[2]);
  assert.match(followUpRequests[0].request_id, /^[A-Za-z0-9_-]{8,96}$/);
  assert.equal(followUps.length, 1);
  assert.equal(followUps[0].patient_id, 'patient-2');
  assert.equal(followUps[0].source_alert_id, rows[2].id);
  await Promise.all([
    page.waitForResponse(response => response.url().includes('followup-workbench') &&
      !new URL(response.url()).searchParams.has('source_alert_id')),
    page.getByRole('button', { name: '取消预警筛选' }).click(),
  ]);
  await page.waitForURL(/\/doctor\/follow-ups\?patientId=patient-2$/);
  assert.equal(followUpQueries.at(-1).patient_id, 'patient-2');
  assert.equal(followUpQueries.at(-1).source_alert_id, undefined);
  await page.getByRole('link',{name:'返回工作台',exact:true}).click();
  await active.getByText('心率监测 · 143 bpm', {exact:true}).waitFor();
});
