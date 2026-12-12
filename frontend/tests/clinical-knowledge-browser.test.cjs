const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://clinical-knowledge.example.test';

test('doctor opens authored education content and searches the knowledge center', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 30000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url()).pathname.replace(/^\/medical/, '');
    let json = [];
    if (url === '/api/auth/config') json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
    else if (url === '/api/auth/session') json = { authenticated: true, clinical_access: true, identity_state: 'bound',
      user: { id: 'doctor-a', role: 'doctor', name: '示例医生', is_active: true } };
    else if (url === '/api/clinical/education') json = {
      materials: [{ id: 'material-a', title: '随访准备', body: '请记录近期数据。' }],
      courses: [{ id: 'course-a', title: '康复训练', summary: '训练指导',
        lessons: [{ id: 'lesson-a', title: '第一节', body: '按计划训练。', media: [] }] }],
    };
    else if (url.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, url) });
    else if (!url.startsWith('/api/')) return route.fulfill({ path: path.join(dist, 'index.html') });
    return route.fulfill({ json });
  });
  await page.goto(origin + '/medical/app/doctor/knowledge');
  await page.getByRole('heading', { name: '知识中心' }).waitFor();
  await page.getByRole('button', { name: '查看课时' }).click();
  assert.equal(await page.getByText('按计划训练。').isVisible(), true);
  await page.getByRole('searchbox', { name: '搜索宣教内容' }).fill('随访');
  assert.equal(await page.getByRole('heading', { name: '随访准备' }).count(), 1);
  assert.equal(await page.getByRole('heading', { name: '康复训练' }).count(), 0);
  await page.getByRole('button', { name: '查看正文' }).click();
  assert.equal(await page.getByText('请记录近期数据。').isVisible(), true);
  if (process.env.REHAB_SCOPE_SHOTS) await page.screenshot({ path: path.join(process.env.REHAB_SCOPE_SHOTS, "doctor-knowledge390.png"), animations: "disabled" });
  await page.getByRole('tab', { name: '常用资料' }).click();
  assert.equal(await page.getByRole('link', { name: '查看' }).first().getAttribute('href'), '/medical/app/doctor/form-fill');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});
