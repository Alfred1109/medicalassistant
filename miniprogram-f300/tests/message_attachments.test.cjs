const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const pagePath = path.join(__dirname, '../miniprogram/pages/messages/index');
const read = file => fs.readFileSync(path.join(pagePath, file), 'utf8');
const base = 'https://attachments.invalid/medical/api';
const conversationId = 'a'.repeat(24);
const anotherConversation = 'b'.repeat(24);
const pdf = { id: 'c'.repeat(32), kind: 'file', name: '复诊记录.pdf',
  content_type: 'application/pdf', url: 'https://untrusted.invalid/attachment',
  conversation_id: conversationId };
const image = { id: 'd'.repeat(32), kind: 'image', name: '复诊照片.png',
  content_type: 'image/png', conversation_id: conversationId };
const event = dataset => ({ currentTarget: { dataset } });
const flush = () => new Promise(resolve => setImmediate(resolve));

async function setup() {
  let session = {
    identityConfirmed: true, role: 'patient', sessionId: 1, user: { id: 'patient-1', role: 'patient' },
  };
  let messages = [];
  const conversations = [{ id: conversationId, can_send: true }, { id: anotherConversation, can_send: true }];
  const uploads = [];
  const posts = [];
  const downloads = [];
  const previews = [];
  let uploadResponse = pdf;
  const api = {
    getSession: () => session,
    getAccessToken: () => 'fixture-token',
    async uploadFile(...args) { uploads.push(args); return uploadResponse; },
    async request(url, options) {
      if (url.startsWith('/communications/conversations?')) return conversations;
      if (url.endsWith('/messages') && options?.method === 'POST') {
        posts.push(options.data);
        if (posts.length === 1) throw new Error('网络暂不可用。');
        return { id: 'saved', sender_id: session.user.id, conversation_id: conversationId,
          client_message_id: options.data.client_message_id, content: options.data.content, attachments: [pdf] };
      }
      if (url.includes('/messages?')) return messages;
      return [];
    },
  };
  const wx = {
    chooseMessageFile(options) {
      options.success({ tempFiles: [{ name: '复诊记录.pdf', path: '/tmp/generated.pdf', size: 400 }] });
    },
    chooseMedia(options) {
      options.success({ tempFiles: [{ tempFilePath: '/tmp/generated.png', size: 1000 }] });
    },
    downloadFile(options) {
      downloads.push(options);
      return { abort() {}, };
    },
    openDocument(options) { previews.push(options); options.success(); },
    previewImage(options) { previews.push(options); options.success(); },
  };
  const module = { exports: {} };
  vm.runInNewContext(read('attachments.js'), { module, require(name) {
    if (name === '../../../services/api') return api;
    if (name === '../../../config') return { apiBaseUrl: base };
    throw new Error(name);
  } });
  let definition;
  vm.runInNewContext(read('index.js'), {
    Page(value) { definition = value; }, wx,
    require(name) {
      if (name === '../../../services/api') return api;
      if (name === '../../../services/assistantHandoff') return require('../miniprogram/services/assistantHandoff');
      if (name === './attachments') return module.exports;
      throw new Error(name);
    },
  });
  const page = { ...definition, data: JSON.parse(JSON.stringify(definition.data)),
    setData(values, callback) { Object.assign(this.data, values); callback?.(); } };
  page.loadSession();
  await flush();
  await page.selectConversation(event({ id: conversationId }));
  return { page, downloads, previews, uploads, posts, wx,
    useMessages(value) { messages = value; },
    useUploadResponse(value) { uploadResponse = value; },
    changeSession() { session = { ...session, sessionId: 2, user: { ...session.user, id: 'patient-2' } }; page.loadSession(); },
  };
}

test('PDF attachments preserve the selected name and conversation, and a send retry uses the same message ID', async () => {
  const { page, uploads, posts } = await setup();
  await page.addAttachment(event({ source: 'document' }));
  assert.equal(uploads[0][0], '/communications/conversations/' + conversationId + '/attachments');
  assert.equal(uploads[0][1], '/tmp/generated.pdf');
  assert.equal(uploads[0][4].display_name, pdf.name);
  assert.equal(page.data.pendingAttachments[0].name, pdf.name);
  assert.equal(page.data.canSend, true);
  await page.selectConversation(event({ id: anotherConversation }));
  assert.equal(page.data.pendingAttachments.length, 0);
  await page.selectConversation(event({ id: conversationId }));
  assert.equal(page.data.pendingAttachments[0].id, pdf.id);
  assert.equal(posts.length, 0);

  await page.sendMessage();
  assert.equal(page.data.pendingAttachments.length, 1);
  assert.match(page.data.messagesError, /网络/);
  await page.sendMessage();
  assert.equal(posts[1].client_message_id, posts[0].client_message_id);
  assert.equal(posts[1].content, '[附件]');
  assert.equal(posts[1].attachments[0].id, pdf.id);
  assert.equal(page.data.pendingAttachments.length, 0);
  assert.equal(page.data.messages[0].attachments[0].name, pdf.name);
});

