const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://admin-plan.test';

test('admin plan list pages, searches, reports errors and retains filters', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 60000,
}, async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome', args:['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage({ timezoneId:'Asia/Shanghai',viewport:{width:390,height:844} });
  page.setDefaultTimeout(7000);
  await page.context().addCookies([{name:'__Host-rehab_csrf',value:'test-csrf',url:origin,secure:true}]);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  let fail = true;
  let data = Array.from({length:101}, (_, i) => ({_id:'plan-'+String(i).padStart(3,'0'),
    name:'方案 '+String(i).padStart(3,'0'), description:i === 100 ? '特殊描述' : '普通描述',
    status:i === 100 ? 'completed' : 'active', start_date:'2026-12-01T00:00:00', exercise_count:3,
    exercise_source: i === 100 ? 'published' : 'base'}));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname.replace(/^\/medical/, '');
    if (pathname.startsWith('/assets/')) return route.fulfill({path:path.join(dist, pathname)});
    if (!pathname.startsWith('/api/')) return route.fulfill({path:path.join(dist,'index.html')});
    let json = [];
    if (pathname === '/api/auth/config') json = {mode:'oidc',login_url:origin+'/medical/api/auth/oidc/start'};
    else if (pathname === '/api/auth/session') json = {authenticated:true,clinical_access:true,identity_state:'bound',user:{id:'admin-a',role:'admin',name:'管理员',is_active:true}};
    else if (pathname === '/api/users/me') json = {id:'admin-a',role:'admin',name:'管理员',is_active:true};
    else if (pathname === '/api/rehabilitation/plans/page') {
      if (fail) { fail = false; return route.fulfill({status:503,json:{message:'模拟服务不可用'}}); }
      const q = (url.searchParams.get('q') || '').toLowerCase();
      if (q === '迟到') await new Promise(resolve => setTimeout(resolve, 700));
      const status = url.searchParams.get('status');
      let filtered = data.filter(row => (!q || (row.name + row.description).toLowerCase().includes(q)) && (!status || row.status === status));
      const sort = url.searchParams.get('sort');
      if (sort === 'name') filtered = filtered.sort((a,b) => a.name.localeCompare(b.name));
      const skip = Number(url.searchParams.get('skip')); const limit = Number(url.searchParams.get('limit'));
      json = {items:filtered.slice(skip, skip + limit),total:filtered.length,skip,limit};
    } else if (pathname.startsWith('/api/rehabilitation/plans/') && request.method() === 'DELETE') {
      const id = pathname.split('/').pop();
      if (id === 'plan-100' || id === 'plan-001') return route.fulfill({status:409,json:{message:'已有发布记录的方案不能删除，请撤回并保留历史'}});
      data = data.filter(row => row._id !== id);
      return route.fulfill({status:204,body:''});
    }
    return route.fulfill({json}).catch(() => {}); // an obsolete search can be aborted
  });
  await page.goto(origin+'/medical/app/rehab-plans');
  await page.getByText('模拟服务不可用').waitFor();
  assert.equal(await page.getByText('暂无康复方案。').count(),0);
  await page.getByRole('button',{name:'重试'}).click();
  await page.getByText('共 101 个康复方案').waitFor();
  assert.equal(await page.getByRole('button',{name:'查看详情'}).count(),0); // links, not buttons
  assert.equal(await page.getByRole('link',{name:'查看详情'}).count(),20);
  await page.getByRole('button',{name:'下一页'}).click();
  await page.getByText('第 2 / 6 页').waitFor();
  await page.getByRole('button',{name:'上一页',exact:true}).click();
  await page.getByText('第 1 / 6 页').waitFor();
  await page.getByRole('checkbox',{name:'选择 方案 000'}).check();
  await page.getByRole('checkbox',{name:'选择 方案 001'}).check();
  await page.getByRole('button',{name:'批量删除'}).click();
  await page.getByRole('button',{name:'确认删除'}).click();
  await page.getByText('成功删除 1 个，失败 1 个', {exact:false}).waitFor();
  await page.getByText('共 100 个康复方案').waitFor();
  const search = page.getByRole('textbox',{name:'搜索康复方案'});
  await search.fill('迟到');
  await page.waitForTimeout(300); // allow the delayed request to start
  await search.fill('特殊描述');
  await page.getByText('共 1 个康复方案').waitFor();
  await page.waitForTimeout(800);
  assert.equal(await page.getByText('共 1 个康复方案').count(), 1);
  await page.getByText('方案 100',{exact:true}).waitFor();
  for (const view of ['网格视图','列表视图']) {
    await page.getByRole('button',{name:view}).click();
    await page.getByText('已完成',{exact:true}).waitFor();
    await page.getByText('开始日期：2026年12月01日').waitFor();
    await page.getByText('已发布运动：3 项').waitFor();
  }
  await page.getByRole('button',{name:'删除',exact:true}).click();
  await page.getByRole('button',{name:'确认删除'}).click();
  await page.getByText('已有发布记录的方案不能删除', {exact:false}).waitFor();
  assert.equal(await search.inputValue(), '特殊描述');
  await page.getByRole('link',{name:'查看详情'}).click();
  assert.match(page.url(), /rehab-plans\/plan-100/);
  await page.goBack();
  await page.getByText('共 1 个康复方案').waitFor();
  assert.equal(await page.getByRole('textbox',{name:'搜索康复方案'}).inputValue(), '特殊描述');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
});
