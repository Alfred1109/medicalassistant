const assert = require('node:assert/strict');
const path = require('node:path');
const { existsSync } = require('node:fs');
const test = require('node:test');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://rehab.test';
const id = 'a'.repeat(24);
const conversation = { id, other_user: { id: 'doctor', name: '陈医生', role: 'doctor' }, can_send: true, unread_count: 0 };

test('patient inbox separates assistant and clinician drafts, history and receipts', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 30000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome' });
  t.after(() => browser.close());
  for (const width of [1600, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const writes = [], prompts = [];
    await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'fixture', url: origin, secure: true }]);
    page.setDefaultTimeout(5000);
    await page.routeWebSocket('**/ws/**', () => {});
    await page.route('**/*', route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const p = url.pathname.replace(/^\/medical/, '');
      if (!p.startsWith('/api/')) return route.fulfill({ path: path.join(dist, p.startsWith('/assets/') ? p : 'index.html') });
      if (req.method() !== 'GET') writes.push(p);
      if (p.endsWith('/patient-assistant/conversation/messages')) {
        prompts.push(req.postDataJSON());
        if (prompts.length === 1) return route.fulfill({ status: 503, json: { detail: '请稍后重试' } });
        return route.fulfill({ json: { messages: [{ id: '3', role: 'assistant', content: '**已收到提问**' }] } });
      }
      let json = [];
      if (p.endsWith('/auth/config')) json = {mode:'oidc',login_url:origin+'/medical/api/auth/oidc/start'};
      if (p.endsWith('/auth/session')) json = {authenticated:true,clinical_access:true,identity_state:'bound',
        user:{id:'patient',role:'patient',name:'测试患者',is_active:true}};
      if (p.endsWith('/conversations')) json = [conversation];
      if (p.endsWith('/'+id)) json = conversation;
      if (p.endsWith('/unread-count')) json = {count:0};
      if (p.endsWith('/patient-assistant/conversation')) json = {messages:[
        {id:'1',role:'user',content:'怎样查看训练安排？'},
        {id:'2',role:'assistant',content:'打开康复计划，选择当前方案即可查看。'}],next_before:null};
      return route.fulfill({json});
    });
    const check = async state => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (process.env.INBOX_SHOTS) await page.screenshot({animations:'disabled',path:path.join(process.env.INBOX_SHOTS, state+width+'.png')});
    };
    await page.goto(origin+'/medical/app/patient/communications');
    await page.getByText('陈医生').first().waitFor();
    await check('list');
    const assistant = page.getByRole('button', { name:/康复助手.*AI/ });
    const back = page.getByRole('button', { name:'返回会话列表' });
    await assistant.press('Enter');
    await page.getByText('怎样查看训练安排？').waitFor();
    assert.equal(new URL(page.url()).pathname, '/medical/app/patient/communications');
    const draft = page.getByRole('textbox', { name:'向康复助手提问' });
    await draft.fill('助手专属草稿');
    await check('assistant');
    assert.deepEqual(writes, []);
    if (width < 900) {
      const list = origin+'/medical/app/patient/communications';
      await page.goBack();
      await page.waitForURL(list);
      await assistant.click();
      await page.locator('header.MuiAppBar-root').getByRole('button',{name:'返回上一页'}).click();
      await page.waitForURL(list);
      await assistant.click();
      assert.equal(await draft.inputValue(), '助手专属草稿');
    }
    if (width < 900) await back.click();
    await page.getByText('陈医生', { exact:true }).first().click();
    const message = page.getByPlaceholder('输入消息...');
    await message.fill('医护专属草稿');
    assert.equal(await draft.isVisible(), false);
    await check('doctor');
    if (width < 900) await back.click();
    await assistant.click();
    assert.equal(await draft.inputValue(), '助手专属草稿');
    const send = page.getByRole('button', {name:'发送', exact:true});
    await send.click();
    await page.getByText('请稍后重试').waitFor();
    await check('retry');
    assert.equal(await draft.inputValue(), '助手专属草稿');
    await send.click();
    await page.locator('strong').filter({hasText: /^已收到提问$/}).waitFor();
    assert.equal(prompts.length, 2);
    assert.equal(prompts[0].content, '助手专属草稿');
    assert.ok(prompts[0].request_id);
    assert.deepEqual(prompts[0], prompts[1]);
    if (width < 900) await back.click();
    await page.getByText('陈医生', { exact:true }).first().click();
    await message.waitFor();
    assert.equal(await message.inputValue(), '医护专属草稿');
    assert.ok(writes.every(p => p.endsWith('/read') || p === '/api/patient-assistant/conversation/messages'));
    if (width === 320) {
      // A blank conversation can suggest a draft, but must not send or replace one.
      await page.route('**/patient-assistant/conversation', r => r.fulfill({ json:{messages:[], next_before:null} }));
      await page.setViewportSize({width, height:568});
      await page.goto(origin+'/medical/app/patient/assistant');
      await page.addStyleTag({content:'html{font-size:200%!important}'});
      const suggestion = page.getByRole('button',{name:/训练前有哪些/});
      const question = await suggestion.innerText();
      await suggestion.press('Enter');
      assert.equal(await draft.inputValue(),question);
      await page.waitForFunction(() => {
        const input = document.activeElement;
        if (input?.tagName !== 'TEXTAREA' || input.getBoundingClientRect().height < 100) return false;
        const r=input.getBoundingClientRect();
        return r.top >= document.querySelector('header').getBoundingClientRect().bottom &&
          r.bottom <= document.querySelector('[data-role-dock]').getBoundingClientRect().top &&
          input.contains(document.elementFromPoint(r.x + r.width / 2, r.bottom - 2));
      });
      await check('example-draft');
      await draft.fill('我的问题');
      assert.equal(await suggestion.count(),0);
      assert.equal(await draft.inputValue(),'我的问题');
      assert.equal(prompts.length,2);
    }
    await page.close();
  }
});
