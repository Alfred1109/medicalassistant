const { apiBaseUrl } = require('../config');
const { getSession } = require('./api');

// Native mini-program JavaScript does not depend on browser URL globals.
function apiOrigin(baseUrl) {
  const match = /^https:\/\/((?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[0-9]+)?)(?:\/[a-z0-9._~-]+)*\/?$/i.exec(baseUrl || '');
  return match ? `https://${match[1]}` : '';
}

function trustedFormWebviewUrl(baseUrl, value, bridgePath) {
  if (!apiOrigin(baseUrl) || typeof value !== 'string' || value.trim() !== value) return '';
  const prefix = `${baseUrl.replace(/\/$/, '')}/integrations/forms/${bridgePath}/launch-bridge/`;
  if (!value.startsWith(prefix) || !/^[A-Za-z0-9_-]+$/.test(value.slice(prefix.length))) return '';
  return value;
}

function createFormWebview(roles, bridgePath) {
  const sessionForPage = () => {
    const session = getSession();
    return session && session.identityConfirmed && roles.includes(session.role) ? session : null;
  };
  return {
    data: { url: '', error: '' },
    onLoad(options = {}) {
      const session = sessionForPage();
      if (!session) {
        this.setData({ error: '登录已失效，请从问卷列表重新打开。' });
        return;
      }
      try {
        const target = trustedFormWebviewUrl(apiBaseUrl, decodeURIComponent(options.url || ''), bridgePath);
        if (!target || !options.taskId) {
          this.setData({ error: '问卷入口地址无效，请从任务列表重新打开。' });
          return;
        }
        this._sessionId = session.sessionId;
        this.setData({ url: target, error: '' });
      } catch {
        this.setData({ error: '问卷入口地址无效，请从任务列表重新打开。' });
      }
    },
    onShow() {
      if (this.data.url && sessionForPage()?.sessionId !== this._sessionId) {
        this.setData({ url: '', error: '登录状态已变化，请从问卷列表重新打开。' });
      }
    },
    onWebviewError() {
      if (!this.data.url) return;
      this.setData({ url: '', error: '微信未能打开问卷。请检查网络，或联系管理员核对微信业务域名后重试。' });
    },
    close() { wx.navigateBack(); },
  };
}

module.exports = { apiOrigin, createFormWebview, trustedFormWebviewUrl };
