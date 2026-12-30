const api = require('../../../services/api');
const handoff = require('../../../services/assistantHandoff');
const { attachmentFile, pickAttachment, downloadAttachment, showAttachment, readTextAttachment } = require('./attachments');

const PAGE_SIZE = 50;
const NOTIFICATION_PAGE_SIZE = 20;
const OBJECT_ID = /^[0-9a-f]{24}$/i;
const REFRESH_INTERVAL_MS = 30000;
const ALLOWED_ROLES = new Set(['patient', 'doctor', 'health_manager']);
const inboxPositions = new WeakMap();
const draftsBySession = new WeakMap();
const emptyAttachments = { pendingAttachments: [], attachmentError: '', addingAttachment: false, openingAttachmentId: '', openAttachmentError: '', textAttachment: null };
const emptyInbox = {
  messageView: 'conversations', notifications: [], notificationCount: null, notificationSkip: 0,
  notificationsLoading: false, notificationsHasMore: false, notificationsError: '',
  selectedNotification: null, openingNotificationId: '',
};

function messageTime(value, assumeUtc = true) {
  if (typeof value !== 'string' || !value) return '';
  const date = new Date(assumeUtc && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value + 'Z' : value);
  if (Number.isNaN(date.getTime())) return '';
  const today = new Date();
  const time = [date.getHours(), date.getMinutes()].map(part => String(part).padStart(2, '0')).join(':');
  if (date.toDateString() === today.toDateString()) return time;
  const year = date.getFullYear() === today.getFullYear() ? '' : `${date.getFullYear()}年`;
  return `${year}${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
}

function withMessageTime(message) {
  const attachments = message.deleted || !Array.isArray(message.attachments)
    ? [] : message.attachments.map(attachmentFile).filter(Boolean);
  const isPlaceholder = attachments.length && ['[图片]', '[附件]'].includes(message.content);
  return { ...message, content: isPlaceholder ? '' : message.content, attachments, displayTime: messageTime(message.timestamp) };
}

function notificationTarget(notification, role) {
  const id = String(notification.related_entity_id || '');
  if (role === 'patient' && notification.notification_type === 'task' && notification.related_entity_type === 'training_feedback') {
    const match = /^([a-f\d]{24}):([a-f\d]{24}):([1-9]\d{0,8})$/.exec(id);
    return match ? `/pages/patient/plan-detail/index?plan_id=${match[1]}&feedback_id=${match[2]}&revision=${match[3]}` : '';
  }
  if (!OBJECT_ID.test(id)) return '';
  if (role === 'patient' && notification.related_entity_type === 'followup') {
    return `/pages/patient/followups/index?followupId=${id}`;
  }
  if (role !== 'patient' && notification.related_entity_type === 'health_alert') {
    return `/pages/clinical/index/index?alertId=${id}`;
  }
  return '';
}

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
    ...emptyInbox,
    ...emptyAttachments,
    conversations: [],
    visibleConversations: [],
    searchQuery: '',
    unreadRevision: 0,
    conversationSkip: 0,
    hasMoreConversations: false,
    loadingMoreConversations: false,
    contacts: [],
    contactPatientId: '', contactPickerOpen: false,
    contactsLoading: false,
    contactsError: '',
    quotingContact: false,
    quoteRecipient: '',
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
  _notificationCountGeneration: 0,
  _notificationsScrollTop: 0,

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

  onLoad(options = {}) {
    if (typeof wx !== 'undefined') {
      const width = wx.getWindowInfo?.().windowWidth;
      this.setData({ compact: !!width && width < 700,
        nativeBack: typeof getCurrentPages === 'function' && getCurrentPages().length > 1 });
    }
    this.loadSession();
    if (options.patientId && ['doctor', 'health_manager'].includes(this.data.session?.role)) {
      let patientId;
      try { patientId = decodeURIComponent(options.patientId); }
      catch { return this.setData({ notice: '患者入口无效，请从患者目录重新进入。' }); }
      return this.showContactDirectoryNotice(patientId);
    }
    if (options.view === 'notifications' && this.data.session?.role === 'patient') return this.openBusinessInbox();
    if (options.from !== 'assistant' || this.data.session?.role !== 'patient') return;
    this._incomingQuote = handoff.take(api.getSession());
    if (this._incomingQuote) {
      this.setData({ quotingContact: true });
      this.showContactDirectoryNotice();
    }
    else this.setData({ notice: '引用已过期。可返回康复助手重新选择。' });
  },

  setView(patch, callback) {
    this.setData(patch, callback);
    this.syncNavigationTitle();
  },
  syncNavigationTitle() {
    if (!this._visible) return;
    const { messageView, session } = this.data;
    const title = messageView === 'notifications' ? '业务通知'
      : messageView === 'notice-detail' ? '通知详情'
      : session?.role === 'patient' ? '联系' : '消息';
    wx.setNavigationBarTitle?.({ title });
  },
  onShow() {
    this._visible = true;
    this.syncNavigationTitle();
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    if (this.loadSession()) this.refreshInboxes(true);
    this.startRefresh();
  },

  onHide() {
    this._visible = false;
    this.stopRefresh();
    this.stopOpeningAttachment();
  },

  navigationState() {
    if (this.data.sending || this.data.addingAttachment) return 'pending';
    if (this._incomingQuote) return 'draft';
  },
  onUnload() {
    this._visible = false;
    this.stopRefresh();
    this._disposed = true;
    this._requestVersion += 1;
    this._incomingQuote = null;
    this._attachmentUpload = null;
    this.stopOpeningAttachment(false);
  },

  onPullDownRefresh() {
    this.refreshCurrent().finally(() => wx.stopPullDownRefresh());
  },

  onResize({ size }) { this.setData({ compact: size.windowWidth < 700 }); },
  closePanel() {
    if (this.data.messageView === 'notice-detail') return this.backFromNotification();
    if (!this.data.mobileListCollapsed) return;
    this.stopOpeningAttachment();
    this.setView({ mobileListCollapsed: false, textAttachment: null });
  },
  onReachBottom() {
    if (this.data.messageView === 'notifications') return this.loadMoreNotifications();
    if (this.data.messageView === 'conversations' && !this.data.mobileListCollapsed && this.data.hasMoreConversations) return this.loadMoreConversations();
  },
  onPageScroll(event) {
    if (this._position && this.data.messageView === 'conversations' && !this.data.mobileListCollapsed) this._position.scrollTop = event.scrollTop;
    if (this.data.messageView === 'notifications') this._notificationsScrollTop = event.scrollTop;
  },

  loadSession() {
    const session = api.getSession();
    const user = session && session.user;
    if (!session || !session.identityConfirmed || !user || !ALLOWED_ROLES.has(session.role || user.role)) {
      this._sessionStamp = '';
      this._requestVersion += 1;
      this._drafts = null;
      this._incomingQuote = null;
      this._attachmentUpload = null;
      this.stopOpeningAttachment(false);
      this.setView({ ...emptyInbox, ...emptyAttachments, session: null, conversations: [], visibleConversations: [], searchQuery: '', conversationSkip: 0,
        hasMoreConversations: false, messages: [], messageAnchor: '', historyLoaded: false, activeId: '', draft: '', canSend: false, sending: false,
        mobileListCollapsed: false, activeConversation: null, sendAllowed: false, contacts: [], contactPatientId: '', contactPickerOpen: false,
        contactsLoading: false, contactsError: '', quotingContact: false, quoteRecipient: '', notice: '',
        error: '请使用已确认身份的患者、医生或康复治疗师账号登录。' });
      this.stopRefresh();
      return;
    }
    const role = session.role || user.role;
    const normalizedSession = { ...session, role };
    const nextStamp = this.sessionStamp(normalizedSession);
    const wasSignedIn = !!this._sessionStamp && this._sessionStamp === nextStamp;
    if (!wasSignedIn) {
      this._requestVersion += 1;
      this._notificationsScrollTop = 0;
      this._incomingQuote = null;
      if (!draftsBySession.has(session)) draftsBySession.set(session, new Map());
      this._drafts = draftsBySession.get(session);
      if (!inboxPositions.has(session)) inboxPositions.set(session, {});
      this._position = inboxPositions.get(session);
      this._restorePosition = this._position.scrollTop;
      this._attachmentUpload = null;
      this.stopOpeningAttachment(false);
      this.setView({ ...emptyInbox, ...emptyAttachments, conversations: [], visibleConversations: [], searchQuery: this._position.query || '', conversationSkip: this._position.loaded || 0, hasMoreConversations: false, sending: false,
        messages: [], messageAnchor: '', historyLoaded: false, activeId: '', mobileListCollapsed: false, activeConversation: null, sendAllowed: false,
        contacts: [], contactPatientId: '', contactPickerOpen: false, contactsLoading: false, contactsError: '', quotingContact: false, quoteRecipient: '',
        draft: '', canSend: false, messagesError: '', notice: '' });
    }
    this._sessionStamp = nextStamp;
    this.setView({ session: normalizedSession, error: '' });
    if (!wasSignedIn) this.refreshInboxes();
    return wasSignedIn && !this.data.loading;
  },

  startRefresh() {
    this.stopRefresh();
    if (!this.data.session) return;
    this._refreshTimer = setInterval(() => this.refreshInboxes(true), REFRESH_INTERVAL_MS);
  },

  stopRefresh() {
    if (this._refreshTimer) clearInterval(this._refreshTimer);
    this._refreshTimer = null;
  },

  expireSession() {
    this._drafts?.clear();
    this._drafts = null;
    this._incomingQuote = null;
    this._sessionStamp = '';
    api.clearSession();
    this.stopRefresh();
    this._requestVersion += 1;
    this._attachmentUpload = null;
    this.stopOpeningAttachment(false);
    this.setView({ ...emptyInbox, ...emptyAttachments, session: null, conversations: [], visibleConversations: [], searchQuery: '', conversationSkip: 0, sending: false,
      hasMoreConversations: false, messages: [], messageAnchor: '', historyLoaded: false, activeId: '',
      mobileListCollapsed: false, activeConversation: null, sendAllowed: false, draft: '', canSend: false, error: '登录已过期，请重新登录。',
      contacts: [], contactPatientId: '', contactPickerOpen: false, contactsLoading: false, contactsError: '', messagesError: '',
      quotingContact: false, quoteRecipient: '', notice: '' });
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
    if (this._position) this._position.loaded = patch.conversationSkip ?? this.data.conversationSkip;
    this.setData({ ...patch, conversations, visibleConversations }, () => {
      if (!this._restorePosition || !this._visible || !conversations.length || this.data.messageView !== 'conversations') return;
      wx.pageScrollTo?.({ scrollTop: this._restorePosition, duration: 0 });
      this._restorePosition = 0;
    });
  },

  onSearchInput(event) {
    if (this._position) this._position.query = event.detail.value;
    this.setConversations(this.data.conversations, { searchQuery: event.detail.value });
  },

  openAssistant() {
    if (this.isCurrentSession(this._sessionStamp) && this.data.session.role === 'patient') {
      const stack = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
      if (stack[stack.length - 2]?.route === 'pages/patient/assistant/index' && !this.data.sending &&
          !this.data.addingAttachment && !this.data.draft && !this.data.pendingAttachments.length && !this._incomingQuote) return wx.navigateBack({ delta: 1 });
      wx.navigateTo({ url: '/pages/patient/assistant/index' });
    }
  },

  refreshInboxes(silent = false) {
    const counts = this.refreshBusinessUnread();
    return this.data.messageView === 'conversations' ? Promise.all([counts, this.refreshAll(silent)]) : counts;
  },

  async refreshBusinessUnread() {
    const stamp = this._sessionStamp;
    if (!this.isCurrentSession(stamp)) return;
    const generation = ++this._notificationCountGeneration;
    try {
      const count = await api.request('/notifications/unread/count?business_only=true');
      if (this.isCurrentSession(stamp) && generation === this._notificationCountGeneration) {
        this.setData({ notificationCount: Number.isSafeInteger(count) && count >= 0 ? count : null });
      }
    } catch (error) {
      this.handleExpiredSession(error, stamp);
    }
  },

  openBusinessInbox() {
    if (!this.isCurrentSession(this._sessionStamp)) return;
    this.stopOpeningAttachment();
    this._notificationsScrollTop = 0;
    this.setView({ messageView: 'notifications', notice: '' },
      () => wx.pageScrollTo?.({ scrollTop: 0, duration: 0 }));
    return this.refreshNotifications();
  },

  async loadNotifications(reset = true) {
    const stamp = this._sessionStamp;
    if (!this.isCurrentSession(stamp) || this.data.notificationsLoading || this.data.openingNotificationId) return;
    const skip = reset ? 0 : this.data.notificationSkip;
    this.setData({ notificationsLoading: true, notificationsError: '' });
    try {
      const rows = await api.request(`/notifications/?business_only=true&limit=${NOTIFICATION_PAGE_SIZE}&skip=${skip}`);
      if (!this.isCurrentSession(stamp)) return;
      if (!Array.isArray(rows)) throw new Error('业务通知暂不可用，请重试。');
      const notifications = new Map((reset ? [] : this.data.notifications).map(item => [item.id, item]));
      for (const item of rows) {
        if (!item || !OBJECT_ID.test(item.id || '')) continue;
        notifications.set(item.id, { ...item, displayTime: messageTime(item.time, false),
          target: notificationTarget(item, this.data.session.role) });
      }
      this.setData({ notifications: Array.from(notifications.values()), notificationSkip: skip + rows.length,
        notificationsHasMore: rows.length === NOTIFICATION_PAGE_SIZE });
    } catch (error) {
      if (this.handleExpiredSession(error, stamp) || !this.isCurrentSession(stamp)) return;
      if (error.statusCode === 403) this.setData({ notifications: [], notificationSkip: 0, notificationsHasMore: false });
      this.setData({ notificationsError: errorMessage(error, '加载业务通知失败，请重试。') });
    } finally {
      if (this.isCurrentSession(stamp)) this.setData({ notificationsLoading: false });
    }
  },

  refreshNotifications() {
    return Promise.all([this.loadNotifications(), this.refreshBusinessUnread()]);
  },

  loadMoreNotifications() {
    if (this.data.notificationsHasMore) return this.loadNotifications(false);
  },

  async openNotification(event) {
    const stamp = this._sessionStamp;
    const { id } = event.currentTarget.dataset;
    const item = this.data.notifications.find(row => row.id === id);
    if (!item || this.data.messageView !== 'notifications' || this.data.openingNotificationId
        || this.data.notificationsLoading || !this.isCurrentSession(stamp)) return;
    this.setData({ openingNotificationId: id, notificationsError: '' });
    try {
      if (item.read !== true && item.related_entity_type !== 'training_feedback') {
        await api.request(`/notifications/${id}/read`, { method: 'PUT' });
        if (!this.isCurrentSession(stamp)) return;
        this.setData({
          notifications: this.data.notifications.map(row => row.id === id ? { ...row, read: true } : row),
          unreadRevision: this.data.unreadRevision + 1,
        });
        this.refreshBusinessUnread();
      }
      if (this.data.messageView !== 'notifications') return;
      if (item.target) {
        wx.navigateTo({ url: item.target, fail: () => {
          if (this.isCurrentSession(stamp)) this.setData({ notificationsError: '无法打开业务详情，请重试。' });
        } });
      } else {
        this.setView({ selectedNotification: item, messageView: 'notice-detail' },
          () => wx.pageScrollTo?.({ scrollTop: 0, duration: 0 }));
      }
    } catch (error) {
      if (this.handleExpiredSession(error, stamp) || !this.isCurrentSession(stamp)) return;
      this.setData({ notificationsError: error.statusCode === 404
        ? '这条通知已不存在，请刷新列表。' : errorMessage(error, '暂时无法打开通知，请重试。') });
    } finally {
      if (this.isCurrentSession(stamp)) this.setData({ openingNotificationId: '' });
    }
  },

  backFromNotification() {
    if (this.data.messageView === 'notifications' && this.data.session?.role === 'patient') {
      return wx.navigateBack({ fail: () => wx.redirectTo({ url:'/pages/patient/home/index' }) });
    }
    const messageView = this.data.messageView === 'notice-detail' ? 'notifications' : 'conversations';
    const scrollTop = messageView === 'conversations' ? 0 : this._notificationsScrollTop;
    this.setView({ messageView, selectedNotification: null, notificationsError: '' },
      () => wx.pageScrollTo?.({ scrollTop, duration: 0 }));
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
      if (this.openExistingPatientChat()) return;
      if (this.data.activeId) {
        const activeId = this.data.activeId;
        let activeConversation = rows.find(item => item.id === activeId) || null;
        if (!activeConversation) {
          try {
            activeConversation = await this.fetchConversation(activeId);
          } catch (error) {
            if (![403, 404].includes(error.statusCode)) throw error;
          }
          if (!this.isCurrentSession(sessionStamp) || this.data.activeId !== activeId) return;
        }
        if (!activeConversation) {
          this._requestVersion += 1;
          this.stopOpeningAttachment();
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
      const textAttachment = this.data.textAttachment;
      const textStillAvailable = textAttachment && current.some(message => message.id === textAttachment.messageId
        && message.attachments?.some(attachment => attachment.id === textAttachment.attachmentId));
      this.setData({ textAttachment: textStillAvailable ? textAttachment : null,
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
    if (!id || !conversation || this.data.sending || this.data.addingAttachment || !this.isCurrentSession(this._sessionStamp)) return;
    if (this.data.activeId === id) {
      this.setActiveConversation(conversation);
      this.setData({ mobileListCollapsed: true });
      await this.loadMessages(id, true);
      return;
    }
    this._requestVersion += 1;
    const savedDraft = conversation.can_send === true ? this._drafts?.get(id) : null;
    const draft = savedDraft?.text || '';
    const pendingAttachments = savedDraft?.attachments || [];
    this.stopOpeningAttachment(false);
    this.setData({ ...emptyAttachments, pendingAttachments, activeId: id, mobileListCollapsed: true, messages: [], messagesError: '',
      messageAnchor: '', historyLoaded: false, loadingEarlier: false, draft, canSend: !!draft.trim() || pendingAttachments.length > 0,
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
      if (this.data.quoteRecipient && (!activeConversation || activeConversation.id === this.data.quoteRecipient)) this.discardQuote();
      this._attachmentUpload = null;
      this.setData({ pendingAttachments: [], attachmentError: '', addingAttachment: false, activeConversation, sendAllowed, draft: '', canSend: false });
      return;
    }
    this.setData({ activeConversation, sendAllowed });
  },

  toggleConversationList() {
    if (this.data.addingAttachment) return;
    this.stopOpeningAttachment();
    this.setData({ mobileListCollapsed: !this.data.mobileListCollapsed });
  },
  onSelectTopLevel() {
    this.stopOpeningAttachment();
    this.setView({ messageView: 'conversations', selectedNotification: null, mobileListCollapsed: false });
  },

  async refreshActiveConversationStatus(conversationId, sessionStamp) {
    const conversation = await this.fetchConversation(conversationId);
    if (!this.isCurrentSession(sessionStamp) || this.data.activeId !== conversationId) return;
    this.setActiveConversation(conversation);
  },

  async fetchConversation(id) {
    const actorId = this.data.session.user.id;
    const conversation = await api.request(`/communications/conversations/${encodeURIComponent(id)}`);
    if (conversation?.id !== id) throw new Error('无法核对联系人会话。');
    const otherUser = conversation.participant1_id === actorId ? conversation.participant2
      : conversation.participant2_id === actorId ? conversation.participant1 : null;
    return normalizeConversation({ ...conversation, other_user: otherUser || conversation.other_user || {} });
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

  updateDraft(text, attachments, id = '') {
    const draft = { text, attachments, id };
    if (text || attachments.length) this._drafts.set(this.data.activeId, draft);
    else this._drafts.delete(this.data.activeId);
    this.setData({ draft: text, pendingAttachments: attachments, canSend: !!text.trim() || attachments.length > 0 });
    return draft;
  },

  onDraftInput(event) {
    if (!this.isCurrentSession(this._sessionStamp) || !this.data.activeId || !this.data.sendAllowed || this.data.sending) return;
    const text = String(event.detail.value || '');
    const previous = this._drafts.get(this.data.activeId);
    this.updateDraft(text, this.data.pendingAttachments, previous?.text.trim() === text.trim() ? previous.id : '');
  },

  async addAttachment(event) {
    const { activeId, sendAllowed, sending, addingAttachment } = this.data;
    const stamp = this._sessionStamp;
    if (!activeId || !sendAllowed || sending || addingAttachment || !this.isCurrentSession(stamp)) return;
    const source = event.currentTarget.dataset.source;
    if (!['image', 'document', 'video'].includes(source)) return;
    const operation = {};
    this._attachmentUpload = operation;
    const current = () => this.isCurrentSession(stamp) && this.data.activeId === activeId
      && this.data.sendAllowed && this._attachmentUpload === operation;
    this.setData({ addingAttachment: true, attachmentError: '' });
    try {
      const file = await pickAttachment(wx, source);
      if (!file || !current()) return;
      const saved = await api.uploadFile(`/communications/conversations/${encodeURIComponent(activeId)}/attachments`,
        file.path, 'file', undefined, { display_name: file.name.slice(0, 120) });
      if (!current()) return;
      const attachment = attachmentFile(saved);
      if (!attachment?.canPreview || saved.conversation_id !== activeId) throw new Error('无法核对附件的上传回执。');
      this.updateDraft(this.data.draft, [...this.data.pendingAttachments, attachment]);
    } catch (error) {
      if (this.handleExpiredSession(error, stamp) || !current()) return;
      if (error.statusCode === 403) {
        await this.refreshActiveConversationStatus(activeId, stamp).catch(() => undefined);
      }
      if (current()) this.setData({ attachmentError: error.statusCode ? error.message : '附件添加失败。' + error.message });
    } finally {
      if (current()) {
        this._attachmentUpload = null;
        this.setData({ addingAttachment: false });
      }
    }
  },

  removeAttachment(event) {
    const { activeId, sendAllowed, sending, addingAttachment, pendingAttachments } = this.data;
    if (!activeId || !sendAllowed || sending || addingAttachment || !this.isCurrentSession(this._sessionStamp)) return;
    const { id } = event.currentTarget.dataset;
    if (!pendingAttachments.some(item => item.id === id)) return;
    this.updateDraft(this.data.draft, pendingAttachments.filter(item => item.id !== id));
    this.setData({ attachmentError: '' });
  },

  stopOpeningAttachment(resetState = true) {
    const task = this._attachmentDownload;
    this._attachmentDownload = null;
    this._attachmentOpening = null;
    task?.abort?.();
    if (resetState && (this.data.openingAttachmentId || this.data.textAttachment)) {
      this.setData({ openingAttachmentId: '', openAttachmentError: '', textAttachment: null });
    }
  },

  async openAttachment(event) {
    const { activeId, openingAttachmentId } = this.data;
    const stamp = this._sessionStamp;
    if (!activeId || openingAttachmentId || !this.isCurrentSession(stamp)) return;
    const { messageId, attachmentId } = event.currentTarget.dataset;
    const find = () => this.data.messages.find(row => row.id === messageId && !row.deleted)
      ?.attachments?.find(row => row.id === attachmentId);
    const attachment = find();
    if (!attachment?.canPreview) return;
    const operation = {};
    this._attachmentOpening = operation;
    const current = () => this.isCurrentSession(stamp) && this.data.activeId === activeId
      && this._attachmentOpening === operation;
    this.setData({ openingAttachmentId: attachmentId, openAttachmentError: '' });
    try {
      const path = await downloadAttachment(wx, attachmentId, task => { this._attachmentDownload = task; });
      if (!current() || this.data.messageView !== 'conversations' || !find()) return;
      if (attachment.text) {
        const preview = await readTextAttachment(wx, path);
        if (current() && find()) this.setData({ textAttachment: { name: attachment.name, messageId, attachmentId, ...preview } });
      } else {
        await showAttachment(wx, attachment, path);
      }
    } catch (error) {
      if (this.handleExpiredSession(error, stamp)) return;
      if (current() && this.data.messageView === 'conversations') {
        this.setData({ openAttachmentError: error.message || '附件暂时无法打开，请重试。' });
      }
    } finally {
      if (current()) {
        this._attachmentDownload = null;
        this._attachmentOpening = null;
        this.setData({ openingAttachmentId: '' });
      }
    }
  },

  closeTextAttachment() { this.setData({ textAttachment: null }); },

  async sendMessage() {
    const text = String(this.data.draft || '').trim();
    const attachments = this.data.pendingAttachments;
    const content = text || (attachments.length ? (attachments.every(item => item.image) ? '[图片]' : '[附件]') : '');
    const conversationId = this.data.activeId;
    if (!content || !conversationId || !this.data.sendAllowed || this.data.sending || this.data.addingAttachment || !this.isCurrentSession(this._sessionStamp)) return;
    const sessionStamp = this._sessionStamp;
    const drafts = this._drafts;
    this.setData({ sending: true, messagesError: '', notice: '' });
    try {
      const previous = drafts.get(conversationId);
      const clientMessageId = previous?.text.trim() === text && previous.id
        ? previous.id : await makeClientMessageId();
      if (!this.isCurrentSession(sessionStamp) || this.data.activeId !== conversationId) return;
      const sendingDraft = { text: this.data.draft, attachments, id: clientMessageId };
      drafts.set(conversationId, sendingDraft);
      if (!this.data.sendAllowed) {
        drafts.delete(conversationId);
        return;
      }
      const saved = await api.request(`/communications/conversations/${encodeURIComponent(conversationId)}/messages`, {
        method: 'POST',
        header: { 'content-type': 'application/json' },
        data: { content, type: 'text', client_message_id: clientMessageId,
          ...(attachments.length ? { attachments: attachments.map(({ id }) => ({ id })) } : {}) },
      });
      if (!this.isCurrentSession(sessionStamp) || this.data.activeId !== conversationId) return;
      const savedAttachmentIds = Array.isArray(saved?.attachments) ? new Set(saved.attachments.map(item => item?.id)) : new Set();
      if (!saved?.id || saved.sender_id !== this.data.session?.user.id
          || (saved.client_message_id && saved.client_message_id !== clientMessageId)
          || (saved.conversation_id && saved.conversation_id !== conversationId)
          || attachments.some(item => !savedAttachmentIds.has(item.id))) {
        throw new Error('服务器未确认发送结果，请重试。');
      }
      if (drafts.get(conversationId) === sendingDraft) drafts.delete(conversationId);
      this.setData({ draft: '', pendingAttachments: [], attachmentError: '', canSend: false,
        messages: [...this.data.messages.filter(item => item.id !== saved.id), withMessageTime(saved)],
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
    if (this.data.messageView === 'notifications') await this.refreshNotifications();
    else await this.refreshInboxes();
  },

  showContactDirectoryNotice(patientId) {
    if (!this.isCurrentSession(this._sessionStamp)) return;
    this.setData({ contactPatientId: typeof patientId === 'string' ? patientId : '', contactPickerOpen: true, contacts: [], contactsError: '', notice: '' });
    return this.loadContacts();
  },

  closeContactPicker() {
    if (!this.data.quoteRecipient) this.discardQuote();
    this.setData({ contactPickerOpen: false, contactPatientId: '', contacts: [] });
  },
  stopPropagation() {},

  discardQuote() {
    this._incomingQuote = null;
    this.setData({ quoteRecipient: '', quotingContact: false });
  },

  appendQuote() {
    if (!this.isCurrentSession(this._sessionStamp) || !this.data.sendAllowed || this.data.sending
        || !this.data.quoteRecipient || this.data.quoteRecipient !== this.data.activeId) return;
    const quote = this._incomingQuote;
    if (!handoff.isUsable(quote)) {
      this.discardQuote();
      return this.setData({ notice: '引用已过期。可返回康复助手重新选择。' });
    }
    const original = this.data.draft;
    const content = original.trim() ? original + '\n\n' + quote.text : quote.text;
    if (content.length > handoff.MESSAGE_LIMIT) return this.setData({ notice: '现有草稿和引用共超过 2000 字，请编辑草稿后再追加。' });
    this.onDraftInput({ detail: { value: content } });
    this.discardQuote();
    this.setData({ notice: '' });
  },

  openExistingPatientChat() {
    const { contactPatientId, contacts, contactPickerOpen, conversations, sending, addingAttachment } = this.data;
    if (!contactPickerOpen || !contactPatientId || contacts.length !== 1 || sending || addingAttachment ||
        contacts[0].patient_id !== contactPatientId || !this.isCurrentSession(this._sessionStamp)) return false;
    const chats = conversations.filter(row => row.other_user?.id === contacts[0].id && row.can_send === true);
    if (chats.length !== 1) return false;
    this.closeContactPicker();
    this.selectConversation({ currentTarget: { dataset: { id: chats[0].id } } });
    return true;
  },
  async loadContacts() {
    if (!this.data.session || this.data.contactsLoading) return;
    const sessionStamp = this._sessionStamp;
    this.setData({ contactsLoading: true, contactsError: '' });
    try {
      const result = await api.request('/communications/contacts');
      if (!this.isCurrentSession(sessionStamp) || !this.data.contactPickerOpen) return;
      const contacts = Array.isArray(result) ? result : [];
      const target = this.data.contactPatientId;
      const matches = contacts.filter(item => item && item.id && (target
        ? item.role === 'patient' && item.patient_id === target
        : this.data.session.role === 'patient' ? ['doctor', 'health_manager'].includes(item.role) : item.role === 'patient'));
      this.setData({ contacts: target && matches.length !== 1 ? [] : matches });
      this.openExistingPatientChat();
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
    const sessionStamp = this._sessionStamp;
    if (!contact || !this.data.contactPickerOpen || this.data.contactsLoading || this.data.sending || this.data.addingAttachment || !this.isCurrentSession(sessionStamp)) return;
    const quote = this.data.quotingContact ? this._incomingQuote : null;
    if (this.data.quotingContact && !handoff.isUsable(quote)) {
      this.discardQuote();
      return this.setData({ contactPickerOpen: false, notice: '引用已过期。可返回康复助手重新选择。' });
    }
    this.setData({ sending: true, contactsError: '' });
    try {
      const created = await api.request('/communications/authorized-conversations', {
        method: 'POST',
        header: { 'content-type': 'application/json' },
        data: { participant_id: contact.id, type: 'chat' },
      });
      if (!this.isCurrentSession(sessionStamp) || !this.data.contactPickerOpen || (quote && this._incomingQuote !== quote)) return;
      if (!OBJECT_ID.test(created?.id || '')) throw new Error('无法核对联系人会话。');
      const conversation = await this.fetchConversation(created.id);
      if (!this.isCurrentSession(sessionStamp) || !this.data.contactPickerOpen || (quote && this._incomingQuote !== quote)) return;
      if (conversation.other_user.id !== contact.id || !conversation.can_send) throw new Error('对方当前不可发送消息，请刷新联系人。');
      if (quote && !handoff.isUsable(quote)) {
        this.discardQuote();
        return this.setData({ contactPickerOpen: false, notice: '引用已过期。可返回康复助手重新选择。' });
      }
      this.setConversations([conversation, ...this.data.conversations.filter(item => item.id !== conversation.id)]);
      this.setData({ contactPickerOpen: false, sending: false, quotingContact: false });
      const opening = this.selectConversation({ currentTarget: { dataset: { id: conversation.id } } });
      if (quote) {
        this.setData({ quoteRecipient: conversation.id });
        if (!this.data.draft.trim()) this.appendQuote();
      }
      await opening;
    } catch (error) {
      if (this.handleExpiredSession(error, sessionStamp) || !this.isCurrentSession(sessionStamp)) return;
      this.setData({ contactsError: errorMessage(error, '无法建立会话，请刷新联系人后重试。') });
    } finally {
      if (this.isCurrentSession(sessionStamp)) this.setData({ sending: false });
    }
  },
});
