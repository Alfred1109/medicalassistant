const api = require('../../services/api');
const { parse, webUrl } = require('../../services/invitations');
const { localRecordTime } = require('../../utils/recordTime');
const invalid = '邀请二维码无效或已失效，请联系邀请人重新获取。';
const review = '信息待核验。请确认使用患者本人的 MedVault 账号，并联系邀请人核对项目和档案。';
const expired = '登录状态已改变，请返回并重新登录。';
const empty = { badge: null, info: null, linked: false, items: [], more: false, url: '', busy: false, error: '', retry: false };
Page({
  data: { ...empty, mode: '', skip: 0, themeClass: 'theme-peach' },
  onLoad(options = {}) {
    const mode = options.q ? 'scan' : options.mode || 'scan';
    const session = this.session = api.getSession();
    this.setData({ mode });
    if (mode === 'history') wx.setNavigationBarTitle({ title: '评估记录' });
    if (mode === 'scan') {
      this.code = options.q ? parse(options.q) : options.code;
      const url = webUrl(this.code);
      if (!url) return this.setData({ error: invalid });
      if (!session) return this.setData({ url });
      if (!session.identityConfirmed || session.role !== 'patient') return this.setData({ error: review });
    } else if (!session?.identityConfirmed) return this.setData({ error: expired });
    else if (mode === 'badge' && ['doctor', 'health_manager'].includes(session.role)) return;
    else if (mode !== 'history' || session.role !== 'patient') return this.setData({ error: review });
    this.load();
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    this.current();
  },
  onUnload() { this.closed = true; },
  current() {
    if (this.closed) return false;
    if (this.session === api.getSession()) return true;
    this.setData({ ...empty, error: expired });
    return false;
  },
  webError() { this.setData({ url: '', error: '无法打开邀请，请返回重试或用浏览器扫码。' }); },
  async load(event) {
    if (!this.current() || this.data.busy) return;
    const { mode, info } = this.data;
    const action = event?.currentTarget?.dataset?.action;
    const skip = Math.max(0, this.data.skip + (action === 'next' ? 10 : action === 'previous' ? -10 : 0));
    this.setData({ ...empty, busy: true, skip });
    try {
      if (mode === 'badge') {
        const badge = await api.request('/auth/invitations', { method: 'POST', data: {} });
        if (!badge?.image?.startsWith('data:image/png;base64,') || !badge.project_name || !badge.expires_at) throw Error();
        if (this.current()) this.setData({ badge: { ...badge, expires: localRecordTime(badge.expires_at) } });
      } else if (mode === 'history') {
        const page = await api.request('/auth/my-assessments?skip=' + skip);
        if (!Array.isArray(page?.items) || typeof page.more !== 'boolean') throw Error();
        const items = page.items.map(row => ({ ...row, date: localRecordTime(row.confirmed_at) }));
        if (this.current()) this.setData({ items, more: page.more });
      } else if (info && action === 'check') {
        const result = await api.request('/auth/invitations/check', { method: 'POST', data: { code: this.code } });
        if (result?.status !== 'linked') throw Error();
        if (this.current()) this.setData({ info, linked: true });
      } else {
        const preview = await api.request('/auth/invitations/preview?code=' + this.code);
        if (!preview?.project_name || !preview.inviter_name) throw Error();
        if (this.current()) this.setData({ info: preview });
      }
    } catch (error) {
      const status = error.statusCode;
      const message = status === 401 ? expired : mode === 'badge' && [403,410].includes(status)
        ? '请联系管理员核对当前项目成员身份和授权。' : [403,409].includes(status) ? review
          : [410,422].includes(status) ? invalid : '';
      if (this.current()) this.setData({ error: message || '暂时无法核实信息，请稍后重试。', retry: !message });
    } finally { if (this.current()) this.setData({ busy: false }); }
  },
  home() {
    if (this.current() && this.data.linked) wx.reLaunch({ url: '/pages/patient/home/index' });
  },
});
