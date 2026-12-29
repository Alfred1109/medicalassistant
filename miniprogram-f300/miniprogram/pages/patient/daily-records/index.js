const { miniProgramRandomBytes, base64Url } = require('../../../utils/miniAuth');
const { showDecision } = require('../../../utils/decision');
const { request, getSession } = require('../../../services/api');
const sessionKey = (session) => `${String(session && session.user && (session.user.id || session.user.actor_id) || '')}|${String(session && session.sessionId || '')}`;
const sameSession = (expected) => {
  const current = getSession() || {};
  return !!(current.identityConfirmed && current.role === 'patient' && sessionKey(current) === sessionKey(expected));
};

function today() {
  const date = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${date.getUTCFullYear()}-${month}-${day}`;
}

function draft(data) {
  return JSON.stringify([data.date, data.painLevel, data.mood, data.sleep, data.exerciseCompleted, data.note]);
}

Page({
  data: {
    historyDate: '', records: [], loading: false, loaded: false, saving: false, deletingRecordId: '', deleteConfirming: false,
    editingRecordId: '', todayPending: false, existingToday: '', error: '', loadError: '', success: '',
    date: today(), painLevel: '', mood: '', sleep: '', exerciseCompleted: null, note: '',
    painPresets: [
      { label: '无痛 (0)', value: '0' },
      { label: '轻度 (2)', value: '2' },
      { label: '中度 (5)', value: '5' },
      { label: '较重 (8)', value: '8' },
    ],
    moodPresets: ['不错', '平静', '疲惫', '烦躁'],
    sleepPresets: ['睡得香', '一般', '容易醒', '没睡好'],
  },
  navigationState() {
    const d = this.data;
    if (d.saving || d.deletingRecordId || d.deleteConfirming) return 'pending';
    if (d.editingRecordId) return draft(d) === this._baseline ? undefined : 'draft';
    if (d.date !== today() || d.painLevel !== '' || d.mood || d.sleep || d.note || d.exerciseCompleted !== null) return 'draft';
  },
  // The native back arrow does not pass through the bottom tab's draft check.
  guardBack(active) {
    if (!!this._guarded === active || typeof wx === 'undefined') return;
    this._guarded = active;
    if (active) wx.enableAlertBeforeUnload?.({ message: '日常记录尚未保存，离开后本次填写会丢失。' });
    else wx.disableAlertBeforeUnload?.();
  },
  updateDraft(fields) {
    if (this.navigationState() === 'pending') return;
    this.setData({ ...fields, error: '', success: '' });
    this.guardBack(this.navigationState() === 'draft');
  },
  clearTrainingDay() {
    this._dayVersion = (this._dayVersion || 0) + 1;
    this.setData({ trainingDay: null, dayLoading: false, dayError: '' });
  },
  async checkTrainingDay() {
    const session = getSession();
    const date = this.data.date;
    if (!session || !sameSession(session) || this._sessionKey !== sessionKey(session) || this.data.dayLoading) return;
    this.clearTrainingDay();
    const version = this._dayVersion;
    const current = () => version === this._dayVersion && sameSession(session) && date === this.data.date;
    this.setData({ dayLoading: true });
    try {
      const result = await request('/rehabilitation/publications/my-training-day?day=' + encodeURIComponent(date));
      if (result?.date !== date || !['completed', 'partial', 'not_done'].every(k =>
        Number.isSafeInteger(result.counts?.[k]) && result.counts[k] >= 0)) throw new Error();
      if (current()) this.setData({ trainingDay: result });
    } catch {
      if (current()) this.setData({ dayError: '反馈暂不可用，请重试。仍可填写自评。' });
    } finally {
      if (current()) this.setData({ dayLoading: false });
    }
  },
  selectPanel(event) {
    const history = event.currentTarget.dataset.panel === 'history';
    if (this.data.todayPending || this.data.existingToday || this.navigationState() === 'pending') return;
    this.setData({ history });
    wx.pageScrollTo?.({ scrollTop: 0, duration: 0 });
  },
  onLoad(options = {}) {
    this.setData({ todayPending: options.action === 'today' });
    this._todayOwner = undefined;
  },
  onHide() { this.guardBack(false); },
  onUnload() { this.guardBack(false); this._dayVersion++; this._requestVersion++; },
  onShow() {
    this.clearTrainingDay();
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    const session = getSession() || {};
    const key = sessionKey(session);
    if (session.identityConfirmed && session.role === 'patient') {
      if (this._todayOwner && this._todayOwner !== key) this.setData({ todayPending: false });
      if (this.data.todayPending && !this._todayOwner) this._todayOwner = key;
    }
    if (this._sessionKey !== key) {
      this._submission = this._baseline = undefined;
      this._requestVersion = (this._requestVersion || 0) + 1;
      this.setData({ history: false, historyDate: '', records: [], loading: false, loaded: false, saving: false, deletingRecordId: '', deleteConfirming: false,
        editingRecordId: '', existingToday: '', error: '', loadError: '', success: '', date: today(), painLevel: '', mood: '', sleep: '', exerciseCompleted: null, note: '' });
    }
    this._sessionKey = key;
    this.guardBack(this.navigationState() === 'draft' || this.data.saving);
    return this.loadRecords();
  },
  async onPullDownRefresh() { try { await this.loadRecords(); } finally { wx.stopPullDownRefresh(); } },
  async loadRecords() {
    const session = getSession() || {};
    if (!session.identityConfirmed || session.role !== 'patient') {
      this.guardBack(false);
      this._sessionKey = '';
      this._requestVersion = (this._requestVersion || 0) + 1;
      this.setData({ historyDate: '', records: [], loading: false, loaded: true, saving: false, deletingRecordId: '', deleteConfirming: false,
        editingRecordId: '', todayPending: false, existingToday: '', loadError: '', error: '请先使用患者账号登录并确认身份。', date: today(), painLevel: '', mood: '', sleep: '', exerciseCompleted: null, note: '' });
      return;
    }
    const key = sessionKey(session);
    if (this._sessionKey !== key) this.setData({ date: today(), painLevel: '', mood: '', sleep: '', exerciseCompleted: null, note: '' });
    this._sessionKey = key;
    if (this.data.loading) return;
    const requestVersion = this._requestVersion = (this._requestVersion || 0) + 1;
    const initialDraft = draft(this.data);
    this.setData({ loading: true, loadError: '', ...(this.data.existingToday && { todayPending: true, existingToday: '' }) });
    try {
      const date = this.data.historyDate;
      const filter = date ? `?start_date=${date}&end_date=${date}` : '';
      const result = await request('/patients/daily-records' + filter);
      if (!sameSession(session) || requestVersion !== this._requestVersion) return;
      if (!Array.isArray(result)) throw new Error('日常记录格式异常，请重新读取。');
      this.setData({ records: result, loaded: true });
      if (this.data.todayPending && this._todayOwner === key) {
        const target = today();
        const existing = result.find(row => typeof row?.date === 'string' &&
          (row.date === target || row.date.startsWith(target + 'T') || row.date.startsWith(target + ' ')));
        if (existing && !String(existing.id ?? '')) throw new Error('今日记录缺少标识，请重新读取。');
        const untouched = initialDraft === draft(this.data) && !this.navigationState();
        this.setData({ todayPending: false, existingToday: existing && !untouched ? String(existing.id) : '' });
        if (untouched && existing) this.editRecord({ currentTarget: { dataset: { id: String(existing.id) } } });
        else if (untouched) {
          this.setData({ date: target });
          wx.pageScrollTo?.({ scrollTop: 0 });
        }
      }
    } catch (error) {
      if (!sameSession(session) || requestVersion !== this._requestVersion) return;
      this.setData({ records: [], loaded: true, loadError: error.message || '暂时无法读取日常记录。' });
    } finally { if (requestVersion === this._requestVersion) this.setData({ loading: false }); }
  },
  changeHistoryDate(event) {
    if (this.data.todayPending || this.data.existingToday) return;
    const date = event.detail?.value || '';
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    if (date === this.data.historyDate || this.data.saving || this.data.deletingRecordId || this.data.deleteConfirming) return;
    this.setData({ historyDate: date, records: [], loading: false, loaded: false });
    return this.loadRecords();
  },
  continueNew() { this.setData({ existingToday: '' }); },
  replaceDraft(action) {
    const session = getSession();
    if (!session || !sameSession(session) || this.navigationState() === 'pending') return;
    if (this._sessionKey && this._sessionKey !== sessionKey(session)) return;
    const before = draft(this.data);
    if (before === this._baseline || !this.navigationState()) return action();
    this.setData({ deleteConfirming: true });
    showDecision(wx, this.data.theme, {
      title: '放弃本次填写？', content: '未保存的记录将丢失。', destructive: true,
      confirmText: '放弃填写', cancelText: '继续填写',
      success: result => {
        if (!sameSession(session)) return;
        this.setData({ deleteConfirming: false });
        if (result.confirm && before === draft(this.data) && !this.data.saving) action();
      },
      fail: () => { if (sameSession(session)) this.setData({ deleteConfirming: false }); },
    });
  },
  editRecord(event) {
    const session = getSession() || {};
    if (!session.identityConfirmed || session.role !== 'patient') return this.setData({ error: '请重新登录患者账号后操作。' });
    const id = String(event.currentTarget.dataset.id || '');
    const record = this.data.records.find((item) => String(item.id) === id);
    if (!id || !record) return this.setData({ error: '记录已变化，请刷新后重试。' });
    this.replaceDraft(() => {
      if (!this.data.records.includes(record)) return this.setData({ error: '记录已变化，请重新选择。' });
      this.clearTrainingDay();
      this._submission = undefined;
      this.setData({ history: false, editingRecordId: id, existingToday: '', date: String(record.date || '').slice(0, 10),
        painLevel: String(record.pain_level ?? ''), mood: record.mood || '', sleep: record.sleep || '',
        exerciseCompleted: typeof record.exercise_completed === 'boolean' ? record.exercise_completed : null,
        note: record.note || '', error: '', success: '' });
      this._baseline = draft(this.data);
      this.guardBack(false);
      wx.pageScrollTo?.({ scrollTop: 0 });
    });
  },
  cancelEdit() {
    this.replaceDraft(() => this.resetRecord());
  },
  resetRecord() {
    this.guardBack(false);
    this._baseline = this._submission = undefined;
    this.clearTrainingDay();
    this.setData({ editingRecordId: '', date: today(), painLevel: '', mood: '', sleep: '', exerciseCompleted: null, note: '', error: '', success: '' });
  },
  onDateChange(event) { if (this.navigationState() === 'pending') return; this.clearTrainingDay(); this.updateDraft({ date: event.detail.value }); },
  onPainInput(event) { this.updateDraft({ painLevel: event.detail.value }); },
  selectPain(event) { this.updateDraft({ painLevel: String(event.currentTarget.dataset.value ?? '') }); },
  onMoodInput(event) { this.updateDraft({ mood: event.detail.value }); },
  selectMood(event) { this.updateDraft({ mood: String(event.currentTarget.dataset.value || '') }); },
  onSleepInput(event) { this.updateDraft({ sleep: event.detail.value }); },
  selectSleep(event) { this.updateDraft({ sleep: String(event.currentTarget.dataset.value || '') }); },
  selectExercise(event) {
    const value = event.currentTarget.dataset.value;
    if (value === 'yes' || value === 'no') this.updateDraft({ exerciseCompleted: value === 'yes' });
  },
  onNoteInput(event) { this.updateDraft({ note: event.detail.value }); },
  async saveRecord() {
    if (this.data.todayPending || this.data.existingToday) return;
    const session = getSession() || {};
    if (!session.identityConfirmed || session.role !== 'patient') {
      this.guardBack(false);
      this._sessionKey = '';
      this._requestVersion = (this._requestVersion || 0) + 1;
      this.setData({ historyDate: '', records: [], loading: false, loaded: true, saving: false, deletingRecordId: '', deleteConfirming: false,
        editingRecordId: '', todayPending: false, existingToday: '', loadError: '', error: '登录状态已失效，请重新登录。', date: today(), painLevel: '', mood: '', sleep: '', exerciseCompleted: null, note: '' });
      return;
    }
    const painValue = String(this.data.painLevel ?? '').trim();
    if (!painValue) return this.setData({ error: '请填写疼痛程度（0 到 10 的整数）。' });
    const pain = Number(painValue);
    if (!Number.isInteger(pain) || pain < 0 || pain > 10) return this.setData({ error: '疼痛程度请填写 0 到 10 的整数。' });
    const mood = String(this.data.mood || '').trim();
    const sleep = String(this.data.sleep || '').trim();
    const note = String(this.data.note || '').trim();
    if (!mood || !sleep || !note) return this.setData({ error: '请填写心情、睡眠情况和备注。' });
    if (typeof this.data.exerciseCompleted !== 'boolean') return this.setData({ error: '请选择当天是否完成康复训练。' });
    if (this.navigationState() === 'pending' || (this._sessionKey && this._sessionKey !== sessionKey(session))) return;
    const editingRecordId = String(this.data.editingRecordId || '');
    this.setData({ saving: true, error: '', success: '' });
    try {
      if (!sameSession(session)) return;
      if (!editingRecordId && !this._submission) {
        const bytes = await miniProgramRandomBytes(24);
        if (!sameSession(session)) return;
        this._submission = base64Url(new Uint8Array(bytes));
      }
      await request(editingRecordId
        ? `/patients/daily-records/${encodeURIComponent(editingRecordId)}`
        : '/patients/daily-records', {
        method: editingRecordId ? 'PUT' : 'POST',
        data: { ...(editingRecordId ? {} : { request_id: this._submission }), date: this.data.date, pain_level: pain, mood, sleep, exercise_completed: !!this.data.exerciseCompleted, note },
        header: { 'content-type': 'application/json' },
      });
      if (!sameSession(session)) return;
      const success = editingRecordId ? '日常记录已更新。' : '日常记录已保存。';
      this.resetRecord();
      await this.loadRecords();
      if (sameSession(session)) this.setData({ success });
    } catch (error) {
      if (!sameSession(session)) return;
      this.setData({ error: error.message || '保存失败，请检查内容后重试。' });
    } finally { if (sameSession(session)) this.setData({ saving: false }); }
  },
  confirmDelete(event) {
    const session = getSession() || {};
    const id = String(event.currentTarget.dataset.id || '');
    if (!session.identityConfirmed || session.role !== 'patient') return this.setData({ error: '请重新登录患者账号后操作。' });
    if (!id || !this.data.records.some((item) => String(item.id) === id)) return this.setData({ error: '记录已变化，请刷新后重试。' });
    if (this.data.saving || this.data.deletingRecordId || this.data.deleteConfirming) return;
    this.setData({ deleteConfirming: true, error: '', success: '' });
    showDecision(wx, this.data.theme, {
      title: '删除日常记录', content: '删除后无法恢复，确定删除这条记录吗？',
      destructive: true, confirmText: '删除',
      success: (result) => {
        if (!sameSession(session)) return;
        this.setData({ deleteConfirming: false });
        if (result.confirm) this.deleteRecord(id, session);
      },
      fail: () => { if (sameSession(session)) this.setData({ deleteConfirming: false }); },
    });
  },
  async deleteRecord(id, session = getSession() || {}) {
    if (!sameSession(session)) return;
    if (this.data.deletingRecordId || this.data.saving) return;
    this.setData({ deletingRecordId: id, error: '', success: '' });
    try {
      await request(`/patients/daily-records/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!sameSession(session)) return;
      const records = this.data.records.filter((record) => String(record.id) !== id);
      this.setData({ records });
      if (this.data.editingRecordId === id) this.resetRecord();
      await this.loadRecords();
      if (sameSession(session)) this.setData({ success: '日常记录已删除。' });
    } catch (error) {
      if (!sameSession(session)) return;
      this.setData({ error: error.message || '删除失败，请刷新后重试。' });
    } finally { if (sameSession(session)) this.setData({ deletingRecordId: '' }); }
  },
});
