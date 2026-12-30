const { apiBaseUrl } = require('../config');
const { getSession, request } = require('./api');
const { selfTaskLaunchStatuses, staffTaskLaunchStatuses } = require('../utils/formTasks');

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
  const patientView = bridgePath === 'patient-self';
  const taskRoute = patientView ? 'patient-self/tasks' : 'fill-tasks';
  const launchStatuses = patientView ? selfTaskLaunchStatuses : staffTaskLaunchStatuses;
  const allowedRemoteStatuses = ['created', 'embedded'];
  const sessionForPage = () => {
    const session = getSession();
    return session && session.identityConfirmed && roles.includes(session.role) ? session : null;
  };
  const stamp = session => session ? `${session.sessionId}:${session.role}:${session.user?.id || session.user?.actor_id || ''}` : '';
  return {
    data: { url: '', error: '', retrying: false, canRetry: false, taskStatus: '' },
    onLoad(options = {}) {
      const session = sessionForPage();
      if (!session) {
        this.setData({ error: '登录已失效，请从问卷列表重新打开。' });
        return;
      }
      this._sessionStamp = stamp(session);
      if (!patientView && session.role !== 'admin' && options.binding) {
        this._assessment = options;
        this.setData({ nativeAssessment: true });
        return this.openAssessment();
      }
      this._taskId = typeof options.taskId === 'string' && /^[0-9a-f]{24}$/i.test(options.taskId)
        ? options.taskId.toLowerCase() : '';
      if (!this._taskId) {
        this.setData({ error: '问卷任务编号无效，请从任务列表重新打开。' });
        return;
      }
      try {
        const target = trustedFormWebviewUrl(apiBaseUrl, decodeURIComponent(options.url || ''), bridgePath);
        if (target) {
          this._lastUrl = target;
          this.setData({ url: target, error: '' });
          return;
        }
      } catch {
        // Invalid URL encoding cannot authorize an arbitrary WebView address.
      }
      this.setData({ error: '问卷入口地址无效，可为原任务重新获取入口。', canRetry: true });
    },
    isCurrentSession() {
      return !this._disposed && !!this._sessionStamp && this._sessionStamp === stamp(sessionForPage());
    },
    onShow() {
      if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
      if (this._sessionStamp && !this.isCurrentSession()) {
        this.setData({ url: '', retrying: false, canRetry: false, error: '登录状态已变化，请从问卷列表重新打开。' });
      }
    },
    onUnload() { this._disposed = true; },
    onWebviewError() {
      if (!this.data.url) return;
      this.setData({ url: '', canRetry: this.isCurrentSession(),
        error: '微信未能打开问卷。请检查网络，或联系管理员核对微信业务域名后重试。' });
    },
    async openAssessment() {
      if (!this._assessment || this.data.retrying || !this.isCurrentSession()) return;
      const { binding, project, form, version, purpose } = this._assessment;
      const directory = binding === 'directory';
      if (!directory && (!/^[a-f0-9]{24}$/.test(binding) || ![project, form, version].every(n => /^[1-9][0-9]*$/.test(n))
          || !['initial_assessment', 'reassessment'].includes(purpose))) {
        this.setData({ error: '评估入口无效，请返回重新选表。' });
        return;
      }
      this.setData({ retrying:true, canRetry:false, error:'' });
      try {
        const entry = await request('/integrations/forms/assessment-entry?binding_id=' + binding);
        if (!this.isCurrentSession()) return;
        const origin = apiOrigin(entry?.url);
        const path = directory ? '/questionnaire/list' : `/questionnaire/projects/${project}/questionnaires/${form}/fill`;
        if (!origin || entry.binding_id !== binding || entry.url !== origin + path ||
            (!directory && (String(entry.version) !== version || entry.purpose !== purpose))) throw Error();
        this.setData({ url:entry.url });
      } catch {
        if (this.isCurrentSession()) this.setData({ error:'暂时无法核实入口，请检查项目授权和表单版本。', canRetry:true });
      } finally {
        if (this.isCurrentSession()) this.setData({ retrying:false });
      }
    },
    async retryLaunch() {
      if (this._assessment) return this.openAssessment();
      if (!this.isCurrentSession() || this.data.retrying || !this.data.canRetry || !this._taskId) return;
      const taskPath = `/integrations/forms/${taskRoute}/${this._taskId}`;
      this.setData({ url: '', retrying: true, taskStatus: '' });
      try {
        const task = await request(taskPath);
        if (!this.isCurrentSession()) return;
        if (task?.id !== this._taskId) throw new Error('Unexpected task returned');
        if (task.assessment && (task.assessment.needsReview || task.sourceAttention)) {
          this.setData({ canRetry:false, error:'评估回执待复核，请核对来源答卷。' });
          return;
        }
        if (task.status === 'confirmed' || task.status === 'submitted' || ['submitted', 'restored'].includes(task.remoteStatus)) {
          this.setData({ canRetry: false, error: '', taskStatus: task.status === 'confirmed' ? '问卷已核实' : '问卷已提交' });
          return;
        }
        if (!launchStatuses.includes(task.status)) {
          this.setData({ canRetry: false, error: '此问卷任务已关闭或不可继续填写，请在任务列表查看状态。' });
          return;
        }
        if (!patientView && (task.remoteQueryError || !task.remoteStatus)) {
          this.setData({ error: '暂时无法核对源端状态，请稍后重试。' });
          return;
        }
        if (task.remoteStatus && !allowedRemoteStatuses.includes(task.remoteStatus)) {
          this.setData({ canRetry: false, error: '源端会话已关闭或不可继续填写，请在任务列表查看状态。' });
          return;
        }
        const result = await request(`${taskPath}/launch`, { method: 'POST' });
        if (!this.isCurrentSession()) return;
        const target = trustedFormWebviewUrl(apiBaseUrl, result?.webviewUrl, bridgePath);
        if (result?.taskId !== this._taskId || !target || target === this._lastUrl) {
          throw new Error('Unexpected task or invalid bridge');
        }
        this._lastUrl = target;
        this.setData({ url: target, canRetry: false, error: '' });
      } catch (error) {
        if (!this.isCurrentSession()) return;
        const unavailable = [401, 403, 404, 410].includes(error.statusCode);
        this.setData({ canRetry: !unavailable,
          error: unavailable ? '当前登录已失效或任务已不可查看，请返回任务列表。'
            : '暂时无法为此问卷获取入口，请检查任务状态后重试。' });
      } finally {
        if (this.isCurrentSession()) this.setData({ retrying: false });
        else if (!this._disposed) this.onShow();
      }
    },
    close() { wx.navigateBack(); },
  };
}

module.exports = { apiOrigin, createFormWebview, trustedFormWebviewUrl };
