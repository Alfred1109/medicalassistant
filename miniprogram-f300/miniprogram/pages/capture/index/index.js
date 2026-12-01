const { apiBaseUrl } = require('../../../config');
const { veepooBle, veepooFeature } = require('../../../libs/veepoo/index');
const { callbackTimestamp } = require('../../../utils/readings');
const { availableMeasurements, getMeasurement, sendMeasurementCommand, parseMeasurement } = require('../../../utils/veepooMeasurements');
const { createEcgCapture } = require('../../../utils/veepooEcg');
const { createVeepooHistory, canReadEcgHistory, isEcgRecordId } = require('../../../utils/veepooHistory');
const api = require('../../../services/api');
const captureDraft = require('../../../services/captureDraft');
const { request } = api;
const { getRoleHome } = require('../../../services/navigation');

function asArray(value) { return Array.isArray(value) ? value : (value && Array.isArray(value.items) ? value.items : []); }
function idOf(value) { return value ? String(value.id || value._id || value.patient_id || '') : ''; }
const ADMIN_PATIENT_PAGE_SIZE = 50;
const HISTORY_OPTIONS = [
  { id: 'daily', label: '日常数据' }, { id: 'sleep', label: '睡眠' },
  { id: 'steps', label: '步数' }, { id: 'stepActivity', label: '步数、距离和热量' },
  { id: 'battery', label: '手环电量' }, { id: 'ecg', label: '手表心电（ECG）' },
];
const MANUAL_HISTORY_LABELS = ['血压', '心率', '血糖', '压力', '血氧', '体温'];
const ECG_HISTORY_IDS = { id: 'ecgIds', label: '手表心电编号' };
const ECG_HISTORY_RECORD = { id: 'ecgRecord', label: '手表心电记录' };

