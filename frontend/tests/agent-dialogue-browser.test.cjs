const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {existsSync} = require('node:fs');
let chromium;
try { ({chromium} = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://rehab.test';
const agent = {_id:'builtin-followup', builtin:true, name:'随访准备助手', description:'整理随访记录'};
test('clinician controls follow-up context and retains a failed question', {
  skip: !chromium || !existsSync(path.join(dist,'index.html')), timeout:180000,
}, async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/google-chrome',args:['--no-sandbox']});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:960}});
  await page.context().addCookies([{name:'__Host-rehab_csrf',value:'fixture',url:origin,secure:true}]);
  const queries = [];
  await page.route('**/*', async route=>{
    const req = route.request();
    const p = new URL(req.url()).pathname.replace(/^\/medical/,'');
    if (p.startsWith('/assets/')) return route.fulfill({path:path.join(dist,p)});
    if (!p.startsWith('/api/')) return route.fulfill({path:path.join(dist,'index.html')});
    let json = [];
    if (p.endsWith('/auth/session')) json = {authenticated:true,clinical_access:true,identity_state:'bound',user:{id:'demo',role:'doctor',name:'陈医生',is_active:true}};
    if (p.endsWith('/auth/config')) json = {mode:'oidc',login_url:origin+'/medical/api/auth/oidc/start'};
    if (p.endsWith('/agents/')) {
      const offset = Number(new URL(req.url()).searchParams.get('skip'));
      json = offset === 100 ? [{_id:'b'.repeat(24),name:'末页自建助手'}] :
        [agent,...Array.from({length:99},(_,i)=>({_id:String(i).padStart(24,'0'),name:'自建助手'+i}))];
    }
    if (p.endsWith('/followup-workbench')) json={items:[],total:0,skip:0,limit:3};
    if (p.endsWith('/training-review-queue')) json={items:[],total:0};
    if (p.endsWith('/episode-inbox')) json={items:[],after:null};
    if (p.endsWith('/'+agent._id)) json=agent;
    if (p.endsWith('/query')) {
      queries.push(req.postDataJSON());
      if (queries.length===5) return route.fulfill({status:409,json:{error:'AGENT_CONTEXT_CHANGED'}});
      if (queries.length===3) return route.fulfill({status:503,json:{error:'UNAVAILABLE'}});
      json={response:queries.length === 1 ? '1. 第二次步行是在什么情况下停下来的？当时有什么不适？\n2. 周五下午哪个时间段方便接听随访电话？' : '待核对通话时间',metadata:{agent_id:agent._id,turn_id:String(queries.length).repeat(24)}};
    }
    return route.fulfill({json});
  });
  async function shot(name) {
    await page.waitForTimeout(350);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if (process.env.REHAB_REVIEW_SHOTS) await page.screenshot({path:path.join(process.env.REHAB_REVIEW_SHOTS,name+'.png'),animations:'disabled'});
  }
  const tasks = origin+'/medical/app/doctor/tasks';
  const followup = page.getByRole('link',{name:'随访准备助手'});
  const categories = page.getByRole('navigation',{name:'任务分类'});
  await page.goto(tasks);
  await categories.waitFor();
  assert.equal(await followup.count(),0);
  await categories.getByRole('link',{name:'训练核验'}).click();
  await page.getByRole('link',{name:'训练反馈助手'}).waitFor();
  assert.equal(await followup.count(),0);
  await categories.getByRole('link',{name:'随访处理'}).click();
  await followup.click();
  await page.getByRole('button',{name:'返回任务'}).click();
  await page.waitForURL(tasks+'?queue=followups');
  // Returning should consume the assistant visit, not push a duplicate list.
  await page.locator('header').getByRole('button',{name:'返回上一页'}).click();
  await page.waitForURL(tasks+'?queue=training');
  await categories.getByRole('link',{name:'随访处理'}).click();
  await page.getByRole('link',{name:'随访准备助手'}).click();
  await page.getByRole('button',{name:'返回任务'}).waitFor();
  // On reload the in-memory caller is gone; preserve the named queue.
  await page.reload();
  await page.getByRole('button',{name:'返回任务'}).click();
  await page.waitForURL('**/doctor/tasks?queue=followups');
  assert.equal(queries.length,0);
  await page.goto(origin+'/medical/app/agents');
  await page.getByText(agent.name,{exact:true}).waitFor();
  await page.getByText('末页自建助手',{exact:true}).waitFor();
  await shot('catalog');
  await page.locator('main a[href$="/builtin-followup"]').press('Enter');
  const box = page.getByRole('textbox',{name:/输入问题|继续追问/});
  const button = name=>page.getByRole('button',{name,exact:true});
  await box.waitFor();
  await button('整理记录').press('Enter');
  assert.match(await box.inputValue(), /随访要点/);
  assert.equal(queries.length,0);
  assert.ok(await button('查找缺失信息').isDisabled());
  await box.fill('');
  assert.equal(await button('删除').count(),0);
  for (const [i,q] of ['患者自述：两次步行，第二次没走完。周五下午方便接电话，还未预约。请列出两条需要确认的问题。','刚才患者说什么时候方便接电话？是否已经预约？请用一句话回答。'].entries()) {
    await box.fill(q);
    await button('发送').press('Enter');
    await page.getByText('AI 草稿 · 非诊疗意见，请核对原始记录').nth(i).waitFor({timeout:80000});
  }
  assert.match(queries[1].previous_id,/^[a-f0-9]{24}$/);
  assert.equal(await page.getByRole('log').getByText(/患者自述：两次/).count(),1);
  await shot('dialogue');
  for (const width of [390,320]) {
    await page.setViewportSize({width,height:844});
    await shot('dialogue'+width);
    const dock = await page.locator('[data-role-dock]').boundingBox();
    const send = await button('发送').boundingBox();
    assert.equal(await button('发送').evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set(Array.from(range.getClientRects(), r => r.top)).size;
    }),1, 'send label fits a single line at '+width);
    assert.ok(send.y + send.height < dock.y, 'composer is above mobile navigation at ' + width);
    const history = page.getByRole('log');
    const bounds = await history.boundingBox();
    const latest = await history.getByText('待核对通话时间').boundingBox();
    assert.ok(latest.y >= bounds.y - 1 && latest.y + latest.height <= bounds.y + bounds.height + 1,
      'latest reply remains in view after narrowing to ' + width);
    // When all turns fit, End scrolls the page instead of the transcript.
    if (await history.evaluate(el => el.scrollHeight <= el.clientHeight)) continue;
    await history.focus();
    await history.evaluate(el => {
      el.scrollTop = el.scrollHeight;
      delete el.dataset.homeSettled;
      el.addEventListener('scrollend', () => { el.dataset.homeSettled = 'true'; }, {once:true});
    });
    await page.keyboard.press('Home');
    await page.locator('[role=log][data-home-settled=true]').waitFor();
    await page.waitForFunction(() => document.querySelector('[role=log]').scrollTop === 0);
    await page.setViewportSize({width,height:780});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await history.evaluate(el=>el.scrollTop),0);
    await page.keyboard.press('End');
    await page.waitForFunction(() => {
      const log = document.querySelector('[role=log]');
      return log.scrollTop + log.clientHeight >= log.scrollHeight - 1;
    });
  }
  await button('新对话').click();
  await button('放弃修改').click();
  await box.fill('新的独立问题');
  await button('发送').click();
  await page.getByText(/未确认回复/).waitFor();
  assert.equal(queries.length,3);
  assert.equal(queries[2].previous_id,undefined);
  assert.equal(await box.inputValue(),'新的独立问题');
  await page.getByRole('main').getByRole('button',{name:'返回',exact:true}).click();
  await button('继续填写').click();
  assert.equal(await box.inputValue(),'新的独立问题');

  await button('发送').click();
  await button('新对话').waitFor();
  await box.fill('请核对原始记录');
  await button('发送').click();
  const recover = button('保留问题，开启新对话');
  await recover.waitFor();
  assert.ok(await button('发送').isDisabled());
  assert.equal(await page.getByRole('log').getByText('待核对通话时间').count(), 1);
  await shot('expired');
  await recover.press('Enter');
  assert.equal(await box.inputValue(), '请核对原始记录');
  assert.equal(queries.length, 5);
  assert.ok(queries[4].previous_id);
  await button('发送').press('Enter');
  await button('新对话').waitFor();
  assert.equal(queries[5].previous_id, undefined);
  assert.equal(queries[5].query, '请核对原始记录');

  await page.reload();
  for (const [label, queue, heading] of [['核对训练','training','训练核验'],['核对随访','followups','随访处理']]) {
    await page.goto(origin+'/medical/app/doctor');
    await button('AI 交接摘要').click();
    await page.getByRole('dialog').getByRole('combobox').click();
    await page.getByRole('option',{name:'末页自建助手'}).waitFor();
    await page.getByRole('option',{name:agent.name}).click();
    await button('确认发送').click();
    await page.getByRole('dialog').getByRole('link',{name:label}).click();
    await page.waitForURL('**/doctor/tasks?queue='+queue);
    await page.getByRole('heading',{name:heading,exact:true}).first().waitFor();
  }
});
