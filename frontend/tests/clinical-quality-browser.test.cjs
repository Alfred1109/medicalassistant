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
