const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://alert-workspace.example.test';

test('clinician retries an unconfirmed alert disposition and finds the receipt in history', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45000,
}, async t => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'test-csrf', url: origin, secure: true }]);
  const rows = Array.from({ length: 4 }, (_, index) => ({
    id: String(index).repeat(24), patient_id: 'patient-' + index, data_type: 'heart_rate',
    value: 145 - index, unit: 'bpm', alert_level: 'warning', recorded_at: '2026-12-01T06:00:00Z',
    status: 'active', version: 0,
  }));
  const submitted = [];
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
    if (pathname.includes('followup-workbench')) return route.fulfill({ json: { items: [], total: 0, skip: 0, limit: 3 } });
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
  await history.getByText('另一位医生已处理').waitFor();
  await history.getByRole('tab', { name: '已忽略' }).click();
  await history.getByText('重复预警，已合并处理').waitFor();
});