test('history opens server-authorized image or document paths even in read-only conversations', async () => {
  const { page, downloads, previews, useMessages } = await setup();
  useMessages([{ id: 'message', content: '[图片]', read: true, sender_id: 'doctor', attachments: [pdf, image] },
    { id: 'hidden', deleted: true, read: true, attachments: [image] }]);
  await page.loadMessages(conversationId);
  page.setActiveConversation({ id: conversationId, can_send: false, send_block_reason: 'care_relationship_ended' });
  assert.equal(page.data.messages.find(row => row.id === 'hidden').attachments.length, 0);
  const pdfOpen = page.openAttachment(event({ messageId: 'message', attachmentId: pdf.id }));
  assert.equal(downloads[0].url, base + '/communications/attachments/' + pdf.id);
  assert.equal(downloads[0].header.Authorization, 'Bearer fixture-token');
  downloads[0].success({ statusCode: 200, tempFilePath: '/tmp/document' });
  await pdfOpen;
  assert.equal(previews[0].fileType, 'pdf');
  assert.equal(previews[0].showMenu, false);
  const imageOpen = page.openAttachment(event({ messageId: 'message', attachmentId: image.id }));
  downloads[1].success({ statusCode: 403 });
  await imageOpen;
  assert.match(page.data.openAttachmentError, /无权/);
  const retry = page.openAttachment(event({ messageId: 'message', attachmentId: image.id }));
  downloads[2].success({ statusCode: 200, tempFilePath: '/tmp/image' });
  await retry;
  assert.equal(previews[1].current, '/tmp/image');
  await page.openAttachment(event({ messageId: 'hidden', attachmentId: image.id }));
  assert.equal(downloads.length, 3);
});

test('cancelled, oversized and stale attachment operations cannot change the current draft or preview', async () => {
  const { page, wx, uploads, downloads, previews, useMessages, useUploadResponse, changeSession } = await setup();
  wx.chooseMedia = options => options.fail({ errMsg: 'chooseMedia:fail cancel' });
  await page.addAttachment(event({ source: 'image' }));
  assert.equal(page.data.attachmentError, '');
  wx.chooseMedia = options => options.success({ tempFiles: [{ tempFilePath: '/tmp/generated.png', size: 5 * 1024 * 1024 + 1 }] });
  await page.addAttachment(event({ source: 'image' }));
  assert.match(page.data.attachmentError, /5 MB/);
  assert.equal(uploads.length, 0);

  let resolveUpload;
  useUploadResponse(new Promise(resolve => { resolveUpload = resolve; }));
  const pending = page.addAttachment(event({ source: 'document' }));
  await flush();
  assert.equal(uploads.length, 1);
  page.setActiveConversation({ id: conversationId, can_send: false, send_block_reason: 'care_relationship_ended' });
  page.setActiveConversation({ id: conversationId, can_send: true });
  resolveUpload(pdf);
  await pending;
  assert.equal(page.data.pendingAttachments.length, 0);
  assert.equal(page.data.addingAttachment, false);

  useMessages([{ id: 'message', read: true, attachments: [image] }]);
  await page.loadMessages(conversationId);
  const opening = page.openAttachment(event({ messageId: 'message', attachmentId: image.id }));
  changeSession();
  downloads[0].success({ statusCode: 200, tempFilePath: '/tmp/stale' });
  await opening;
  assert.equal(previews.length, 0);
  assert.equal(page.data.openingAttachmentId, '');
});

test('chat files support bounded plain-text preview and native MP4 playback', async () => {
  const { page, wx, uploads, downloads, previews, useMessages, useUploadResponse } = await setup();
  const text = { id: 'e'.repeat(32), name: '每日安排.csv', content_type: 'text/csv', conversation_id: conversationId };
  const video = { id: 'f'.repeat(32), name: '动作示范.mp4', content_type: 'video/mp4', conversation_id: conversationId };
  const zip = { id: '0'.repeat(32), name: '资料.zip', content_type: 'application/zip' };
  wx.chooseMessageFile = options => {
    assert.equal(options.type, 'file');
    assert.ok(options.extension.includes('csv'));
    options.success({ tempFiles: [{ path: '/tmp/example.csv', name: text.name, size: 900 }] });
  };
  useUploadResponse(text);
  await page.addAttachment(event({ source: 'document' }));
  assert.equal(page.data.pendingAttachments[0].text, true);
  wx.chooseMessageFile = options => {
    assert.equal(options.type, 'video');
    options.success({ tempFiles: [{ path: '/tmp/example.mp4', name: video.name, size: 75000 }] });
  };
  useUploadResponse(video);
  await page.addAttachment(event({ source: 'video' }));
  assert.equal(uploads[1][1], '/tmp/example.mp4');

  useMessages([{ id: 'files', sender_id: 'doctor', read: true, attachments: [text, video, zip] }]);
  await page.loadMessages(conversationId);
  wx.getFileSystemManager = () => ({
    stat(options) { options.success({ stats: { size: 35000 } }); },
    readFile(options) {
      assert.equal(options.encoding, 'utf8');
      assert.equal(options.length, 32768);
      options.success({ data: '<script>displayed as plain text</script>\n早餐,记录' });
    },
  });
  const reading = page.openAttachment(event({ messageId: 'files', attachmentId: text.id }));
  downloads[0].success({ statusCode: 200, tempFilePath: '/tmp/text' });
  await reading;
  assert.equal(page.data.textAttachment.truncated, true);
  assert.match(page.data.textAttachment.content, /<script>/);
  assert.doesNotMatch(read('index.wxml'), /<rich-text/);
  page.closeTextAttachment();

  wx.previewMedia = options => { previews.push(options); options.success(); };
  const watching = page.openAttachment(event({ messageId: 'files', attachmentId: video.id }));
  downloads[1].success({ statusCode: 200, tempFilePath: '/tmp/video' });
  await watching;
  assert.equal(previews[0].sources[0].type, 'video');
  assert.equal(previews[0].sources[0].url, '/tmp/video');
  await page.openAttachment(event({ messageId: 'files', attachmentId: zip.id }));
  assert.equal(downloads.length, 2);
});
