const { getSession, request } = require('../../services/api');
const { getRoleNavigation, switchTopLevel } = require('../../services/navigation');
Component({
  properties: {
    current: { type: String, value: '' },
    unreadRevision: { type: Number, value: 0, observer() { if (this._attached) this.refreshUnread(getSession()); } },
  },
  observers: {
    'current, patient, doctor'(current, patient, doctor) {
      const parentTabs = { health: 'home', followups: 'todos', questionnaires: 'todos', assistant: 'home', consents: 'todos', education: 'home' };
      const doctorTabs = { followups: 'home', messages: 'home' };
      this.setData({ activeKey: patient ? parentTabs[current] || current : doctor ? doctorTabs[current] || current : current });
    },
  },
  data: { items: [], unreadLabel: '', bottomInset: 0 },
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
      const info = wx.getWindowInfo?.();
      const bottomInset = info?.safeArea?.bottom > 0 && info.screenHeight >= info.safeArea.bottom
        ? info.screenHeight - info.safeArea.bottom : 0;
      const sessionChanged = this._session !== s;
      this._session = s;
      if (sessionChanged) this._counts = [0, 0];
      const appTheme = typeof getApp === 'function' ? getApp()?.theme : null;
      const themeClass = appTheme ? appTheme.getThemeClass(appTheme.getTheme()) : 'theme-peach';
      this.setData({ items, bottomInset, themeClass, patient: role === 'patient', doctor: role === 'doctor', ...(sessionChanged && { unreadLabel: '' }) });
      if (items.some(item => item.showsUnread)) this.refreshUnread(s);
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
          if (!getSession()) this.setData({ items: [], unreadLabel: '' });
          return;
        }
        const previous = this._counts || [0, 0];
        this._counts = results.map((result, index) => {
          const count = index === 0 ? result.value?.count : result.value;
          return Number.isSafeInteger(count) && count >= 0 ? count : previous[index];
        });
        const count = this._counts[0] + this._counts[1];
        this.setData({ unreadLabel: count > 99 ? '99+' : count > 0 ? String(count) : '' });
      } catch (error) {
        if (error.statusCode === 401 && this._attached && version === this._unreadVersion && !getSession()) {
          this.setData({ items: [], unreadLabel: '' });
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
