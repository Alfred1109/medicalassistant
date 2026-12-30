const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const origin = 'https://rehab.test';
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');

test('patient invitation preserves the project across OIDC, requires confirmation and isolates history', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 45000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  const code = 'a'.repeat(32), id = '1'.repeat(24);
  const base = origin + '/medical', invite = base + '/invite?code=' + code;
  const info = {project_name:'示例康复项目',project_id:1,inviter_name:'示例治疗师',role:'health_manager'};
  let role = '', preview = 200, outcome = 200, requests = 0, badLogin = true;
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  const capture = async name => {
    if (process.env.REHAB_HOME_EVIDENCE) await page.screenshot({animations:'disabled',
      path:path.join(process.env.REHAB_HOME_EVIDENCE, 'web-' + name + '.png')});
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  };
  const press = name => page.getByRole('button',{name,exact:true}).press('Enter');
  await page.context().addCookies([{ name:'__Host-rehab_csrf',value:'proof',url:origin,secure:true }]);
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const endpoint = url.pathname.replace(/^\/medical/, '');
    if (endpoint.startsWith('/assets/')) return route.fulfill({ path:path.join(dist,endpoint) });
    if (!endpoint.startsWith('/api/')) return route.fulfill({ path:path.join(dist,'index.html') });
    const user = role && role !== 'pending' ? {id:'tester',role,name:'示例用户',is_active:true} : null;
    let json = [], status = 200;
    if (endpoint.endsWith('/auth/config')) json = {mode:'oidc',login_url:base+'/api/auth/oidc/start',registration_url:'https://medvault.test/register'};
    if (endpoint.endsWith('/auth/session')) {
      status = role ? 200 : 401;
      json = {authenticated:!!role,identity_state:user?'bound':role?'pending_binding':null,clinical_access:!!user,user};
    }
    if (endpoint.endsWith('/oidc/start')) {
      if (!badLogin) role='pending';
      const callback=base+'/auth/oidc/complete'+(badLogin?'?error=OIDC_VALIDATION_FAILED':'');
      return route.fulfill({contentType:'text/html',body:'<script>location.replace('+JSON.stringify(callback)+')</script>'});
    }
    if (endpoint.endsWith('/users/me')) json = user;
    if (endpoint.endsWith('/access-applications/mine')) json = {status:'pending',id,invitation:info};
    if (endpoint.endsWith('/invitations/preview')) {
      assert.equal(url.searchParams.get('code'),code);
      status=preview; json=status===200?info:{};
    }
    if (endpoint.endsWith('/invitations')) {
      const fixture = process.env.REHAB_QR_FIXTURE;
      const image = fixture ? require('node:fs').readFileSync(fixture).toString('base64')
        : 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=';
      json={...info,image:'data:image/png;base64,'+image,expires_at:'2026-12-30T03:00:00Z'};
    }
    if (/\/invitations\/(apply|check)$/.test(endpoint)) {
      assert.equal(request.headers()['x-csrf-token'],'proof');
      assert.deepEqual(request.postDataJSON(),{code});
      assert.equal(endpoint.split('/').pop(),role==='pending'?'apply':'check');
      ++requests; status=outcome; json=status===200?(role==='pending'?{id,status:'pending'}:{status:'linked'}):{};
    }
    if (endpoint.endsWith('/my-assessments')) json={items:[{title:'步行能力评估',purpose:'initial_assessment',confirmed_at:'2026-12-29T02:00:00Z'}],more:false};
    return route.fulfill({json,status});
  });
  await page.goto(invite);
  await page.getByText('注册 MedVault 账号').waitFor();
  await capture('guest');
  await press('使用 MedVault 账号登录');
  await page.getByText(/登录验证未完成/).waitFor();
  badLogin=false;
  await page.goto(base+'/api/auth/oidc/start',{waitUntil:'commit'});
  await page.getByText('确认并申请关联').waitFor();
  assert.equal(requests,0);
  await press('确认并申请关联');
  await page.getByText(new RegExp(id)).waitFor();
  await capture('pending');
  await page.goto(base+'/auth/login');
  await page.getByText(new RegExp(id)).waitFor();
  role='patient'; outcome=409;
  await page.goto(invite);
  await press('核对本人档案');
  await page.getByText(/信息待核验/).waitFor();
  await capture('review');
  preview=503;
  await page.reload();
  await page.getByText(/暂时无法核实/).waitFor();
  preview=200; outcome=200;
  await press('重试');
  await press('核对本人档案');
  await page.getByRole('link',{name:'进入患者首页'}).press('Enter');
  await page.waitForURL('**/app/patient/main-dashboard');
  assert.equal(requests,3);
  await page.goto(base+'/app/profile');
  await press('我的评估记录');
  await page.getByText(/步行能力评估/).waitFor();
  await capture('history');
  role='health_manager';
  await page.goto(base+'/app/profile');
  await press('生成邀请二维码');
  await page.getByAltText('患者邀请二维码').waitFor();
  const qr = await page.getByAltText('患者邀请二维码').boundingBox();
  assert.ok(qr.y > 55 && qr.y + qr.height < 580, 'QR code must clear both fixed bars');
  await capture('badge-small');
  await page.setViewportSize({width:1280,height:820});
  await capture('badge');
  await page.goto(invite);
  await page.getByText(/信息待核验/).waitFor();
  assert.equal(await page.getByText('核对本人档案').count(),0);
  role=''; preview=410;
  await page.reload();
  await page.getByText(/邀请二维码无效/).waitFor();
  await capture('expired');
  assert.deepEqual(errors,[]);
});