Page({
  data: {
    user: {}, loggedIn: false, identityConfirmed: false, patients: [], patientIndex: -1, selectedPatientName: '请选择患者', adminPatientPage: 0, adminPatientHasNext: false,
    devices: [], deviceIndex: 0, selectedDeviceId: '',
    scanResults: [], scanning: false, connected: false, authenticated: false,
    bleStatus: '未连接', hardwareId: '', firmware: '', measuring: false,
    measurementOptions: [], measurementIndex: 0, captureProgress: 0, captureValue: '', waveformPacketCount: 0,
    historyOptions: HISTORY_OPTIONS, historyIndex: 0, historyDay: 0, historyCount: 0,
    historyDays: ['今天', '昨天', '前天'], manualHistoryLabels: MANUAL_HISTORY_LABELS, manualHistoryIndex: 0,
    historyRecordId: '', motionModule: 0, motionModules: ['第一组', '第二组', '第三组'],
    ecgHistoryStatus: 'unknown', ecgLiveAvailable: false, ecgRecordId: '', ecgRecordIds: [],
    ecgListLoaded: false, ecgAdvanced: false, ecgMode: 'history',
    confirmUpload: false, confirmBinding: false, pendingReading: null, pendingRaw: null,
    historyResult: '', showRawHistory: false, recentReadings: [], ecgReceipt: null, busy: false, message: '', captureTab: 'measure',
  },
  _scanGeneration: 0, _scanTimer: null, _captureStartedAt: 0, _captureTimer: null,
  _measurement: null, _lastReadings: null, _ecg: null, _history: null, _features: null, _rawCapture: null,
  _connectionGeneration: 0, _deviceListGeneration: 0, _authTimer: null,
  _session: null,

  async onLoad(query = {}) {
    if (!apiBaseUrl) return this.setData({ message: '需配置公开 HTTPS API 地址后才能连接系统。' });
    const session = api.getSession();
    if (!session || !session.identityConfirmed || !session.user) {
      this.setData({ message: '登录状态已失效，请返回登录页面。' });
      return;
    }
    captureDraft.beginCaptureSession();
    this._session = session;
    const savedDraft = captureDraft.get();
    const resume = savedDraft && savedDraft.actorId === idOf(session.user) && savedDraft.role === session.role ? savedDraft : null;
    if (!resume && savedDraft) captureDraft.clear();
    this.setData({
      user: session.user, loggedIn: true, identityConfirmed: true, message: '',
      captureTab: query.intent === 'ecg-history' ? 'ecg' : (query.view === 'saved' ? 'saved' : 'measure'),
    });
    await this.withBusy(() => this.loadPatientsAndDevices());
    if (!this.isCurrentSession(session)) return;
    const patientId = String(query.patientId || (resume && resume.patientId) || '');
    let requestedIndex = patientId
      ? this.data.patients.findIndex(patient => idOf(patient) === patientId)
      : (session.role === 'patient' ? this.data.patients.findIndex(patient => idOf(patient) === idOf(session.user)) : -1);
    if (patientId && requestedIndex < 0) {
      const resolved = await this.withBusy(() => this.resolveRequestedPatient(patientId, session));
      if (!this.isCurrentSession(session)) return;
      if (resolved) requestedIndex = this.data.patients.findIndex(patient => idOf(patient) === patientId);
    }
    if (patientId && requestedIndex < 0) this.setData({ message: '当前账号无权访问该患者，或患者未在可选列表中。请从患者列表重新选择。' });
    if (requestedIndex >= 0 && requestedIndex < this.data.patients.length) {
      this.selectPatient(requestedIndex);
      await this.withBusy(() => this.loadDevices());
      if (resume && resume.deviceId && this.data.devices.some(device => idOf(device) === resume.deviceId)) {
        const deviceIndex = this.data.devices.findIndex(device => idOf(device) === resume.deviceId);
        this.setData({ deviceIndex, selectedDeviceId: idOf(this.data.devices[deviceIndex]) });
      }
      if (resume && this.data.selectedDeviceId === resume.deviceId
          && idOf(this.data.patients[this.data.patientIndex]) === resume.patientId) {
        this._rawCapture = resume.rawCapture;
        this.setData({ pendingReading: resume.pendingReading, pendingRaw: resume.pendingRaw,
          confirmUpload: resume.confirmUpload });
      }
    }
  },
  onShow() {
    if (this._session && !this.isCurrentSession(this._session)) this.expireSession();
  },
  onUnload() {
    this._connectionGeneration += 1;
    this._deviceListGeneration += 1;
    if (this.data.measuring) this.stopMeasurement();
    this.finishScan();
    if (this._authTimer) clearTimeout(this._authTimer);
    if (this.data.connected) veepooBle.veepooWeiXinSDKloseBluetoothAdapterManager(() => {});
    if (captureDraft.canPersist() && (this.data.pendingReading || this.data.pendingRaw)) {
      captureDraft.set({
        actorId: idOf(this.data.user), role: this.data.user.role, patientId: idOf(this.data.patients[this.data.patientIndex]),
        deviceId: this.data.selectedDeviceId, pendingReading: this.data.pendingReading,
        pendingRaw: this.data.pendingRaw, rawCapture: this._rawCapture,
        confirmUpload: this.data.confirmUpload,
      });
    } else if (captureDraft.get() && captureDraft.get().actorId === idOf(this.data.user)) {
      captureDraft.clear();
    }
  },
  async withBusy(action) {
    if (this.data.busy) return;
    this.setData({ busy: true, message: '' });
    try { return await action(); }
    catch (error) {
      if (error.statusCode === 401) this.expireSession();
      else this.setData({ message: error.message || '操作失败。' });
    } finally { this.setData({ busy: false }); }
  },
  isCurrentSession(session = this._session) { return !!session && api.getSession() === session; },
  expireSession() {
    this._connectionGeneration += 1;
    this._deviceListGeneration += 1;
    if (this.data.measuring) this.stopMeasurement();
    this.finishScan();
    if (this.data.connected) veepooBle.veepooWeiXinSDKloseBluetoothAdapterManager(() => {});
    this.setData({ connected: false, authenticated: false, scanning: false, bleStatus: '登录已失效',
      message: '登录状态已变化。待确认上传数据会保留在本次小程序会话中，请重新登录后继续。' });
    wx.reLaunch({ url: '/pages/index/index' });
  },
  goBack() {
    if (this.data.measuring || this.data.busy) return;
    const pages = getCurrentPages();
    if (pages.length > 1) return wx.navigateBack();
    const home = getRoleHome(this.data.user.role);
    if (home && home !== '/pages/index/index') wx.reLaunch({ url: home });
  },
  changeAdminPatientPage(event) {
    if (this.data.busy || this.data.measuring || this.data.pendingReading || this.data.pendingRaw) return;
    const page = this.data.adminPatientPage + Number(event.currentTarget.dataset.step);
    if (page < 0 || (page > this.data.adminPatientPage && !this.data.adminPatientHasNext)) return;
    return this.withBusy(() => this.loadAdminPatients(page));
  },
  setCaptureTab(event) {
    const tab = event.currentTarget.dataset.tab;
    if (this.data.measuring || this.data.busy) return;
    if (['measure', 'ecg', 'history', 'saved'].includes(tab)) this.setData({ captureTab: tab });
    if (tab === 'ecg') this.loadEcgIdsOnConnect();
    if (tab === 'saved' && this.data.selectedDeviceId) return this.loadRecentReadings(this.data.selectedDeviceId, { preserveMessage: true });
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
  async loadAdminPatients(page) {
    const session = api.getSession();
    if (!session || session.role !== 'admin' || !this.data.identityConfirmed) return;
    const rows = asArray(await request(`/admin/clinical-patients?skip=${page * ADMIN_PATIENT_PAGE_SIZE}&limit=${ADMIN_PATIENT_PAGE_SIZE + 1}`));
    if (api.getSession() !== session) return;
    this.selectPatient(-1);
    this.setData({ patients: rows.slice(0, ADMIN_PATIENT_PAGE_SIZE)
      .filter(patient => patient.status !== '停用')
      .map(patient => ({ id: idOf(patient), name: patient.name || patient.email || idOf(patient) })),
    patientIndex: -1, selectedPatientName: '请选择患者', adminPatientPage: page,
    adminPatientHasNext: rows.length > ADMIN_PATIENT_PAGE_SIZE });
  },
  async resolveRequestedPatient(patientId, session) {
    if (!this.isCurrentSession(session)) return false;
    let patient = null;
    if (session.role === 'admin') {
      const rows = asArray(await request(`/admin/clinical-patients?q=${encodeURIComponent(patientId)}&skip=0&limit=20`));
      if (!this.isCurrentSession(session)) return false;
      patient = rows.find(row => idOf(row) === patientId && row.status !== '停用');
    } else if (session.role === 'doctor' || session.role === 'health_manager') {
      const prefix = session.role === 'doctor' ? '/doctors' : '/health-managers';
      const record = await request(`${prefix}/health-records/${encodeURIComponent(patientId)}`);
      if (!this.isCurrentSession(session)) return false;
      if (typeof record?.name === 'string' && record.name.trim()) patient = { id: patientId, name: record.name };
    }
    if (!patient || idOf(patient) !== patientId || !this.isCurrentSession(session)) return false;
    const normalized = { ...patient, id: patientId, name: patient.name || patient.full_name || patient.email || patientId };
    this.setData({ patients: [normalized, ...this.data.patients.filter(row => idOf(row) !== patientId)] });
    return true;
  },
  async loadPatientsAndDevices() {
    if (!this.data.loggedIn || !this.data.identityConfirmed) throw new Error('请先完成登录身份确认。');
    const session = this._session;
    if (!this.isCurrentSession(session)) return;
    if (this.data.patients.length) this.selectPatient(-1);
    const { user } = this.data;
    if (user.role === 'patient') {
      const self = await request('/users/me');
      if (!this.isCurrentSession(session)) return;
      const patient = { ...self, id: idOf(self), name: self.name || self.email };
      this.setData({ patients: [patient], patientIndex: 0, selectedPatientName: patient.name });
    } else if (user.role === 'doctor') {
      const patients = asArray(await request('/doctors/patients?limit=100'));
      if (!this.isCurrentSession(session)) return;
      const normalized = patients.map((p) => ({ ...p, id: idOf(p), name: p.name || p.full_name || p.email || idOf(p) }));
      this.setData({ patients: normalized, patientIndex: -1, selectedPatientName: '请选择患者' });
    } else if (user.role === 'health_manager') {
      const patients = asArray(await request('/health-managers/patients?limit=100'));
      if (!this.isCurrentSession(session)) return;
      const normalized = patients.map((p) => ({ ...p, id: idOf(p), name: p.name || p.full_name || p.email || idOf(p) }));
      this.setData({ patients: normalized, patientIndex: -1, selectedPatientName: '请选择患者' });
    } else if (user.role === 'admin') {
      await this.loadAdminPatients(this.data.adminPatientPage);
      return;
    } else {
      this.setData({ patients: [], message: '当前账号角色不能从本原型选择患者。' });
      return;
    }
  },
  async loadDevices() {
    if (!this.data.loggedIn || !this.data.identityConfirmed) throw new Error('请先完成登录身份确认。');
    const patient = this.data.patients[this.data.patientIndex];
    if (!patient) return;
    const generation = ++this._deviceListGeneration;
    const session = this._session;
    const { user } = this.data;
    const query = user.role === 'patient' ? '' : `?patient_id=${encodeURIComponent(idOf(patient))}`;
    const devices = asArray(await request(`/devices/${query}`));
    if (generation !== this._deviceListGeneration || !this.isCurrentSession(session)) return;
    const eligible = devices.filter((device) => String(device.model || '').toLowerCase().includes('f300') && device.status !== 'deleted');
    this.setData({ devices: eligible, deviceIndex: 0, selectedDeviceId: idOf(eligible[0]), pendingReading: null, pendingRaw: null, ecgReceipt: null, historyResult: '', recentReadings: [], confirmUpload: false,
      message: eligible.length ? '' : '该患者没有已登记的 F300。请先在系统设备管理中登记并绑定 F300。' });
    if (eligible.length) await this.loadRecentReadings(idOf(eligible[0]));
  },
  refreshDevices() {
    if (this.data.measuring || this.data.pendingReading || this.data.pendingRaw) return;
    return this.withBusy(() => this.loadDevices());
  },
  refreshPatients() { return this.withBusy(() => this.loadPatientsAndDevices()); },
  async loadRecentReadings(deviceId, { preserveMessage = false } = {}) {
    if (!deviceId) return;
    try {
      const session = this._session;
      const records = asArray(await request(`/devices/${encodeURIComponent(deviceId)}/data?limit=20`));
      if (this.data.selectedDeviceId !== deviceId || !this.isCurrentSession(session)) return;
      this.setData({ savedReadingsError: '', recentReadings: records.map((record) => {
        if (record.data_type === 'ecg_waveform' || record.metadata?.kind === 'ecgRecord') {
          return { id: idOf(record), data_type: '心电（ECG）', value: '已保存', timestamp: record.timestamp };
        }
        if (record.data_type === 'veepoo_history') {
          return { id: idOf(record), data_type: '手表历史', value: '已保存', timestamp: record.timestamp };
        }
        return record;
      }) });
    } catch (error) {
      if (this.data.selectedDeviceId === deviceId && this.isCurrentSession()) {
        this.setData({ recentReadings: [], savedReadingsError: error.message || '无法读取设备记录。',
          ...(!preserveMessage && { message: error.message || '无法读取设备记录。' }) });
      }
    }
  },
  async onPatientChange(event) {
    if (this.data.busy || this.data.measuring || this.data.pendingReading || this.data.pendingRaw) return;
    const index = Number(event.detail.value);
    this.selectPatient(idOf(this.data.patients[index]) ? index : -1);
    await this.withBusy(() => this.loadDevices());
  },
  selectPatient(patientIndex) {
    this._rawCapture = null;
    this._connectionGeneration += 1;
    this._deviceListGeneration += 1;
    if (this._authTimer) clearTimeout(this._authTimer);
    if (this.data.measuring) this.stopMeasurement();
    this.finishScan();
    if (this.data.connected) veepooBle.veepooWeiXinSDKloseBluetoothAdapterManager(() => {});
    this.setData({ message: '', patientIndex, selectedPatientName: patientIndex >= 0 ? (this.data.patients[patientIndex].name || '患者') : '请选择患者',
      devices: [], selectedDeviceId: '', pendingReading: null, pendingRaw: null, ecgReceipt: null, historyResult: '', recentReadings: [],
      confirmUpload: false, confirmBinding: false, scanning: false, scanResults: [], connected: false,
      authenticated: false, hardwareId: '', firmware: '', captureValue: '', measuring: false, bleStatus: '未连接',
      ecgHistoryStatus: 'unknown', ecgLiveAvailable: false, ecgRecordId: '', ecgRecordIds: [], ecgListLoaded: false, ecgAdvanced: false });
  },
  onDeviceChange(event) {
    if (this.data.busy || this.data.measuring || this.data.pendingReading || this.data.pendingRaw) return;
    this._rawCapture = null;
    this._connectionGeneration += 1;
    if (this._authTimer) clearTimeout(this._authTimer);
    if (this.data.measuring) this.stopMeasurement();
    if (this.data.connected) veepooBle.veepooWeiXinSDKloseBluetoothAdapterManager(() => {});
    const deviceIndex = Number(event.detail.value);
    const device = this.data.devices[deviceIndex];
    this.setData({ message: '', deviceIndex, selectedDeviceId: idOf(device), pendingReading: null, pendingRaw: null, ecgReceipt: null, historyResult: '', recentReadings: [], confirmUpload: false,
      hardwareId: '', firmware: '', connected: false, authenticated: false, bleStatus: '未连接',
      ecgHistoryStatus: 'unknown', ecgLiveAvailable: false, ecgRecordId: '', ecgRecordIds: [], ecgListLoaded: false, ecgAdvanced: false });
    this.loadRecentReadings(idOf(device));
  },
  async onPullDownRefresh() {
    try {
      if (this.data.measuring || this.data.pendingReading || this.data.pendingRaw) return;
      if (this.data.patients[this.data.patientIndex]) await this.refreshDevices();
      else await this.refreshPatients();
    } finally { wx.stopPullDownRefresh(); }
  },
  scan() {
    if (this.data.scanning || this.data.busy || this.data.measuring) return;
    if (!this.data.loggedIn || !this.data.identityConfirmed) return this.setData({ message: '请先完成登录身份确认。' });
    if (!this.data.patients[this.data.patientIndex]) return this.setData({ message: '请先选择一个有权访问的患者。' });
    this.setData({ scanning: true, scanResults: [], message: '正在扫描。请让手环靠近手机。' });
    const generation = ++this._scanGeneration;
    veepooBle.veepooWeiXinSDKStartScanDeviceAndReceiveScanningDevice((results) => {
      if (!this.data.scanning || generation !== this._scanGeneration) return;
      if (results && results.errCode) {
        this.finishScan();
        return this.setData({ bleStatus: '蓝牙不可用', message: '请开启手机蓝牙并允许微信使用蓝牙，再重试。' });
      }
      const incoming = Array.isArray(results) ? results : [results];
      const existing = this.data.scanResults.slice();
      incoming.filter(Boolean).forEach((item) => {
        const index = existing.findIndex((old) => old.deviceId === item.deviceId);
        if (index >= 0) existing[index] = { ...existing[index], ...item };
        else existing.push(item);
      });
      this.setData({ scanResults: existing, message: existing.length ? '请选择实体 F300。请核对型号后再连接。' : this.data.message });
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
    if (this.data.busy || this.data.measuring || this.data.bleStatus === '连接中') return;
    const deviceId = event.currentTarget.dataset.deviceid;
    const device = this.data.scanResults.find((item) => item.deviceId === deviceId);
    if (!device) return;
    const generation = ++this._connectionGeneration;
    this.finishScan();
    if (this.data.measuring) this.stopMeasurement();
    this._features = {};
    this.setData({ scanning: false, connected: false, authenticated: false, hardwareId: '', firmware: '',
      measurementOptions: [], measurementIndex: 0, historyOptions: HISTORY_OPTIONS, historyIndex: 0,
      ecgHistoryStatus: 'unknown', ecgLiveAvailable: false, ecgRecordId: '', ecgRecordIds: [], ecgListLoaded: false, ecgAdvanced: false,
      bleStatus: '连接中', message: '' });
    veepooBle.veepooWeiXinSDKBleConnectionServicesCharacteristicsNotifyManager(device, (result) => {
      if (generation !== this._connectionGeneration) {
        if (result && result.connection) veepooBle.veepooWeiXinSDKloseBluetoothAdapterManager(() => {});
        return;
      }
      if (!result || !result.connection) {
        this.setData({ bleStatus: '连接失败', message: (result && result.errMsg) || '未能建立手环连接。' });
        return;
      }
      this.setData({ connected: true, bleStatus: '已连接，验证设备中…' });
      veepooBle.veepooWeiXinSDKNotifyMonitorValueChange((payload) => {
        if (generation === this._connectionGeneration) this.onSdkEvent(payload);
      });
      veepooBle.veepooWeiXinSDKBLEConnectionStateChangeManager((state) => {
        if (generation !== this._connectionGeneration) return;
        if (state && (state.connected === false || state.connection === false)) {
          this.clearCapture();
          this.setData({ connected: false, authenticated: false, bleStatus: '连接已断开' });
        }
      });
      this._authTimer = setTimeout(() => {
        if (generation === this._connectionGeneration) veepooFeature.veepooBlePasswordCheckManager({ isPair: false });
      }, 500);
    });
  },
  refreshCaptureOptions() {
    const features = this._features || {};
    const options = availableMeasurements(features, veepooFeature);
    const ecgLiveAvailable = options.some((entry) => entry.id === 'ecg');
    if (!ecgLiveAvailable) options.push({ id: 'ecg', label: getMeasurement('ecg').label });
    const selected = this.data.measurementOptions[this.data.measurementIndex];
    const index = selected ? options.findIndex((entry) => entry.id === selected.id) : 0;
    const historyOptions = HISTORY_OPTIONS.filter((entry) => entry.id !== 'sleep' || features.sleepFlagBitType !== 2);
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
    let ecgHistoryStatus = 'unknown';
    if (!canReadEcgHistory(veepooFeature)) ecgHistoryStatus = 'sdk-unavailable';
    else if (features.ECGFunction !== undefined) ecgHistoryStatus = features.ECGFunction === 1 ? 'supported' : 'unsupported';
    this.setData({ measurementOptions: options, measurementIndex: Math.max(0, index), historyOptions,
      historyIndex: Math.max(0, historyOptions.findIndex((entry) => entry.id === selectedHistory?.id)),
      ecgHistoryStatus, ecgLiveAvailable });
    this.loadEcgIdsOnConnect();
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
      if (verified && mac) {
        this.setData({ authenticated: true, hardwareId: mac, firmware: String(content.VPDeviceVersion || ''), bleStatus: '已连接并通过设备认证', message: '' });
        this.refreshCaptureOptions();
      } else if (verified && !mac) {
        this.setData({ authenticated: false, hardwareId: '', firmware: '', bleStatus: '设备标识缺失', message: 'SDK 未返回设备 MAC，无法匹配系统设备。' });
      } else {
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
          this.setData({ ecgRecordIds: ids, ecgRecordId: ids.length === 1 ? String(ids[0]) : '', ecgListLoaded: true,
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
    if (result.progress !== null) this.setData({ captureProgress: result.progress });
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
    const option = this.data.measurementOptions[measurementIndex];
    if (!option) return;
    if (option.id === 'ecg') return this.openEcgMode('live');
    this.setData({ measurementIndex, captureValue: '', captureProgress: 0, waveformPacketCount: 0 });
  },
  startLiveEcg() {
    if (this.data.ecgLiveAvailable) this.beginMeasurement(getMeasurement('ecg'));
  },
  startMeasurement() {
    const option = this.data.measurementOptions[this.data.measurementIndex];
    if (option?.id === 'ecg') return this.openEcgMode('live');
    if (option) this.beginMeasurement(getMeasurement(option.id));
  },
  beginMeasurement(entry) {
    if (!this.isCurrentSession() || !this.data.identityConfirmed || !this.data.authenticated || this.data.measuring || this.data.busy
        || this.data.pendingReading || this.data.pendingRaw) return;
    if (!entry) return;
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
    this.clearCapture();
    if (entry && this.data.connected) {
      try { sendMeasurementCommand(veepooFeature, entry, false); } catch (_) {}
    }
    if (keepReading && readings && readings.length) {
      this.setData({ pendingReading: { ...readings[0], readings, captureHardwareId: this.data.hardwareId },
        confirmUpload: false, message: '测量已结束。请核对患者和读数后上传。' });
    } else if (keepReading) {
      this.setData({ message: '采集已结束，未取得完整结果。' });
    }
  },
  beginCapture(label, duration) {
    this._captureStartedAt = Date.now();
    this._lastReadings = null;
    this.setData({ measuring: true, captureProgress: 0, captureValue: '', waveformPacketCount: 0,
      message: '正在采集' + label + '…' });
    this._captureTimer = setTimeout(() => {
      const ecgHistory = this._history && this.data.captureTab === 'ecg';
      this.stopMeasurement(!ecgHistory);
      if (ecgHistory) this.setData({ message: '手表没有返回心电记录。请保持连接，并确认测量已在手表上保存后重试。' });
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
    this._readSingleEcgAfterLookup = false;
    this.setData({ measuring: false });
  },
  setHistoryKind(event) {
    if (this.data.busy || this.data.measuring || this.data.pendingReading || this.data.pendingRaw) return;
    const historyIndex = Number(event.detail.value);
    const option = this.data.historyOptions[historyIndex];
    if (!option) return;
    if (option.id === 'ecg') return this.openEcgMode('history');
    this.setData({ historyIndex });
  },
  setHistoryDay(event) { this.setData({ historyDay: Number(event.detail.value) }); },
  setManualHistoryKind(event) { this.setData({ manualHistoryIndex: Number(event.detail.value) }); },
  setHistoryRecordId(event) { this.setData({ historyRecordId: event.detail.value }); },
  setMotionModule(event) { this.setData({ motionModule: Number(event.detail.value) }); },
  setEcgMode(event) {
    this.openEcgMode(event.currentTarget.dataset.mode);
  },
  openEcgMode(mode) {
    if (this.data.busy || this.data.measuring || this.data.pendingRaw || this.data.pendingReading) return;
    if (!['history', 'live'].includes(mode)) return;
    this.setData({ captureTab: 'ecg', ecgMode: mode });
    if (mode === 'history') this.loadEcgIdsOnConnect();
  },
  toggleEcgAdvanced() { this.setData({ ecgAdvanced: !this.data.ecgAdvanced }); },
  setEcgRecordId(event) { this.setData({ ecgRecordId: event.detail.value }); },
  selectEcgRecord(event) {
    const id = Number(event.currentTarget.dataset.id);
    if (this.data.ecgRecordIds.includes(id)) this.setData({ ecgRecordId: String(id) });
  },
  loadEcgIdsOnConnect() {
    const { captureTab, ecgMode, ecgListLoaded, ecgHistoryStatus } = this.data;
    if (captureTab === 'ecg' && ecgMode === 'history' && !ecgListLoaded && ecgHistoryStatus === 'supported') this.readEcgIds();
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
    this.startHistoryRead(this.data.historyOptions[this.data.historyIndex], Number(this.data.historyRecordId));
  },
  startHistoryRead(option, dataId, readSingle = false) {
    if (!this.isCurrentSession() || !this.data.identityConfirmed || !this.data.authenticated || this.data.measuring || this.data.busy
        || this.data.pendingReading || this.data.pendingRaw) return;
    if (!option) return;
    const history = createVeepooHistory();
    const command = history.start(option.id, this.data.historyDay, {
      dataType: this.data.manualHistoryIndex, dataId,
      module: this.data.motionModule + 1,
    });
    if (!command || typeof veepooFeature[command.manager] !== 'function') {
      return this.setData({ message: '请核对读取参数，或选择此 SDK 支持的数据项。' });
    }
    this._history = history;
    this._readSingleEcgAfterLookup = readSingle;
    this.setData({ historyCount: 0, historyResult: '', showRawHistory: false });
    this.beginCapture(option.label, 60000);
    try { veepooFeature[command.manager](command.args); }
    catch (_) { this.clearCapture(); this.setData({ message: '无法开始读取设备历史。' }); }
  },
  prepareRawUpload(route, kind, type, records, label) {
    const now = Date.now();
    const timestamp = callbackTimestamp(now);
    const payload = {
      hardware_id: this.data.hardwareId,
      capture_id: route + '-' + this._captureStartedAt + '-' + now,
      sdk_type: type,
    };
    if (route === 'ecg') {
      Object.assign(payload, { completed: true, measured_at: timestamp.localTimestamp, packets: records });
    } else {
      Object.assign(payload, { kind, read_at: timestamp.localTimestamp, records });
    }
    this._rawCapture = { route, payload };
    this.setData({ pendingRaw: { label, count: records.length }, confirmUpload: false,
      message: label + '采集完成。请核对患者后上传。' });
  },
  discardCapture() {
    this._rawCapture = null;
    this.setData({ pendingReading: null, pendingRaw: null, confirmUpload: false, captureValue: '', waveformPacketCount: 0 });
  },
  confirmDiscardCapture() {
    if (this.data.busy || (!this.data.pendingReading && !this.data.pendingRaw)) return;
    wx.showModal({
      title: '清除待上传数据？',
      content: '这次采集还未上传。清除后需要重新测量或读取。',
      confirmText: '清除',
      confirmColor: '#a12232',
      success: (result) => { if (result.confirm) this.discardCapture(); },
    });
  },
  onConfirmChange(event) { this.setData({ confirmUpload: (event.detail.value || []).includes('confirmed') }); },
  onBindingConfirmChange(event) { this.setData({ confirmBinding: (event.detail.value || []).includes('confirmed') }); },
  bindConnectedDevice() {
    if (!this.data.loggedIn || !this.data.identityConfirmed) return this.setData({ message: '请先完成登录身份确认。' });
    const patient = this.data.patients[this.data.patientIndex];
    const hardwareId = this.data.hardwareId;
    if (!patient || !this.data.authenticated || !hardwareId || !this.data.confirmBinding) return;
    this.withBusy(async () => {
      const session = this._session;
      const payload = {
        device_type: '手环', name: 'Veepoo F300', manufacturer: 'Veepoo',
        model: 'F300', connection_type: 'bluetooth', settings: { claimed_hardware_id: hardwareId },
      };
      if (this.data.user.role !== 'patient') payload.patient_id = idOf(patient);
      const device = await request('/devices/bind', { method: 'POST', data: payload,
        header: { 'content-type': 'application/json' } });
      if (!this.isCurrentSession(session)) return;
      const deviceId = idOf(device);
      if (!deviceId) throw new Error('设备已提交绑定，但服务器响应缺少设备编号。请刷新设备列表核对。');
      this.setData({ selectedDeviceId: deviceId, devices: [device], deviceIndex: 0, confirmBinding: false,
        message: 'F300 已登记到所选患者。后端首次上传时还会核对并固定手环 MAC。' });
    });
  },
  async uploadReading() {
    if (!this.data.loggedIn || !this.data.identityConfirmed) return this.setData({ message: '请先完成登录身份确认。' });
    const { pendingReading, pendingRaw, selectedDeviceId, hardwareId } = this.data;
    const rawCapture = pendingRaw ? this._rawCapture : null;
    if ((!pendingReading && !rawCapture) || !selectedDeviceId || !hardwareId || !this.data.confirmUpload || !this.data.authenticated) return;
    const capturedHardwareId = rawCapture ? rawCapture.payload.hardware_id : pendingReading.captureHardwareId;
    if (capturedHardwareId && capturedHardwareId !== hardwareId) {
      return this.setData({ message: '请重连采集这条数据的手环后再上传。' });
    }
    const shouldOpenEcg = await this.withBusy(async () => {
      const session = this._session;
      if (rawCapture) {
        const receipt = await request(`/devices/${encodeURIComponent(selectedDeviceId)}/veepoo/${rawCapture.route}`, {
          method: 'POST', data: rawCapture.payload, header: { 'content-type': 'application/json' },
        });
        if (!this.isCurrentSession(session)) return;
        if (!receipt || !['stored', 'duplicate'].includes(receipt.action)
            || receipt.capture_id !== rawCapture.payload.capture_id) {
          return this.setData({ message: '服务器未确认保存，待上传数据仍保留在当前页。' });
        }
        this._rawCapture = null;
        const saved = receipt.action === 'duplicate' ? '此前已保存' : '已保存';
        const completedAt = rawCapture.payload.measured_at || rawCapture.payload.read_at;
        const timeLabel = rawCapture.payload.measured_at ? '采集时间' : '读取时间';
        const isEcg = rawCapture.route === 'ecg' || rawCapture.payload.kind === 'ecgRecord';
        this.setData({ pendingRaw: null, confirmUpload: false,
          ecgReceipt: isEcg ? { deviceId: selectedDeviceId, captureId: receipt.capture_id } : null,
          message: `${pendingRaw.label}${saved}。采集编号 ${receipt.capture_id}，${timeLabel} ${completedAt}。` });
        if (this.data.captureTab === 'saved') await this.loadRecentReadings(selectedDeviceId, { preserveMessage: true });
        return isEcg && this.data.captureTab === 'ecg';
      }
      const payload = { hardware_id: hardwareId, readings: pendingReading.readings || [pendingReading] };
      const result = await request(`/devices/${encodeURIComponent(selectedDeviceId)}/veepoo/readings`, { method: 'POST', data: payload,
        header: { 'content-type': 'application/json' } });
      if (!this.isCurrentSession(session)) return;
      const byFrame = new Map();
      const outcomes = result && Array.isArray(result.readings) ? result.readings : null;
      const frameRejections = result && Array.isArray(result.rejected) ? result.rejected : null;
      let receiptIsComplete = !!result && result.success === true && outcomes && frameRejections;
      if (receiptIsComplete) {
        for (const outcome of outcomes) {
          const index = outcome && outcome.frame_index;
          if (!Number.isInteger(index) || index < 0 || index >= payload.readings.length
              || byFrame.has(index) || !['written', 'duplicate', 'rejected'].includes(outcome.action)) {
            receiptIsComplete = false;
            break;
          }
          byFrame.set(index, outcome.action);
        }
      }
      if (receiptIsComplete) {
        for (const rejection of frameRejections) {
          const index = rejection && rejection.frame_index;
          if (!Number.isInteger(index) || index < 0 || index >= payload.readings.length
              || (byFrame.has(index) && byFrame.get(index) !== 'rejected')) {
            receiptIsComplete = false;
            break;
          }
          byFrame.set(index, 'rejected');
        }
      }
      if (receiptIsComplete && byFrame.size !== payload.readings.length) receiptIsComplete = false;

      const countsMatch = receiptIsComplete
        && Number(result.accepted_count) === [...byFrame.values()].filter(action => action === 'written').length
        && Number(result.duplicate_count) === [...byFrame.values()].filter(action => action === 'duplicate').length
        && Number(result.rejected_count) === [...byFrame.values()].filter(action => action === 'rejected').length;
      if (!countsMatch) {
        this.setData({ message: '服务器返回的逐条结果无法与本次读数可靠对应。原待上传数据已完整保留，请核对设备记录后重试。' });
        return;
      }
      const rejectedIndexes = [...byFrame.entries()].filter(([, action]) => action === 'rejected').map(([index]) => index);
      const accepted = Number(result.accepted_count);
      const duplicate = Number(result.duplicate_count);
      const statusWarning = result.device_status_updated === false ? '设备连接状态未刷新。' : '';
      if (rejectedIndexes.length) {
        const remaining = rejectedIndexes.map(index => payload.readings[index]);
        const reason = frameRejections.map(item => item.error || item.reason || item.message).filter(Boolean).join('；');
        this.setData({ pendingReading: { ...remaining[0], readings: remaining,
          captureHardwareId: pendingReading.captureHardwareId }, confirmUpload: false,
          message: `已确认 ${accepted + duplicate} 条；${remaining.length} 条被拒绝并保留待处理${reason ? `：${reason}` : ''}。重新确认后只会重试这些记录。${statusWarning}` });
      } else {
        this.setData({ pendingReading: null, confirmUpload: false,
          message: (accepted > 0 ? `上传完成：服务器接收 ${accepted} 条读数。` : `这条读数此前已上传：重复 ${duplicate} 条，本地待上传记录已清除。`) + statusWarning });
      }
      await this.loadRecentReadings(selectedDeviceId);
    });
    if (shouldOpenEcg) this.openEcgArchive({ currentTarget: { dataset: { receipt: true } } });
  },
  disconnect() {
    this._connectionGeneration += 1;
    if (this._authTimer) clearTimeout(this._authTimer);
    if (this.data.measuring) this.stopMeasurement();
    veepooBle.veepooWeiXinSDKloseBluetoothAdapterManager(() => this.setData({ connected: false, authenticated: false, bleStatus: '已断开' }));
    this.setData({ connected: false, authenticated: false, measuring: false, bleStatus: '已断开' });
  },
});
