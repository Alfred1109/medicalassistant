const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {existsSync} = require('node:fs');
let chromium;
try { ({chromium} = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://appearance.example.test';
const url = origin + '/medical/app/';
const shots = process.env.REHAB_REVIEW_SHOTS;

test('appearance separates platform defaults from per-account overrides and preserves unsaved choices', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 60000,
}, async t => {
  const browser = await chromium.launch({executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args:['--no-sandbox']});
  t.after(() => browser.close());
  const errors = [], writes = [];
  const platform = {revision:0, ui:{palette:'role',theme:'light',language:'zh-CN',compactMode:false,enableAnimations:true}};
  const accounts = {};
  let fault = '';
  async function open(role, route = 'settings') {
    const user = {id:role, role, name:'界面测试', is_active:true};
    const record = accounts[role] ??= {ui:{},ui_revision:0};
    const snapshot = () => ({...record,platform:{...platform,role_palette:role==='patient'?'peach':'professional'}});
    const page = await browser.newPage({viewport:{width:1280,height:920}, reducedMotion:'reduce'});
    page.setDefaultTimeout(5000);
    page.on('pageerror', e=>errors.push(e.message));
    await page.context().addCookies([{name:'__Host-rehab_csrf',value:'fixture',url:origin,secure:true}]);
    await page.route('**/*', async r=>{
      const request=r.request(), u=new URL(request.url()), p=u.pathname.replace(/^\/medical/,'');
      if(u.origin!==origin) return r.abort();
      if(!p.startsWith('/api/')) return r.fulfill({path:dist+(p.startsWith('/assets/')?p:'/index.html')});
      if(request.method()==='PUT') {
        const data=request.postDataJSON();
        writes.push({p,data});
        if(fault==='conflict') return r.fulfill({status:409,json:{detail:{code:'APPEARANCE_CHANGED'}}});
        if(fault==='wrong') return r.fulfill({json:snapshot()});
        if(p==='/api/admin/settings/appearance'){
          assert.equal(role,'admin');
          assert.equal(data.revision,platform.revision);
          platform.ui=data.ui;platform.revision++;
          return r.fulfill({json:snapshot().platform});
        }
        assert.equal(p,'/api/settings/me');
        assert.equal(data.ui_revision, record.ui_revision);
        Object.assign(record.ui,data.ui);
        data.inherit.forEach(key=>delete record.ui[key]);
        record.ui_revision++;
        return r.fulfill({json:snapshot()});
      }
      if(p==='/api/settings/me' && fault==='load') return r.fulfill({status:503,json:{}});
      const json=p.endsWith('/auth/config')?{mode:'oidc',login_url:origin+'/medical/api/auth/oidc/start'}
        :p.endsWith('/auth/session')?{authenticated:true,identity_state:'bound',clinical_access:true,user}
        :p.endsWith('/users/me')?user:p.endsWith('/settings/me')?snapshot():[];
      return r.fulfill({json});
    });
    await page.goto(url+route);
    if(route==='settings')await page.getByRole('tab',{name:'界面设置'}).click();
    return page;
  }
  async function check(page,label) {
    for(const width of [320,390,1280]){
      await page.setViewportSize({width,height:844});
      await page.evaluate(()=>document.fonts.ready);
      await page.waitForTimeout(200);
      if(label !== 'patient') {
        const selected = page.getByRole('tab',{selected:true});
        assert.ok(await selected.evaluate(el => {
          const rect=el.getBoundingClientRect(), parent=el.parentElement.parentElement.getBoundingClientRect();
          return rect.left >= parent.left-1 && rect.right <= parent.right+1 && el.scrollWidth <= el.clientWidth+1;
        }), 'selected settings tab is legible: '+label+width);
      }
      if(shots) await page.screenshot({path:path.join(shots,'appearance-'+label+width+'.png'),fullPage:true,animations:'disabled'});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0,label+width);
    }
  }
  const button=(p,name)=>p.getByRole('button',{name,exact:true});
  const admin=await open('admin','admin/settings');
  await admin.getByText('平台默认外观',{exact:true}).waitFor();
  await check(admin,'admin');
  await admin.getByRole('combobox',{name:/阅读模式/}).click();
  await admin.getByRole('option',{name:'舒适阅读',exact:true}).click();
  await admin.getByText('梦幻糖果色',{exact:true}).click();
  await admin.getByRole('tab',{name:'安全设置'}).click();
  await button(admin,'继续填写').click();
  await button(admin,'保存平台默认').click();
  await admin.keyboard.press('Escape');
  assert.equal(writes.length,0);
  await button(admin,'保存平台默认').click();
  await button(admin,'确认更改').click();
  await admin.getByText(/平台默认已保存/).waitFor();
  await admin.waitForSelector('html[data-reading=comfortable]');
  assert.equal(await admin.locator('html').evaluate(el=>getComputedStyle(el).fontSize),'18px');
  assert.equal(writes[0].data.ui.reading,'comfortable');
  assert.equal(writes[0].p,'/api/admin/settings/appearance');
  assert.equal(await admin.locator('html').getAttribute('data-palette'),'candy');
  await button(admin,'我的外观').click();
  await admin.getByRole('combobox',{name:/阅读模式/}).click();
  await admin.getByRole('option',{name:'大字阅读',exact:true}).click();
  await admin.getByText('专业工作台',{exact:true}).click();
  await admin.getByRole('combobox',{name:/显示模式/}).click();
  await admin.getByRole('option',{name:'跟随系统'}).click();
  await button(admin,'保存个人外观').click();
  await admin.getByText('个人外观已保存。').waitFor();
  assert.deepEqual(writes[1].data.ui,{palette:'professional',theme:'auto',reading:'large'});
  await admin.waitForSelector('html[data-reading=large]');
  assert.equal(await admin.locator('html').evaluate(el=>getComputedStyle(el).fontSize),'20px');
  await admin.emulateMedia({colorScheme:'dark'});
  await admin.waitForSelector('html[data-theme=dark][data-palette=professional][data-motion=disabled]');
  await check(admin,'dark');
  const other=await open('admin');
  await other.getByText('个人外观',{exact:true}).waitFor();
  await other.waitForSelector('html[data-palette=professional]');
  await other.waitForSelector('html[data-reading=large]');
  await button(other,'全部跟随平台').click();
  await button(other,'保存个人外观').click();
  await other.waitForSelector('html[data-palette=candy]');
  await other.waitForSelector('html[data-reading=comfortable]');
  assert.deepEqual(accounts.admin.ui,{});
  for(const role of ['doctor','health_manager','patient']) {
    const page=await open(role,role==='patient'?'profile?view=account':'settings');
    await page.getByText('个人外观',{exact:true}).waitFor();
    await page.waitForSelector('html[data-palette=candy]');
    assert.equal(await button(page,'平台默认').count(),0);
    if(role==='patient') await check(page,'patient');
    await page.getByText('蜜桃奶酪鼠尾草',{exact:true}).click();
    await button(page,'保存个人外观').click();
    await page.waitForSelector('html[data-palette=peach]');
    assert.deepEqual(accounts[role].ui,{palette:'peach'});
  }
  const english=await open('health_manager');
  await english.getByRole('combobox',{name:/语言/}).click();
  await english.getByRole('option',{name:'English'}).click();
  await english.getByRole('combobox',{name:/紧凑模式/}).click();
  await english.getByRole('option',{name:'开启',exact:true}).click();
  await button(english,'保存个人外观').click();
  await english.getByText('Personal appearance saved.').waitFor();
  assert.deepEqual(writes.at(-1).data.ui,{language:'en-US',compactMode:true});
  assert.equal(await english.evaluate(()=>localStorage.getItem('rehabman.interface-language')),null);
  await check(english,'english');
  fault='load';
  const failed=await open('doctor');
  await failed.getByText(/未能读取外观设置/).waitFor();
  fault='wrong';
  await button(failed,'重试').click();
  await failed.getByText('专业工作台',{exact:true}).click();
  await button(failed,'保存个人外观').click();
  await failed.getByText(/未能确认保存结果/).waitFor();
  assert.equal(await failed.locator('html').getAttribute('data-palette'),'peach');
  fault='conflict';
  await button(failed,'重新读取').click();
  await button(failed,'放弃填写').click();
  await failed.getByText('专业工作台',{exact:true}).click();
  await button(failed,'保存个人外观').click();
  await failed.getByText(/设置已在别处更新/).waitFor();
  assert.deepEqual(errors,[]);
});
