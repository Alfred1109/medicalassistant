const { showDecision } = require('../../../utils/decision');
const { apiBaseUrl } = require('../../../config');
const { veepooBle, veepooFeature } = require('../../../libs/veepoo/index');
const { callbackTimestamp } = require('../../../utils/readings');
const { availableMeasurements, getMeasurement, sendMeasurementCommand, parseMeasurement } = require('../../../utils/veepooMeasurements');
const { extractWaveformSamples, renderEcgWaveform } = require('../../../utils/ecgWaveform');
const { createEcgCapture } = require('../../../utils/veepooEcg');
const { createVeepooHistory, canReadEcgHistory, isEcgRecordId, watchEcgTime } = require('../../../utils/veepooHistory');
const api = require('../../../services/api');
const captureDraft = require('../../../services/captureDraft');
const { preferredVeepooDevice, matchesVeepooDevice, isVeepooWatch, watchModelFromAdvertisement } = require('../../../utils/veepooConnection');
const { localRecordTime } = require('../../../utils/recordTime');
const { captureOwner, sameOwner, savingActions } = require('../../../services/captureSave');
const { archiveDefaults, createCaptureArchiveActions } = require('../../../services/captureArchive');
const { request } = api;
const { getRoleHome } = require('../../../services/navigation');

function asArray(value) { return Array.isArray(value) ? value : (value && Array.isArray(value.items) ? value.items : []); }
function idOf(value) { return value ? String(value.id || value._id || value.patient_id || '') : ''; }
const PATIENT_PAGE_SIZE = 20;
const PATIENT_DIRECTORY_PATH = {
  admin: '/admin/clinical-patients',
  doctor: '/doctors/patients',
  health_manager: '/health-managers/patients',
};
const HISTORY_OPTIONS = [
  { id: 'daily', label: '日常数据' }, { id: 'sleep', label: '睡眠' },
  { id: 'steps', label: '步数' }, { id: 'stepActivity', label: '步数、距离和热量' },
  { id: 'battery', label: '手环电量' }, { id: 'ecg', label: '手表心电（ECG）' },
];
const MANUAL_HISTORY_LABELS = ['血压', '心率', '血糖', '压力', '血氧', '体温'];
const ECG_HISTORY_IDS = { id: 'ecgIds', label: '手表心电编号' };
const ECG_HISTORY_RECORD = { id: 'ecgRecord', label: '手表心电记录' };

function patientChoice(row) {
  const id = idOf(row);
  return { id, name: row.name || row.full_name || row.email || '未命名患者',
    reference: id.length > 8 ? '…' + id.slice(-8) : id };
}

