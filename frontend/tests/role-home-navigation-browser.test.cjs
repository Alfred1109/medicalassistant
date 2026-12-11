const assert = require('node:assert/strict');
const { existsSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const origin = 'https://rehab.test';
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const roles = {
  admin: { home: 'admin', heading: '管理工作台', name: '示例管理员' },
  doctor: { home: 'doctor', heading: '患者工作', name: '示例医生',
    tabs: [['工作台','doctor'],['患者','doctor/patients'],['AI 助手','agents'],['知识中心','doctor/knowledge'],['我的','profile']] },
  health_manager: { home: 'health-manager', heading: '患者工作', name: '示例健管师',
    tabs: [['工作台','health-manager'],['患者','health-manager/patients'],['随访','health-manager/follow-ups'],['消息','health-manager/communications'],['我的','profile']] },
  patient: { home: 'patient/main-dashboard', heading: '待办', name: '示例患者',
    tabs: [['首页','patient/main-dashboard'],['待办','patient/todos'],['方案','rehab-plans'],['消息','patient/communications'],['我的','profile']] },
};

const roleWorkers = process.env.REHAB_SERIAL_BROWSER_SCENARIOS === '1' ? 1 : 4;
test('shared Web entry opens the correct workspace and responsive navigation for each role', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), concurrency: roleWorkers, timeout: 45000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', headless: true });
  t.after(() => browser.close());
  const screenshots = process.env.REHAB_HOME_EVIDENCE;
  if (screenshots) mkdirSync(screenshots, { recursive: true });
  await Promise.all(Object.entries(roles).map(([role, { home, heading, name, tabs }]) => t.test(role, async roleTest => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    roleTest.after(() => page.close());
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const pathname = url.pathname.replace(/^\/medical/, '');
      if (pathname.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, pathname) });
      if (!pathname.startsWith('/api/')) return route.fulfill({ path: path.join(dist, 'index.html') });
      let json = [];
      if (pathname.endsWith('/auth/config')) json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
      if (pathname.endsWith('/auth/session')) json = { authenticated: true, identity_state: 'bound', clinical_access: true,
        user: { id: 'layout-' + role, role, name, is_active: true } };
      if (pathname.endsWith('/followup-workbench')) json = { items: [], total: 0, skip: 0, limit: Number(url.searchParams.get('limit')) };
      if (['/api/doctors/statistics', '/api/health-managers/statistics'].includes(pathname)) json = { patientCount: 2 };
      if (pathname.endsWith('/training-review-queue')) json = { items: [{ id: 'review', patient_id: 'patient', patient_name: '示例患者',
        plan_id: 'plan', plan_name: '步行训练', performed_at: '2026-12-01T08:00:00Z' }], total: 1 };
      if (pathname.endsWith('/todo-center')) json = { items: [{ id: 'task', type: 'questionnaire', title: '本周康复自评',
        status: 'pending', href: '/app/patient/questionnaires' }], source_errors: [] };
      if (pathname.endsWith('/patient-context')) json = { patient_id: 'sample-patient' };
      if (pathname.endsWith('/my-plans')) json = { items: [], total: 0, skip: 0, limit: 5, status_counts: { active: 0, completed: 0 } };
      if (pathname.endsWith('/clinical/education')) json = { courses: [], materials: role === 'patient' ? [{
        id: 'material', title: '开始康复训练前的准备', status: 'assigned' }] : [] };
      if (pathname.endsWith('/patient-assistant/conversation')) json = { messages: [], next_before: null };
      if (pathname.endsWith('/communications/contacts')) json = [{ id: 'doctor', role: 'doctor', name: '示例医生' }];
      return route.fulfill({ json });
    });
    await page.goto(origin + '/medical/app');
    await page.waitForURL('**/medical/app/' + home);
    await page.getByRole('main').getByRole('heading', { name: heading, exact: true }).waitFor({ timeout: 8000 });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
      const nav = page.getByRole('navigation', { name: '角色导航', exact: true });
      if (tabs) {
        await nav.waitFor();
        assert.deepEqual(await nav.getByRole('link').allTextContents(), tabs.map(([title]) => title));
        for (const [title, route] of tabs) {
          assert.equal(await nav.getByRole('link', { name: title, exact: true }).getAttribute('href'), '/medical/app/' + route);
        }
        assert.equal(await nav.locator('[aria-current=page]').textContent(), tabs[0][0]);
        await page.waitForFunction(mobile => {
          const element = document.querySelector('nav[aria-label="角色导航"]');
          return element && (getComputedStyle(element).position === 'fixed') === mobile;
        }, width === 390);
        const rect = await nav.boundingBox();
        assert.ok(width === 390 ? rect.y > 700 && rect.y + rect.height <= 845 : rect.y < 100, JSON.stringify({ role, width, rect }));
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), role + ' overflow at ' + width);
      if (screenshots) {
        await page.waitForLoadState('networkidle');
        await page.screenshot({ path: path.join(screenshots, role + '-' + width + '.png'), animations: 'disabled' });
      }
    }
    if (tabs) {
      const nav = page.getByRole('navigation', { name: '角色导航' });
      const [label, route] = tabs[role === 'doctor' ? 3 : 1];
      await nav.getByRole('link', { name: label, exact: true }).click();
      await page.waitForURL('**/medical/app/' + route);
      assert.equal(await nav.locator('[aria-current=page]').textContent(), label);
      await nav.getByRole('link', { name: tabs[0][0], exact: true }).click();
      await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    }
    assert.deepEqual(errors, []);
  })));
});
