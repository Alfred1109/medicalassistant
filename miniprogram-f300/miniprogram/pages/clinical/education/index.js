const { getSession, request } = require('../../../services/api');

function therapistSession() {
  const session = getSession();
  return session?.identityConfirmed && session.role === 'health_manager' &&
    (session.user?.id || session.user?.actor_id) ? session : null;
}

const initial = { query: '', rows: [], detail: null, loading: false, error: '' };

Page({
  data: { ...initial },
  onShow() {
    getApp()?.theme?.syncPageTheme?.(this);
    return this.load();
  },
  onHide() { this.clearCatalog(); },
  onUnload() { this.clearCatalog(); },
  async onPullDownRefresh() {
    try { await this.load(); } finally { wx.stopPullDownRefresh(); }
  },
  clearCatalog(error = '') {
    this._pending = null;
    this._session = null;
    this._catalog = [];
    this.setData({ ...initial, error });
  },
  async load() {
    const session = therapistSession();
    if (!session) return this.clearCatalog('请使用已确认的治疗师账号登录。');
    if (session === this._session && this.data.loading) return;
    if (session !== this._session) this.clearCatalog();
    const pending = {};
    this._pending = pending;
    this._session = session;
    this._catalog = [];
    this.setData({ loading: true, error: '', rows: [], detail: null });
    try {
      const { courses, materials } = await request('/clinical/education');
      if (this._pending !== pending || therapistSession() !== session) return;
      if (!Array.isArray(courses) || !Array.isArray(materials)) throw new Error('Invalid catalog');
      this._catalog = [
        ...courses.map(course => ({ ...course, key: 'course-' + course.id, kind: '课程' })),
        ...materials.map(item => ({ ...item, key: 'material-' + item.id, kind: '材料' })),
      ];
      this.filter(this.data.query);
    } catch {
      if (this._pending === pending) this.setData({ error: '患教资料暂时无法读取。' });
    } finally {
      if (this._pending === pending) {
        this._pending = null;
        if (therapistSession() === session) this.setData({ loading: false });
        else this.clearCatalog('登录身份已变化，请重新登录后打开患教资料。');
      }
    }
  },
  search(event) { this.filter(event.detail.value); },
  filter(query) {
    if (!this._session || therapistSession() !== this._session) return this.clearCatalog('登录身份已变化，请重新登录后打开患教资料。');
    const terms = query.toLowerCase().trim().split(/\s+/);
    const rows = this._catalog.filter(item => {
      const parts = [item.title, item.summary, item.body];
      for (const lesson of item.lessons || []) parts.push(lesson.title, lesson.body);
      const content = parts.join(' ').toLowerCase();
      return terms.every(term => content.includes(term));
    }).map(({ key, kind, title, summary }) => ({ key, kind, title, summary: summary || '' }));
    this.setData({ rows, query, detail: null });
  },
  toggle(event) {
    if (!this._session || therapistSession() !== this._session) return this.clearCatalog('登录身份已变化，请重新登录后打开患教资料。');
    const key = event.currentTarget.dataset.key;
    const item = this._catalog.find(entry => entry.key === key);
    this.setData({ detail: key === this.data.detail?.key ? null : item || null });
  },
});
