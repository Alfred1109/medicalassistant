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
    tabs: [['工作台','doctor'],['患者','doctor/patients'],['任务','doctor/tasks'],['康复','rehab-plans'],['我的','profile']] },
  health_manager: { home: 'health-manager', heading: '患者工作', name: '示例健管师',
    tabs: [['工作台','health-manager'],['患者','health-manager/patients'],['任务','health-manager/tasks'],['康复','rehab-plans'],['我的','profile']] },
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
    page.setDefaultTimeout(7000);
    await page.context().addCookies([{name:'__Host-rehab_csrf',value:'test-csrf',url:origin,secure:true}]);
    const errors = [];
    let inboxFails = true;
    let claimed = false, claimRevision = 0, colleague = false;
    page.on('pageerror', error => errors.push(error.message));
    let display;
    const respond = async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const pathname = url.pathname.replace(/^\/medical/, '');
      if (pathname.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, pathname) });
      if (!pathname.startsWith('/api/')) return route.fulfill({ path: path.join(dist, 'index.html') });
      let json = [];
      if (display && pathname === '/api/settings/me') json = {
        ui_revision: 1, ui: display,
        platform: { revision: 0, role_palette: role === 'patient' ? 'peach' : 'professional',
          ui: { palette: 'role', theme: 'light', language: 'zh-CN', compactMode: false, enableAnimations: true } },
      };
      if (pathname.endsWith('/auth/config')) json = { mode: 'oidc', login_url: origin + '/medical/api/auth/oidc/start' };
      if (pathname.endsWith('/auth/session')) json = { authenticated: true, identity_state: 'bound', clinical_access: true,
        user: { id: 'layout-' + role, role, name, is_active: true } };
      if (pathname.endsWith('/followup-workbench')) json = { items: [], total: 0, skip: 0, limit: Number(url.searchParams.get('limit')) };
      if (['/api/doctors/statistics', '/api/health-managers/statistics'].includes(pathname)) json = { patientCount: 2 };
      if (pathname.endsWith('/training-review-queue')) json = { items: [{ id: 'review', patient_id: 'patient', patient_name: '示例患者',
        plan_id: 'plan', plan_name: '步行训练', performed_at: '2026-12-01T08:00:00Z' }], total: 1 };
      if (pathname.endsWith('/episode-inbox')) {
        if (inboxFails) return route.fulfill({status:503,json:{detail:'unavailable'}});
        json = {items:[{patient_name:'示例患者',patient_id:'patient-a',plan_id:'plan-a',
          name:'步行耐力与日常活动能力训练 · 第二阶段',due:'2026-12-01',checked_at:'2026-12-01T08:00:00Z',
          tasks:['有训练反馈待核验','已到目标复核日期，请准备随访'],digest:'a'.repeat(64),revision:claimRevision,
          owner:colleague ? {mine:false,name:'演示同事',until:'2026-12-01T08:30:00Z'} : claimed?{mine:true,until:'2026-12-01T08:30:00Z'}:null}],after:null};
      }
      if (pathname.endsWith('/plans/plan-a/episode/task')) {
        assert.equal(route.request().headers()['x-csrf-token'],'test-csrf');
        assert.equal(route.request().postDataJSON().action,claimed?'release':'claim');
        assert.equal(route.request().postDataJSON().revision,claimRevision);
        claimRevision++;
        if (claimRevision===3) {
          colleague=true;
          return route.fulfill({status:409,json:{detail:'TASK_BUSY'}});
        }
        claimed=!claimed; json={revision:claimRevision};
      }
      if (pathname.endsWith('/todo-center')) json = { items: [{ id: 'task', type: 'questionnaire', title: '本周康复自评',
        status: 'pending', href: '/app/patient/questionnaires' }], source_errors: [] };
      if (pathname.endsWith('/patient-context')) json = { patient_id: 'sample-patient' };
      if (pathname.endsWith('/my-plans')) json = { items: [], total: 0, skip: 0, limit: 5, status_counts: { active: 0, completed: 0 } };
      if (pathname.endsWith('/clinical/education')) json = { courses: [], materials: role === 'patient' ? [{
        id: 'material', title: '开始康复训练前的准备', status: 'assigned' }] : [] };
      if (pathname.endsWith('/patient-assistant/conversation')) json = { messages: [], next_before: null };
      if (pathname.endsWith('/communications/contacts')) json = [{ id: 'doctor', role: 'doctor', name: '示例医生' }];
      return route.fulfill({ json });
    };
    await page.route('**/*', respond);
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
      const clinical = role === 'doctor' || role === 'health_manager';
      if (clinical) {
        await page.getByText('示例患者 · 步行训练').waitFor();
        const row = await page.getByText('示例患者 · 步行训练').boundingBox();
        assert.ok(row && row.y+row.height < 785, 'training row above bottom navigation');
        const tools = page.getByRole('region',{name:'常用业务'});
        for (const title of role==='doctor'?['知识中心','AI 助手']:['医患沟通','随访管理'])
          await tools.getByRole('link',{name:title,exact:true}).waitFor();
      }
      const [label, route] = tabs[clinical ? 2 : 1];
      await nav.getByRole('link', { name: label, exact: true }).click();
      await page.waitForURL('**/medical/app/' + route);
      assert.equal(await nav.locator('[aria-current=page]').textContent(), label);
      if (clinical) {
        await page.getByText('待办加载失败，请刷新重试。').waitFor();
        inboxFails=false;
        await page.getByRole('button',{name:'刷新待办'}).press('Enter');
        await page.getByText('领取 30 分钟').waitFor();
        assert.equal(await page.getByText('打开方案',{exact:true}).getAttribute('href'),'/medical/app/rehab-plans?patientId=patient-a&planId=plan-a');
        for (const width of [1440,390,320]) {
          await page.setViewportSize({width,height:width===1440?960:844});
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          if (screenshots) await page.screenshot({path:path.join(screenshots, role+'-tasks-'+width+'.png'),animations:'disabled'});
        }
        await page.getByText('领取 30 分钟').press('Enter');
        await page.getByText('释放待办').waitFor();
        assert.equal(await page.evaluate(()=>document.activeElement.textContent), '释放待办');
        await page.keyboard.press('Enter');
        await page.getByText('领取 30 分钟').waitFor();
        await page.getByText('领取 30 分钟').press('Enter');
        await page.getByText(/领取状态或依据可能已变化/).waitFor();
        await page.getByText(/领取人：演示同事/).waitFor();
        assert.equal(await page.getByRole('button',{name:/领取 30 分钟|释放待办/}).count(),0);
        colleague=false;
        const categories=page.getByRole('navigation',{name:'任务分类'});
        await categories.getByText('随访处理').click();
        await page.getByText('暂无待审阅或逾期随访。').waitFor();
        await categories.getByText('监测预警').click();
        await page.getByText('暂无待处置预警。').waitFor();
        await categories.getByText('疗程跟踪').click();
        await page.getByText('领取 30 分钟').waitFor();
        await categories.getByText('训练核验').click();
        await page.getByText('示例患者 · 步行训练').waitFor();
        await page.reload();
        await page.getByText('示例患者 · 步行训练').waitFor();
        await page.goBack();
        await page.getByText('领取 30 分钟').waitFor();
      }
      await nav.getByRole('link', { name: tabs[0][0], exact: true }).click();
      await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    }
    const mobile = await browser.newPage({ isMobile: true, hasTouch: true, viewport: {width: 390, height: 844} });
    roleTest.after(() => mobile.close());
    mobile.on('pageerror', error => errors.push(error.message));
    await mobile.route('**/*', respond);
    await page.setViewportSize({width: 1440, height: 960});
    await Promise.all([page, mobile].map(p => p.emulateMedia({reducedMotion:'reduce'})));
    for (const theme of ['light', 'dark']) {
      for (const palette of ['professional', 'peach', 'candy']) {
        display = { theme, palette };
        await Promise.all([page, mobile].map(async p => {
          const label = [role, theme, palette, p.viewportSize().width].join('-');
          await p.goto(origin + '/medical/app/' + home);
          await p.waitForSelector('html[data-theme="' + theme + '"][data-palette="' + palette + '"]');
          await p.getByRole('main').getByRole('heading', {name:heading,exact:true}).waitFor();
          await p.evaluate(() => document.fonts.ready);
          const control = p.locator('main .MuiButton-containedPrimary').first();
          if (tabs && p === page) await control.hover();
          if (tabs && p === mobile) {
            await p.locator('nav [aria-current=page]').tap();
            assert.ok((await control.boundingBox()).height >= 44, label + ' touch height');
          }
          const state = await p.evaluate(() => {
            const css = selector => {
              const el = document.querySelector(selector);
              if (!el) return null;
              const style = getComputedStyle(el);
              return [style.color, style.backgroundColor];
            };
            return {
              overflow: document.documentElement.scrollWidth - innerWidth,
              primary: css('main .MuiButton-containedPrimary'),
              selected: css('.MuiDrawer-paper .Mui-selected'),
              accent: getComputedStyle(document.documentElement).getPropertyValue('--rehab-nav-ink').trim(),
            };
          });
          assert.equal(state.overflow, 0, label);
          if (tabs) assert.ok(contrast(...state.primary) >= 4.5, label + ': ' + state.primary);
          else if (p === page) {
            assert.ok(state.accent.startsWith('#'));
            assert.equal(state.selected[0], 'rgb(' + state.accent.slice(1).match(/../g).map(n=>parseInt(n,16)).join(', ') + ')');
            assert.ok(contrast(...state.selected) >= 4.5);
          }
          if (process.env.REHAB_DESIGN_SHOTS) await p.screenshot({
            path: path.join(process.env.REHAB_DESIGN_SHOTS, label + '.png'), animations:'disabled',
          });
        }));
      }
    }
    assert.deepEqual(errors, []);
  })));
});

function contrast(foreground, background) {
  const luminance = rgb => rgb.match(/\d+/g).slice(0,3).map(n=>Number(n)/255)
    .map(c=>c<=0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4)
    .reduce((sum, c, i)=>sum+c*[0.2126,0.7152,0.0722][i],0);
  const [a,b] = [foreground,background].map(luminance);
  return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
}
