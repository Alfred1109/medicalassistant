const { getSession } = require('../../services/api');
const { getRoleNavigation, switchTopLevel } = require('../../services/navigation');
Component({
  properties: { current: { type: String, value: '' } },
  data: { items: [] },
  lifetimes: { attached() { this.refresh(); } },
  pageLifetimes: { show() { this.refresh(); } },
  methods: {
    refresh() {
      const s = getSession();
      const role = s && s.identityConfirmed && s.role;
      this.setData({ items: getRoleNavigation(role), patient: role === 'patient' });
    },
    navigate(e) {
      const session = getSession();
      if (!session?.identityConfirmed) return;
      const item = getRoleNavigation(session.role).find(value => value.key === e.currentTarget.dataset.key);
      if (item) switchTopLevel(item.url);
    },
  },
});
