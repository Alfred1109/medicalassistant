const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://intake.example.test';
const patientId = 'patient-entity';
const reportId = 'a'.repeat(24);
const otherReportId = 'b'.repeat(24);
const time = '2026-12-02T01:00:00Z';
const intakeUrl = '/api/clinical/patients/' + patientId + '/intake';

test('patient links a report and revises intake after a doctor returns it', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 35000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    args: ['--no-sandbox'] });
  t.after(() => browser.close());
  let intake = null;
  let failIntake = true;
  const history = [];
  const uploads = [];
  let attempts = 0;
  let failRefresh = true;
  const added = {id:'c'.repeat(24),patient_id:patientId,filename:'新增.pdf',report_date:'2026-12-03',review_status:'pending'};
  const open = async (role, action = '') => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(8000);
    await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'intake-test', url: origin, secure: true }]);
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      const relative = url.pathname.replace(/^\/medical/, '');
      if (relative === '/api/auth/config') return route.fulfill({ json: {
        mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start',
      } });
      if (relative === '/api/auth/session') return route.fulfill({ json: {
        authenticated: true, identity_state: 'bound', clinical_access: true,
        user: { id: role + '-account', role, name: role === 'doctor' ? '演示医生' : '演示患者', is_active: true },
      } });
      if (relative === '/api/health-records/patient-context') return route.fulfill({ json: { patient_id: patientId } });
      if (relative === '/api/rehabilitation/reports') {
        assert.equal(url.searchParams.get('patient_id'), patientId);
        return route.fulfill({ json: { items: [], has_more: false } });
      }
      if (relative.endsWith('/portrait')) return route.fulfill({ json: {
        patient: { id: patientId, name: '演示患者' }, plans: [], followups: [], timeline: [], recorded_at: time,
      } });
      if (relative.endsWith('/reports') && request.method() === 'POST') {
        assert.equal(role,'patient');
        assert.match(request.headers()['content-type'],/^multipart\/form-data; boundary=/);
        assert.match(request.postDataBuffer().toString(),/2026-12-03/);
        return ++attempts === 1 ? route.fulfill({status:422,json:{}}) : route.fulfill({json:added});
      }
      if (relative.endsWith('/reports') && attempts === 2 && failRefresh) return route.fulfill({status:503,json:{}});
      if (relative.endsWith('/reports')) return route.fulfill({ json: { reports: [
        ...(attempts >= 2 ? [added] : []),
        {id:'d'.repeat(24), filename:'已确认.pdf', report_date:'2026-12-01', review_status:'reviewed',review_current:true,
          parse_status:'model_suggested',findings:[{label:'确认项',value:'123',source:'待人工审核'}]},
        {id:'e'.repeat(24), filename:'过期.pdf', report_date:'2026-11-30', review_status:'reviewed',review_current:false,
          findings:[{label:'过期值',value:'123'}]},
        { id: reportId, filename: '检查报告.pdf', report_date: '2026-12-01', review_status: 'pending' },
        { id: otherReportId, filename: '另一份报告.pdf', report_date: '2026-12-02', review_status: 'pending' },
      ] } });
      if (relative === intakeUrl) {
        if (request.method() === 'GET' && failIntake) return route.fulfill({status:503,json:{}});
        if (request.method() === 'POST') {
          assert.equal(role, 'patient');
          const { expected_revision, ...proposal } = request.postDataJSON();
          assert.equal(expected_revision, intake?.revision ?? 0);
          uploads.push(proposal);
          if (intake) history.push({ ...intake });
          intake = { revision: expected_revision + 1, status: 'pending', proposal,
            review: null, history: [...history], submitted_at: time };
        }
        return route.fulfill({ json: intake });
      }
      if (relative === intakeUrl + '/review') {
        assert.equal(role, 'doctor');
        const { expected_revision, decision, note } = request.postDataJSON();
        assert.equal(expected_revision, intake.revision);
        intake = { ...intake, revision: expected_revision + 1, status: decision,
          review: { decision, note, reviewed_at: time } };
        return route.fulfill({ json: intake });
      }
      if (relative.startsWith('/api/')) return route.fulfill({ json: [] });
      if (relative.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, relative) });
      return route.fulfill({ path: path.join(dist, 'index.html') });
    });
    await page.goto(origin + '/medical/app/' + role + '/clinical' +
      (role === 'doctor' ? '?patientId=' + patientId + action : action));
    return page;
  };

  const patient = await open('patient', '?action=intake');
  const panel = page => page.getByRole('region', { name: '肾病入组资料' });
  await panel(patient).getByRole('button', { name: '重试' }).waitFor();
  await patient.getByRole('dialog').waitFor({ state:'hidden' });
  failIntake = false;
  await panel(patient).getByRole('button', { name: '重试' }).click();
  await patient.getByRole('dialog').getByText('治疗情况与报告').waitFor();
  await patient.getByRole('dialog').getByRole('button', {name:'取消'}).click();
  await patient.getByRole('dialog').waitFor({ state:'hidden' });
  await panel(patient).getByRole('button', { name: '填写入组资料' }).click();
  await patient.getByRole('combobox', { name: /肾病情况/ }).click();
  await patient.getByRole('option', { name: '血液透析', exact: true }).click();
  await patient.getByRole('dialog').getByRole('button', {name:'取消'}).click();
  await patient.getByRole('button', {name:'继续填写'}).click();
  await patient.getByRole('checkbox', { name: /^检查报告.pdf/ }).check();
  await patient.getByText('上传新的检查报告').click();
  const upload = async () => {
    const chooser = patient.waitForEvent('filechooser');
    await patient.getByRole('button',{name:'上传报告'}).click();
    await (await chooser).setFiles({name:added.filename,mimeType:'application/pdf',buffer:Buffer.from('fixture')});
  };
  await patient.locator('input[type=date]').fill(added.report_date);
  await upload();
  await patient.getByRole('dialog').getByRole('alert').waitFor();
  assert.ok(await patient.getByRole('checkbox',{name:/^检查报告.pdf/}).isChecked());
  await upload();
  const linked = patient.getByRole('checkbox',{name:/^新增.pdf/});
  await patient.getByText(/报告暂时无法读取/).waitFor();
  assert.ok(await linked.isChecked());
  await linked.uncheck();
  assert.ok(await patient.getByRole('checkbox',{name:/^检查报告.pdf/}).isChecked());
  failRefresh = false;
  await patient.getByRole('dialog').getByRole('button',{name:'重试'}).click();
  await patient.getByRole('checkbox',{name:/^另一份报告/}).waitFor();
  assert.equal(await linked.isChecked(),false);
  await linked.check();
  assert.ok(await linked.isChecked());
  if (process.env.REHAB_HOME_EVIDENCE) await patient.screenshot({path:path.join(process.env.REHAB_HOME_EVIDENCE,'upload.png')});
  await patient.getByRole('button', { name: '下一步' }).click();
  await patient.getByRole('textbox', { name: '当前问题' }).fill('希望记录训练感受');
  await patient.getByRole('textbox', { name: '康复目标' }).fill('按阶段记录训练');
  await patient.getByRole('button', { name: '提交医生核对' }).click();
  await panel(patient).getByText(/^待医生核对 · /).waitFor();
  assert.deepEqual(uploads[0].report_ids, [reportId, added.id]);
  await patient.goto(origin + '/medical/app/patient/clinical?action=intake');
  await panel(patient).getByText(/^待医生核对 · /).waitFor();
  assert.equal(await patient.getByRole('dialog').count(), 0);

  const doctor = await open('doctor', '&action=intake');
  await panel(doctor).getByText(/^待医生核对 · /).waitFor();
  await doctor.waitForFunction(() => document.activeElement?.id === 'patient-intake');
  assert.equal(new URL(doctor.url()).searchParams.has('action'), false);
  await panel(doctor).getByRole('link', { name: '检查报告.pdf' }).click();
  await doctor.waitForURL(new RegExp('reportId=' + reportId + '$'));
  await doctor.getByText(/^检查报告.pdf，日期/).waitFor();
  assert.equal(await doctor.getByText(/^另一份报告.pdf，日期/).count(), 0);
  await doctor.getByRole('link', { name: '总览', exact: true }).click();
  await panel(doctor).getByRole('textbox', { name: '核对说明' }).fill('请补充目标内容');
  await panel(doctor).getByRole('button', { name: '退回补充' }).click();
  await panel(doctor).getByText(/^退回补充 · /).waitFor();

  await patient.reload();
  await panel(patient).getByRole('button', { name: '补充并重新提交' }).click();
  await patient.getByRole('button', { name: '下一步' }).click();
  await patient.getByRole('textbox', { name: '康复目标' }).fill('补充后的目标');
  await patient.getByRole('button', { name: '提交医生核对' }).click();
  await panel(patient).getByText(/^待医生核对 · /).waitFor();
  await doctor.reload();
  await panel(doctor).getByRole('textbox', { name: '核对说明' }).fill('已核对修订内容');
  await panel(doctor).getByRole('button', { name: '确认入组资料' }).click();
  await panel(doctor).getByText(/^医生已确认 · /).waitFor();
  await patient.reload();
  await panel(patient).getByText(/^医生已确认 · /).waitFor();
  await panel(patient).getByText('查看历次提交').click();
  await panel(patient).getByText('医生意见 · 请补充目标内容').waitFor();
  assert.equal(uploads.length, 2);
  assert.equal(uploads[1].goal, '补充后的目标');
  await patient.goto(origin + '/medical/app/rehab-assessment');
  await patient.getByText('确认项 123').waitFor();
  assert.doesNotMatch(await patient.locator('main').innerText(),/过期|待审核|待人工审核|检查报告.pdf/);
  await patient.getByRole('link',{name:'全部检查报告'}).click();
  await patient.getByText(/过期.pdf/).waitFor();
  assert.doesNotMatch(await patient.locator('main').innerText(),/过期值/);
  if (process.env.REHAB_HOME_EVIDENCE) await patient.screenshot({path:path.join(process.env.REHAB_HOME_EVIDENCE,'reports.png')});
});
