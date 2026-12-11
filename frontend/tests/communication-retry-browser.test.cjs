const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

let chromium;
try { ({ chromium } = require(process.env.REHAB_PLAYWRIGHT_MODULE || 'playwright')); }
catch { /* Browser regression requires the optional Playwright runtime. */ }

const dist = process.env.REHAB_WEB_DIST || path.resolve(__dirname, '../dist');
const origin = 'https://rehab.test';
const prefix = '/medical';
const originalMessage = '只属于甲患者的测试消息';

test('a failed message can be retried only in its original patient conversation with the original key', {
  skip: !chromium || !existsSync(path.join(dist, 'index.html')),
  timeout: 30000,
}, async t => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.context().addCookies([{ name: '__Host-rehab_csrf', value: 'csrf-fixture', url: origin }]);
  let socketKey;
  let originalSocketOpened = false;
  let stored;
  const sends = [];
  const openedContacts = [];
  const requestedAttachments = [];
  let respondToRetry;
  const retryGate = new Promise(resolve => { respondToRetry = resolve; });
  const contacts = [['00000000000000000000000a', '甲患者'], ['00000000000000000000000b', '乙患者']].map(([id, name]) => ({
    id,
    participant1_id: 'doctor',
    participant2_id: id,
    type: 'chat',
    unread_count: 0,
    can_send: true,
    other_user: { id, name, role: 'patient' },
  }));

  await page.routeWebSocket('**/ws/chat/*', socket => {
    const conversationId = new URL(socket.url()).pathname.split('/').at(-1);
    if (conversationId === '00000000000000000000000a' && !originalSocketOpened) {
      originalSocketOpened = true;
      socket.onMessage(payload => {
        const body = JSON.parse(payload);
        socketKey = body.client_message_id;
        socket.send(JSON.stringify({ type: 'error', error_code: 'MESSAGE_PERSIST_FAILED' }));
      });
    } else {
      socket.close({ code: 4403 });
    }
  });

  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const relative = url.pathname.replace(/^\/medical(?=\/|$)/, '');
    if (relative === '/api/auth/config') return route.fulfill({ json: { mode: 'oidc', login_url: origin + prefix + '/api/auth/oidc/start' } });
    if (relative === '/api/auth/session') return route.fulfill({ json: {
      authenticated: true, clinical_access: true, identity_state: 'bound',
      user: { id: 'doctor', role: 'doctor', name: '测试医生', is_active: true },
    } });
    if (relative === '/api/communications/conversations') {
      assert.equal(request.method(), 'GET', 'web does not use the legacy create endpoint');
      return route.fulfill({ json: contacts });
    }
    if (relative === '/api/communications/contacts') return route.fulfill({
      json: [contacts[0].other_user],
    });
    if (relative === '/api/communications/authorized-conversations') {
      openedContacts.push(request.postDataJSON());
      return route.fulfill({ status: 201, json: { id: '00000000000000000000000a' } });
    }
    if (relative === '/api/communications/attachments/fixture-pdf') {
      requestedAttachments.push(url.pathname);
      return route.fulfill({ contentType: 'application/pdf', body: 'test attachment' });
    }
    if (relative === '/api/communications/unread-count') return route.fulfill({ json: { count: 0 } });
    const conversation = relative.match(/^\/api\/communications\/conversations\/([^/]+)\/messages$/);
    if (conversation) {
      const [, conversationId] = conversation;
      if (request.method() === 'GET') {
        return route.fulfill({ json: stored?.conversation_id === conversationId ? [stored] : [] });
      }
      const body = request.postDataJSON();
      sends.push({ conversationId, body });
      await retryGate;
      stored = {
        id: '000000000000000000000001', conversation_id: conversationId,
        sender_id: 'doctor', recipient_id: conversationId,
        content: body.content, client_message_id: body.client_message_id,
        type: 'text', timestamp: new Date().toISOString(), read: false, deleted: false,
        attachments: [{ id: 'fixture-pdf', kind: 'file', name: '测试附件.pdf',
          url: '/api/communications/attachments/fixture-pdf' }],
      };
      return route.fulfill({ json: stored });
    }
    if (relative.startsWith('/api/')) return route.fulfill({ json: {} });
    if (relative.startsWith('/assets/')) return route.fulfill({ path: path.join(dist, relative) });
    return route.fulfill({ path: path.join(dist, 'index.html') });
  });

  await page.goto(origin + prefix + '/app/doctor/communications');
  await page.getByText('甲患者', { exact: true }).click();
  await page.getByText('实时连接', { exact: true }).waitFor();
  const composer = page.getByPlaceholder('输入消息...');
  await composer.fill(originalMessage);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await page.getByRole('button', { name: '重试', exact: true }).waitFor();
  assert.ok(socketKey);

  await composer.fill('甲患者尚未提交的输入');
  await page.getByText('有未发送草稿', { exact: true }).waitFor();
  await page.getByText('乙患者', { exact: true }).click();
  await page.getByText('与 乙患者 的对话', { exact: true }).waitFor();
  assert.equal(await composer.inputValue(), '');
  assert.equal(await page.getByText(originalMessage).count(), 0);
  assert.equal(await page.getByRole('button', { name: '重试', exact: true }).count(), 0);

  await page.getByText('甲患者', { exact: true }).click();
  // Both conversations can show polling mode while the route switches.
  await page.getByText('与 甲患者 的对话', { exact: true }).waitFor();
  await page.getByText('轮询模式', { exact: true }).waitFor();
  assert.equal(await composer.inputValue(), '甲患者尚未提交的输入');
  assert.equal(new URL(page.url()).searchParams.get('conversation'), '00000000000000000000000a');
  const retryRequest = page.waitForRequest(request =>
    request.method() === 'POST' && request.url().includes('/communications/conversations/00000000000000000000000a/messages'));
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await retryRequest;

  await page.getByText('乙患者', { exact: true }).click();
  await page.getByText('与 乙患者 的对话', { exact: true }).waitFor();
  await composer.fill('乙患者自己的输入');
  const saved = page.waitForResponse(response =>
    response.request().method() === 'POST' && response.url().includes('/conversations/00000000000000000000000a/messages'));
  respondToRetry();
  await saved;
  await page.getByRole('button', { name: '发送', exact: true }).waitFor();
  assert.equal(await composer.inputValue(), '乙患者自己的输入');
  assert.equal(await page.getByText(originalMessage).count(), 0);
  assert.deepEqual(sends, [{ conversationId: '00000000000000000000000a', body: {
    content: originalMessage, client_message_id: socketKey,
  } }]);

  await page.getByText('甲患者', { exact: true }).click();
  await page.getByText(originalMessage).waitFor();
  assert.equal(await page.getByText(originalMessage).count(), 1);
  assert.equal(await page.getByRole('button', { name: '重试', exact: true }).count(), 0);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '测试附件.pdf' }).click();
  assert.equal((await download).suggestedFilename(), '测试附件.pdf');
  assert.deepEqual(requestedAttachments, ['/medical/api/communications/attachments/fixture-pdf']);

  await page.getByRole('button', { name: '新建会话', exact: true }).click();
  await page.getByRole('dialog').getByText('甲患者', { exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual(openedContacts, [{ participant_id: '00000000000000000000000a', type: 'chat' }]);

  contacts[0].can_send = false;
  contacts[0].send_block_reason = 'care_relationship_ended';
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.getByText('医患管理关系已解除，可查看历史消息。').waitFor();
  assert.ok(await composer.isDisabled());
  assert.equal(await page.getByText(originalMessage).count(), 1);
});