Page({
  data: {
    user: {}, loggedIn: false, identityConfirmed: false, patients: [], patientIndex: -1, selectedPatientName: '请选择患者',
    patientChoices: [], patientPickerOpen: false, patientQuery: '', loadedPatientQuery: '', patientPage: 0,
    patientHasNext: false, patientDirectoryLoaded: false,
    devices: [], deviceIndex: 0, selectedDeviceId: '',
    watchSync: null, scanResults: [], scanning: false, connected: false, authenticated: false,
    bleStatus: '未连接', hardwareId: '', firmware: '', measuring: false,
    measurementOptions: [], measurementIndex: 0, captureProgress: 0, captureValue: '', waveformPacketCount: 0,
    deviceDetailsOpen: false,
    historyOptions: HISTORY_OPTIONS, historyIndex: 0, historyDay: 0, historyCount: 0,
    historyDays: ['今天', '昨天', '前天'], manualHistoryLabels: MANUAL_HISTORY_LABELS, manualHistoryIndex: 0,
    historyRecordId: '', motionModule: 0, motionModules: ['第一组', '第二组', '第三组'],
    ecgHistoryStatus: 'unknown', ecgLiveAvailable: false, ecgLiveHint: '', ecgRecordId: '', ecgRecordIds: [],
    ecgAdvanced: false,
    pendingOwner: null, saveReceipt: null, watchSuffix: '', needsHardwareConfirmation: false, confirmBinding: false, pendingReading: null, pendingRaw: null,
    historyResult: '', showRawHistory: false, ...archiveDefaults, ecgReceipt: null, busy: false, message: '', captureTab: 'measure',
  },
  _scanGeneration: 0, _scanTimer: null, _captureTimer: null,
  _measurement: null, _lastReadings: null, _ecg: null, _history: null, _features: null, _rawCapture: null,
  _connectionGeneration: 0, _deviceListGeneration: 0, _authTimer: null,
  _session: null,

  async onLoad(query = {}) {
    this.setData({ standalone: typeof getCurrentPages === 'function' && getCurrentPages().length === 1 });
    if (!apiBaseUrl) return this.setData({ message: '需配置公开 HTTPS API 地址后才能连接系统。' });
    const session = api.getSession();
    if (!session || !session.identityConfirmed || !session.user) {
      this.setData({ message: '登录状态已失效，请返回登录页面。' });
      return;
    }
    captureDraft.beginCaptureSession();
    this._session = session;
    this._sync = session.role === 'patient' && typeof getApp === 'function' ? getApp()?.watchSync : null;
    const savedDraft = captureDraft.get();
    const resume = savedDraft && savedDraft.actorId === idOf(session.user) && savedDraft.role === session.role ? savedDraft : null;
    if (!resume && savedDraft) captureDraft.clear();
    const wantsEcgHistory = query.intent === 'ecg-history';
    const wantsEcgLive = query.intent === 'ecg-live';
    this.setData({
      user: session.user, loggedIn: true, identityConfirmed: true, message: '',
      captureTab: wantsEcgHistory ? 'history' : (query.view === 'saved' ? 'saved' : 'measure'),
      measurementOptions: wantsEcgLive ? [{ id: 'ecg', label: getMeasurement('ecg').label }] : [],
      historyIndex: wantsEcgHistory ? HISTORY_OPTIONS.findIndex(option => option.id === 'ecg') : 0,
    });
    await this.withBusy(() => this.loadPatients());
    if (!this.isCurrentSession(session)) return;
    const patientId = String((resume && resume.patientId) || query.patientId || '');
    let requestedIndex = patientId
      ? this.data.patients.findIndex(patient => idOf(patient) === patientId)
      : (session.role === 'patient' ? this.data.patients.findIndex(patient => idOf(patient) === idOf(session.user)) : -1);
    if (patientId && requestedIndex < 0) {
      const resolved = await this.withBusy(() => this.resolveRequestedPatient(patientId, session));
      if (!this.isCurrentSession(session)) return;
      if (resolved) requestedIndex = this.data.patients.findIndex(patient => idOf(patient) === patientId);
      if (resolved === false) {
        if (resume) captureDraft.clear();
        this.setData({ message: '当前账号无权访问该患者，或患者未在可选列表中。请从患者列表重新选择。' });
      }
    }
    if (requestedIndex >= 0 && requestedIndex < this.data.patients.length) {
      this.selectPatient(requestedIndex);
      const devicesLoaded = await this.withBusy(() => this.loadDevices());
      if (!this.isCurrentSession(session) || !devicesLoaded) return;
      if (resume && resume.deviceId && this.data.devices.some(device => idOf(device) === resume.deviceId)) {
        const deviceIndex = this.data.devices.findIndex(device => idOf(device) === resume.deviceId);
        this.setData({ deviceIndex, selectedDeviceId: resume.deviceId, watchSuffix: this.deviceSuffix(this.data.devices[deviceIndex]) });
      }
      if (resume && sameOwner(this, resume.pendingOwner)) {
        this._rawCapture = resume.rawCapture;
        this.setData({ pendingReading: resume.pendingReading, pendingRaw: resume.pendingRaw,
          pendingOwner: resume.pendingOwner || null, captureTab: resume.captureTab || this.data.captureTab, pendingWaveformError: '',
          message: query.patientId && query.patientId !== resume.patientId ? '请先处理此前患者的待上传数据。' : '已恢复此前的待上传数据。' }, () => { this.previewPendingEcg(); this.armLeaveReminder(); });
      } else if (resume) {
        captureDraft.clear();
        this.setData({ message: '此前采集的设备绑定已变化或无法核对，请重新采集。' });
      } else if (!this.data.connected && session.role === 'patient' && this.data.devices.length === 1 && this.data.captureTab !== 'saved'
          && this.data.watchSuffix) this.scan();
    }
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    if (this._session && !this.isCurrentSession(this._session)) this.expireSession();
  },
  onUnload() {
    this._unloaded = true;
    this._connectionGeneration += 1;
    this._deviceListGeneration += 1;
    if (this.data.measuring) this.stopMeasurement();
    this.finishScan();
    if (this._authTimer) clearTimeout(this._authTimer);
    const keepLink = this._sync?.detach(this);
    if (!keepLink && (this.data.connected || this.data.bleStatus === '连接中')) veepooBle.veepooWeiXinSDKloseBluetoothAdapterManager(() => {});
    if (this._leaveArmed && typeof wx !== 'undefined') wx.disableAlertBeforeUnload?.();
    const currentSession = api.getSession();
    if ((!currentSession || currentSession === this._session) && captureDraft.canPersist() && (this.data.pendingReading || this.data.pendingRaw)) {
      captureDraft.set({
        actorId: idOf(this.data.user), role: this.data.user.role, patientId: idOf(this.data.patients[this.data.patientIndex]),
        deviceId: this.data.selectedDeviceId, pendingReading: this.data.pendingReading,
        pendingRaw: this.data.pendingRaw, rawCapture: this._rawCapture,
        pendingOwner: this.data.pendingOwner, captureTab: this.data.captureTab,
      });
    }
  },
  async withBusy(action) {
    if (this.data.busy) return;
    this.setData({ busy: true, message: '' });
    try { return await action(); }
    catch (error) {
      const session = api.getSession();
      if (this._unloaded || (session && session !== this._session)) return;
      if (error.statusCode === 401) this.expireSession();
      else this.setData({ message: error.message || '操作失败。' });
    } finally { if (!this._unloaded) this.setData({ busy: false }); }
  },
  isCurrentSession(session = this._session) { return !this._unloaded && !!session && api.getSession() === session; },
  expireSession() {
    this.resetArchive();
    this._connectionGeneration += 1;
    this._deviceListGeneration += 1;
    if (this.data.measuring) this.stopMeasurement();
    this.finishScan();
    if (this.data.connected || this.data.bleStatus === '连接中') veepooBle.veepooWeiXinSDKloseBluetoothAdapterManager(() => {});
    this.setData({ connected: false, authenticated: false, scanning: false, bleStatus: '登录已失效',
      message: '登录状态已变化。待确认上传数据会保留在本次小程序会话中，请重新登录后继续。' });
    // The API client already opens login when it expires a confirmed session.
    if (api.getSession()) wx.reLaunch({ url: '/pages/index/index' });
  },
  armLeaveReminder() {
    if (this._unloaded) return;
    const pending = this.data.measuring ? 'measuring' : (this.data.pendingReading || this.data.pendingRaw) ? 'result' : '';
    if (pending === this._leaveArmed) return;
    this._leaveArmed = pending;
    if (!pending) this._leaveConfirmed = false;
    if (typeof wx === 'undefined') return;
    if (pending) wx.enableAlertBeforeUnload?.({ message: pending === 'measuring'
      ? '离开会停止本次采集。要继续测量，请点取消。' : '这次测量尚未保存。离开后仍可在本次打开期间回来保存。' });
    else wx.disableAlertBeforeUnload?.();
  },
  goBack() {
    if (this.data.measuring || this.data.busy) return;
    const leave = () => {
      const pages = getCurrentPages();
      if (pages.length > 1) return wx.navigateBack();
      const home = getRoleHome(this.data.user.role);
      wx.reLaunch({ url: home || '/pages/index/index' });
    };
    if ((this.data.pendingReading || this.data.pendingRaw) && typeof wx.enableAlertBeforeUnload !== 'function' && !this._leaveConfirmed) {
      showDecision(wx, this.data.theme, {
        title: '结果尚未保存',
        content: '这次测量尚未保存。离开后仍可在本次打开期间回来保存。',
        confirmText: '离开',
        cancelText: '留在这里',
        success: (result) => {
          if (!result.confirm) return;
          this._leaveConfirmed = true;
          leave();
        },
      });
      return;
    }
    leave();
  },
  canChoosePatient() {
    return this.isCurrentSession() && !this.data.busy && !this.data.measuring
      && !this.data.pendingReading && !this.data.pendingRaw;
  },
  togglePatientPicker() {
    if (!this.canChoosePatient()) return;
    this.setData({ patientPickerOpen: !this.data.patientPickerOpen });
  },
  onPatientQuery(event) {
    if (!this.canChoosePatient()) return;
    this.setData({ patientQuery: String(event.detail.value || '').slice(0, 100) });
  },
  searchPatients() {
    if (!this.canChoosePatient()) return;
    const keyword = this.data.patientQuery.trim();
    this.setData({ patientQuery: keyword });
    return this.withBusy(() => this.loadPatientPage(0, keyword));
  },
  changePatientPage(event) {
    if (!this.canChoosePatient() || this.data.patientQuery.trim() !== this.data.loadedPatientQuery) return;
    const step = Number(event.currentTarget.dataset.step);
    if (step !== -1 && step !== 1) return;
    const page = this.data.patientPage + step;
    if (page < 0 || (step === 1 && !this.data.patientHasNext)) return;
    return this.withBusy(() => this.loadPatientPage(page, this.data.loadedPatientQuery));
  },
  setCaptureTab(event) {
    const tab = event.currentTarget.dataset.tab;
    if (!this.canChoosePatient()) return;
    if (!['measure', 'history', 'saved'].includes(tab)) return;
    if (tab === 'saved') {
      this.finishScan();
      if (this.data.bleStatus === '连接中') this.disconnect();
    }
    if (this.data.saveReceipt && this.data.captureTab !== tab) this.continueCapture();
    this.setData({ captureTab: tab });
    if (tab === 'saved') return this.loadSavedPage();
    this.resetArchive();
  },
  openEcgArchive(event) {
    const { selectedDeviceId, ecgReceipt } = this.data;
    if (!this.isCurrentSession() || !selectedDeviceId || this.data.measuring || this.data.busy) return;
    const receipt = event?.currentTarget.dataset.receipt && ecgReceipt;
    if (receipt && receipt.deviceId !== selectedDeviceId) return;
    const query = receipt ? '&captureId=' + encodeURIComponent(receipt.captureId) : '';
    wx.navigateTo({ url: '/pages/capture/ecg/index?deviceId=' + encodeURIComponent(selectedDeviceId) + query });
  },
  toggleRawHistory() { this.setData({ showRawHistory: !this.data.showRawHistory }); },
  async loadPatientPage(page, keyword = '') {
    const session = this._session;
    if (!this.isCurrentSession(session) || !this.data.identityConfirmed) return;
    const route = PATIENT_DIRECTORY_PATH[session.role];
    if (!route) return;
    const query = keyword ? `&q=${encodeURIComponent(keyword)}` : '';
    const rows = await request(`${route}?skip=${page * PATIENT_PAGE_SIZE}&limit=${PATIENT_PAGE_SIZE + 1}${query}`);
    if (!this.isCurrentSession(session)) return;
    if (!Array.isArray(rows)) throw new Error('患者目录响应格式异常。');
    const choices = rows.slice(0, PATIENT_PAGE_SIZE)
      .filter(row => idOf(row) && row.status !== '停用')
      .map(patientChoice);
    const current = this.data.patients[this.data.patientIndex];
    const patients = current && !choices.some(row => row.id === idOf(current)) ? [current, ...choices] : choices;
    this.setData({ patients, patientChoices: choices, patientPage: page, loadedPatientQuery: keyword,
      patientDirectoryLoaded: true, patientHasNext: rows.length > PATIENT_PAGE_SIZE,
      patientIndex: current ? patients.findIndex(row => row.id === idOf(current)) : -1 });
  },
  async resolveRequestedPatient(patientId, session) {
    const route = PATIENT_DIRECTORY_PATH[session.role];
    if (!route || !this.isCurrentSession(session)) return false;
    const rows = await request(`${route}?q=${encodeURIComponent(patientId)}&skip=0&limit=20`);
    if (!this.isCurrentSession(session)) return false;
    if (!Array.isArray(rows)) throw new Error('患者目录响应格式异常。');
    const patient = rows.find(row => idOf(row) === patientId && row.status !== '停用');
    if (!patient) return false;
    this.setData({ patients: [patientChoice(patient), ...this.data.patients] });
    return true;
  },
  async loadPatients() {
    if (!this.data.loggedIn || !this.data.identityConfirmed) throw new Error('请先完成登录身份确认。');
    const session = this._session;
    if (!this.isCurrentSession(session)) return;
    const { user } = this.data;
    if (user.role === 'patient') {
      const self = await request('/users/me');
      if (!this.isCurrentSession(session)) return;
      const patient = { ...self, id: idOf(self), name: self.name || self.email };
      if (idOf(this.data.patients[this.data.patientIndex]) !== patient.id) this.selectPatient(-1);
      this.setData({ patients: [patient], patientIndex: 0, selectedPatientName: patient.name });
    } else if (PATIENT_DIRECTORY_PATH[user.role]) {
      await this.loadPatientPage(this.data.patientPage, this.data.loadedPatientQuery);
    } else {
      this.setData({ patients: [], message: '当前账号角色不能从本原型选择患者。' });
      return;
    }
  },
  async loadDevices() {
    if (!this.data.loggedIn || !this.data.identityConfirmed) throw new Error('请先完成登录身份确认。');
    const patient = this.data.patients[this.data.patientIndex];
    if (!patient) return;
    this.resetArchive();
    const generation = ++this._deviceListGeneration;
    const session = this._session;
    const { user } = this.data;
    const query = user.role === 'patient' ? '' : `?patient_id=${encodeURIComponent(idOf(patient))}`;
    const devices = asArray(await request(`/devices/${query}`));
    if (generation !== this._deviceListGeneration || !this.isCurrentSession(session)) return;
    const eligible = devices.filter((device) => isVeepooWatch(device) && device.status !== 'deleted');
    const selected = this.data.selectedDeviceId || this._sync?.deviceId();
    let deviceIndex = eligible.findIndex(device => idOf(device) === selected);
    if (deviceIndex < 0 && eligible.length === 1) deviceIndex = 0;
    const device = eligible[deviceIndex];
    const selectedDeviceId = idOf(device);
    if (this.data.connected && (selectedDeviceId !== this.data.selectedDeviceId
        || matchesVeepooDevice(device, this.data.hardwareId) === false)) this.disconnect();
    const needsHardwareConfirmation = !!device && matchesVeepooDevice(device, this.data.hardwareId) === null;
    this.setData({ devices: eligible, deviceIndex, selectedDeviceId, needsHardwareConfirmation,
      watchSuffix: this.deviceSuffix(device), saveReceipt: null, ecgReceipt: null, historyResult: '',
      message: eligible.length > 1 && !device ? '请选择本次使用的手表。' : (eligible.length ? '' : '请连接这位患者的 Veepoo 手表，核对后即可绑定。') });
    this._sync?.resume(this);
    if (selectedDeviceId && this.data.captureTab === 'saved') await this.loadSavedPage();
    return true;
  },
  refreshDevices() {
    if (this.data.measuring || this.data.pendingReading || this.data.pendingRaw) return;
    return this.withBusy(() => this.loadDevices());
  },
  refreshPatients() { return this.withBusy(() => this.loadPatients()); },
  ...createCaptureArchiveActions(api, () => wx),
  async onPatientChange(event) {
    if (!this.canChoosePatient() || this.data.patientQuery.trim() !== this.data.loadedPatientQuery) return;
    const id = String(event.currentTarget.dataset.id || '');
    if (!this.data.patientChoices.some(row => row.id === id)) return;
    const index = this.data.patients.findIndex(row => idOf(row) === id);
    if (index < 0) return;
    this.setData({ patientPickerOpen: false });
    if (index === this.data.patientIndex) return;
    this.selectPatient(index);
    await this.withBusy(() => this.loadDevices());
  },
  selectPatient(patientIndex) {
    this._sync?.release(this);
    this.resetArchive();
    this._rawCapture = null;
    this._connectionGeneration += 1;
    this._deviceListGeneration += 1;
    if (this._authTimer) clearTimeout(this._authTimer);
    if (this.data.measuring) this.stopMeasurement();
    this.finishScan();
    if (this.data.connected || this.data.bleStatus === '连接中') veepooBle.veepooWeiXinSDKloseBluetoothAdapterManager(() => {});
    this.setData({ message: '', patientIndex, selectedPatientName: patientIndex >= 0 ? (this.data.patients[patientIndex].name || '患者') : '请选择患者',
      devices: [], selectedDeviceId: '', watchSuffix: '', saveReceipt: null, pendingOwner: null, pendingReading: null, pendingRaw: null, ecgReceipt: null, historyResult: '',
      needsHardwareConfirmation: false, confirmBinding: false, scanning: false, scanResults: [], connected: false,
      authenticated: false, hardwareId: '', firmware: '', captureValue: '', measuring: false, bleStatus: '未连接', deviceDetailsOpen: false,
      ecgHistoryStatus: 'unknown', ecgLiveAvailable: false, ecgLiveHint: '', ecgRecordId: '', ecgRecordIds: [], ecgAdvanced: false }, () => this.armLeaveReminder());
  },
  onDeviceChange(event) {
    if (!this.canChoosePatient()) return;
    const deviceIndex = Number(event.detail.value);
    const device = this.data.devices[deviceIndex];
    if (!device || deviceIndex === this.data.deviceIndex) return;
    this._sync?.release(this);
    this.resetArchive();
    this._rawCapture = null;
    this._connectionGeneration += 1;
    if (this._authTimer) clearTimeout(this._authTimer);
    if (this.data.measuring) this.stopMeasurement();
    if (this.data.connected || this.data.bleStatus === '连接中') veepooBle.veepooWeiXinSDKloseBluetoothAdapterManager(() => {});
    this.finishScan();
    this.setData({ message: '', deviceIndex, watchSuffix: this.deviceSuffix(device), saveReceipt: null, selectedDeviceId: idOf(device), pendingReading: null, pendingRaw: null, ecgReceipt: null, historyResult: '',
      hardwareId: '', firmware: '', connected: false, authenticated: false, confirmBinding: false, needsHardwareConfirmation: false, scanResults: [], bleStatus: '未连接',
      ecgHistoryStatus: 'unknown', ecgLiveAvailable: false, ecgLiveHint: '', ecgRecordId: '', ecgRecordIds: [], ecgAdvanced: false }, () => this.armLeaveReminder());
    if (this.data.captureTab === 'saved') return this.loadSavedPage();
  },
  async onPullDownRefresh() {
    try {
      if (this.data.measuring || this.data.pendingReading || this.data.pendingRaw) return;
      if (this.data.captureTab === 'saved' && this.data.selectedDeviceId) await this.loadSavedPage();
      else if (this.data.patients[this.data.patientIndex]) await this.refreshDevices();
      else await this.refreshPatients();
    } finally { wx.stopPullDownRefresh(); }
  },
  deviceSuffix(device) {
    return String(device?.settings?.veepoo_hardware_id || device?.settings?.claimed_hardware_id || '').replace(/[:-]/g, '').slice(-4);
  },
  openDiagnostics() {
    if (!this.canChoosePatient() || !PATIENT_DIRECTORY_PATH[this._session.role]) return;
    const open = () => { if (this.isCurrentSession()) wx.navigateTo({ url: '/pages/capture/diagnostics/index' }); };
    if (this.data.connected || this.data.scanning || this.data.bleStatus === '连接中') this.disconnect(open);
    else open();
  },
  copyCaptureReference(event) {
    if (!this.isCurrentSession()) return;
    const receipt = this.data.saveReceipt;
    const detail = this.data.savedDetail;
    const reference = event.currentTarget.dataset.source === 'archive'
      ? (this.archiveContext() && detail?.captureId) : (sameOwner(this, receipt?.owner) && receipt?.captureId);
    if (reference) wx.setClipboardData({ data: reference });
  },
  continueCapture() {
    if (this.data.busy || !this.isCurrentSession()) return;
    this.setData({ saveReceipt: null, ecgReceipt: null, captureValue: '', waveformPacketCount: 0, historyResult: '', ecgRecordId: '', message: '' });
  },
  toggleDeviceDetails() {
    this.setData({ deviceDetailsOpen: !this.data.deviceDetailsOpen });
  },
  scan() {
    if (this.data.scanning || !this.canChoosePatient() || this.data.connected || this.data.bleStatus === '连接中') return;
    if (!this.data.loggedIn || !this.data.identityConfirmed) return this.setData({ message: '请先完成登录身份确认。' });
    if (this.data.devices.length && !this.data.selectedDeviceId) return this.setData({ message: '请先选择要连接的已登记手表。' });
    if (!this.data.patients[this.data.patientIndex]) return this.setData({ message: '请先选择一个有权访问的患者。' });
    this._nearby = new Map();
    this.setData({ scanning: true, scanResults: [], message: '正在扫描。请让手环靠近手机。' });
    const generation = ++this._scanGeneration;
    veepooBle.veepooWeiXinSDKStartScanDeviceAndReceiveScanningDevice((results) => {
      if (!this.data.scanning || generation !== this._scanGeneration) return;
      if (results && results.errCode) {
        this.finishScan();
        return this.setData({ bleStatus: '蓝牙不可用', message: '请开启手机蓝牙并允许微信使用蓝牙，再重试。' });
      }
      const incoming = Array.isArray(results) ? results : [results];
      for (const item of incoming) {
        if (item?.deviceId) this._nearby.set(item.deviceId, { ...this._nearby.get(item.deviceId), ...item });
      }
      const existing = Array.from(this._nearby.values());
      const preferred = preferredVeepooDevice(this.data.devices[this.data.deviceIndex], existing);
      this.setData({ scanResults: existing.map(({ deviceId, name, localName, RSSI }) => ({ deviceId, name: name || localName || '未命名手表', RSSI: RSSI ?? '' })),
        message: existing.length ? '请核对手表后连接。' : this.data.message });
      if (preferred && this.data.devices.length === 1) this.connect({ currentTarget: { dataset: { deviceid: preferred.deviceId } } });
    });
    if (!this.data.scanning) return;
    this._scanTimer = setTimeout(() => {
      if (generation !== this._scanGeneration) return;
      this.finishScan();
      if (!this.data.scanResults.length) this.setData({ message: '没有发现手环。请点亮手环、靠近手机，再试一次。' });
    }, 12000);
  },
  finishScan() {
    this._scanGeneration += 1;
    if (this._scanTimer) clearTimeout(this._scanTimer);
    this._scanTimer = null;
    if (!this.data.scanning) return;
    this.setData({ scanning: false });
    veepooBle.veepooWeiXinSDKStopSearchBleManager(() => {});
  },
  connect(event) {
    if (!this.canChoosePatient() || this.data.bleStatus === '连接中') return;
    const deviceId = event.currentTarget.dataset.deviceid;
    const device = this._nearby?.get(deviceId) || this.data.scanResults.find((item) => item.deviceId === deviceId);
    if (!device) return;
    const generation = ++this._connectionGeneration;
    this.finishScan();
    if (this.data.measuring) this.stopMeasurement();
    this._features = {};
    this.setData({ scanning: false, connected: false, authenticated: false, hardwareId: '', firmware: '', advertisedName: device.name || device.localName || '',
      ecgHistoryStatus: 'unknown', ecgLiveAvailable: false, ecgLiveHint: '', ecgRecordId: '', ecgRecordIds: [], ecgAdvanced: false,
      confirmBinding: false, needsHardwareConfirmation: false, bleStatus: '连接中', deviceDetailsOpen: false, message: '' });
    this._authTimer = setTimeout(() => {
      if (generation !== this._connectionGeneration || this.data.authenticated) return;
      this.disconnect();
      this.setData({ message: '连接或设备认证超时，请靠近手表后重新连接。' });
    }, 25000);
    veepooBle.veepooWeiXinSDKBleConnectionServicesCharacteristicsNotifyManager(device, (result) => {
      if (generation !== this._connectionGeneration || !this.isCurrentSession() || this.data.bleStatus !== '连接中') return;
      if (!result) return;
      if (result.connection !== true && result.connection !== false && !(result.errCode > 0) && !/fail/i.test(result.errMsg || '')) return;
      if (result.connection !== true) {
        this.disconnect();
        this.setData({ bleStatus: '连接失败', message: (result && result.errMsg) || '未能建立手环连接。' });
        return;
      }
      this.setData({ connected: true, bleStatus: '已连接，验证设备中…' });
      const bridge = this._bridge = {
        notify: payload => {
          if (generation === this._connectionGeneration && this.isCurrentSession()) this.onSdkEvent(payload);
        },
        lost: () => { if (generation === this._connectionGeneration) this.watchLost('连接已断开'); },
      };
      veepooBle.veepooWeiXinSDKNotifyMonitorValueChange(payload => bridge.notify(payload));
      veepooBle.veepooWeiXinSDKBLEConnectionStateChangeManager(state => {
        if (state && (state.connected === false || state.connection === false)) bridge.lost();
      });
      setTimeout(() => {
        if (generation !== this._connectionGeneration || !this.isCurrentSession() || this.data.authenticated) return;
        try { veepooFeature.veepooBlePasswordCheckManager({ isPair: false }); }
        catch (_) { this.disconnect(); this.setData({ message: '无法启动设备认证，请重试连接。' }); }
      }, 500);
    });
  },
  watchLost(reason) {
    this._connectionGeneration += 1;
    clearTimeout(this._authTimer);
    const interrupted = this.data.measuring;
    this.clearCapture();
    this.setData({ message: interrupted ? '蓝牙已断开，本次采集尚未完成。请重连后再试。' : reason,
      connected: false, authenticated: false, hardwareId: '', firmware: '', confirmBinding: false, bleStatus: '连接已断开' });
  },
  startWatchSync() { this._sync?.start(this, this._bridge, veepooFeature, veepooBle); },
  selectUploads(e) { this._sync?.select(this, e.detail.value); },
  syncNow() { if (this.data.watchSync) this._sync.now(); },
  toggleSync() { if (this.data.watchSync) this._sync.toggle(); },
  refreshCaptureOptions() {
    const features = this._features || {};
    const options = availableMeasurements(features, veepooFeature);
    const ecgLiveAvailable = options.some((entry) => entry.id === 'ecg');
    if (!ecgLiveAvailable) options.push({ id: 'ecg', label: getMeasurement('ecg').label });
    const selected = this.data.measurementOptions[this.data.measurementIndex];
    const index = selected ? options.findIndex((entry) => entry.id === selected.id) : 0;
    const historyOptions = HISTORY_OPTIONS.filter((entry) => entry.id !== 'sleep');
    if ([2, 4].includes(features.bodyTemperatureFunctionType)) historyOptions.push({ id: 'temperatureHistory', label: '自动体温历史' });
    if (features.bodyCompositionType === 1) {
      historyOptions.push({ id: 'bodyCompositionIds', label: '已保存的身体成分编号' },
        { id: 'bodyCompositionRecord', label: '按编号读取身体成分' });
    }
    if (features.motionModeType !== undefined) {
      historyOptions.push({ id: 'motionCrc', label: '运动记录校验值' }, { id: 'motionRecord', label: '已保存的运动记录' });
    }
    if ([3, 5].includes(features.bloodPressureType) || features.microCheckType === 1) {
      historyOptions.push({ id: 'manual', label: '已保存的手动测量' });
    }
    const selectedHistory = this.data.historyOptions[this.data.historyIndex];
    const flag = features.ECGFunction;
    let ecgLiveHint = '';
    if (!ecgLiveAvailable) {
      if (flag === undefined) ecgLiveHint = '尚未收到手表的心电能力标志。请稍候，若持续未收到，可断开后重连。';
      else if (flag === 0) ecgLiveHint = '本次连接中，固件向微信 SDK 返回 ECGFunction=0，未开放心电接口。';
      else if (flag === 1) ecgLiveHint = '手表已报告支持心电，但当前 SDK 缺少实时测量的启动或停止接口。';
      else ecgLiveHint = '手表返回了 SDK 文档未定义的心电标志（ECGFunction=' + flag + '），无法确认实时测量能力。';
    }
    let ecgHistoryStatus = 'unknown';
    if (!canReadEcgHistory(veepooFeature)) ecgHistoryStatus = 'sdk-unavailable';
    else if (flag === 1) ecgHistoryStatus = 'supported';
    else if (flag === 0) ecgHistoryStatus = 'unsupported';
    this.setData({ measurementOptions: options, measurementIndex: Math.max(0, index), historyOptions,
      historyIndex: Math.max(0, historyOptions.findIndex((entry) => entry.id === selectedHistory?.id)),
      ecgHistoryStatus, ecgLiveAvailable, ecgLiveHint });
  },
  onSdkEvent(event) {
    if (!event) return;
    if (event.name === '手环功能汇总' && event.FeatureType && typeof event.FeatureType === 'object') {
      const features = Object.fromEntries(Object.entries(event.FeatureType)
        .filter(([, value]) => typeof value === 'number' && Number.isFinite(value))
        .map(([key, value]) => [key.trim(), value]));
      const ecgFlag = event.FeatureType.ECGFunction;
      if (ecgFlag === '0' || ecgFlag === '1') features.ECGFunction = Number(ecgFlag);
      this._features = { ...this._features, ...features };
      if (this.data.authenticated) this.refreshCaptureOptions();
      return;
    }
    if (Number(event.type) === 1) {
      const content = event.content || {};
      const verified = content.VPDeviceAck === 'successfulVerification';
      const mac = String(content.VPDeviceMAC || '').trim();
      clearTimeout(this._authTimer);
      if (verified && mac) {
        const device = this.data.devices[this.data.deviceIndex];
        const match = matchesVeepooDevice(device, mac);
        if (match === false || (this.data.measuring && mac !== this._operationOwner?.hardwareId)) {
          this.disconnect();
          return this.setData({ message: '连接的手表与患者登记的设备不一致。请核对手表后重新连接。' });
        }
        this.setData({ authenticated: true, needsHardwareConfirmation: !!device && match === null, watchSuffix: mac.replace(/[:-]/g, '').slice(-4), hardwareId: mac, firmware: String(content.VPDeviceVersion || ''), bleStatus: '已连接并通过设备认证', message: '' });
        this.refreshCaptureOptions();
        this.startWatchSync();
      } else if (verified && !mac) {
        this.clearCapture();
        this.setData({ authenticated: false, hardwareId: '', firmware: '', bleStatus: '设备标识缺失', message: 'SDK 未返回设备 MAC，无法匹配系统设备。' });
      } else {
        this.clearCapture();
        this.setData({ authenticated: false, hardwareId: '', firmware: '', bleStatus: '设备认证未通过', message: '手环没有返回密钥和时间均校验成功的结果。请断开手环后重连。' });
      }
      return;
    }
    if (!this.data.measuring) return;
    if (this._history) {
      const result = this._history.consume(event);
      if (!result) return;
      this.setData({ captureProgress: result.progress });
      if (result.complete) {
        const shouldReadSingleEcg = this._readSingleEcgAfterLookup;
        this.clearCapture();
        if (result.kind === 'ecgIds') {
          const ids = result.truncated ? [] : [...new Set(result.records.map(record => record.dataId).filter(isEcgRecordId))];
          this.setData({ ecgRecordIds: ids, ecgRecordId: ids.length === 1 ? String(ids[0]) : '',
            message: result.truncated ? '手表记录过多。请在高级选项中按编号读取。'
              : ids.length ? '已找到手表心电。' : '手表未返回已保存的心电。请确认手表端已保存后重试。' });
          if (shouldReadSingleEcg && ids.length === 1) this.readEcgRecord();
          return;
        }
        if (result.kind === 'ecgRecord') {
          if (result.truncated) {
            this.setData({ message: '这条手表心电超出单次读取上限。' });
          } else if (Array.isArray(result.records[0]?.wavefrom) && result.records[0].wavefrom.length
              && result.records[0].wavefrom.every(Number.isFinite)) {
            // Keep the identifier used in the SDK command alongside the archived waveform.
            const record = { ...result.records[0], watch_record_id: result.requestedRecordId };
            this.prepareRawUpload('history', 'ecgRecord', result.type, [record], '手表心电（ECG）');
          } else {
            this.setData({ message: '手表没有返回这条记录的心电波形，请核对编号后重试。' });
          }
          return;
        }
        const preview = JSON.stringify(result.records, null, 2);
        this.setData({ historyResult: preview.slice(0, 6000), historyCount: result.records.length });
        if (result.truncated) {
          this.setData({ message: '读取结果超过单次上限。请缩小日期或改为单项读取。' });
        } else if (['bodyCompositionIds', 'motionCrc', 'battery'].includes(result.kind) || !result.records.length) {
          this.setData({ message: '历史数据读取完成。' });
        } else {
          this.prepareRawUpload('history', result.kind, result.type, result.records, '设备历史');
        }
      }
      return;
    }
    if (!this._measurement) return;
    const entry = this._measurement;
    if (entry.mode === 'waveform') {
      const phase = this._ecg.consume(event);
      if (!phase) return;
      this.setData({ captureProgress: phase.capture.progress, waveformPacketCount: phase.capture.waveformPackets.length });
      if (phase.kind === 'failure') {
        this.stopMeasurement(false);
        this.setData({ message: 'ECG 采集已中断，请检查佩戴、电量和手环状态。' });
        return;
      }
      if (phase.kind === 'complete') {
        const { waveformPackets, droppedWaveformPackets } = phase.capture;
        this.clearCapture();
        if (!waveformPackets.length || droppedWaveformPackets) {
          this.setData({ message: '未收到完整 ECG 波形，请重新测量。' });
          return;
        }
        this.prepareRawUpload('ecg', 'ecg', 42, waveformPackets.map((samples) => ({ samples })), 'ECG 原始波形');
      }
      return;
    }
    const result = parseMeasurement(entry, event, this.data.hardwareId, Date.now());
    if (!result) return;
    if (result.failure) {
      this.stopMeasurement(false);
      this.setData({ message: result.failure });
      return;
    }
    if (result.progress !== null) this.setData({ captureProgress: result.progress,
      ...(result.message && { message: result.message }) });
    if (result.raw) {
      this.stopMeasurement(false);
      this.setData({ historyResult: JSON.stringify(result.raw, null, 2), historyCount: 1 });
      this.prepareRawUpload('history', entry.id, entry.type, [result.raw], entry.label);
      return;
    }
    if (result.readings) {
      this._lastReadings = result.readings;
      this.setData({ captureValue: result.readings.map((reading) => reading.value + ' ' + reading.unit).join(' / ') });
    }
    if (result.complete) this.stopMeasurement(true);
  },
  selectMeasurement(event) {
    if (this.data.busy || this.data.measuring || this.data.pendingReading || this.data.pendingRaw) return;
    const measurementIndex = Number(event.detail.value);
    if (!this.data.measurementOptions[measurementIndex]) return;
    this.setData({ measurementIndex, captureValue: '', captureProgress: 0, waveformPacketCount: 0 });
  },
  openEcgHistory() {
    if (!this.isCurrentSession() || !this.data.authenticated || this.data.busy || this.data.measuring
        || this.data.pendingReading || this.data.pendingRaw || this.data.ecgLiveAvailable
        || this.data.captureTab !== 'measure' || this.data.measurementOptions[this.data.measurementIndex]?.id !== 'ecg'
        || !['supported', 'unknown'].includes(this.data.ecgHistoryStatus)
        || !canReadEcgHistory(veepooFeature)) return;
    const historyIndex = this.data.historyOptions.findIndex(option => option.id === 'ecg');
    if (historyIndex >= 0) this.setData({ captureTab: 'history', historyIndex, historyCount: 0, historyResult: '', showRawHistory: false });
  },
  startMeasurement() {
    if (!this.isCurrentSession() || !this.data.identityConfirmed || !this.data.authenticated || this.data.measuring || this.data.busy
        || this.data.pendingReading || this.data.pendingRaw) return;
    const option = this.data.measurementOptions[this.data.measurementIndex];
    const entry = option && getMeasurement(option.id);
    if (!entry || (entry.id === 'ecg' && !this.data.ecgLiveAvailable)) return;
    // Today's activity and automatic step history share the same type 9 reply.
    if (entry.id === 'activity' && this._sync?.blocked('stepActivity'))
      return this.setData({ message: '上次活动读取未完成，请断开手表并重连后再读。' });
    if (this._sync?.defer(this, () => {
      if (this.data.captureTab === 'measure' && this.data.measurementOptions[this.data.measurementIndex]?.id === entry.id)
        this.startMeasurement();
    })) return;
    if (!this.freezeOwner(entry.label)) return;
    this._measurement = entry;
    if (entry.mode === 'waveform') {
      this._ecg = createEcgCapture();
      this._ecg.begin();
    }
    this.beginCapture(entry.label, entry.mode === 'continuous' ? 60000 : 120000);
    try { sendMeasurementCommand(veepooFeature, entry, true); }
    catch (_) { this.clearCapture(); this.setData({ message: '无法启动这项测量。' }); }
  },
  endMeasurement() { this.stopMeasurement(true); },
  stopMeasurement(keepReading = false) {
    const entry = this._measurement;
    const readings = this._lastReadings;
    if (this._history) this._sync?.block(this._historyId);
    if (entry?.id === 'activity' && !readings?.length) this._sync?.block('stepActivity');
    this.clearCapture();
    if (entry && this.data.connected) {
      try { sendMeasurementCommand(veepooFeature, entry, false); } catch (_) {}
    }
    if (keepReading && readings && readings.length && sameOwner(this, this._operationOwner)) {
      this.setData({ pendingOwner: this._operationOwner, pendingReading: { ...readings[0], time: localRecordTime(readings[0].measured_at), readings, captureHardwareId: this._operationOwner.hardwareId },
        message: '' }, () => this.armLeaveReminder());
    } else if (keepReading) {
      this.setData({ message: '采集已结束，未取得完整结果。' });
    }
  },
  freezeOwner(label) {
    this._operationOwner = captureOwner(this, label);
    if (!this._operationOwner) this.setData({ message: '请先核对患者，连接并绑定其手表后再采集。' });
    return !!this._operationOwner;
  },
  beginCapture(label, duration, timeoutMessage) {
    this._lastReadings = null;
    this.setData({ deviceDetailsOpen: false, saveReceipt: null, ecgReceipt: null, measuring: true, captureProgress: 0, captureValue: '', waveformPacketCount: 0,
      message: '正在采集' + label + '…' });
    this.armLeaveReminder();
    this._captureTimer = setTimeout(() => {
      this.stopMeasurement(!timeoutMessage);
      if (timeoutMessage) this.setData({ message: timeoutMessage });
    }, duration);
  },
  clearCapture() {
    if (this._captureTimer) clearTimeout(this._captureTimer);
    this._captureTimer = null;
    this._measurement = null;
    this._lastReadings = null;
    if (this._ecg) this._ecg.cancel();
    if (this._history) this._history.cancel();
    this._ecg = null;
    this._history = null;
    this._historyId = '';
    this._readSingleEcgAfterLookup = false;
    this.setData({ measuring: false });
    this.armLeaveReminder();
  },
  setHistoryKind(event) {
    if (this.data.busy || this.data.measuring || this.data.pendingReading || this.data.pendingRaw) return;
    const historyIndex = Number(event.detail.value);
    if (!this.data.historyOptions[historyIndex]) return;
    this.setData({ historyIndex, historyCount: 0, historyResult: '', showRawHistory: false });
  },
  setHistoryDay(event) { this.setData({ historyDay: Number(event.detail.value) }); },
  setManualHistoryKind(event) { this.setData({ manualHistoryIndex: Number(event.detail.value) }); },
  setHistoryRecordId(event) { this.setData({ historyRecordId: event.detail.value }); },
  setMotionModule(event) { this.setData({ motionModule: Number(event.detail.value) }); },
  toggleEcgAdvanced() { this.setData({ ecgAdvanced: !this.data.ecgAdvanced }); },
  setEcgRecordId(event) { this.setData({ ecgRecordId: event.detail.value }); },
  selectEcgRecord(event) {
    const id = Number(event.currentTarget.dataset.id);
    if (this.data.ecgRecordIds.includes(id)) this.setData({ ecgRecordId: String(id) });
  },
  readEcgFromWatch() {
    if (this.data.ecgRecordId) this.readEcgRecord();
    else this.readEcgHistory(ECG_HISTORY_IDS, true);
  },
  readEcgIds() { this.readEcgHistory(ECG_HISTORY_IDS); },
  readEcgRecord() { this.readEcgHistory(ECG_HISTORY_RECORD); },
  readEcgHistory(option, readSingle = false) {
    if (['sdk-unavailable', 'unsupported'].includes(this.data.ecgHistoryStatus)) return;
    this.startHistoryRead(option, Number(this.data.ecgRecordId), readSingle);
  },
  readHistory() {
    const option = this.data.historyOptions[this.data.historyIndex];
    if (option?.id === 'ecg') return this.readEcgFromWatch();
    this.startHistoryRead(option, Number(this.data.historyRecordId));
  },
  startHistoryRead(option, dataId, readSingle = false) {
    if (!this.isCurrentSession() || !this.data.identityConfirmed || !this.data.authenticated || this.data.measuring || this.data.busy
        || this.data.pendingReading || this.data.pendingRaw) return;
    if (!option) return;
    if (this._sync?.blocked(option.id)) return this.setData({ message: '上次读取未完成，请断开手表并重连后再读。' });
    const selection = () => [this.data.captureTab, this.data.historyIndex, this.data.historyDay,
      this.data.manualHistoryIndex, this.data.historyRecordId, this.data.motionModule, this.data.ecgRecordId].join('/');
    const expected = selection();
    if (this._sync?.defer(this, () => {
      if (this.data.captureTab === 'history' && selection() === expected) this.startHistoryRead(option, dataId, readSingle);
    })) return;
    const history = createVeepooHistory();
    const command = history.start(option.id, this.data.historyDay, {
      dataType: this.data.manualHistoryIndex, dataId,
      module: this.data.motionModule + 1,
    });
    if (!command || typeof veepooFeature[command.manager] !== 'function') {
      return this.setData({ message: '请核对读取参数，或选择此 SDK 支持的数据项。' });
    }
    if (!this.freezeOwner(option.label)) return;
    this._history = history;
    this._historyId = option.id;
    this._readSingleEcgAfterLookup = readSingle;
    this.setData({ historyCount: 0, historyResult: '', showRawHistory: false });
    const timeoutMessage = option === ECG_HISTORY_IDS || option === ECG_HISTORY_RECORD
      ? '手表没有返回心电记录。请保持连接，并确认测量已在手表上保存后重试。'
      : undefined;
    this.beginCapture(option.label, 60000, timeoutMessage);
    try { veepooFeature[command.manager](command.args); }
    catch (_) { this.clearCapture(); this.setData({ message: '无法开始读取设备历史。' }); }
  },
  prepareRawUpload(route, kind, type, records, label) {
    const owner = this._operationOwner;
    if (!sameOwner(this, owner)) return this.setData({ message: '采集归属已变化，请重新选择患者和手表。' });
    const now = Date.now();
    const timestamp = callbackTimestamp(now);
    const payload = {
      hardware_id: owner.hardwareId,
      capture_id: route + '-' + owner.captureId,
      sdk_type: type,
    };
    if (route === 'ecg') {
      Object.assign(payload, { completed: true, measured_at: timestamp.localTimestamp, packets: records });
    } else {
      Object.assign(payload, { kind, read_at: timestamp.localTimestamp, records });
    }
    this._rawCapture = { route, payload };
    const watchTime = kind === 'ecgRecord' ? watchEcgTime(records[0]?.time) : '';
    const samples = route === 'ecg' ? records.reduce((n, packet) => n + packet.samples.length, 0)
      : (kind === 'ecgRecord' ? records[0].wavefrom.length : 0);
    const historical = this.data.captureTab === 'history';
    this.setData({ pendingOwner: owner, pendingRaw: { label, count: records.length, samples,
      watchRecordId: kind === 'ecgRecord' ? records[0].watch_record_id : '',
      timeLabel: watchTime ? '手表测量时间' : (historical ? '读取时间' : '测量时间'),
      time: watchTime || localRecordTime(timestamp.localTimestamp) }, pendingWaveformError: '', message: '' }, () => { this.previewPendingEcg(); this.armLeaveReminder(); });
  },
  previewPendingEcg() {
    const raw = this._rawCapture;
    if (!raw || !(this.data.pendingRaw?.samples > 1)) return;
    const live = raw.route === 'ecg';
    const samples = extractWaveformSamples(live ? raw.payload.packets : raw.payload.records, live ? 'samples' : 'wavefrom');
    const current = () => this.isCurrentSession() && this._rawCapture === raw && !!this.data.pendingRaw;
    if (current()) renderEcgWaveform(wx, 'pending-ecg-waveform', samples, current, () => {
      if (current()) this.setData({ pendingWaveformError: '波形预览暂时无法绘制，完整采样已保留。' });
    });
  },
  discardCapture() {
    captureDraft.clear();
    this._operationOwner = null;
    this._rawCapture = null;
    this.setData({ pendingReading: null, pendingRaw: null, pendingOwner: null, message: '', captureValue: '', waveformPacketCount: 0 }, () => this.armLeaveReminder());
  },
  confirmDiscardCapture() {
    if (this.data.busy || (!this.data.pendingReading && !this.data.pendingRaw)) return;
    showDecision(wx, this.data.theme, {
      title: '清除待上传数据？',
      content: '这次采集还未上传。清除后需要重新测量或读取。',
      destructive: true, confirmText: '清除',
      success: (result) => { if (result.confirm) this.discardCapture(); },
    });
  },
  onBindingConfirmChange(event) { this.setData({ confirmBinding: (event.detail.value || []).includes('confirmed') }); },
  bindConnectedDevice() {
    if (!this.data.loggedIn || !this.data.identityConfirmed) return this.setData({ message: '请先完成登录身份确认。' });
    const patient = this.data.patients[this.data.patientIndex];
    const hardwareId = this.data.hardwareId;
    if (!this.isCurrentSession() || !patient || this.data.devices.length || !this.data.authenticated || !hardwareId || !this.data.confirmBinding) return;
    return this.withBusy(async () => {
      const session = this._session;
      const model = watchModelFromAdvertisement(this.data.advertisedName);
      const payload = {
        device_type: '手环', name: /^veepoo/i.test(model) ? model : `Veepoo ${model}`, manufacturer: 'Veepoo',
        model, connection_type: 'bluetooth', settings: { claimed_hardware_id: hardwareId },
      };
      if (this.data.firmware) payload.firmware_version = this.data.firmware;
      if (this.data.user.role !== 'patient') payload.patient_id = idOf(patient);
      const device = await request('/devices/bind', { method: 'POST', data: payload,
        header: { 'content-type': 'application/json' } });
      if (!this.isCurrentSession(session)) return;
      const deviceId = idOf(device);
      if (!deviceId) throw new Error('设备已提交绑定，但服务器响应缺少设备编号。请刷新设备列表核对。');
      this.setData({ selectedDeviceId: deviceId, watchSuffix: this.deviceSuffix(device), devices: [device], deviceIndex: 0, needsHardwareConfirmation: false, confirmBinding: false,
        message: '手表已绑定，可以开始采集。' });
      this.startWatchSync();
    });
  },
  ...savingActions(api),
  disconnect(onClosed) {
    this._sync?.release(this);
    this.finishScan();
    this._connectionGeneration += 1;
    if (this._authTimer) clearTimeout(this._authTimer);
    if (this.data.measuring) this.stopMeasurement();
    veepooBle.veepooWeiXinSDKloseBluetoothAdapterManager(() => { if (typeof onClosed === 'function') onClosed(); });
    this.setData({ connected: false, authenticated: false, hardwareId: '', firmware: '', confirmBinding: false, measuring: false, bleStatus: '已断开' });
  },
});
