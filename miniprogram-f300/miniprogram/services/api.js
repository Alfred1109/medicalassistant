const { apiBaseUrl } = require('../config');
const { recoverExpiredTask, openLogin } = require('./taskResume');

const MINI_TOKEN_KEY = 'rehab_mini_token';
const LEGACY_TOKEN_KEY = 'rehab_access_token';

function createClient(baseUrl, getWx = () => wx) {
  let miniToken = '';
  let session = null;
  let sessionSequence = 0;
  const sessionEnd = new Set();
  function endSession() {
    if (session) sessionEnd.forEach(notify => notify());
    session = null;
    sessionSequence += 1;
  }

  function readToken(runtime = getWx()) {
    return miniToken || runtime.getStorageSync?.(MINI_TOKEN_KEY) || runtime.getStorageSync?.(LEGACY_TOKEN_KEY) || '';
  }

  function clearStoredTokens(runtime = getWx()) {
    miniToken = '';
    runtime.removeStorageSync?.(MINI_TOKEN_KEY);
    runtime.removeStorageSync?.(LEGACY_TOKEN_KEY);
  }

  function expireCurrentSession(runtime, token, sequence) {
    if (!token || sequence !== sessionSequence || token !== readToken(runtime)) return;
    const expired = session;
    endSession();
    clearStoredTokens(runtime);
    if (expired && !recoverExpiredTask(runtime, expired)) openLogin(runtime);
  }

  function request(path, options = {}) {
    const base = String(baseUrl || '').replace(/\/+$/, '');
    if (!/^https:\/\//i.test(base)) return Promise.reject(new Error('请先配置系统 HTTPS API 地址。'));
    const runtime = getWx();
    return new Promise((resolve, reject) => {
      const token = options.accessToken || readToken(runtime);
      const sequence = sessionSequence;
      const headers = { ...(options.header || {}) };
      if (token && (!options.noAuth || options.accessToken)) headers.Authorization = `Bearer ${token}`;
      runtime.request({
        url: `${base}${path}`, method: options.method || 'GET', data: options.data,
        header: headers, timeout: options.timeout || 15000,
        success(response) {
          if (response.statusCode >= 200 && response.statusCode < 300) return resolve(response.data);
          // A response from an old login must not sign out a newer session.
          // A route-scope rejection means this endpoint is not enabled for mini-bearer, not that the token expired.
          const detailCode = response.data && response.data.detail && response.data.detail.code;
          if (response.statusCode === 401 && !options.noAuth && detailCode !== 'MINI_ROUTE_NOT_ALLOWED') {
            expireCurrentSession(runtime, token, sequence);
          }
          const detail = response.data && (response.data.detail || response.data.message || response.data.code);
          const message = typeof detail === 'string' ? detail : (detail && (detail.message || detail.code));
          const error = new Error(typeof message === 'string' ? message : `请求失败（HTTP ${response.statusCode}）`);
          error.statusCode = response.statusCode;
          error.payload = response.data;
          reject(error);
        },
        fail(error) { reject(new Error(error.errMsg || '网络请求失败')); },
      });
    });
  }

  function uploadFile(path, filePath, name = 'file', onProgress, formData) {
    const base = String(baseUrl || '').replace(/\/+$/, '');
    if (!/^https:\/\//i.test(base)) return Promise.reject(new Error('请先配置系统 HTTPS API 地址。'));
    const runtime = getWx();
    const token = readToken(runtime);
    const sequence = sessionSequence;
    return new Promise((resolve, reject) => {
      const task = runtime.uploadFile({
        url: `${base}${path}`, filePath, name, formData,
        header: token ? { Authorization: `Bearer ${token}` } : {}, timeout: 60000,
        success(response) {
          if (sequence !== sessionSequence || token !== readToken(runtime)) {
            return reject(new Error('登录状态已变化，请重新选择文件后重试。'));
          }
          let payload = response.data;
          if (typeof payload === 'string') {
            try { payload = JSON.parse(payload); } catch (_) { payload = null; }
          }
          if (response.statusCode >= 200 && response.statusCode < 300) return resolve(payload);
          const detailCode = payload && payload.detail && payload.detail.code;
          if (response.statusCode === 401 && detailCode !== 'MINI_ROUTE_NOT_ALLOWED') {
            expireCurrentSession(runtime, token, sequence);
          }
          const detail = payload && (payload.detail || payload.message || payload.code);
          const message = typeof detail === 'string' ? detail : (detail && (detail.message || detail.code));
          const error = new Error(typeof message === 'string' ? message : `上传失败（HTTP ${response.statusCode}）`);
          error.statusCode = response.statusCode; error.payload = payload;
          reject(error);
        },
        fail(error) { reject(new Error(error.errMsg || '文件上传失败，请检查网络后重试。')); },
      });
      if (typeof onProgress === 'function') {
        task?.onProgressUpdate?.(({ progress }) => {
          if (sequence === sessionSequence && Number.isFinite(progress)) {
            onProgress(Math.max(0, Math.min(100, Math.round(progress))));
          }
        });
      }
    });
  }

  return {
    request,
    uploadFile,
    setMiniToken(value) {
      if (session && value !== readToken()) sessionEnd.forEach(notify => notify());
      miniToken = value || '';
      const runtime = getWx();
      if (miniToken) runtime.setStorageSync?.(MINI_TOKEN_KEY, miniToken);
      else runtime.removeStorageSync?.(MINI_TOKEN_KEY);
    },
    getMiniToken() { return miniToken || getWx().getStorageSync?.(MINI_TOKEN_KEY) || ''; },
    getAccessToken() { return readToken(); },
    onSessionEnd(listener) { sessionEnd.add(listener); return () => sessionEnd.delete(listener); },
    setSession(user) {
      endSession();
      session = user ? { user, role: user.role, identityConfirmed: true, sessionId: sessionSequence } : null;
    },
    getSession() { return session; },
    clearSession() {
      endSession();
      clearStoredTokens();
    },
  };
}

module.exports = { ...createClient(apiBaseUrl), createClient };
