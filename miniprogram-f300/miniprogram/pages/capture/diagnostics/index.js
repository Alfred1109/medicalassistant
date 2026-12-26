const { getSession } = require('../../../services/api');
const { veepooBle, veepooFeature } = require('../../../libs/veepoo/index');
const { createEcgCapture } = require('../../../utils/veepooEcg');
const { availableMeasurements, getMeasurement, parseMeasurement, sendMeasurementCommand } = require('../../../utils/veepooMeasurements');

const staffRoles = ['admin', 'doctor', 'health_manager'];
const emptyConnection = {
  phase: 'idle', devices: [], deviceName: '', deviceSuffix: '', firmware: '',
  options: [], measurementIndex: 0, progress: 0, reading: '',
};
const unauthorised = '请使用已确认身份的工作人员账号打开设备测试。';

Page({
  data: { permitted: false, ...emptyConnection, message: '' },
  onLoad() {
    this._session = getSession();
    this._generation = 0;
    this._devices = new Map();
    this._features = {};
    const permitted = this.isAuthorised();
    this.setData({ permitted, message: permitted ? '' : unauthorised });
  },
  onShow() {
    if (typeof getApp === 'function') getApp()?.theme?.syncPageTheme?.(this);
    if (!this.isAuthorised()) this.resetConnection(unauthorised, false);
  },
  onHide() { this.resetConnection('', this.isAuthorised()); },
  onUnload() {
    this.resetConnection('', false);
    this._session = null;
  },
  isAuthorised() {
    return this._session?.identityConfirmed && staffRoles.includes(this._session.role)
      && getSession() === this._session;
  },
  isCurrent(generation) {
    if (generation !== this._generation) return false;
    if (this.isAuthorised()) return true;
    this.resetConnection(unauthorised, false);
    return false;
  },
  clearTimer() {
    clearTimeout(this._timer);
    this._timer = null;
  },
  resetConnection(message, permitted = true) {
    this._generation += 1;
    this.clearTimer();
    const entry = this._measurement;
    this._measurement = null;
    this._ecg?.cancel();
    this._ecg = null;
    this._devices?.clear();
    this._features = {};
    this._hardwareId = '';
    if (entry) {
      try { sendMeasurementCommand(veepooFeature, entry, false); } catch (_) { /* Close also stops transport. */ }
    }
    if (this._adapterStarted) {
      this._adapterStarted = false;
      veepooBle.veepooWeiXinSDKloseBluetoothAdapterManager(() => {});
    }
    this.setData({ ...emptyConnection, permitted, message });
  },
  scan() {
    if (!this.isAuthorised() || !['idle', 'found'].includes(this.data.phase)) return;
    const generation = ++this._generation;
    this._adapterStarted = true;
    this._devices.clear();
    this.setData({ ...emptyConnection, phase: 'scanning', message: '让手表靠近手机。' });
    this._timer = setTimeout(() => {
      if (!this.isCurrent(generation)) return;
      this.stopScan();
      this.setData({ phase: 'found', message: this.data.devices.length
        ? '请选择要测试的手表。' : '没有发现手表。请点亮手表、靠近手机后重试。' });
    }, 12000);
    veepooBle.veepooWeiXinSDKStartScanDeviceAndReceiveScanningDevice(results => {
      if (!this.isCurrent(generation) || this.data.phase !== 'scanning') return;
      if (results?.errCode) {
        this.resetConnection('请开启手机蓝牙并允许微信使用蓝牙，再试一次。');
        return;
      }
      for (const device of Array.isArray(results) ? results : [results]) {
        if (!device?.deviceId) continue;
        const previous = this._devices.get(device.deviceId);
        this._devices.set(device.deviceId, { ...previous, ...device });
      }
      const devices = [...this._devices.values()].map(device => ({
        id: device.deviceId, name: device.name || device.localName || '未命名手表',
        suffix: device.deviceId.slice(-8), rssi: device.RSSI,
      }));
      this.setData({ devices, message: devices.length ? '请选择要测试的手表。' : this.data.message });
    });
  },
  stopScan() {
    this.clearTimer();
    veepooBle.veepooWeiXinSDKStopSearchBleManager(() => {});
  },
  connect(event) {
    if (!this.isAuthorised() || !['scanning', 'found'].includes(this.data.phase)) return;
    const device = this._devices.get(event.currentTarget.dataset.id);
    if (!device) return;
    const generation = ++this._generation;
    if (this.data.phase === 'scanning') this.stopScan();
    this.setData({ phase: 'connecting', deviceName: device.name || device.localName || '手表',
      devices: [], message: '正在连接手表…' });
    this._timer = setTimeout(() => {
      if (this.isCurrent(generation)) this.resetConnection('连接或设备认证超时，请重试。');
    }, 25000);
    veepooBle.veepooWeiXinSDKBleConnectionServicesCharacteristicsNotifyManager(device, result => {
      if (!this.isCurrent(generation) || this.data.phase !== 'connecting') return;
      if (result?.connection === false || result?.errCode || /:fail\b/.test(result?.errMsg || '')) {
        this.resetConnection('未能连接手表。请确认手表没有连接其他手机后重试。');
        return;
      }
      // The SDK also emits intermediate BLE connection, service and characteristic results.
      if (result?.connection !== true) return;
      this.setData({ phase: 'verifying', message: '蓝牙已连接，正在校验设备。' });
      veepooBle.veepooWeiXinSDKNotifyMonitorValueChange(payload => {
        if (this.isCurrent(generation)) this.onSdkEvent(payload);
      });
      veepooBle.veepooWeiXinSDKBLEConnectionStateChangeManager(state => {
        if (this.isCurrent(generation) && (state?.connected === false || state?.connection === false)) {
          const resultAvailable = this.data.phase === 'result';
          const result = this.data.reading;
          this.resetConnection(resultAvailable ? '连接已断开。' : '连接中断，请重新连接后测试。');
          if (resultAvailable) this.setData({ reading: result });
        }
      });
      setTimeout(() => {
        if (this.isCurrent(generation) && this.data.phase === 'verifying') {
          try { veepooFeature.veepooBlePasswordCheckManager({ isPair: false }); }
          catch (_) { this.resetConnection('无法启动设备认证，请重新连接后重试。'); }
        }
      }, 500);
    });
  },
  onSdkEvent(event) {
    if (!event) return;
    if (event.name === '手环功能汇总' && event.FeatureType && typeof event.FeatureType === 'object') {
      for (const [key, value] of Object.entries(event.FeatureType)) {
        if (typeof value === 'number' && Number.isFinite(value)) this._features[key.trim()] = value;
      }
      if (['0', '1'].includes(event.FeatureType.ECGFunction)) this._features.ECGFunction = Number(event.FeatureType.ECGFunction);
      if (['ready', 'result'].includes(this.data.phase)) this.updateOptions();
      return;
    }
    if (Number(event.type) === 1 && this.data.phase === 'verifying') {
      const content = event.content || {};
      const hardwareId = String(content.VPDeviceMAC || '').trim();
      if (content.VPDeviceAck !== 'successfulVerification' || !hardwareId) {
        this.resetConnection('设备认证未通过，请确认选择了正确的手表后重试。');
        return;
      }
      this.clearTimer();
      this._hardwareId = hardwareId;
      this.setData({ phase: 'ready', deviceSuffix: hardwareId.slice(-8), firmware: content.VPDeviceVersion || '', message: '' });
      this.updateOptions();
      return;
    }
    if (this._measurement) this.consumeMeasurement(event);
  },
  updateOptions() {
    const options = availableMeasurements(this._features, veepooFeature);
    const selected = this.data.options[this.data.measurementIndex];
    const measurementIndex = Math.max(0, options.findIndex(option => option.id === selected?.id));
    this.setData({ options, measurementIndex });
  },
  selectMeasurement(event) {
    if (!this.isAuthorised() || !['ready', 'result'].includes(this.data.phase)) return;
    const measurementIndex = Number(event.detail.value);
    if (!this.data.options[measurementIndex]) return;
    this.setData({ measurementIndex, phase: 'ready', reading: '', progress: 0, message: '' });
  },
  startMeasurement() {
    if (!this.isAuthorised() || !['ready', 'result'].includes(this.data.phase)) return;
    const option = this.data.options[this.data.measurementIndex];
    const entry = getMeasurement(option?.id);
    if (!entry) return;
    this._measurement = entry;
    if (entry.mode === 'waveform') {
      this._ecg = createEcgCapture();
      this._ecg.begin();
    }
    this.setData({ phase: 'measuring', progress: 0, reading: '', message: '正在采集' + entry.label + '…' });
    const generation = this._generation;
    this._timer = setTimeout(() => {
      if (this.isCurrent(generation)) this.finishMeasurement('', '未能及时取得结果，请重试。');
    }, entry.mode === 'continuous' ? 60000 : 120000);
    try { sendMeasurementCommand(veepooFeature, entry, true); }
    catch (_) { this.finishMeasurement('', '无法启动这项采集，请重试。'); }
  },
  consumeMeasurement(event) {
    if (this._ecg) {
      const update = this._ecg.consume(event);
      if (!update) return;
      const { progress, waveformPackets, droppedWaveformPackets } = update.capture;
      this.setData({ progress });
      if (update.kind === 'failure') this.finishMeasurement('', '心电采集中断，请检查佩戴、电量和设备状态。');
      if (update.kind === 'complete') {
        if (!waveformPackets.length || droppedWaveformPackets) this.finishMeasurement('', '心电波形不完整，请重测。');
        else this.finishMeasurement('心电波形 · ' + waveformPackets.length + ' 个数据包');
      }
      return;
    }
    const result = parseMeasurement(this._measurement, event, this._hardwareId, Date.now());
    if (!result) return;
    if (result.failure) return this.finishMeasurement('', result.failure);
    if (result.progress != null) this.setData({ progress: result.progress,
      ...(result.message && { message: result.message }) });
    if (result.readings?.length) {
      return this.finishMeasurement(result.readings.map(row => row.value + ' ' + row.unit).join(' / '));
    }
    if (result.raw) this.finishMeasurement(this._measurement.label + ' · 已收到 ' + Object.keys(result.raw).length + ' 项数据');
  },
  finishMeasurement(reading, message = '') {
    this.clearTimer();
    const entry = this._measurement;
    this._measurement = null;
    this._ecg?.cancel();
    this._ecg = null;
    if (entry) {
      try { sendMeasurementCommand(veepooFeature, entry, false); } catch (_) { /* The result is already received. */ }
    }
    this.setData({ phase: reading ? 'result' : 'ready', progress: reading ? 100 : 0, reading, message });
  },
  stopMeasurement() {
    if (this.isAuthorised() && this.data.phase === 'measuring') this.finishMeasurement('', '本次测试已停止。');
  },
  disconnect() {
    this.resetConnection('蓝牙已断开。', this.isAuthorised());
  },
});
