const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://plan-layout.example.test';

test('the three-column editor saves selected fields and intervention order through the draft API', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'test-csrf', url: origin, secure: true }]);
  const patient = { id: 'patient-a', name: '测试患者' };
  const plan = { _id: 'plan-a', patient_id: patient.id, name: '门诊方案',
    description: '原方案说明', goal: '训练目标', start_date: '2026-12-01T01:00:00Z' };
  const draft = { id: 'draft-a', revision: 4, version_no: 2, content: { ...plan },
    items: [
      { item_id: 'first', intervention_type: 'exercise', name: '步行', schedule: { frequency: '每日' } },
      { item_id: 'second', intervention_type: 'diet', name: '饮食记录', description: '原说明' },
    ] };
  let saved;
  let failNextUpload = false;
  let releaseUpload;
  let reportUpload;
  const uploadStarted = new Promise(resolve => { reportUpload = resolve; });
  const uploadReleased = new Promise(resolve => { releaseUpload = resolve; });
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url()).pathname.replace(/^\/medical/, '');
    let json = [];
    if (url === '/api/rehabilitation/exercises/media' && request.method() === 'POST') {
      if (failNextUpload) return route.fulfill({ status: 500, json: { detail: '模拟上传失败' } });
      reportUpload();
      await uploadReleased;
      return route.fulfill({ json: { url: '/api/rehabilitation/exercises/media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.mp4' } });
    }
    if (url === '/api/auth/config') json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
    else if (url === '/api/auth/session') json = { authenticated: true, clinical_access: true, identity_state: 'bound',
      user: { id: 'doctor-a', role: 'doctor', name: '测试医生', is_active: true } };
    else if (url.endsWith('/health-records/patient-a')) json = patient;
    else if (url.endsWith('/doctors/patients')) json = [patient];
    else if (url === '/api/rehabilitation/plans') json = [plan];
    else if (url === '/api/rehabilitation/plans/plan-a') json = plan;
    else if (url.endsWith('/plans/plan-a/draft')) {
      if (request.method() === 'PUT') {
        saved = request.postDataJSON();
        draft.content = saved.content;
        draft.items = saved.items;
        draft.revision += 1;
      }
      json = { plan_id: plan._id, publication_revision: 0, has_publication_history: false,
        published_version_id: null, draft };
    } else if (url.endsWith('/signature-declaration')) json = { declaration: '测试声明' };
    else if (url.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, url) });
    else if (!url.startsWith('/api/')) return route.fulfill({ path: path.join(dist, 'index.html') });
    return route.fulfill({ json });
  });

  await page.goto(origin + '/medical/app/rehab-plans?patientId=patient-a');
  await page.getByRole('button', { name: '管理方案' }).click();
  await page.getByRole('tab', { name: '编辑草稿' }).click();
  const types = page.getByRole('region', { name: '干预类型' });
  const order = page.getByRole('region', { name: '方案干预顺序' });
  const config = page.getByRole('region', { name: '干预配置' });
  const videoInput = config.getByLabel('上传本项视频', { exact: true });
  const saveDraft = page.getByRole('button', { name: '保存医护草稿', exact: true });
  const boxes = await Promise.all([types.boundingBox(), order.boundingBox(), config.boundingBox()]);
  assert.ok(boxes[0].y + boxes[0].height <= boxes[1].y + 1 && boxes[1].x < boxes[2].x);

  await config.getByLabel('具体内容').fill('上传前修改的训练说明');
  const day = '2030-01-02';
  const slot = config.getByLabel('训练日期和时间');
  if (!process.env.REHAB_TRAINING_BASELINE) {
    for (const time of ['09:00', '15:00']) {
      await slot.fill(day + 'T' + time);
      await config.getByRole('button', { name: '添加场次' }).press('Enter');
    }
    await config.getByText(day + ' 15:00').waitFor();
    await slot.evaluate(el => el.scrollIntoView({ block: 'center' }));
  } else await videoInput.evaluate(el => el.scrollIntoView({ block: 'center' }));
  if (process.env.REHAB_TRAINING_SHOTS) await page.screenshot({path:path.join(process.env.REHAB_TRAINING_SHOTS,'doctor.png')});
  await videoInput.setInputFiles({ name: 'exercise.mp4', mimeType: 'video/mp4', buffer: Buffer.from('synthetic') });
  await uploadStarted;
  await page.getByRole('status').getByText('视频正在上传，请稍候。').waitFor();
  assert.equal(await order.getByRole('button', { name: '2. 饮食记录' }).isDisabled(), true);
  assert.equal(await order.getByRole('button', { name: '下移步行' }).isDisabled(), true);
  assert.equal(await config.getByLabel('具体内容').isDisabled(), true);
  assert.equal(await saveDraft.count(), 2);
  for (const button of await saveDraft.all()) assert.equal(await button.isDisabled(), true);
  assert.equal(await page.getByRole('tab', { name: '确认发布' }).isDisabled(), true);
  await page.getByRole('link', { name: '返回患者工作区' }).click();
  const pendingDialog = page.getByRole('dialog', { name: '操作进行中' });
  await pendingDialog.waitFor();
  assert.equal(await pendingDialog.getByRole('button', { name: '放弃修改' }).isDisabled(), true);
  await pendingDialog.getByRole('button', { name: '继续编辑' }).click();
  releaseUpload();
  await page.getByText('视频正在上传，请稍候。').waitFor({ state: 'detached' });
  assert.equal(await config.getByLabel('具体内容').inputValue(), '上传前修改的训练说明');
  failNextUpload = true;
  await videoInput.setInputFiles({ name: 'retry.mp4', mimeType: 'video/mp4', buffer: Buffer.from('synthetic') });
  await page.getByText('视频没有上传。').waitFor();
  assert.equal(await order.getByRole('button', { name: '2. 饮食记录' }).isEnabled(), true);

  await order.getByRole('button', { name: '2. 饮食记录' }).click();
  await config.getByLabel('具体内容').fill('更新后的饮食记录');
  await order.getByRole('button', { name: '上移饮食记录' }).click();
  assert.equal(await config.getByLabel('具体内容').inputValue(), '更新后的饮食记录');
  await types.getByRole('button', { name: '添加心理干预' }).click();
  await config.getByLabel('干预名称').fill('睡眠记录');
  await saveDraft.first().click();
  await page.getByText('草稿已保存，患者尚看不到这次修改。').waitFor();
  assert.equal(saved.expected_draft_id, 'draft-a');
  assert.equal(saved.expected_draft_revision, 4);
  assert.deepEqual(saved.items.map(item => item.name), ['饮食记录', '步行', '睡眠记录']);
  assert.equal(saved.items[0].description, '更新后的饮食记录');
  if (!process.env.REHAB_TRAINING_BASELINE) assert.deepEqual(saved.items[1].training_slots, [day + 'T09:00', day + 'T15:00']);
  assert.equal(saved.items[1].schedule.frequency, '每日');
  assert.equal(saved.items[1].description, '上传前修改的训练说明');
  assert.equal(saved.items[1].guidance_video_url, '/api/rehabilitation/exercises/media/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.mp4');
  assert.equal(saved.items[0].guidance_video_url, null);
  await page.getByRole('tab', { name: '确认发布' }).click();
  await page.getByRole('button', { name: '确认并签署发布方案' }).waitFor();
  if (!process.env.REHAB_TRAINING_BASELINE) {
    const preview = page.getByText(/共 2 次训练/);
    await preview.waitFor();
    assert.match(await preview.innerText(), /2026.12.01 09:00/);
  }

  await page.getByRole('tab', { name: '编辑草稿' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  const overflow = await page.evaluate(() => [...document.querySelectorAll('*')].map(el => ({
    tag: el.tagName, className: String(el.className).slice(0, 100), width: Math.round(el.getBoundingClientRect().width),
    right: Math.round(el.getBoundingClientRect().right), text: (el.textContent || '').slice(0, 35),
  })).filter(el => el.right > innerWidth + 1).slice(-15));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, JSON.stringify(overflow));
  assert.ok((await types.boundingBox()).y < (await order.boundingBox()).y);
});
