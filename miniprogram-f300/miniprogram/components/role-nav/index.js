const { getSession, request } = require('../../services/api');
const { getRoleNavigation, switchTopLevel } = require('../../services/navigation');
Component({
  properties: {
    current: { type: String, value: '' },
    unreadRevision: { type: Number, value: 0, observer() { if (this._attached) this.refreshUnread(getSession()); } },
  },
  data: { items: [], unreadLabel: '' },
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
      const sessionChanged = this._session !== s;
      this._session = s;
      this.setData({ items, patient: role === 'patient', ...(sessionChanged && { unreadLabel: '' }) });
      if (items.some(item => item.key === 'messages')) this.refreshUnread(s);
    },
    async refreshUnread(session) {
      if (!session?.identityConfirmed) return;
      const version = this._unreadVersion = (this._unreadVersion || 0) + 1;
      try {
        const result = await request('/communications/unread-count');
        if (!this._attached || version !== this._unreadVersion || session !== getSession()) return;
        const count = Number.isSafeInteger(result?.count) ? result.count : 0;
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
