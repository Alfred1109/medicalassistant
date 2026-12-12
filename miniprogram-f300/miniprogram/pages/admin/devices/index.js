const { getSession, request } = require('../../../services/api');

const PAGE_SIZE = 20;
const filterOptions = [
  { key: 'all', title: '全部' },
  { key: 'bound', title: '已绑定' },
  { key: 'unbound', title: '未绑定或已解绑' },
];
const emptyList = { items: [], loaded: false, loading: false, hasMore: false, error: '' };
const activeAdmin = session => session?.role === 'admin' && session.identityConfirmed;

function localUploadTime(value) {
  if (typeof value !== 'string' || !value) return '';
  const date = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : value + 'Z');
  if (!Number.isFinite(date.getTime())) return '';
  const pad = number => String(number).padStart(2, '0');
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-')
    + ' ' + [pad(date.getHours()), pad(date.getMinutes())].join(':');
}

Page({
  data: { permitted: false, searchInput: '', keyword: '', binding: 'all', filterOptions, ...emptyList },
  onLoad() {
    this._generation = 0;
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    const session = getSession();
    if (session === this._session) return;
    this._generation += 1;
    this._session = session;
    this._nextSkip = 0;
    this.setData({ permitted: !!activeAdmin(session), searchInput: '', keyword: '', binding: 'all', ...emptyList });
    if (this.data.permitted) return this.load(true);
  },
  onUnload() {
    this._generation += 1;
  },
  async onPullDownRefresh() {
    try { await this.load(true); } finally { wx.stopPullDownRefresh(); }
  },
  onSearchInput(event) {
    this.setData({ searchInput: event.detail.value });
  },
  search() {
    this.setData({ keyword: this.data.searchInput.trim() });
    return this.load(true);
  },
  clearSearch() {
    this.setData({ searchInput: '', keyword: '' });
    return this.load(true);
  },
  openDiagnostics() {
    if (activeAdmin(this._session) && getSession() === this._session) {
      wx.navigateTo({ url: '/pages/capture/diagnostics/index' });
    }
  },
  selectBinding(event) {
    const binding = event.currentTarget.dataset.binding;
    if (binding === this.data.binding || !filterOptions.some(option => option.key === binding)) return;
    this.setData({ binding });
    return this.load(true);
  },
  async load(reset) {
    if (!activeAdmin(this._session) || getSession() !== this._session) return this.onShow();
    if (!reset && (this.data.loading || !this.data.hasMore)) return;
    const generation = ++this._generation;
    const session = this._session;
    const isCurrent = () => generation === this._generation && getSession() === session;
    const skip = reset ? 0 : this._nextSkip;
    const { keyword, binding } = this.data;
    this.setData(reset ? { ...emptyList, loading: true } : { loading: true, error: '' });
    try {
      const result = await request(`/devices/inventory?skip=${skip}&limit=${PAGE_SIZE}&binding=${binding}&q=${encodeURIComponent(keyword)}`);
      if (!isCurrent()) return;
      if (!Array.isArray(result?.items) || typeof result.has_more !== 'boolean'
          || result.items.some(row => typeof row?.id !== 'string' || !row.id)) {
        throw new Error('设备台账响应有误，请重试。');
      }
      this._nextSkip = skip + result.items.length;
      const rows = result.items.map(row => ({
        ...row, uploadedLabel: localUploadTime(row.last_uploaded_at) || '暂无上传记录',
      }));
      const items = [...new Map([...this.data.items, ...rows].map(row => [row.id, row])).values()];
      this.setData({ items, loaded: true, hasMore: result.has_more && rows.length > 0 });
    } catch (error) {
      if (isCurrent()) this.setData({ error: error.message || '设备台账暂不可用，请重试。' });
    } finally {
      if (isCurrent()) this.setData({ loading: false });
      else if (generation === this._generation) this.onShow();
    }
  },
  loadMore() { return this.load(false); },
  retry() { return this.load(!this.data.loaded); },
});
