const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const xlsx = require('xlsx');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');

test('signed clinical quality report requires manual comparison before print and spreadsheet export', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 35_000,
}, async t => {
  const browser = await chromium.launch({ headless: true,
    executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const origin = 'https://quality.test';
  const now = '2026-12-01T12:00:00Z';
  await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'fixture', url: origin }]);
  const rule = {
    id: 'b'.repeat(24), title: '测试质控规则', project_id: 22, center_ids: [2], status: 'signed',
    created_by: 'administrator', evidence_reference: '批准依据 QC-22',
    signatures: [{ center_id: 2, signed_by: 'reviewer', signed_at: now, note: '签认记录' }],
    followup: { completion_rate: 0.8, overdue_rate: 0.2, lost_rate: 0.2 },
  };
  const metric = { metric: 'followup_completion', label: '随访完成率', numerator: 2, denominator: 5,
    missing: 1, state: 'breach', value: 0.4, threshold: 0.8, comparison: 'minimum' };
  let report;
  const csv = 'section,metric,value,context\r\nreport,title,测试质控规则,签认口径及人工复算质控报告\r\nmetric,随访完成率,0.4,2/5\r\n';
  await page.route('**/*', async route => {
    const request = route.request();
    const relative = new URL(request.url()).pathname.replace(/^\/medical(?=\/|$)/, '');
    if (relative === '/api/auth/config') return route.fulfill({ json: { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' } });
    if (relative === '/api/auth/session') return route.fulfill({ json: { authenticated: true, clinical_access: true,
      identity_state: 'bound', user: { id: 'doctor', role: 'doctor', name: '测试医生', is_active: true } } });
    if (relative.endsWith('/clinical/authorizations')) return route.fulfill({ json: [{ id: 'g', account_id: 'doctor',
      center_id: 2, active: true, evidence_reference: '质控组授权' }] });
    if (relative.endsWith('/clinical/rules')) return route.fulfill({ json: [rule] });
    if (relative.endsWith('/clinical/reports')) {
      if (request.method() === 'GET') return route.fulfill({ json: report ? [report] : [] });
      const data = request.postDataJSON();
      assert.equal(data.rule_id, rule.id);
      assert.equal(data.patient_id, 'fixture-patient');
      assert.deepEqual(data.center_ids, [2]);
      report = { id: 'a'.repeat(24), generated_at: now, status: 'pending_comparison', rule, patient_count: 1,
        scope: { project_id: rule.project_id, center_ids: data.center_ids, start: data.start, end: data.end,
          patient_id: data.patient_id }, metrics: [metric], comparison_history: [], centers: [] };
      return route.fulfill({ json: report });
    }
    if (relative.endsWith('/compare')) {
      const data = request.postDataJSON();
      assert.deepEqual(data.counts, [{ metric: metric.metric, numerator: 2, denominator: 5 }]);
      report.status = 'reconciled';
      report.comparison_history = [{ actor_id: 'doctor', at: now, reference: data.evidence_reference, matched: true }];
      return route.fulfill({ json: report });
    }
    if (relative.endsWith('/notify')) {
      const data = request.postDataJSON();
      assert.equal(data.confirm, true);
      return route.fulfill({ json: { triggered: [{ metric_key: metric.metric }], notified_count: 2,
        actor_id: 'doctor', at: now, note: data.note } });
    }
    if (relative.endsWith('/report.csv')) return route.fulfill({ body: csv, contentType: 'text/csv; charset=utf-8' });
    if (relative.endsWith('/print')) return route.fulfill({ body: '<!doctype html><meta charset="utf-8"><h1>测试质控规则</h1><button>打印或另存 PDF</button>',
      contentType: 'text/html; charset=utf-8' });
    if (relative.startsWith('/api/')) return route.fulfill({ json: [] });
    if (relative.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, relative) });
    return route.fulfill({ path: path.join(dist, 'index.html') });
  });
  await page.goto(origin + '/medical/app/quality-control');
  await page.getByRole('tab', { name: '正式质控' }).click();
  await page.getByLabel('来源项目编号').fill('22');
  await page.getByRole('button', { name: '查询项目' }).click();
  await page.getByLabel('规则版本').click();
  await page.getByRole('option', { name: /测试质控规则/ }).click();
  await page.getByLabel('单患者编号（选填）').fill('fixture-patient');
  await page.getByLabel('报告开始日').fill('2026-11-01');
  await page.getByLabel('报告结束日').fill('2026-11-30');
  await page.getByRole('button', { name: '生成待复算报告' }).click();
  await page.getByLabel('人工复算底稿编号').waitFor();
  assert.equal(await page.getByRole('button', { name: '导出正式 Excel' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '提醒责任医护' }).count(), 0);
  await page.getByLabel('随访完成率复算分子').fill('2');
  await page.getByLabel('随访完成率复算分母').fill('5');
  await page.getByLabel('人工复算底稿编号').fill('手工复算表 QC-22-11');
  await page.getByRole('button', { name: '提交人工对照' }).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出正式 Excel' }).click();
  const workbook = xlsx.read(readFileSync(await (await downloaded).path()), { type: 'buffer' });
  assert.ok(workbook.Sheets['临床质控报告']);
  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: '打印或另存 PDF' }).click();
  await (await popup).getByRole('heading', { name: '测试质控规则' }).waitFor();
  await page.getByLabel('确认发出患者质控预警的备注').fill('人工复算已完成');
  await page.getByRole('button', { name: '提醒责任医护' }).click();
  await page.getByText(/医护收件箱新增 2 条通知/).waitFor();
});

