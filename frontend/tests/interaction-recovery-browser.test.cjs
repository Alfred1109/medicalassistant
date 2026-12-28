const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const origin = 'https://workspace.test';
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');

test('scoped settings, recoverable forms and notification pagination', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: {width: 390, height: 790}, reducedMotion:'reduce' });
  page.setDefaultTimeout(6000);
  const open = route => page.goto(origin + '/medical/app/' + route);
  const button = name => page.getByRole('button', {name, exact:true});
  const tab = name => page.getByRole('tab', {name, exact:true});
  await page.context().addCookies([{name:'__Host-rehab_csrf',value:'test',url:origin,secure:true}]);
  let role = 'admin', unavailable = true, clears = 0, dailyUnavailable = true, savedDaily = null;
  const writes = [], submissions = [], errors = [];
  const rows = Array.from({length:22}, (_, i) => ({id:String(i+1).padStart(24,'0'), title:'通知'+i,
    content:'合成数据', notification_type:'message', read:false, time:new Date().toISOString()}));
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname.replace(/^\/medical/, '');
    if (!p.startsWith('/api/')) return route.fulfill({path:path.join(dist,p.startsWith('/assets/') ? p : 'index.html')});
    let json = [];
    if (p.endsWith('/auth/session')) json = {authenticated:true,identity_state:'bound',clinical_access:true,
      user:{id:'synthetic',name:'演示',role,is_active:true}};
    if (p.endsWith('/auth/config')) json = {mode:'oidc',login_url:origin+'/medical/api/auth/oidc/start'};
    if (p.endsWith('/settings/operations')) {
      if (request.method() !== 'GET') writes.push(request.postDataJSON());
      if (unavailable) return route.fulfill({status:503,json:{}});
      json = {maintenance_mode:false,data_retention_days:1000,backup_frequency:'daily',
        log_level:'info',session_timeout_minutes:480,login_notifications:true};
    }
    if (p.endsWith('/patients/daily-records') && request.method() === 'GET') {
      if (dailyUnavailable) return route.fulfill({status:503,json:{}});
      json = savedDaily ? [savedDaily] : [];
    }
    if (p.endsWith('/patients/daily-records') && request.method() === 'POST') {
      submissions.push(request.postDataJSON());
      if (submissions.length === 1) return route.abort('failed');
      savedDaily = json = {...submissions[0], id:'string:demo'};
    }
    if (p.includes('/patients/daily-records/') && request.method() === 'PUT') {
      savedDaily = json = {...request.postDataJSON(),id:savedDaily.id};
    }
    if (p.endsWith('/notifications/')) {
      const skip = Number(url.searchParams.get('skip'));
      json = rows.slice(skip,skip+Number(url.searchParams.get('limit')));
    }
    if (request.method() === 'DELETE' && p.includes('/notifications/')) {
      if (p.endsWith('/clear-all')) {
        clears++;
        return route.fulfill({status:503,json:{}});
      }
      const index = rows.findIndex(row=>p.endsWith('/'+row.id));
      if (index >= 0) rows.splice(index,1);
    }
    await route.fulfill({json});
  });

  await open('admin/settings');
  await tab('安全设置').click();
  await page.getByText(/设置读取失败/).waitFor();
  assert.ok(await button('保存安全设置').isDisabled());
  unavailable = false;
  await button('重试').click();
  await tab('系统管理').click();
  await page.getByRole('spinbutton').fill('30');
  await tab('安全设置').click();
  await page.locator('input[type=checkbox]:visible').last().uncheck();
  await button('保存安全设置').click();
  await page.getByText('设置已保存。').waitFor();
  assert.deepEqual(writes.map(change=>change.values), [{session_timeout_minutes:480,login_notifications:false}]);
  await tab('系统管理').click();
  assert.equal(await page.getByRole('spinbutton').inputValue(),'30');
  page.once('dialog', dialog => dialog.dismiss());
  await button('保存系统设置').click();
  assert.equal(writes.length,1);

  role = 'doctor';
  await open('agents/new');
  await page.locator('input[name=name]').fill('未提交');
  await button('返回').click();
  await button('继续填写').click();
  assert.equal(await page.locator('input[name=name]').inputValue(),'未提交');
  await button('返回').click();
  await button('放弃填写').click();
  await page.waitForURL('**/app/agents');

  role = 'patient';
  await open('patient/daily-records?action=today');
  await page.getByText('记录未加载，请刷新重试。').waitFor();
  assert.equal(await page.getByRole('dialog').count(),0);
  dailyUnavailable = false;
  await button('刷新记录').click();
  await page.getByRole('dialog').getByText('添加新记录').waitFor();
  assert.ok(await button('语音录入').evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight && el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }), '语音录入初始可见且未被操作区遮挡');
  const completed = page.getByLabel('是否完成训练');
  assert.equal(await completed.inputValue(), '');
  assert.equal(await completed.evaluate(el => el.labels[0].getAttribute('data-shrink')), 'true');
  await button('取消').click();
  await page.getByRole('dialog').waitFor({state:'detached'});
  assert.equal(await page.getByRole('dialog').count(),0);
  await page.locator('main .MuiInputAdornment-root button').first().click();
  await page.getByRole('gridcell').first().waitFor();
  assert.match(await page.locator('.MuiPickersCalendarHeader-label').first().innerText(), /月/);
  await page.keyboard.press('Escape');
  await page.getByRole('gridcell').first().waitFor({state: 'hidden'});
  await button('添加记录').click();
  await page.getByText('平静',{exact:true}).click();
  await page.getByText('睡得香',{exact:true}).click();
  await page.locator('textarea:visible').first().fill('草稿');
  assert.ok(await button('保存记录').isDisabled());
  await page.getByText('无痛 (0)',{exact:true}).click();
  assert.ok(await button('保存记录').isDisabled());
  await page.getByLabel('是否完成训练').selectOption('false');
  await page.getByRole('button',{name:'语音录入'}).waitFor();
  await button('保存记录').click();
  await page.getByRole('dialog').getByRole('alert').waitFor();
  await page.keyboard.press('Escape');
  await button('继续填写').click();
  assert.equal(await page.locator('textarea:visible').first().inputValue(),'草稿');
  await button('保存记录').click();
  await button('编辑').waitFor();
  assert.equal(submissions[0].pain_level,0);
  assert.ok(submissions[0].request_id);
  assert.deepEqual(submissions[1], submissions[0]);
  await open('patient/daily-records?action=today');
  await page.getByRole('dialog').getByText('编辑记录').waitFor();
  assert.equal(await page.getByLabel('是否完成训练').inputValue(),'false');
  await button('取消').click();
  await open('patient/main-dashboard');
  await page.getByRole('link',{name:'日常记录',exact:true}).click();
  await page.getByRole('dialog').getByText('编辑记录').waitFor();
  await page.locator('textarea:visible').first().fill('今日已更新');
  await button('保存记录').click();
  await page.waitForURL('**/app/patient/main-dashboard');
  assert.equal(savedDaily.note,'今日已更新');

  await open('notifications');
  const menu = async name => {
    await button('更多选项').click();
    await page.getByRole('menuitem',{name}).click();
  };
  await button('删除').first().click();
  await button('下一页').click();
  await page.getByText('第 2 页').waitFor();
  await menu('通知设置');
  await tab('通知设置').waitFor();
  await page.goBack();
  await page.getByText('第 2 页').waitFor();
  await button('删除').first().click();
  await page.getByText('第 1 页').waitFor();
  await button('删除').nth(19).waitFor();
  assert.ok(await button('下一页').isDisabled());
  await menu('清空所有通知');
  await button('取消').click();
  assert.equal(clears,0);
  await menu('清空所有通知');
  await button('确认清空').click();
  await page.getByText('清空通知失败，请重试。').waitFor();
  assert.equal(clears,1);
  assert.equal(await button('删除').count(),20);
  assert.deepEqual(errors,[]);
});
