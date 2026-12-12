const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const capture = require('./review-evidence.cjs');
const origin = 'https://content-review.example.test';

test('admin assigns a material reference, a named doctor reviews, and the admin can archive its history', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 35000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const registry = '/api/clinical/content-register';
  const doctor = { id: 'doctor-a', name: '审核医生' };
  const id = 'a'.repeat(24);
  const time = '2026-12-02T01:00:00Z';
  let entry = null, candidateFailure = true, visitFailure = true;
  let created = 0;
  const task = {id:'c'.repeat(24),patientId:'b'.repeat(24),status:'waiting_fill',session:{sessionUuid:'demo'},
    remoteRefs:{project_id:1,center_id:2,subject_id:3,questionnaire_id:4}};
  const open = async (role) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(8000);
    await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'registry-test', url: origin, secure: true }]);
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      const relative = url.pathname.replace(/^\/medical/, '');
      if (relative.endsWith('/access-applications/summary')) return route.fulfill({json:{pending_count:0}});
      if (relative.endsWith('/change-sync')) return route.fulfill({json:{initialized:true}});
      if (relative.endsWith('/reconciliation')) return route.fulfill({body:'null',contentType:'application/json'});
      if (relative.endsWith('/visualization/overview')) return route.fulfill({json:{data:{patientCount:1,doctorCount:1,totalDevices:0}}});
      if (relative.endsWith('/fill-candidates') && candidateFailure) {
        candidateFailure = false;
        return route.fulfill({status:503,json:{}});
      }
      if (relative.endsWith('/followup-workbench') && visitFailure) {
        visitFailure = false;
        return route.fulfill({status:503,json:{}});
      }
      if (relative.endsWith('/fill-candidates')) return route.fulfill({json:{total:1,patients:[
        {patient_id:'b'.repeat(24),name:'陈女士（合成案例）',references:[{project_id:1,center_id:2,subject_id:3,
          forms:[{binding_id:'e'.repeat(24),form_id:4,title:'康复评估与生活质量随访问卷',purpose:'followup',version:2}]}]},
      ]}});
      if (relative.endsWith('/fill-tasks/'+task.id)) return route.fulfill({json:task});
      if (relative.endsWith('/fill-tasks') && request.method() === 'POST') {
        const body = request.postDataJSON();
        assert.equal(body.patient_id,task.patientId);
        assert.equal(body.remote_questionnaire_id,4);
        assert.equal(body.remote_subject_id,3);
        assert.equal(body.followup_visit_id,undefined);
        created++;
        return route.fulfill({json:created === 1 ? {...task,patientId:'wrong'} : task});
      }
      if (relative.endsWith('/fill-tasks') || relative.endsWith('/followup-workbench')) {
        assert.equal(request.method(), 'GET');
        return route.fulfill({json:{items:[],total:0,skip:0,limit:50}});
      }
      if (relative === '/api/auth/config') return route.fulfill({ json: {
        mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start',
      } });
      if (relative === '/api/auth/session') return route.fulfill({ json: {
        authenticated: true, identity_state: 'bound', clinical_access: true,
        user: { id: role === 'doctor' ? doctor.id : 'administrator', role, name: role, is_active: true },
      } });
      if (relative === registry && request.method() === 'GET') {
        const status = url.searchParams.get('status');
        const items = entry && (!status || entry.status === status) ? [entry] : [];
        return route.fulfill({ json: { items, total: items.length } });
      }
      if (relative === registry) {
        assert.equal(role, 'admin');
        const metadata = request.postDataJSON();
        entry = { id, metadata, status: 'draft', reviewer: null, revision: 1,
          history: [{ action: 'draft_created', at: time, actor_id: role, revision: 1, metadata }] };
        return route.fulfill({ json: entry, status: 201 });
      }
      if (relative === registry + '/reviewers') return route.fulfill({ json: [doctor] });
      if (relative === registry + '/' + id && request.method() === 'PUT') {
        assert.equal(role,'admin');
        const {expected_revision,...metadata} = request.postDataJSON();
        assert.equal(expected_revision,entry.revision);
        entry.metadata = metadata;
        entry.revision++;
        entry.status = 'draft';
        entry.reviewer = null;
        entry.history.push({action:'draft_updated',at:time,actor_id:role,revision:entry.revision,metadata});
      }
      if (relative === registry + '/' + id) return route.fulfill({ json: entry });
      if (relative.startsWith(registry + '/' + id + '/')) {
        const method = relative.split('/').at(-1);
        const body = request.postDataJSON();
        assert.equal(body.expected_revision, entry.revision);
        entry.revision += 1;
        if (method === 'submit') {
          assert.equal(role, 'admin');
          assert.equal(body.reviewer_id, doctor.id);
          entry.status = 'pending';
          entry.reviewer = doctor;
        }
        if (method === 'review') {
          assert.equal(role, 'doctor');
          entry.status = body.decision;
        }
        if (method === 'archive') {
          assert.equal(role, 'admin');
          entry.status = 'archived';
        }
        entry.history.push({ action: method === 'submit' ? 'submitted' : entry.status, note: body.note,
          at: time, actor_id: role, revision: entry.revision });
        return route.fulfill({ json: entry });
      }
      if (relative.startsWith('/api/')) return route.fulfill({ json: [] });
      if (relative.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, relative) });
      return route.fulfill({ path: path.join(dist, 'index.html') });
    });
    await page.goto(origin + '/medical/app/content-review');
    return page;
  };

  const admin = await open('admin');
  await admin.getByText('所选状态暂无登记。').waitFor();
  await admin.getByRole('button', { name: '新建登记' }).click();
  await admin.getByRole('textbox', { name: '名称' }).fill('演示材料');
  await admin.getByRole('textbox', { name: '出处或资源编号' }).fill('合成材料来源');
  await admin.getByRole('textbox', { name: '资料版本' }).fill('版本甲');
  await admin.getByRole('textbox', { name: '使用权限与授权证据' }).fill('合成证据');
  await capture(admin, 'create');
  await admin.keyboard.press('Escape');
  await admin.getByRole('button',{name:'继续填写'}).click();
  assert.equal(await admin.getByRole('textbox',{name:'资料版本'}).inputValue(),'版本甲');
  assert.equal(entry,null);
  await admin.getByRole('button', { name: '保存草稿' }).click();
  await admin.getByRole('button', { name: '查看登记' }).click();
  await admin.getByRole('combobox', { name: '选择启用中的医生' }).fill(doctor.name);
  await admin.getByRole('option', { name: doctor.name + ' · ' + doctor.id }).click();
  await admin.getByRole('button', { name: '提交指定医生审核' }).click();
  await admin.getByRole('combobox', { name: '状态 待医生审核' }).waitFor();

  const reviewer = await open('doctor');
  await reviewer.getByRole('button', { name: '查看登记' }).click();
  await reviewer.getByRole('textbox', { name: '审核意见' }).fill('已核对引用');
  await capture(reviewer, 'review');
  await reviewer.getByRole('textbox',{name:'审核意见'}).fill('请补充授权编号');
  await reviewer.getByRole('button',{name:'退回补充'}).click();
  await reviewer.getByRole('combobox',{name:'状态 已退回'}).waitFor();
  await admin.goto(origin+'/medical/app/admin/workspace');
  const returned = admin.getByRole('link',{name:/补充退回的医学材料/});
  await returned.waitFor();
  await capture(admin,'admin');
  await returned.click();
  await admin.getByRole('combobox',{name:'状态 已退回'}).waitFor();
  await admin.reload();
  await admin.getByRole('button',{name:'查看登记'}).click();
  await admin.getByText('上次退回意见：请补充授权编号').waitFor();
  await capture(admin,'returned');
  await admin.getByRole('button',{name:'编辑草稿'}).click();
  await admin.getByText('上次退回意见：请补充授权编号').waitFor();
  const rights = admin.getByRole('textbox',{name:'使用权限与授权证据'});
  await rights.fill('合成证据 · 编号 2026-12');
  await admin.goBack();
  await admin.getByRole('button',{name:'继续填写'}).waitFor();
  await capture(admin,'confirm');
  await admin.getByRole('button',{name:'继续填写'}).press('Enter');
  assert.equal(await rights.inputValue(),'合成证据 · 编号 2026-12');
  assert.equal(entry.revision,3);
  await admin.getByRole('button',{name:'保存草稿'}).click();
  await admin.getByRole('button', { name: '查看登记' }).click();
  await admin.getByRole('combobox', { name: '选择启用中的医生' }).fill(doctor.name);
  await admin.getByRole('option', { name: doctor.name + ' · ' + doctor.id }).click();
  await admin.getByRole('button', { name: '提交指定医生审核' }).click();
  await admin.getByRole('combobox', { name: '状态 待医生审核' }).waitFor();


  await reviewer.goto(origin+'/medical/app/content-review');
  await reviewer.getByRole('button',{name:'查看登记'}).click();
  await reviewer.getByText(/使用权限与授权证据 · 合成证据 · 编号 2026-12/).first().waitFor();
  await reviewer.getByRole('textbox',{name:'审核意见'}).fill('已核对引用');
  await reviewer.getByRole('button', { name: '通过审核' }).click();
  await reviewer.getByRole('combobox', { name: '状态 审核通过' }).waitFor();
  await admin.reload();
  await admin.getByRole('combobox',{name:'状态 待医生审核'}).click();
  await admin.getByRole('option',{name:'审核通过'}).click();
  await admin.getByRole('button', { name: '查看登记' }).click();
  await admin.getByRole('textbox', { name: '归档理由' }).fill('留存审核结果');
  await admin.getByRole('button', { name: '归档登记' }).click();
  await admin.getByRole('button', { name: '查看登记' }).click();
  await admin.getByText(/已核对引用/).waitFor();
  await admin.getByText(/留存审核结果/).waitFor();
  assert.equal(entry.status, 'archived');
  assert.equal(entry.revision,7);
  await reviewer.goto(origin + '/medical/app/doctor/form-fill?status=waiting_fill');
  const form = reviewer.getByRole('dialog');
  const selectForm = async retry => {
    await reviewer.getByRole('button',{name:'新建任务'}).click();
    if (retry) await form.getByRole('button',{name:'重试'}).click();
    await form.getByRole('combobox').first().click();
    await reviewer.getByRole('option',{name:/陈女士/}).click();
    if (retry) await form.getByRole('button',{name:'重试'}).click();
    await form.getByRole('combobox').nth(1).click();
    await reviewer.getByRole('option',{name:/项目/}).click();
    await form.getByRole('combobox').nth(2).click();
    await reviewer.getByRole('option',{name:/康复评估/}).click();
  };
  await selectForm(true);
  await capture(reviewer, 'fill');

  await form.getByRole('button',{name:'取消'}).click();
  await reviewer.getByRole('button',{name:'继续填写'}).click();
  await form.getByRole('status').getByText(/受试者 3/).waitFor();
  await reviewer.keyboard.press('Escape');
  await reviewer.getByRole('button',{name:'放弃填写'}).click();
  await form.waitFor({state:'hidden'});
  assert.equal(created,0);
  await selectForm(false);
  await form.getByRole('button',{name:'创建并打开'}).click();
  await form.getByText(/任务回执与当前选择不符/).waitFor();
  assert.equal(created,1);
  await form.getByRole('button',{name:'取消'}).click();
  await reviewer.getByRole('button',{name:'放弃填写'}).click();
  await form.waitFor({state:'hidden'});
  await selectForm(false);
  await form.getByRole('button',{name:'创建并打开'}).click();
  await reviewer.waitForURL('**/doctor/form-fill/'+task.id);
  await reviewer.getByRole('button',{name:'返回任务列表',exact:true}).click();
  await reviewer.waitForURL('**/doctor/form-fill?status=waiting_fill');
  assert.equal(created,2);
});