test('quality scope summary, list and export follow the applied patient rather than a draft', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45_000,
}, async t => {
  const browser = await chromium.launch({ headless: true,
    executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const origin = 'https://quality-scope.test';
  const patients = [{ id: 'patient-a', name: '患者甲' }, { id: 'patient-b', name: '患者乙' }];
  const exports = [];
  const summary = { selected_total: 1, scope_total: 1, missing_date_count: 0, invalid_date_count: 0,
    unresolved_patient_count: 0, by_status: [] };
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const relative = url.pathname.replace(/^\/medical(?=\/|$)/, '');
    if (relative === '/api/auth/config') return route.fulfill({ json: { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' } });
    if (relative === '/api/auth/session') return route.fulfill({ json: { authenticated: true, clinical_access: true,
      identity_state: 'bound', user: { id: 'admin-a', role: 'admin', name: '测试管理员', is_active: true } } });
    if (relative === '/api/admin/clinical-patients') {
      const q = url.searchParams.get('q') || '';
      if (q === 'forbidden') return route.fulfill({ json: [{ id: 'other', name: '不应显示的姓名' }] });
      return route.fulfill({ json: patients.filter(patient => !q || patient.id.includes(q) || patient.name.includes(q)) });
    }
    if (relative.startsWith('/api/quality-monitoring/')) {
      const patient = url.searchParams.get('patient_id');
      if (patient === 'forbidden') return route.fulfill({ status: 403, json: { detail: '无权访问' } });
      if (relative.endsWith('/report.csv')) {
        exports.push(patient);
        return route.fulfill({ body: 'scope\n' + (patient || 'all'), contentType: 'text/csv' });
      }
      if (relative.endsWith('/overview')) return route.fulfill({ json: {
        generated_at: '2026-12-01T12:00:00Z', scope_kind: patient ? 'selected_patient' : 'all_source_records',
        read_consistency: 'independent_live_reads', publication_validation: 'reference_and_required_structure',
        window: {}, followups: { ...summary, in_review_count: 0 }, plans: { ...summary, publication_states: [] },
      } });
      if (relative.endsWith('/followups')) {
        const ids = patient ? [patient] : patients.map(item => item.id);
        const items = ids.map((id, index) => ({ source_type: 'followup', source_id: String(index + 1).repeat(24),
          source_reference_state: 'valid', patient_id: id, status: 'scheduled', date: null,
          date_quality: 'missing', patient_reference_state: 'valid', issue_eligible: false }));
        return route.fulfill({ json: { items, total: items.length, skip: 0, limit: 20, date_field: 'scheduled_at' } });
      }
    }
    if (relative.startsWith('/api/')) return route.fulfill({ json: [] });
    if (relative.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, relative) });
    return route.fulfill({ path: path.join(dist, 'index.html') });
  });

  await page.goto(origin + '/medical/app/quality-control?tab=followup&patientId=patient-a');
  const scope = page.locator('summary').filter({ hasText: '过程筛选' });
  await scope.filter({ hasText: '患者甲' }).waitFor();
  const table = page.getByRole('table', { name: '质控过程事实明细' });
  await table.getByText('患者甲').waitFor();
  await scope.click();
  await page.getByLabel('指定患者（选填）').click();
  await page.getByRole('option', { name: '患者乙' }).click();
  assert.match(await scope.innerText(), /患者甲/);
  assert.doesNotMatch(await scope.innerText(), /患者乙/);
  await table.getByText('患者甲').waitFor();
  assert.equal(await table.getByText('患者乙').count(), 0);
  let download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 CSV' }).click();
  await download;
  assert.deepEqual(exports, ['patient-a']);
  await page.getByRole('button', { name: '应用筛选' }).click();
  await scope.filter({ hasText: '患者乙' }).waitFor();
  await table.getByText('患者乙').waitFor();
  download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 CSV' }).click();
  await download;
  assert.deepEqual(exports, ['patient-a', 'patient-b']);
  await scope.click();
  await page.getByRole('button', { name: '清除筛选' }).click();
  await scope.filter({ hasText: '全部授权患者' }).waitFor();
  await page.waitForURL(url => !url.searchParams.has('patientId'));
  download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 CSV' }).click();
  await download;
  assert.deepEqual(exports, ['patient-a', 'patient-b', null]);
  await page.goto(origin + '/medical/app/quality-control?tab=followup&patientId=forbidden');
  await page.getByText('当前账号无权查看或处理这些记录。').waitFor();
  assert.match(await scope.innerText(), /forbidden/);
  assert.equal(await page.getByText('不应显示的姓名').count(), 0);
});
