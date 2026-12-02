const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); }
catch { /* Optional Chromium harness. */ }

const origin = 'https://rehab.test';
const prefix = '/medical';
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const organization = { id: '1'.repeat(24), name: '演示机构', active: true };
const patientId = '2'.repeat(24);
const definitionId = '3'.repeat(24);
const grantId = '4'.repeat(64);
const stamp = '2026-12-02T08:00:00Z';

test('institution approves, assigns and revokes a service package visible in the patient account', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 30000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  let definition;
  let grant;
  const calls = [];
  const root = '/api/admin/service-packages/organizations';
  const forOrg = root + '/' + organization.id;
  const open = async role => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addCookies([{ name: '__Host-rehab_csrf', value: 'service-package-fixture', url: origin, secure: true }]);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      const relative = url.pathname.slice(prefix.length);
      if (relative === '/api/auth/config') return route.fulfill({ json: { mode: 'oidc', login_url: origin + prefix + '/api/auth/oidc/start' } });
      if (relative === '/api/auth/session') return route.fulfill({ json: {
        authenticated: true, identity_state: 'bound', clinical_access: true,
        user: { id: role + '-fixture', role, name: '演示账号', is_active: true },
      } });
      if (relative === root) return route.fulfill({ json: { items: [organization] } });
      if (relative === forOrg + '/definitions') {
        if (request.method() === 'GET') return route.fulfill({ json: { items: definition ? [definition] : [] } });
        assert.equal(request.headers()['x-csrf-token'], 'service-package-fixture');
        const body = request.postDataJSON(); calls.push(['approve', body]);
        definition = { id: definitionId, approved_at: stamp, ...body };
        return route.fulfill({ status: 201, json: definition });
      }
      if (relative === forOrg + '/grants') {
        if (request.method() === 'GET') {
          assert.equal(url.searchParams.get('patient_id'), patientId);
          return route.fulfill({ json: { patient_affiliated: true, items: grant ? [grant] : [] } });
        }
        const body = request.postDataJSON(); calls.push(['grant', body]);
        grant = { ...definition, ...body, id: grantId, previous_grants: [], organization_name: organization.name,
          granted_at: stamp, status: 'active', usable: true };
        return route.fulfill({ status: 201, json: grant });
      }
      if (relative === forOrg + '/grants/' + grantId + '/revoke') {
        const body = request.postDataJSON(); calls.push(['revoke', body]);
        grant = { ...grant, status: 'revoked', usable: false, revoked_at: stamp, revoke_reason: body.reason };
        return route.fulfill({ json: grant });
      }
      if (relative === '/api/patients/service-packages') {
        const usable = grant?.usable ? grant.entitlements : [];
        return route.fulfill({ json: { usable_entitlements: usable, items: grant ? [{ ...grant, entitlements: usable }] : [] } });
      }
      if (relative.startsWith('/api/')) return route.fulfill({ json: [] });
      if (relative.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, relative) });
      return route.fulfill({ path: path.join(dist, 'index.html') });
    });
    return page;
  };
  const admin = await open('admin');
  await admin.goto(origin + prefix + '/app/admin/service-packages?patientId=' + patientId);
  await admin.getByRole('combobox', { name: '管理机构' }).click();
  await admin.getByRole('option', { name: organization.name }).click();
  assert.equal(await admin.getByLabel('患者档案编号').inputValue(), patientId);
  await admin.getByLabel('服务包名称').fill('演示康复服务包');
  await admin.getByRole('checkbox', { name: '患者宣教' }).check();
  await admin.getByRole('button', { name: '批准服务包', exact: true }).click();
  await admin.getByRole('combobox', { name: '选择服务包' }).click();
  await admin.getByRole('option', { name: '演示康复服务包' }).click();
  await admin.getByLabel('开始时间').fill('2026-12-01T08:00');
  await admin.getByLabel('结束时间').fill('2027-01-01T08:00');
  await admin.getByRole('button', { name: '分配服务包', exact: true }).click();
  await admin.getByText('可用', { exact: true }).waitFor();
  assert.equal(calls[1][1].patient_id, patientId);
  assert.equal(calls[1][1].package_id, definitionId);

  const patient = await open('patient');
  await patient.goto(origin + prefix + '/app/patient/service-packages');
  await patient.getByRole('heading', { name: '演示康复服务包' }).waitFor();
  await patient.getByText('患者宣教', { exact: true }).first().waitFor();
  assert.equal(await patient.getByRole('button', { name: '撤销分配' }).count(), 0);

  await admin.getByRole('button', { name: '撤销分配' }).click();
  await admin.getByLabel('撤销原因').fill('演示随访结束');
  await admin.getByRole('button', { name: '确认撤销' }).click();
  await admin.getByText('已撤销', { exact: true }).waitFor();
  assert.equal(calls[2][1].expected_request_id, calls[1][1].request_id);
  await patient.reload();
  await patient.getByText('已撤销', { exact: true }).waitFor();
  assert.equal(await patient.getByText('患者宣教', { exact: true }).count(), 0);
});
