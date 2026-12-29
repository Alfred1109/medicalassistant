const { request, getSession } = require('../../../services/api');
const { miniProgramRandomBytes, base64Url } = require('../../../utils/miniAuth');
const handoff = require('../../../services/assistantHandoff');
// Never persist health questions to device storage. Preserve the idempotency
// key as well as the text if the user leaves before the server replies.
const conversations = new WeakMap();
// A reopened page may still be waiting for a send started by the old page.
const receivers = new WeakMap();
function mergeReply(messages, reply) {
  const ids = new Set(reply.map(m => m.id));
  return messages.filter(m => !ids.has(m.id)).concat(reply);
}
function drafts() {
  const session = getSession();
  if (!session?.identityConfirmed || session.role !== 'patient') return;
  if (!conversations.has(session)) conversations.set(session, new Map());
  return conversations.get(session);
}
const path = '/patient-assistant/conversation';
function owner() {
  const session = getSession();
  const id = session?.user?.id || session?.user?.actor_id;
  return session?.identityConfirmed && session.role === 'patient' && id ? id + ':' + session.sessionId : '';
}
const initial = { messages: [], before: null, draft: '', loaded: false, busy: false, error: '' };
Page({
  data: { ...initial, version: '', questions: [
    '帮我梳理已发布的安排，标出没有说明的时间。',
    '下次随访时，有哪些安排需要向医护确认？',
  ] },
  prepareQuestion(event) {
    if (!this.data.loaded || this.data.busy || !this.data.version || this.data.draft || !owner() || this._owner !== owner()) return;
    const draft = this.data.questions[Number(event.currentTarget.dataset.index)];
    if (draft) this.setData({ draft });
  },
  onLoad(options = {}) {
    const version = options.version || '';
    const source = owner();
    this.getOpenerEventChannel?.()?.on?.('askAction', data => {
      if (source && source === owner() && version && data.version === version && this.data.version === version &&
          !this.data.draft && typeof data.name === 'string') {
        this.setData({ draft: '关于「' + data.name.slice(0, 150) + '」，有哪些通用注意事项需要向医护确认？' });
      }
    });
    this.setData({ version: /^[a-f0-9]{24}$/i.test(version) ? version : '' });
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    this._openingCareTeam = false;
    const key = owner();
    if (this._owner !== key) {
      this._request = null;
      this._pending = null;
      const version = this._owner === undefined ? this.data.version : '';
      const saved = key && drafts()?.get(version);
      this._pending = saved?.pending || null;
      this.setData({ ...initial, draft: saved?.text || (this._owner === undefined ? this.data.draft : ''), version });
    }
    this._owner = key;
    if (this._pending) receivers.set(this._pending, this);
    if (!key) return this.setData({ error: '请使用患者账号登录。' });
    return this.run('read');
  },
  navigationState() {
    if (this.data.busy && this.data.draft) return 'pending';
    if (this.data.draft && !drafts()) return 'draft';
  },
  rememberDraft() {
    if (!this._owner || this._owner !== owner()) return;
    const { draft, version } = this.data;
    const pending = this._pending?.content === draft.trim() ? this._pending : null;
    if (draft) drafts()?.set(version, { text: draft, pending });
    else drafts()?.delete(version);
  },
  onHide() { this.rememberDraft(); },
  onUnload() {
    this.rememberDraft();
    if (receivers.get(this._pending) === this) receivers.delete(this._pending);
    this._request = null;
    this._pending = null;
  },
  acceptReply(sent, reply) {
    if (this._pending !== sent || this._owner !== owner()) return;
    const sameText = this.data.draft.trim() === sent.content;
    // A history read started before the receipt can still return a stale list.
    if (this._request) this._request.reply = reply;
    this._pending = null;
    this.setData({ ...(sameText && { draft: '' }), messages: mergeReply(this.data.messages, reply) });
  },
  keyboard(event) {
    this.setData({ keyboardHeight: Math.max(0, Number(event.detail.height) || 0) });
  },
  input(e) { this.setData({ draft: e.detail.value }); },
  detach() {
    if (this._owner !== owner() || this.data.busy) return;
    const other = drafts()?.get('');
    if (other && this.data.draft && other.text !== this.data.draft) {
      return this.setData({ error: '普通对话还有未发送的内容，请先处理该草稿。' });
    }
    drafts()?.delete(this.data.version);
    this._pending = other?.pending || null;
    this.setData({ version: '', draft: this.data.draft || other?.text || '' });
  },
  reload() { return this.run('read'); },
  older() { return this.run('older'); },
  send() { return this.run('send'); },
  openShortcut(event) {
    if (!owner() || this._owner !== owner()) return;
    const routes = { ecg: '/pages/capture/index/index?intent=ecg-history',
      education: '/pages/patient/education/index', doctor: '/pages/messages/index/index' };
    const url = routes[event.currentTarget.dataset.key];
    const stack = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
    const previous = stack[stack.length - 2];
    if (previous && url === '/' + previous.route && !Object.keys(previous.options || {}).length &&
        !this.data.busy && !this.data.draft) return wx.navigateBack({ delta: 1 });
    if (url) wx.navigateTo({ url });
  },
  askCareTeam(event) {
    const key = owner();
    if (!key || this._owner !== key || this._openingCareTeam) return;
    const message = this.data.messages.find(item => item.id === event.currentTarget.dataset.id);
    const session = getSession();
    const quote = handoff.prepare(session, message);
    if (!quote) return;
    this._openingCareTeam = true;
    wx.navigateTo({
      url: '/pages/messages/index/index?from=assistant',
      fail: () => {
        this._openingCareTeam = false;
        handoff.discard(session, quote);
        if (owner() === key) this.setData({ error: '暂时无法打开医护会话，请重试。' });
      },
    });
  },
  async run(action) {
    const key = owner();
    if (!key || this._owner !== key || this._request) return;
    const token = {};
    this._request = token;
    const current = () => this._request === token && owner() === key;
    this.setData({ busy: true, error: '' });
    try {
      if (action === 'send') {
        const content = this.data.draft.trim();
        if (!this.data.loaded || !content) return;
        const version = this.data.version || undefined;
        if (this._pending?.content !== content || this._pending.plan_version_id !== version) {
          const bytes = await miniProgramRandomBytes(24);
          if (!current()) return;
          this._pending = { content, request_id: base64Url(new Uint8Array(bytes)), plan_version_id: version };
        }
        const sent = this._pending;
        const result = await request(path + '/messages', { method: 'POST', data: this._pending, timeout: 120000 });
        if (!Array.isArray(result?.messages)) throw new Error('暂时无法确认发送结果，请重试。');
        const reopened = receivers.get(sent);
        receivers.delete(sent);
        if (key === owner()) {
          const saved = drafts()?.get(version || '');
          if (saved?.pending === sent && saved.text.trim() === sent.content) drafts().delete(version || '');
        }
        if (current()) this.acceptReply(sent, result.messages);
        if (reopened && reopened !== this && key === owner()) reopened.acceptReply(sent, result.messages);
      } else {
        const suffix = action === 'older' ? '?before=' + encodeURIComponent(this.data.before) : '';
        const result = await request(path + suffix);
        if (!current()) return;
        const ids = new Set(this.data.messages.map(m => m.id));
        const messages = action === 'older' ? result.messages.filter(m => !ids.has(m.id)).concat(this.data.messages) :
          token.reply ? mergeReply(result.messages, token.reply) : result.messages;
        this.setData({ messages, before: result.next_before, loaded: true });
      }
    } catch (err) {
      if (current()) this.setData({ error: err.message || '请求失败，请重试或联系医护。' });
    } finally {
      if (current()) this.setData({ busy: false }, () => {
        if (action !== "send" || owner() !== key) return;
        const selector = this.data.error ? "#chat-error" : "#message-" + (this.data.messages.length - 1);
        wx.pageScrollTo?.({ selector, duration: 180 });
      });
      if (this._request === token) this._request = null;
    }
  },
});
