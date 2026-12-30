const { createSignaturePad } = require('../../../services/signaturePad');
const { showDecision } = require('../../../utils/decision');
const { request, getSession } = require('../../../services/api');
const { returnToRoleHome } = require('../../../services/navigation');

const sessionKey = (session) => `${String(session && session.user && (session.user.id || session.user.actor_id) || '')}|${String(session && session.sessionId || '')}`;
const sameSession = (expected) => {
  const current = getSession() || {};
  return !!(current.identityConfirmed && current.role === 'patient' && sessionKey(current) === sessionKey(expected));
};
const statusLabels = { pending: '待阅读与回应', signed: '已同意', declined: '已拒绝' };

Page({
  data: { hasInk: false, inkReady: false, padError: false, padFull: false, documentId: '', document: null, signedName: '', accountName: '', loading: false, loaded: false, submitting: false, error: '' },
  onLoad(options) { this.setData({ documentId: String(options.document_id || '') }); },
  mountPad() {
    this._pad = null;
    this.setData({ inkReady: false, hasInk: false, padError: false, padFull: false });
    if (!this.data.document?.version || this.data.document.status !== 'pending') return;
    const pad = this._pad = createSignaturePad((inkReady, hasInk, padFull = false) => {
      this.setData({ inkReady, hasInk, padFull });
      this.guardSignature();
    });
    this.createSelectorQuery().select('#signature').fields({ node: true, size: true }).exec(result => {
      if (this._pad === pad && !pad.mount(result[0] || {})) this.setData({ padError: true });
    });
  },
  forgetDocument(message) {
    this._pad = null;
    this.setData({document:null, signedName:'', hasInk:false, inkReady:false, loaded:true, error:message});
    this.guardSignature();
  },
  onUnload() { this._pad = null; },
  startInk(e) { if (!this.data.submitting) this._pad?.start(e); },
  moveInk(e) { if (!this.data.submitting) this._pad?.point(e); },
  endInk() { this._pad?.end(); },
  clearInk() { if (!this.data.submitting) this._pad?.clear(); },
  guardSignature() {
    const active = !!this.navigationState();
    if (typeof wx === 'undefined' || !!this._guarded === active) return;
    this._guarded = active;
    if (active) wx.enableAlertBeforeUnload?.({ message: '签署操作尚未完成，离开将关闭当前填写。' });
    else wx.disableAlertBeforeUnload?.();
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    const session = getSession() || {};
    if (!session.identityConfirmed || session.role !== 'patient') {
      this._sessionKey = '';
      this.setData({ document: null, signedName: '', loaded: true, error: '请先使用患者账号登录并确认身份。' });
      return;
    }
    const key = sessionKey(session);
    const accountName = String(session.user?.name || session.user?.display_name || '').trim();
    if (this._sessionKey !== key) {
      this._version = null; this._pad = null;
      this.setData({ document:null, signedName:'', accountName, loaded:false, error:'', hasInk:false, inkReady:false });
    }
    else if (accountName !== this.data.accountName) this.setData({ accountName });
    this._sessionKey = key;
    this.guardSignature();
    this.loadDocument(session);
  },
  async onPullDownRefresh() { try { await this.loadDocument(); } finally { wx.stopPullDownRefresh(); } },
  async loadDocument(session = getSession() || {}) {
    if (!session.identityConfirmed || session.role !== 'patient') {
      this.setData({ document: null, signedName: '', loaded: true, error: '请先使用患者账号登录并确认身份。' });
      return;
    }
    if (this.data.loading) return;
    if (!this.data.documentId) return this.setData({ loaded: true, error: '同意书标识缺失，请返回列表重试。' });
    this.setData({ loading: true, error: '' });
    try {
      const document = await request(`/consent/documents/${encodeURIComponent(this.data.documentId)}`);
      if (!sameSession(session)) return this.setData({ document: null, signedName: '', loaded: true, error: '登录状态已变化，请重新进入患者页面。' });
      if (document?.id !== this.data.documentId || typeof document.body !== 'string' ||
          (this._version && this._version !== document.version)) {
        return this.forgetDocument('同意书编号或版本不匹配，请返回列表重新核对。');
      }
      this._version = document.version;
      if (document.sync_status === 'synced' && (document.status !== 'signed' || !document.version ||
          typeof document.receipt_id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(document.receipt_id))) {
        return this.forgetDocument('项目回执不完整，请刷新核对。');
      }
      const unchanged = document.status === 'pending' && this.data.document?.status === 'pending' &&
        this.data.document.version === document.version && this.data.document.id === document.id && this.data.document.body === document.body && this.data.document.title === document.title;
      this.setData({ document: { ...document, status_label: statusLabels[document.status] || '状态未说明' },
        signedName: unchanged ? this.data.signedName : document.signed_name || '', loaded: true, error: '' },
        () => { if (!unchanged) this.mountPad(); });
      this.guardSignature();
    } catch (error) {
      if (!sameSession(session)) return this.setData({ document: null, signedName: '', loaded: true, error: '登录状态已变化，请重新进入患者页面。' });
      this.forgetDocument(error.message || '暂时无法读取同意书。');
    } finally { this.setData({ loading: false }); }
  },
  onSignedNameInput(event) { this.setData({ signedName: event.detail.value }); this.guardSignature(); },
  fillAccountName() {
    if (this.data.accountName) this.onSignedNameInput({ detail: { value: this.data.accountName } });
  },
  confirmAccept() {
    const name = String(this.data.signedName || '').trim();
    if (!name) return wx.showToast({ title: '请填写签署姓名', icon: 'none' });
    const project = !!this.data.document?.version;
    if (project && !this.data.inkReady) return wx.showToast({title:'请完成手写签名', icon:'none'});
    const title = this.data.document && this.data.document.title || '知情同意文件';
    const notice = project ? '姓名和手写签名将保存在康复系统，并在项目开通回传后同步至 MedVault。' : '系统将记录签署姓名和同意状态。';
    showDecision(wx, this.data.theme, { title: '确认同意', content: `请确认你已阅读《${title}》全文，并同意提交。${notice}`, confirmText: '确认同意', success: (result) => { if (result.confirm) this.submitDecision(true, name); } });
  },
  confirmDecline() {
    const title = this.data.document && this.data.document.title || '知情同意文件';
    showDecision(wx, this.data.theme, { title: '确认拒绝', content: `请确认你要拒绝《${title}》。系统将记录拒绝状态。`, destructive: true, confirmText: '确认拒绝', success: (result) => { if (result.confirm) this.submitDecision(false, ''); } });
  },
  async submitDecision(accepted, signedName) {
    const session = getSession() || {};
    if (!sameSession(session)) return this.setData({ document: null, error: '登录状态已失效，请重新登录。' });
    if (this._sessionKey && this._sessionKey !== sessionKey(session)) return;
    if (!this.data.document || this.data.document.status !== 'pending' || this.data.submitting) return;
    const evidence = accepted && this.data.document.version ?
      {version: this.data.document.version, strokes: this._pad?.snapshot()} : this.data.document.version ? {version:this.data.document.version} : {};
    if (accepted && evidence.version && (!evidence.strokes || this.data.padFull)) return;
    this.setData({ submitting: true, error: '' });
    try {
      await request(`/consent/documents/${encodeURIComponent(this.data.documentId)}/signature`, {
        method: 'POST', data: { signed_name: signedName, accepted, ...evidence }, header: { 'content-type': 'application/json' },
      });
      if (!sameSession(session)) return this.setData({ document: null, error: '登录状态已变化，未显示本次操作结果。' });
      await this.loadDocument(session);
      const actualStatus = this.data.document && this.data.document.status;
      if (actualStatus === (accepted ? 'signed' : 'declined')) wx.showToast({ title: accepted ? '同意状态已记录' : '拒绝状态已记录', icon: 'success' });
      else wx.showToast({ title: `当前状态：${this.data.document && this.data.document.status_label || '请刷新确认'}`, icon: 'none' });
      const pages = getCurrentPages();
      const listPage = pages.length > 1 ? pages[pages.length - 2] : null;
      if (listPage && typeof listPage.loadDocuments === 'function') await listPage.loadDocuments(session);
    } catch (error) {
      if (!sameSession(session)) return this.setData({ document: null, error: '登录状态已变化，请重新进入患者页面。' });
      this.setData({ error: error.message || '操作未能确认，请刷新查看当前状态。' });
      await this.loadDocument(session);
      if (this.data.document?.status === 'pending') this.setData({ error: '提交未确认，请核对文件版本和身份后重试。' });
      const pages = getCurrentPages();
      const listPage = pages.length > 1 ? pages[pages.length - 2] : null;
      if (listPage && typeof listPage.loadDocuments === 'function') await listPage.loadDocuments(session);
    } finally { this.setData({ submitting: false }); this.guardSignature(); }
  },
  async retrySync() {
    const session = getSession();
    if (!sameSession(session) || sessionKey(session) !== this._sessionKey ||
        this.data.submitting || this.data.document?.sync_status !== 'pending') return;
    this.setData({ submitting: true, error: '' });
    try {
      await request('/consent/documents/' + encodeURIComponent(this.data.documentId) + '/sync', {method:'POST'});
      if (!sameSession(session)) return;
      await this.loadDocument(session);
      if (this.data.document?.sync_status === 'pending') this.setData({ error: '仍未收到项目回执，无需重签，请稍后重试。' });
    } catch (error) {
      if (!sameSession(session) || [401,403,404,409].includes(error.statusCode)) {
        return this.forgetDocument('文件已不可用，请返回列表核对权限。');
      }
      if (sameSession(session)) this.setData({error:'同步结果未确认，请稍后刷新。'});
    } finally { this.setData({submitting:false}); }
  },
  retryDocument() { return this.loadDocument(); },
  navigationState() {
    if (this.data.submitting) return 'pending';
    if (this.data.document?.status === 'pending' && (this.data.signedName || this.data.hasInk)) return 'draft';
  },
  returnToSource() { wx.navigateBack({ fail: () => this.goHome() }); },
  goHome() { returnToRoleHome(getSession()?.role); },
});
