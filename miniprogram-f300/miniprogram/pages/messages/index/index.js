const api = require('../../../services/api');

const PAGE_SIZE = 50;
const REFRESH_INTERVAL_MS = 30000;
const ALLOWED_ROLES = new Set(['patient', 'doctor', 'health_manager']);
const draftsBySession = new WeakMap();

function messageTime(value) {
  if (typeof value !== 'string' || !value) return '';
  const date = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : value + 'Z');
  if (Number.isNaN(date.getTime())) return '';
  const today = new Date();
  const time = [date.getHours(), date.getMinutes()].map(part => String(part).padStart(2, '0')).join(':');
  if (date.toDateString() === today.toDateString()) return time;
  const year = date.getFullYear() === today.getFullYear() ? '' : `${date.getFullYear()}年`;
  return `${year}${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
}

const withMessageTime = message => ({ ...message, displayTime: messageTime(message.timestamp) });

function normalizeConversation(item) {
  return { ...item, can_send: item.can_send === true, other_user: item.other_user || {},
    lastMessageLabel: item.last_message_preview ? messageTime(item.last_message_time) : '' };
}

function errorMessage(error, fallback) {
  return error && error.message ? error.message : fallback;
}

let clientMessageSequence = 0;

function makeClientMessageId() {
  return new Promise((resolve, reject) => {
    if (typeof wx !== 'undefined' && typeof wx.getRandomValues === 'function') {
      wx.getRandomValues({ length: 16,
        success: result => resolve(`mini-${Array.from(new Uint8Array(result.randomValues), value => value.toString(16).padStart(2, '0')).join('')}`),
        fail: () => reject(new Error('无法生成消息幂等标识，请重试。')),
      });
      return;
    }
    // This value is only an idempotency key, never an authentication secret.
    clientMessageSequence += 1;
    resolve(`mini-${Date.now()}-${clientMessageSequence}`);
  });
}

Page({
  data: {
    session: null,
    conversations: [],
    visibleConversations: [],
    searchQuery: '',
    unreadRevision: 0,
    conversationSkip: 0,
    hasMoreConversations: false,
    loadingMoreConversations: false,
    contacts: [],
    contactPickerOpen: false,
    contactsLoading: false,
    contactsError: '',
    activeId: '',
    mobileListCollapsed: false,
    activeConversation: null,
    sendAllowed: false,
    messages: [],
    messageAnchor: '',
    historyLoaded: false,
    draft: '',
    canSend: false,
    loading: false,
    loadingMessages: false,
    loadingEarlier: false,
    sending: false,
    error: '',
    messagesError: '',
    canLoadEarlier: false,
    notice: '',
  },
  _refreshTimer: null,
  _requestVersion: 0,
  _sessionStamp: '',
  _drafts: null,
  _disposed: false,

  sessionStamp(session) {
    if (!session || !session.user) return '';
    return `${session.sessionId || ''}:${session.role || session.user.role || ''}:${session.user.id || ''}`;
  },

  isCurrentSession(stamp, allowExpired = false) {
    const current = api.getSession();
    return !this._disposed && !!stamp && stamp === this._sessionStamp
      && stamp === this.sessionStamp(this.data.session)
      && (stamp === this.sessionStamp(current) || (allowExpired && !current));
  },

  onLoad() {
    this.loadSession();
  },

  onShow() {
    if (this.loadSession()) this.refreshAll(true);
    this.startRefresh();
  },

  onHide() {
    this.stopRefresh();
  },

  onUnload() {
    this.stopRefresh();
    this._disposed = true;
    this._requestVersion += 1;
  },

  onPullDownRefresh() {
    this.refreshAll().finally(() => wx.stopPullDownRefresh());
  },

  loadSession() {
    const session = api.getSession();
    const user = session && session.user;
    if (!session || !session.identityConfirmed || !user || !ALLOWED_ROLES.has(session.role || user.role)) {
      this._sessionStamp = '';
      this._requestVersion += 1;
      this._drafts = null;
      this.setData({ session: null, conversations: [], visibleConversations: [], searchQuery: '', conversationSkip: 0,
        hasMoreConversations: false, messages: [], messageAnchor: '', historyLoaded: false, activeId: '', draft: '', canSend: false, sending: false,
        mobileListCollapsed: false, activeConversation: null, sendAllowed: false, contacts: [], contactPickerOpen: false,
        error: '请使用已确认身份的患者、医生或健康管理师账号登录。' });
      this.stopRefresh();
      return;
    }
    const role = session.role || user.role;
    const normalizedSession = { ...session, role };
    const nextStamp = this.sessionStamp(normalizedSession);
    const wasSignedIn = !!this._sessionStamp && this._sessionStamp === nextStamp;
    if (!wasSignedIn) {
      this._requestVersion += 1;
      if (!draftsBySession.has(session)) draftsBySession.set(session, new Map());
      this._drafts = draftsBySession.get(session);
      this.setData({ conversations: [], visibleConversations: [], searchQuery: '', conversationSkip: 0, hasMoreConversations: false, sending: false,
        messages: [], messageAnchor: '', historyLoaded: false, activeId: '', mobileListCollapsed: false, activeConversation: null, sendAllowed: false,
        contacts: [], contactPickerOpen: false, draft: '', canSend: false, messagesError: '' });
    }
    this._sessionStamp = nextStamp;
    this.setData({ session: normalizedSession, error: '' });
    if (!wasSignedIn) this.refreshAll();
    return wasSignedIn && !this.data.loading;
  },

  startRefresh() {
    this.stopRefresh();
    if (!this.data.session) return;
    this._refreshTimer = setInterval(() => this.refreshAll(true), REFRESH_INTERVAL_MS);
  },

  stopRefresh() {
    if (this._refreshTimer) clearInterval(this._refreshTimer);
    this._refreshTimer = null;
  },

  expireSession() {
    this._drafts?.clear();
    this._drafts = null;
    this._sessionStamp = '';
    api.clearSession();
    this.stopRefresh();
    this._requestVersion += 1;
    this.setData({ session: null, conversations: [], visibleConversations: [], searchQuery: '', conversationSkip: 0, sending: false,
      hasMoreConversations: false, messages: [], messageAnchor: '', historyLoaded: false, activeId: '',
      mobileListCollapsed: false, activeConversation: null, sendAllowed: false, draft: '', canSend: false, error: '登录已过期，请重新登录。',
      contacts: [], contactPickerOpen: false, messagesError: '' });
  },

  handleExpiredSession(error, stamp) {
    if (error.statusCode !== 401 || !this.isCurrentSession(stamp, true)) return false;
    this.expireSession();
    return true;
  },

  setConversations(conversations, patch = {}) {
    for (const row of conversations) {
      if (row.can_send !== true) this._drafts?.delete(row.id);
    }
    const query = String(patch.searchQuery ?? this.data.searchQuery).trim().toLowerCase();
    const visibleConversations = query
      ? conversations.filter(row => String(row.other_user?.name || '').toLowerCase().includes(query))
      : conversations;
    this.setData({ ...patch, conversations, visibleConversations });
  },

  onSearchInput(event) {
    this.setConversations(this.data.conversations, { searchQuery: event.detail.value });
  },

  openAssistant() {
    if (this.isCurrentSession(this._sessionStamp) && this.data.session.role === 'patient') {
      wx.navigateTo({ url: '/pages/patient/assistant/index' });
    }
  },

  async refreshAll(silent = false) {
    if (!this.data.session) return;
    const sessionStamp = this._sessionStamp;
    if (!silent) this.setData({ loading: true, error: '' });
    try {
      const requestedPages = Math.max(1, Math.ceil(this.data.conversationSkip / PAGE_SIZE));
      const collected = [];
      let lastBatchSize = 0;
      let nextSkip = 0;
      for (let index = 0; index < requestedPages; index += 1) {
        const batch = await api.request(`/communications/conversations?limit=${PAGE_SIZE}&skip=${nextSkip}`);
        if (!this.isCurrentSession(sessionStamp)) return;
        const pageRows = Array.isArray(batch) ? batch : [];
        collected.push(...pageRows);
        lastBatchSize = pageRows.length;
        nextSkip += pageRows.length;
        if (pageRows.length < PAGE_SIZE) break;
      }
      if (!this.isCurrentSession(sessionStamp)) return;
      const rows = Array.from(new Map(collected.map(item => [item.id, item])).values())
        .map(normalizeConversation);
      const unreadChanged = rows.reduce((total, row) => total + (row.unread_count || 0), 0)
        !== this.data.conversations.reduce((total, row) => total + (row.unread_count || 0), 0);
      this.setConversations(rows, { conversationSkip: nextSkip,
        hasMoreConversations: lastBatchSize === PAGE_SIZE, error: '',
        unreadRevision: this.data.unreadRevision + Number(unreadChanged) });
      if (this.data.activeId) {
        const activeConversation = rows.find(item => item.id === this.data.activeId) || null;
        if (!activeConversation) {
          this._requestVersion += 1;
          this.setData({ activeId: '', mobileListCollapsed: false, activeConversation: null, messages: [], messageAnchor: '', historyLoaded: false });
        }
        this.setActiveConversation(activeConversation);
        if (activeConversation) {
          await this.loadMessages(this.data.activeId, silent);
        }
      }
    } catch (error) {
      if (this.handleExpiredSession(error, sessionStamp) || !this.isCurrentSession(sessionStamp)) return;
      if (!silent) this.setData({ error: errorMessage(error, '加载会话列表失败，请重试。') });
    } finally {
      if (this.isCurrentSession(sessionStamp) && !silent) this.setData({ loading: false });
    }
  },

  async loadMoreConversations() {
    if (!this.data.session || !this.data.hasMoreConversations || this.data.loadingMoreConversations) return;
    const sessionStamp = this._sessionStamp;
    this.setData({ loadingMoreConversations: true, error: '' });
    try {
      const batch = await api.request(`/communications/conversations?limit=${PAGE_SIZE}&skip=${this.data.conversationSkip}`);
      if (!this.isCurrentSession(sessionStamp)) return;
      const rows = Array.isArray(batch) ? batch : [];
      const merged = new Map(this.data.conversations.map(item => [item.id, item]));
      rows.forEach(item => merged.set(item.id, normalizeConversation(item)));
      this.setConversations(Array.from(merged.values()), {
        conversationSkip: this.data.conversationSkip + rows.length,
        hasMoreConversations: rows.length === PAGE_SIZE });
    } catch (error) {
      if (this.handleExpiredSession(error, sessionStamp) || !this.isCurrentSession(sessionStamp)) return;
      this.setData({ error: errorMessage(error, '加载更多会话失败，请重试。') });
    } finally {
      if (this.isCurrentSession(sessionStamp)) this.setData({ loadingMoreConversations: false });
    }
  },

  async loadMessages(conversationId, silent = false) {
    if (!conversationId || (silent && this.data.loadingMessages)) return;
    const version = this._requestVersion;
    const sessionStamp = this._sessionStamp;
    if (!silent) this.setData({ loadingMessages: true, messagesError: '' });
    try {
      const messages = await api.request(`/communications/conversations/${encodeURIComponent(conversationId)}/messages?limit=${PAGE_SIZE}`);
      if (!this.isCurrentSession(sessionStamp)
          || version !== this._requestVersion || this.data.activeId !== conversationId) return;
      const rows = Array.isArray(messages) ? messages : [];
      const merged = new Map(this.data.messages.map(item => [item.id, item]));
      rows.forEach(item => {
        const previous = merged.get(item.id);
        if (previous?.deleted) return;
        merged.set(item.id, { ...withMessageTime(item), read: Boolean(previous?.read || item.read) });
      });
      const current = Array.from(merged.values()).sort((left, right) => left.id.localeCompare(right.id));
      const latest = current[current.length - 1];
      const preserveHistory = this.data.historyLoaded || this.data.loadingEarlier;
      this.setData({
        messages: current,
        messageAnchor: preserveHistory ? this.data.messageAnchor : latest ? `message-${latest.id}` : '',
        canLoadEarlier: preserveHistory ? this.data.canLoadEarlier : rows.length === PAGE_SIZE,
        messagesError: '',
      });
      if ((this.data.activeConversation?.unread_count || rows.some(message => message.sender_id !== this.data.session.user.id && !message.read))
          && this.data.mobileListCollapsed) {
        await api.request(`/communications/conversations/${encodeURIComponent(conversationId)}/read`, { method: 'PUT' });
        if (!this.isCurrentSession(sessionStamp) || version !== this._requestVersion) return;
        const activeConversation = this.data.activeConversation;
        this.setConversations(this.data.conversations.map(item => item.id === conversationId
          ? { ...item, unread_count: 0 } : item), {
          activeConversation: activeConversation && { ...activeConversation, unread_count: 0 },
          unreadRevision: this.data.unreadRevision + 1,
        });
      }
    } catch (error) {
      if (this.handleExpiredSession(error, sessionStamp) || !this.isCurrentSession(sessionStamp)) return;
      if (version === this._requestVersion && !silent) {
        this.setData({ messagesError: errorMessage(error, '加载消息失败，请重试。') });
      }
    } finally {
      if (this.isCurrentSession(sessionStamp) && version === this._requestVersion && !silent) this.setData({ loadingMessages: false });
    }
  },

  async selectConversation(event) {
    const id = event.currentTarget.dataset.id;
    const conversation = this.data.conversations.find(item => item.id === id);
    if (!id || !conversation || this.data.sending || !this.isCurrentSession(this._sessionStamp)) return;
    if (this.data.activeId === id) {
      this.setData({ mobileListCollapsed: true });
      await this.loadMessages(id, true);
      return;
    }
    this._requestVersion += 1;
    const draft = conversation.can_send === true ? this._drafts?.get(id)?.text || '' : '';
    this.setData({ activeId: id, mobileListCollapsed: true, messages: [], messagesError: '',
      messageAnchor: '', historyLoaded: false, loadingEarlier: false, draft, canSend: !!draft.trim(),
      notice: '', canLoadEarlier: false });
    this.setActiveConversation({ ...conversation, other_user: conversation.other_user || {} });
    await this.loadMessages(id);
  },

  setActiveConversation(conversation) {
    const sendStatusText = {
      care_relationship_ended: '医患管理关系已解除，历史消息仍可查看，双方不能继续发送。',
      account_invalid: '账号当前不可用，暂时不能发送消息。',
      access_unavailable: '当前会话暂不可发送消息。',
    };
    const activeConversation = conversation ? {
      ...conversation,
      can_send: conversation.can_send === true,
      send_status_text: sendStatusText[conversation.send_block_reason] || '当前会话暂不可发送消息。',
    } : null;
    const sendAllowed = !!(activeConversation && activeConversation.can_send);
    if (!sendAllowed) {
      if (activeConversation?.id) this._drafts?.delete(activeConversation.id);
      this.setData({ activeConversation, sendAllowed, draft: '', canSend: false });
      return;
    }
    this.setData({ activeConversation, sendAllowed });
  },

  toggleConversationList() {
    this.setData({ mobileListCollapsed: !this.data.mobileListCollapsed });
  },
  onSelectTopLevel() { this.setData({ mobileListCollapsed: false }); },

  async refreshActiveConversationStatus(conversationId, sessionStamp) {
    const conversation = await api.request(`/communications/conversations/${encodeURIComponent(conversationId)}`);
    if (!this.isCurrentSession(sessionStamp) || this.data.activeId !== conversationId) return;
    this.setActiveConversation({ ...conversation, other_user: conversation.other_user || {} });
  },

  async loadEarlier() {
    const { activeId, messages, loadingEarlier } = this.data;
    if (!activeId || !messages.length || loadingEarlier) return;
    const sessionStamp = this._sessionStamp;
    const version = this._requestVersion;
    this.setData({ loadingEarlier: true, messagesError: '' });
    try {
      const beforeId = messages[0].id;
      const earlier = await api.request(`/communications/conversations/${encodeURIComponent(activeId)}/messages?limit=${PAGE_SIZE}&before_id=${encodeURIComponent(beforeId)}`);
      if (!this.isCurrentSession(sessionStamp) || this.data.activeId !== activeId || version !== this._requestVersion) return;
      const rows = Array.isArray(earlier) ? earlier : [];
      const existingIds = new Set(this.data.messages.map(message => message.id));
      const older = rows.filter(message => !existingIds.has(message.id)).map(withMessageTime);
      this.setData({ messages: [...older, ...this.data.messages], canLoadEarlier: rows.length === PAGE_SIZE,
        historyLoaded: this.data.historyLoaded || older.length > 0,
        messageAnchor: older.length ? `message-${beforeId}` : this.data.messageAnchor });
    } catch (error) {
      if (this.handleExpiredSession(error, sessionStamp) || !this.isCurrentSession(sessionStamp)) return;
      if (this.data.activeId === activeId) {
        this.setData({ messagesError: errorMessage(error, '加载更早消息失败，请重试。') });
      }
    } finally {
      if (this.isCurrentSession(sessionStamp) && this.data.activeId === activeId) this.setData({ loadingEarlier: false });
    }
  },

  onDraftInput(event) {
    if (!this.isCurrentSession(this._sessionStamp) || !this.data.activeId || !this.data.sendAllowed || this.data.sending) return;
    const draft = String(event.detail.value || '');
    const previous = this._drafts.get(this.data.activeId);
    if (draft) this._drafts.set(this.data.activeId, { text: draft, id: previous?.text.trim() === draft.trim() ? previous.id : '' });
    else this._drafts.delete(this.data.activeId);
    this.setData({ draft, canSend: !!String(draft || '').trim() });
  },

  async sendMessage() {
    const content = String(this.data.draft || '').trim();
    const conversationId = this.data.activeId;
    if (!content || !conversationId || !this.data.sendAllowed || this.data.sending || !this.isCurrentSession(this._sessionStamp)) return;
    const sessionStamp = this._sessionStamp;
    const drafts = this._drafts;
    this.setData({ sending: true, messagesError: '', notice: '' });
    try {
      const previous = drafts.get(conversationId);
      const clientMessageId = previous?.text.trim() === content && previous.id
        ? previous.id : await makeClientMessageId();
      if (!this.isCurrentSession(sessionStamp) || this.data.activeId !== conversationId) return;
      const sendingDraft = { text: this.data.draft, id: clientMessageId };
      drafts.set(conversationId, sendingDraft);
      if (!this.data.sendAllowed) {
        drafts.delete(conversationId);
        return;
      }
      const saved = await api.request(`/communications/conversations/${encodeURIComponent(conversationId)}/messages`, {
        method: 'POST',
        header: { 'content-type': 'application/json' },
        data: { content, type: 'text', client_message_id: clientMessageId },
      });
      if (drafts.get(conversationId) === sendingDraft) drafts.delete(conversationId);
      if (!this.isCurrentSession(sessionStamp) || this.data.activeId !== conversationId) return;
      this.setData({ draft: '', canSend: false, messages: [...this.data.messages, withMessageTime(saved)],
        messageAnchor: `message-${saved.id}` });
      this.refreshAll(true);
    } catch (error) {
      if (this.handleExpiredSession(error, sessionStamp) || !this.isCurrentSession(sessionStamp)) return;
      if (this.data.activeId === conversationId) {
        if (error.statusCode === 403) {
          await this.refreshActiveConversationStatus(conversationId, sessionStamp).catch(() => {
            if (this.isCurrentSession(sessionStamp) && this.data.activeId === conversationId) {
              this.setActiveConversation({ ...(this.data.activeConversation || {}), can_send: false,
                send_block_reason: 'access_unavailable' });
            }
          });
          if (this.isCurrentSession(sessionStamp) && this.data.activeId === conversationId
              && this.data.activeConversation && !this.data.activeConversation.can_send) {
            this.setData({ messagesError: this.data.activeConversation.send_status_text });
          } else if (this.isCurrentSession(sessionStamp)) {
            this.setData({ messagesError: errorMessage(error, '消息发送失败，请重试。') });
          }
        } else this.setData({ messagesError: errorMessage(error, '消息发送失败，请重试。') });
      }
    } finally {
      if (this.isCurrentSession(sessionStamp)) this.setData({ sending: false });
    }
  },

  async refreshCurrent() {
    await this.refreshAll();
  },

  showContactDirectoryNotice() {
    this.setData({ contactPickerOpen: true, contactsError: '', notice: '' });
    this.loadContacts();
  },

  closeContactPicker() { this.setData({ contactPickerOpen: false }); },
  stopPropagation() {},

  async loadContacts() {
    if (!this.data.session || this.data.contactsLoading) return;
    const sessionStamp = this._sessionStamp;
    this.setData({ contactsLoading: true, contactsError: '' });
    try {
      const result = await api.request('/communications/contacts');
      if (!this.isCurrentSession(sessionStamp)) return;
      const contacts = Array.isArray(result) ? result : [];
      this.setData({ contacts: contacts.filter(item => item && item.id && item.role) });
    } catch (error) {
      if (this.handleExpiredSession(error, sessionStamp) || !this.isCurrentSession(sessionStamp)) return;
      this.setData({ contactsError: errorMessage(error, '加载授权联系人失败，请重试。') });
    } finally {
      if (this.isCurrentSession(sessionStamp)) this.setData({ contactsLoading: false });
    }
  },

  async selectContact(event) {
    const participantId = event.currentTarget.dataset.id;
    const contact = this.data.contacts.find(item => item.id === participantId);
    if (!contact || !this.data.session || this.data.sending) return;
    const sessionStamp = this._sessionStamp;
    this.setData({ sending: true, contactsError: '' });
    try {
      const created = await api.request('/communications/authorized-conversations', {
        method: 'POST',
        header: { 'content-type': 'application/json' },
        data: { participant_id: contact.id, type: 'chat' },
      });
      if (!this.isCurrentSession(sessionStamp)) return;
      this.setData({ contactPickerOpen: false });
      await this.refreshAll();
      if (!this.isCurrentSession(sessionStamp)) return;
      const conversation = this.data.conversations.find(item => item.id === created.id);
      this.setData({ sending: false });
      if (conversation) await this.selectConversation({ currentTarget: { dataset: { id: conversation.id } } });
      else this.setData({ notice: '会话已建立，列表暂未返回该会话，请刷新后查看。' });
    } catch (error) {
      if (this.handleExpiredSession(error, sessionStamp) || !this.isCurrentSession(sessionStamp)) return;
      this.setData({ contactsError: errorMessage(error, '无法建立会话，请刷新联系人后重试。') });
    } finally {
      if (this.isCurrentSession(sessionStamp)) this.setData({ sending: false });
    }
  },
});
