const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://clinical-counts.example.test';

test('clinician home displays authorized counts and leaves failures explicit', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome' });
  t.after(() => browser.close());
  for (const [role, base, endpoint] of [
    ['doctor', 'doctor', '/api/doctors/statistics'],
    ['health_manager', 'health-manager', '/api/health-managers/statistics'],
  ]) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.context().addCookies([{name:'__Host-rehab_csrf', value:'test-csrf', url:origin, secure:true}]);
    let created;
    let failCounts = false;
    let failPreparation = true;
    await page.route('**/*', async route => {
      const url = new URL(route.request().url()).pathname.replace(/^\/medical/, '');
      if (url.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, url) });
      if (!url.startsWith('/api/')) return route.fulfill({ path: path.join(dist, 'index.html') });
      let json = [];
      if (url === '/api/auth/config') json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
      if (url === '/api/auth/session') json = { authenticated: true, clinical_access: true, identity_state: 'bound',
        user: { id: 'test-' + role, role, name: '示例', is_active: true } };
      if (url === endpoint) {
        if (failCounts) return route.fulfill({ status: 503, json: { detail: 'unavailable' } });
        json = { patientCount: 7 };
      }
      if (url.endsWith('/followup-workbench')) {
        const limit = Number(new URL(route.request().url()).searchParams.get('limit'));
        json = { items: [], total: limit === 3 ? 4 : 0, skip: 0, limit };
      }
      if (url.endsWith('/training-review-queue')) json = { items: [], total: 6 };
      if (url.endsWith('/health-records/case-3')) json = { name: '准备患者3' };
      if (url.endsWith('/rehabilitation/plans') && route.request().method() === 'POST') {
        created = { ...route.request().postDataJSON(), _id: 'new-draft', content_revision: 1 };
        json = created;
      }
      if (url.endsWith('/rehabilitation/plans/new-draft')) json = created;
      if (url.endsWith('/reports/preparation')) {
        const params = new URL(route.request().url()).searchParams;
        const start = Number(params.get('skip'));
        const rows = Array.from({length: 11}, (_, i) => ({
          patient_name: '准备患者' + i, patient_id: 'case-' + i,
          step: i === 0 || i === 10 ? 'assess' : i === 1 ? 'draft' : i === 2 && role === 'doctor' ? 'intake' : i === 3 ? 'create' : 'chart',
          ...(i === 1 ? { plan_id: 'draft-1' } : {}),
        }));
        json = { items: failPreparation ? [] : rows.slice(start, start + Number(params.get('limit'))), total: rows.length };
      }
      return route.fulfill({ json });
    });
    await page.goto(origin + '/medical/app/' + base);
    const work = page.getByRole('region', { name: '患者工作' });
    const tasks = page.getByRole('region', { name: '待处理工作' });
    await tasks.getByRole('heading', { name: '待医护审阅 · 4' }).waitFor();
    await tasks.getByRole('heading', { name: '待核验训练 · 6' }).waitFor();
    const preparation = tasks.getByRole('region', { name: '入组与方案准备' });
    await preparation.getByText('准备事项读取失败').waitFor();
    failPreparation = false;
    await preparation.getByRole('button', { name: '重试' }).click();
    const destination = async name => new URL(await preparation.getByRole('link', { name }).getAttribute('href'), origin);
    const assess = await destination('开始初评：准备患者0');
    assert.equal(assess.pathname, '/medical/app/' + base + '/icf');
    assert.equal(assess.searchParams.get('patientId'), 'case-0');
    const draft = await destination('核对方案草稿：准备患者1');
    assert.equal(draft.searchParams.get('patientId'), 'case-1');
    assert.equal(draft.searchParams.get('planId'), 'draft-1');
    if (role === 'doctor') assert.equal((await destination('核对入组资料：准备患者2')).searchParams.get('action'), 'intake');
    else assert.equal(await preparation.getByRole('link', { name: /核对入组资料/ }).count(), 0);
    const countCard = work.getByRole('link', { name: /^在管患者/ });
    await countCard.getByText('7', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    failCounts = true;
    await page.reload();
    const retry = work.getByRole('button', { name: '患者数量读取失败，重试' });
    await retry.waitFor();
    await countCard.getByText('—', { exact: true }).waitFor();
    assert.equal(await work.getByText('7', { exact: true }).count(), 0);
    failCounts = false;
    await retry.click();
    await countCard.getByText('7', { exact: true }).waitFor();
    await retry.waitFor({ state: 'hidden' });
    await preparation.getByRole('link', { name: '全部准备事项' }).click();
    assert.equal(new URL(await page.getByRole('link', {name:'创建康复方案：准备患者3'}).getAttribute('href'), origin).searchParams.get('create'), '1');
    await page.getByRole('link', { name: '下一页' }).click();
    const secondPage = page.getByRole('link', { name: '开始初评：准备患者10' });
    await secondPage.waitFor();
    await page.goBack();
    await page.getByRole('link', { name: '开始初评：准备患者0' }).waitFor();
    await page.getByRole('link', { name: '下一页' }).click();
    await secondPage.press('Enter');
    await page.getByRole('link', { name: '返回准备事项' }).click();
    await secondPage.waitFor();
    assert.equal(new URL(page.url()).search, '?queue=preparation&page=2');
    await page.getByRole('link', { name: '上一页' }).click();
    await page.getByRole('link', { name: '创建康复方案：准备患者3' }).click();
    const dialog = page.getByRole('dialog', { name: /新建方案草稿.*准备患者3/ });
    await dialog.getByRole('button', { name: '关闭' }).press('Enter');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(new URL(page.url()).searchParams.has('create'), false);
    assert.equal(created, undefined);
    await page.getByRole('link', { name: '返回准备事项' }).click();
    await page.getByRole('link', { name: '创建康复方案：准备患者3' }).click();
    await dialog.getByRole('textbox', { name: /方案名称/ }).fill('模拟草稿');
    await dialog.getByRole('textbox', { name: /方案说明/ }).fill('记录活动');
    await dialog.getByRole('textbox', { name: /康复目标/ }).fill('练习记录');
    await dialog.locator('input[type=datetime-local]').first().fill('2026-12-26T09:00');
    await dialog.getByRole('button', { name: '创建草稿并继续配置' }).click();
    await page.waitForURL('**&planId=new-draft');
    assert.equal(created.patient_id, 'case-3');
    assert.equal(created.status, 'draft');
    await page.getByRole('button', { name: '返回方案列表' }).waitFor();
    await page.getByRole('link', { name: '返回准备事项' }).click({ timeout: 3000 });
    await page.waitForURL('**/tasks?queue=preparation');
    await page.goto(origin + '/medical/app/' + base + '/follow-ups?start=2026-12-26&end=2026-12-26&status=overdue');
    await page.getByRole('button', { name: '不限日期查看逾期随访' }).click();
    await page.waitForURL('**/follow-ups?status=overdue');
    assert.equal(new URL(page.url()).search, '?status=overdue');
    await page.close();
  }
});
