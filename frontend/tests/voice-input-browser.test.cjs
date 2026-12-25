const assert = require('node:assert/strict');
const path = require('node:path');
const { existsSync } = require('node:fs');
const test = require('node:test');
let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); } catch {}
const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://rehab.test';

test('patient dictation: late permission, denial, retry, original and standard text are drafts only', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')), timeout: 35000,
}, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    args: ['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 670 } });
  const writes = [];
  await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'fixture', url: origin, secure: true }]);
  page.setDefaultTimeout(5000);
  await page.routeWebSocket('**/ws/**', () => {});
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname.replace(/^\/medical/, '');
    if (!p.startsWith('/api/')) return route.fulfill({ path: path.join(dist, p.startsWith('/assets/') ? p : 'index.html') });
    if (req.method() !== 'GET') writes.push(p);
    if (p.endsWith('/patient-voice/transcribe')) {
      if (writes.length === 1) return route.fulfill({status:503,json:{}});
      return route.fulfill({json:{transcript:'昨儿没头疼', standard_text:'昨天没头痛。'}});
    }
    let json = [];
    if (p.endsWith('/auth/config')) json = {mode:'oidc',login_url:origin+'/medical/api/auth/oidc/start'};
    if (p.endsWith('/auth/session')) json = {authenticated:true,clinical_access:true,identity_state:'bound',
      user:{id:'patient',role:'patient',name:'测试患者',is_active:true}};
    if (p.endsWith('/unread-count')) json = {count:0};
    if (p.endsWith('/patient-assistant/conversation')) json = {messages:[],next_before:null};
    return route.fulfill({json});
  });
  await page.goto(origin+'/medical/app/patient/assistant');
  const button = name => page.getByRole('button',{name,exact:true});
  const draft = page.getByRole('textbox',{name:'向康复助手提问'});
  await draft.fill('已有草稿');
  await page.evaluate(() => {
    const media = navigator.mediaDevices;
    window.ask = media.getUserMedia.bind(media);
    media.getUserMedia = () => new Promise(resolve => { window.allow = resolve; });
  });
  await button('语音录入').press('Enter');
  await page.getByText('请允许使用麦克风').waitFor();
  await page.evaluate(async () => {
    Object.defineProperty(document,'hidden',{ configurable:true, value:true });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.hidden;
    const stream = await window.ask({audio:true});
    window.track = stream.getAudioTracks()[0];
    window.allow(stream);
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error('denied'));
  });
  await page.waitForFunction(() => window.track.readyState === 'ended');
  await button('语音录入').click();
  await page.getByText(/无法录音/).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await draft.inputValue(), '已有草稿');
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = window.ask; });
  await button('语音录入').click();
  await button('结束并转文字').waitFor();
  await page.waitForTimeout(700);
  await button('结束并转文字').click();
  await page.getByText(/转写失败/).waitFor();
  await button('转为文字').click();
  await button('标准表达').click();
  const preview = page.getByRole('textbox',{name:'核对后填入'});
  assert.equal(await preview.inputValue(),'昨天没头痛。');
  await preview.fill('长'.repeat(1200));
  assert.ok(await button('确认填入').isDisabled());
  await preview.fill('昨天没有头痛。');
  await button('原话').click();
  assert.equal(await preview.inputValue(),'昨儿没头疼');
  await button('标准表达').click();
  await button('确认填入').click();
  assert.equal(await draft.inputValue(),'已有草稿 昨天没有头痛。');
  assert.deepEqual(writes, Array(2).fill('/api/patient-voice/transcribe'));
});
