const { apiBaseUrl } = require('../../config');
const { createPkcePair, miniProgramRandomBytes } = require('../../utils/miniAuth');

const api = require('../../services/api');
const { request } = api;
const captureDraft = require('../../services/captureDraft');
const { rememberTask, openLogin, takeTaskResume, hasTaskResume, clearTaskResume } = require('../../services/taskResume');

const { AUTH_HOME, getRoleHome } = require('../../services/navigation');

Page({
  data: {
    username: '', password: '', passwordVisible: false, authMode: '', authConfigLoading: true, loggedIn: false, user: {}, roleLabel: '',
    identityConfirmed: false, oidcWebviewUrl: '', oidcLoading: false, oidcReadyUser: null, oidcReadyRoleLabel: '', roleHome: '',
    busy: false, message: '', identityReview: null, resumeNotice: false,
  },
  _oidcTransaction: null,
  _oidcPollTimer: null,
  _oidcPollInFlight: null,
  _pageUnloaded: false,
  _openingRoleHome: false,

  scanInvitation() { require('../../services/invitations').scan(); },
  onLoad(options) {
    if (options?.q) require('../../services/invitations').open(options.q);
    this._pageUnloaded = false;
    this.setData({ resumeNotice: hasTaskResume() });
    if (!apiBaseUrl) this.setData({ message: '需配置公开 HTTPS API 地址后才能连接系统。' });
    this.initializeAuthMode();
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    if (this.data.loggedIn && this.data.identityConfirmed && !api.getSession()) this.expireOneIdSession();
  },
  onUnload() {
    this._pageUnloaded = true;
    const transaction = this._oidcTransaction;
    this._oidcTransaction = null;
    if (this._oidcPollTimer) clearTimeout(this._oidcPollTimer);
    if (transaction) this.cancelOneIdTransaction(transaction, true);
  },
  onUsernameInput(event) { this.setData({ username: event.detail.value }); },
  onPasswordInput(event) { this.setData({ password: event.detail.value }); },
  togglePasswordVisibility() { this.setData({ passwordVisible: !this.data.passwordVisible }); },
  async withBusy(action) {
    if (this.data.busy) return;
    this.setData({ busy: true, message: '' });
    try { await action(); }
    catch (error) {
      if (error.statusCode === 401) {
        this.expireOneIdSession();
        wx.removeStorageSync('rehab_access_token');
      } else this.setData({ message: error.message || '操作失败' });
    } finally { this.setData({ busy: false }); }
  },
  async initializeAuthMode() {
    this.setData({ authConfigLoading: true, authMode: '', message: '' });
    try {
      const config = await request('/auth/config', { noAuth: true });
      const mode = config && config.mode;
      if (mode !== 'legacy' && mode !== 'oidc') throw new Error('系统登录配置无效。');
      this.setData({ authMode: mode });
      if (mode === 'oidc') {
        wx.removeStorageSync('rehab_access_token');
        if (api.getMiniToken()) await this.restoreSession('oidc');
        return;
      }
      wx.removeStorageSync('rehab_mini_token');
      if (wx.getStorageSync('rehab_access_token')) await this.restoreSession('legacy');
    } catch (error) {
      const detail = error.message || '';
      this.setData({ message: /url not in domain list|不在.{0,30}合法域名/i.test(detail)
        ? '微信拦截了当前接口地址。测试时请开启调试后重试，正式版需要配置 request 合法域名。'
        : '暂时无法连接登录服务，请检查网络后重试。' });
    } finally {
      this.setData({ authConfigLoading: false });
    }
  },
  async login() {
    if (this.data.authMode !== 'legacy') {
      return this.setData({ message: '请点击「使用 MedVault 账号登录」。' });
    }
    const username = String(this.data.username || '').trim();
    const password = String(this.data.password || '');
    if (!username || !password) return this.setData({ message: '请输入用户名和密码。' });
    this.setData({ busy: true, message: '' });
    try {
      const body = `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
      const token = await request('/users/login', { method: 'POST', noAuth: true, data: body,
        header: { 'content-type': 'application/x-www-form-urlencoded' } });
      if (!token || !token.access_token) throw new Error('登录响应缺少访问令牌。');
      wx.setStorageSync('rehab_access_token', token.access_token);
      this.setData({ password: '' });
      await this.finishLogin(token.user);
    } catch (error) { this.setData({ message: error.message || '登录失败' }); }
    finally { this.setData({ busy: false }); }
  },
  async restoreSession(expectedMode = this.data.authMode) {
    const credential = api.getAccessToken();
    this.setData({ busy: true, message: '' });
    try {
      const config = await request('/auth/config', { noAuth: true });
      if (api.getAccessToken() !== credential) return;
      const mode = config.mode || '';
      this.setData({ authMode: mode });
      if (expectedMode && mode !== expectedMode) {
        api.clearSession();
        throw new Error(mode === 'oidc' ? '登录方式已变更，请使用 MedVault 账号登录。' : '系统登录方式已变更，请重新登录。');
      }
      const user = await request('/users/me');
      if (api.getAccessToken() === credential) await this.finishLogin(user);
    } catch (error) {
      if (api.getAccessToken() && api.getAccessToken() !== credential) return;
      if (error.statusCode === 401 || error.statusCode === 403) api.clearSession();
      else api.setSession(null);
      this.setData({ loggedIn: false, identityConfirmed: false, message: error.message || '无法恢复登录状态，请重新登录。' });
    } finally { this.setData({ busy: false }); }
  },
  async restoreLegacySession() {
    return this.restoreSession('legacy');
  },
  async finishLogin(user) {
    if (!user) user = await request('/users/me');
    const displayName = user.display_name || user.name || user.full_name || user.email || user.id;
    api.setSession(user);
    this.setData({
      loggedIn: true, identityConfirmed: true,
      user: { ...user, name: displayName }, roleLabel: this.roleLabelFor(user.role),
      identityReview: null, message: '',
    });
    this.openRoleHome(user.role);
  },
  async startOneIdLogin() {
    if (this.data.authMode !== 'oidc' || this.data.loggedIn || this.data.oidcLoading || this._oidcTransaction) return;
    this.setData({ oidcLoading: true, message: '' });
    try {
      const pair = await createPkcePair(miniProgramRandomBytes);
      const created = await request('/auth/mini/transactions', {
        method: 'POST', noAuth: true, data: { code_challenge: pair.challenge },
        header: { 'content-type': 'application/json' },
      });
      if (!created || typeof created.transaction_id !== 'string' || !created.transaction_id
          || typeof created.webview_url !== 'string' || !Number.isFinite(Number(created.expires_in))) {
        throw new Error('MedVault 登录初始化响应无效。');
      }
      this.assertTrustedWebviewUrl(created.webview_url);
      const transaction = {
        id: created.transaction_id,
        verifier: pair.verifier,
        expiresAt: Date.now() + Math.max(1, Number(created.expires_in)) * 1000,
        pollInterval: Math.max(1, Math.min(5, Number(created.poll_interval) || 2)),
        readyUser: null,
      };
      if (this._pageUnloaded) {
        void this.cancelOneIdTransaction(transaction, true);
        return;
      }
      this._oidcTransaction = transaction;
      this.setData({ oidcWebviewUrl: created.webview_url, message: '请在 MedVault 页面完成登录。' });
      this.scheduleOidcPoll(0);
    } catch (error) {
      if (!this._pageUnloaded) this.setData({ message: error.message || '无法启动 MedVault 登录。' });
    } finally {
      if (!this._pageUnloaded) this.setData({ oidcLoading: false });
    }
  },
  assertTrustedWebviewUrl(value) {
    const base = String(apiBaseUrl || '').match(/^(https:\/\/[^/]+)/i);
    if (!base || !value.startsWith(`${base[1]}/`) || /[?#].*(verifier|token|secret|challenge)=/i.test(value)) {
      throw new Error('MedVault 登录页面地址不可信，已停止打开。');
    }
  },
  onOneIdWebviewMessage() {
    // The web-view message is only a wake-up hint; authentication state always
    // comes from the server-side transaction poll, never from message data.
    this.scheduleOidcPoll(0);
  },
  onOneIdWebviewError(event) {
    if (!this.data.oidcWebviewUrl) return;
    const detail = event?.detail?.errMsg || '';
    this.finishOneIdTransaction(/domain|域名/i.test(detail)
      ? '微信拦截了 MedVault 网页，请联系管理员核对小程序业务域名。'
      : '无法打开登录页面，请检查网络后重试。');
  },
  scheduleOidcPoll(delayMs) {
    if (this._oidcPollTimer) clearTimeout(this._oidcPollTimer);
    if (!this._oidcTransaction) return;
    this._oidcPollTimer = setTimeout(() => this.pollOneIdTransaction(), Math.max(0, delayMs));
  },
  async pollOneIdTransaction() {
    const transaction = this._oidcTransaction;
    if (!transaction || this._oidcPollInFlight === transaction) return;
    if (Date.now() >= transaction.expiresAt) {
      this.finishOneIdTransaction('MedVault 登录已过期，请重新开始。');
      return;
    }
    this._oidcPollInFlight = transaction;
    try {
      const result = await request(`/auth/mini/transactions/${encodeURIComponent(transaction.id)}/poll`, {
        method: 'POST', noAuth: true, data: { verifier: transaction.verifier },
        header: { 'content-type': 'application/json' },
      });
      if (this._oidcTransaction !== transaction) return;
      if (result.status === 'ready') {
        transaction.readyUser = result.user;
        if (!result.user || !result.user.id || !result.user.role || !result.user.display_name) {
          this.finishOneIdTransaction('MedVault 返回的账号信息不完整，无法继续。');
          return;
        }
        this.setData({ oidcWebviewUrl: '', oidcReadyUser: result.user,
          oidcReadyRoleLabel: this.roleLabelFor(result.user.role),
          message: '' });
        await this.confirmOneIdActor();
        return;
      }
      if (result.status === 'denied') {
        this.finishOneIdTransaction('MedVault 账号尚未完成系统授权，暂时不能进入患者数据。');
        return;
      }
      if (result.status === 'expired') {
        this.finishOneIdTransaction('MedVault 登录已过期，请重新开始。');
        return;
      }
      if (!['pending', 'oidc_started', 'awaiting_confirmation'].includes(result.status)) {
        throw new Error('MedVault 登录状态响应无效。');
      }
      this.scheduleOidcPoll(transaction.pollInterval * 1000);
    } catch (error) {
      if (this._oidcTransaction === transaction) {
        this.setData({ message: error.message || '查询 MedVault 登录状态失败，正在重试。' });
        this.scheduleOidcPoll(transaction.pollInterval * 1000);
      }
    } finally {
      if (this._oidcPollInFlight === transaction) this._oidcPollInFlight = null;
    }
  },
  sameConfirmedIdentity(expected, actual) {
    if (!expected || !actual) return false;
    const expectedId = String(expected.id || '');
    const actualId = String(actual.id || actual.actor_id || '');
    return !!expectedId && expectedId === actualId && expected.role === actual.role;
  },
  async confirmOneIdActor() {
    const transaction = this._oidcTransaction;
    if (!transaction || !transaction.readyUser || !this.data.oidcReadyUser || this.data.busy) return;
    this.setData({ busy: true, message: '' });
    try { await this.exchangeOneIdTransaction(transaction); }
    finally { this.setData({ busy: false }); }
  },
  async exchangeOneIdTransaction(transaction) {
    if (this._oidcTransaction !== transaction) return;
    try {
      let result;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          result = await request(`/auth/mini/transactions/${encodeURIComponent(transaction.id)}/exchange`, {
            method: 'POST', noAuth: true, data: { verifier: transaction.verifier },
            header: { 'content-type': 'application/json' },
          });
          break;
        } catch (error) {
          if (this._oidcTransaction !== transaction) return;
          const retryable = !Number.isFinite(Number(error.statusCode)) || Number(error.statusCode) >= 500;
          if (!retryable) throw error;
          if (attempt === 2) {
            this.setData({ message: '网络暂时不可用，登录确认仍保留，请点击“重试登录”。' });
            return;
          }
        }
      }
      if (this._oidcTransaction !== transaction) return;
      if (!result || typeof result.access_token !== 'string' || !result.access_token
          || String(result.token_type || '').toLowerCase() !== 'bearer'
          || !Number.isFinite(Number(result.expires_in)) || Number(result.expires_in) < 1
          || !this.sameConfirmedIdentity(transaction.readyUser, result.user)) {
        throw new Error('MedVault 会话身份核对失败，未登录。');
      }
      api.setMiniToken(result.access_token);
      const user = result.user;
      const displayName = user.display_name || user.name || user.full_name || user.email || user.id;
      this._oidcTransaction = null;
      if (this._oidcPollTimer) clearTimeout(this._oidcPollTimer);
      this.setData({ oidcWebviewUrl: '', oidcReadyUser: null, oidcReadyRoleLabel: '', loggedIn: true, identityConfirmed: false,
        user: { ...user, name: displayName }, roleLabel: this.roleLabelFor(user.role),
        message: '',
        identityReview: { displayName, id: user.id, role: this.roleLabelFor(user.role) } });
      await this.confirmOneIdIdentity();
    } catch (error) {
      if (this._oidcTransaction === transaction) {
        api.clearSession();
        this.finishOneIdTransaction(error.message || 'MedVault 会话兑换失败，请重新登录。');
      }
    }
  },
  roleLabelFor(role) {
    const labels = { patient: '患者', doctor: '医生', health_manager: '康复治疗师', admin: '管理员' };
    return labels[role] || role || '未知角色';
  },
  openRoleHome(role) {
    const url = getRoleHome(role);
    if (!url || url === AUTH_HOME) {
      this.setData({ roleHome: '', message: '当前账号没有可用的业务入口，请退出后联系管理员。' });
      return;
    }
    this.setData({ roleHome: url });
    this.resumeRoleHome();
  },
  resumeRoleHome() {
    const session = api.getSession();
    if (this._openingRoleHome || !this.data.identityConfirmed || !session
        || !this.data.roleHome || typeof wx.navigateTo !== 'function') return;
    this._openingRoleHome = true;
    const originalTask = takeTaskResume(session);
    const finish = () => { this._openingRoleHome = false; };
    // The authenticated destination becomes the root. Profile owns sign-out.
    const enterHome = wx.redirectTo || wx.navigateTo;
    enterHome({
      url: this.data.roleHome,
      success: () => {
        if (!originalTask || api.getSession() !== session) return finish();
        wx.navigateTo({
          url: originalTask,
          fail: () => wx.showToast?.({ title: '原任务暂时无法打开，已进入工作台。', icon: 'none' }),
          complete: finish,
        });
      },
      fail: () => {
        this.setData({ message: '暂时无法进入工作台，请重试。' });
        finish();
      },
    });
  },
  async confirmOneIdIdentity() {
    const token = api.getMiniToken();
    if (!token || !this.data.loggedIn || this.data.identityConfirmed) return;
    this.setData({ busy: true, message: '' });
    try {
      // Re-fetch the authenticated principal after exchange before exposing any
      // patient/device actions. The display is bound to the server session.
      const user = await request('/users/me');
      if (api.getMiniToken() !== token || !this.data.loggedIn) return;
      if (!this.sameConfirmedIdentity(this.data.user, user)) {
        await this.logout();
        if (!this._pageUnloaded) this.setData({ message: '登录账号发生变化，请重新登录。' });
        return;
      }
      api.setSession(user);
      this.setData({ identityConfirmed: true, user: { ...user, name: user.name || user.full_name || user.email },
        roleLabel: this.roleLabelFor(user.role), identityReview: null });
      this.openRoleHome(user.role);
    } catch (error) {
      if (error.statusCode === 401) this.expireOneIdSession();
      else this.setData({ message: error.message || '无法核对登录身份。' });
    } finally {
      this.setData({ busy: false });
    }
  },
  finishOneIdTransaction(message) {
    const transaction = this._oidcTransaction;
    this._oidcTransaction = null;
    if (this._oidcPollInFlight === transaction) this._oidcPollInFlight = null;
    if (this._oidcPollTimer) clearTimeout(this._oidcPollTimer);
    this.setData({ oidcWebviewUrl: '', oidcReadyUser: null, oidcReadyRoleLabel: '', message: message || '' });
    if (transaction) this.cancelOneIdTransaction(transaction, true);
  },
  cancelOneIdTransaction(transaction, quiet) {
    if (!transaction) return Promise.resolve();
    return request(`/auth/mini/transactions/${encodeURIComponent(transaction.id)}/cancel`, {
      method: 'POST', noAuth: true, data: { verifier: transaction.verifier },
      header: { 'content-type': 'application/json' },
    }).catch(() => { if (!quiet) this.setData({ message: '登录已在本机取消，服务器事务会在短时限后过期。' }); });
  },
  async cancelOneIdLogin() {
    const transaction = this._oidcTransaction;
    this._oidcTransaction = null;
    if (this._oidcPollTimer) clearTimeout(this._oidcPollTimer);
    clearTaskResume();
    this.setData({ oidcWebviewUrl: '', oidcReadyUser: null, oidcReadyRoleLabel: '', resumeNotice: false, message: '已取消 MedVault 登录。' });
    await this.cancelOneIdTransaction(transaction, true);
  },
  expireOneIdSession() {
    this._openingRoleHome = false;
    const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
    rememberTask(api.getSession(), pages);
    api.clearSession();
    wx.removeStorageSync('rehab_access_token');
    this.setData({ loggedIn: false, identityConfirmed: false, user: {}, identityReview: null, roleHome: '',
      oidcWebviewUrl: '', oidcReadyUser: null, oidcReadyRoleLabel: '', resumeNotice: hasTaskResume(),
      message: '登录已失效或会话已到期，请重新登录。' });
    if (pages.length !== 1) openLogin(wx);
  },
  async logout() {
    const oldMiniToken = api.getMiniToken();
    const nativeToken = !oldMiniToken && wx.getStorageSync('rehab_access_token');
    api.clearSession();
    clearTaskResume();
    captureDraft.clearForLogout();
    wx.removeStorageSync('rehab_access_token');
    const transaction = this._oidcTransaction;
    this._oidcTransaction = null;
    if (this._oidcPollTimer) clearTimeout(this._oidcPollTimer);
    this.setData({ loggedIn: false, identityConfirmed: false, oidcWebviewUrl: '', oidcReadyUser: null,
      oidcReadyRoleLabel: '', user: {}, identityReview: null, roleHome: '', resumeNotice: false, message: '已退出登录。' });
    if (transaction) await this.cancelOneIdTransaction(transaction, true);
    if (nativeToken) {
      await request('/users/logout', { method: 'POST', noAuth: true, accessToken: nativeToken }).catch(() => {
        if (!api.getAccessToken()) this.setData({ message: '已清除本机登录，未能确认服务器会话已退出。' });
      });
    }
    if (oldMiniToken) {
      await request('/auth/mini/session/logout', { method: 'POST', noAuth: true,
        accessToken: oldMiniToken, header: { 'content-type': 'application/json' } }).catch(() => {});
    }
  },
});
