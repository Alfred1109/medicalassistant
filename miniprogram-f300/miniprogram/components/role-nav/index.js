const { getSession, request } = require('../../services/api');
const { getRoleNavigation, matchesTopLevelPage, switchTopLevel } = require('../../services/navigation');
Component({
  properties: {
    themeClass: { type: String, value: "theme-peach" },
    current: { type: String, value: '' },
    unreadRevision: { type: Number, value: 0, observer() { if (this._attached) this.refreshUnread(getSession()); } },
  },
  observers: {
    'current, patient, doctor'(current, patient, doctor) {
      const patientTabs = { health: 'discover', daily: 'home', followups: 'home', questionnaires: 'home', assistant: 'messages',
        consents: 'home', education: 'discover', todos: 'home', plans: 'home', notifications: 'home' };
      const staffTabs = { followups: 'home', messages: 'patients', assistant: 'discover', knowledge: 'discover' };
      const tabs = patient ? patientTabs : staffTabs;
      let activeKey = tabs[current] || current;
      if (patient && patientTabs[current] && current !== 'assistant' && typeof getCurrentPages === 'function') {
        const home = getCurrentPages().slice(0, -1).reverse().find(p => p.route === 'pages/patient/home/index');
        if (home?.options?.view === 'discover') activeKey = 'discover';
      }
      this.setData({ activeKey });
    },
  },
  data: { items: [], badges: {}, bottomInset: 0 },
  lifetimes: {
    attached() { this._attached = true; this.refresh(); },
    detached() { this._attached = false; this._unreadVersion += 1; },
  },
  pageLifetimes: { show() { this.refresh(); } },
  methods: {
    refresh() {
      const s = getSession();
      const role = s && s.identityConfirmed && s.role;
      const items = getRoleNavigation(role);
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
      const current = pages[pages.length - 1];
      const showDock = !!current && items.some(item => matchesTopLevelPage(current, item.url));
      if (showDock && pages.length === 1) {
        wx.hideHomeButton?.();
      }
      const info = wx.getWindowInfo?.();
      const bottomInset = info?.safeArea?.bottom > 0 && info.screenHeight >= info.safeArea.bottom
        ? info.screenHeight - info.safeArea.bottom : 0;
      const sessionChanged = this._session !== s;
      this._session = s;
      if (sessionChanged) this._counts = [0, 0];
      this.setData({ items, showDock, bottomInset, patient: role === 'patient', doctor: role === 'doctor', ...(sessionChanged && { badges: {} }) });
      if (showDock && items.some(item => item.showsUnread)) this.refreshUnread(s);
    },
    async refreshUnread(session) {
      if (!session?.identityConfirmed) return;
      const version = this._unreadVersion = (this._unreadVersion || 0) + 1;
      try {
        const results = await Promise.allSettled([
          request('/communications/unread-count'), request('/notifications/unread/count?business_only=true'),
        ]);
        if (!this._attached || version !== this._unreadVersion) return;
        if (session !== getSession()) {
          if (!getSession()) this.setData({ items: [], badges: {} });
          return;
        }
        const previous = this._counts || [0, 0];
        this._counts = results.map((result, index) => {
          const count = index === 0 ? result.value?.count : result.value;
          return Number.isSafeInteger(count) && count >= 0 ? count : previous[index];
        });
        const label = count => count > 99 ? '99+' : count > 0 ? String(count) : '';
        const [messages, notifications] = this._counts;
        this.setData({ badges: session.role === 'patient'
          ? { messages: label(messages), home: label(notifications) }
          : { patients: label(messages + notifications) } });
      } catch (error) {
        if (error.statusCode === 401 && this._attached && version === this._unreadVersion && !getSession()) {
          this.setData({ items: [], badges: {} });
        }
      }
    },
    navigate(e) {
      const session = getSession();
      if (!session?.identityConfirmed) return;
      const item = getRoleNavigation(session.role).find(value => value.key === e.currentTarget.dataset.key);
      if (item) switchTopLevel(item.url);
    },
  },
});
