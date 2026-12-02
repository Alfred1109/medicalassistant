const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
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
  let entry = null;
  const open = async (role) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(8000);
    await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'registry-test', url: origin, secure: true }]);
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
  await admin.getByRole('button', { name: '保存草稿' }).click();
  await admin.getByRole('button', { name: '查看登记' }).click();
  await admin.getByRole('combobox', { name: '选择启用中的医生' }).fill(doctor.name);
  await admin.getByRole('option', { name: doctor.name + ' · ' + doctor.id }).click();
  await admin.getByRole('button', { name: '提交指定医生审核' }).click();
  await admin.getByRole('combobox', { name: '状态 待医生审核' }).waitFor();

  const reviewer = await open('doctor');
  await reviewer.getByRole('button', { name: '查看登记' }).click();
  await reviewer.getByRole('textbox', { name: '审核意见' }).fill('已核对引用');
  await reviewer.getByRole('button', { name: '通过审核' }).click();
  await reviewer.getByRole('combobox', { name: '状态 审核通过' }).waitFor();
  await admin.reload();
  await admin.getByRole('button', { name: '查看登记' }).click();
  await admin.getByRole('textbox', { name: '归档理由' }).fill('留存审核结果');
  await admin.getByRole('button', { name: '归档登记' }).click();
  await admin.getByRole('button', { name: '查看登记' }).click();
  await admin.getByText(/已核对引用/).waitFor();
  await admin.getByText(/留存审核结果/).waitFor();
  assert.equal(entry.status, 'archived');
});
