const { getSession, request } = require('../../../services/api');
const { apiBaseUrl } = require('../../../config');
const { webAppUrl } = require('../../../services/webNavigation');

function isClinical() {
  const session = getSession();
  return !!(session && session.identityConfirmed && ['doctor', 'health_manager'].includes(session.role) && session.user);
}

function identity() {
  if (!isClinical()) return '';
  const { user, sessionId, role } = getSession();
  const id = user.id || user.actor_id;
  return id ? role + ':' + id + ':' + (sessionId || '') : '';
}

const examples = {
  'builtin-followup': '帮我拟一段电话随访开场白和两个核对问题。',
  'builtin-training': '核验训练反馈时，哪些信息需要向患者确认？',
  'builtin-handoff': '帮我列一份交班时核对未完成任务的清单。',
  'builtin-education': '怎样用通俗的话说明记录训练感受的意义？',
  'builtin-review': '复评前要准备哪些资料来对照阶段目标？',
  'builtin-communication': '怎样询问患者没有完成训练的原因，避免让人觉得被责备？',
};

const initial = {
  authorized: false, agents: [], index: 0, turns: [], draft: '', error: '', loading: false, sending: false,
};
Page({
  data: { ...initial, examples },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    const key = identity();
    if (key !== this._key) {
      this._key = key;
      this._version = (this._version || 0) + 1;
      this.setData({ ...initial, authorized: !!key });
    }
    this.protect(!!this.data.draft);
    if (key && !this.data.agents.length) return this.loadAgents();
  },
  keyboard(event) { this.setData({ keyboardHeight: Math.max(0, Number(event.detail.height) || 0) }); },
  onUnload() { this._version++; this.protect(false); },
  onHide() { this.protect(false); },
  protect(active) {
    if (typeof wx === 'undefined' || !!this._protected === active) return;
    this._protected = active;
    if (active) wx.enableAlertBeforeUnload?.({ message: '离开后，本次问题和当前对话将关闭。' });
    else wx.disableAlertBeforeUnload?.();
  },
  current(version) { return this._key && this._key === identity() && version === this._version; },
  navigationState() { return this.data.sending ? 'pending' : this.data.draft.trim() ? 'draft' : ''; },
  async loadAgents() {
    const version = this._version;
    if (!this.current(version) || this.data.loading || this.data.sending) return;
    this.setData({ loading: true, error: '' });
    try {
      const agents = await request('/agents/mini/catalog');
      if (!agents.length || !agents.every(a => /^builtin-[a-z-]+$/.test(a.id) && a.name)) throw new Error();
      if (this.current(version)) this.setData({ agents });
    } catch {
      if (this.current(version)) this.setData({ error: '助手列表暂不可用，请重试。' });
    } finally {
      if (this.current(version)) this.setData({ loading: false });
    }
  },
  selectAgent(e) {
    const index = Number(e.detail.value);
    if (!this.data.sending && this.data.agents[index] && index !== this.data.index) {
      this.setData({ index, turns: [], error: '' });
    }
  },
  useExample() {
    if (!this.current(this._version) || this.data.draft || this.data.sending) return;
    const draft = examples[this.data.agents[this.data.index]?.id];
    if (draft) this.onInput({ detail: { value: draft } });
  },
  onInput(e) {
    if (this.data.sending) return;
    this.setData({ draft: e.detail.value });
    this.protect(!!this.data.draft);
  },
  async send() {
    const version = this._version;
    const { agents, index, turns, draft, sending } = this.data;
    const agent = agents[index];
    const query = draft.trim();
    if (!this.current(version) || !agent || sending || !query) return;
    this.setData({ sending: true, error: '' });
    try {
      const data = { query };
      if (turns.length) data.previous_id = turns[turns.length - 1].id;
      const result = await request('/agents/' + agent.id + '/query', {
        method: 'POST', data, timeout: 45000, header: { 'content-type': 'application/json' },
      });
      const { response, metadata } = result;
      if (metadata?.agent_id !== agent.id || !/^[a-f0-9]{24}$/.test(metadata.turn_id)
          || typeof response !== 'string' || !response.trim()) throw new Error();
      if (this.current(version)) this.setData({
        turns: [...turns, { id: metadata.turn_id, query, response }], draft: '',
      });
    } catch {
      if (this.current(version)) this.setData({ error: '未收到有效回复，问题已保留，请稍后重试。' });
    } finally {
      if (this.current(version)) this.protect(!!this.data.draft);
      if (this.current(version)) this.setData({ sending: false }, () => {
        if (!this.current(version)) return;
        const selector = this.data.error ? "#chat-error" : "#message-" + (this.data.turns.length - 1);
        wx.pageScrollTo?.({ selector, duration: 180 });
      });
    }
  },
  copyAssistantLink() {
    if (!isClinical()) return this.setData({ authorized: false });
    const url = webAppUrl(apiBaseUrl, '/app/agents');
    if (!url) return this.setData({ error: '网站地址暂不可用。' });
    wx.setClipboardData({
      data: url,
      success: () => wx.showToast({ title: '链接已复制', icon: 'success' }),
      fail: () => this.setData({ error: '链接复制失败，请重试。' }),
    });
  },
});
