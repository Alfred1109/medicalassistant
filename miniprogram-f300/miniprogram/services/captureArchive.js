const { localRecordTime } = require('../utils/recordTime');
const { getMeasurement } = require('../utils/veepooMeasurements');
const { watchEcgTime } = require('../utils/veepooHistory');

const PAGE_SIZE = 20;
const DETAIL_PAGE_SIZE = 10;
const idOf = row => String(row?.id || row?._id || row?.patient_id || '');
const objectId = value => typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);

const READING_NAMES = new Map([
  ['heart_rate', '心率'], ['spo2', '血氧'], ['systolic_pressure', '收缩压'],
  ['diastolic_pressure', '舒张压'], ['body_temperature', '体温'], ['steps', '步数'], ['steps_interval', '时段步数'],
  ['stress', '压力'], ['blood_glucose', '血糖'], ['respiration_rate', '呼吸频率'],
]);
const HISTORY_NAMES = new Map([
  ['daily', '日常数据'], ['sleep', '睡眠'], ['steps', '步数'],
  ['stepActivity', '步数、距离和热量'], ['temperatureHistory', '自动体温历史'],
  ['manual', '手动测量历史'], ['bodyCompositionRecord', '身体成分历史'], ['motionRecord', '运动历史'],
]);
const HISTORY_FIELDS = new Map([
  ['date', '手表日期'], ['time', '手表时间'], ['day', '手表日期'],
  ['step', '步数'], ['steps', '步数'], ['stepCount', '步数'], ['distance', '距离'], ['calories', '热量'],
  ['heartRate', '心率'], ['bloodOxygen', '血氧'], ['pressure', '压力'], ['bodyTemperature', '体温'],
  ['bloodPressureHigh', '收缩压'], ['highPressure', '收缩压'], ['bloodPressureLow', '舒张压'], ['lowPressure', '舒张压'],
  ['bloodGlucose', '手表血糖估计'], ['bloodSugar', '手表血糖估计'],
  ['sleepTime', '睡眠时间'], ['deepSleepTime', '深睡时间'], ['lightSleepTime', '浅睡时间'],
  ['wakeTime', '清醒时间'], ['fallAsleepTime', '入睡时间'], ['exitSleepTime', '起床时间'],
  ['totalSleepTime', '总睡眠时间'], ['sleepScore', '睡眠评分'],
  ['startTime', '开始时间'], ['endTime', '结束时间'], ['duration', '时长'],
  ['uricAcidVal', '尿酸'], ['cholesterol', '胆固醇'], ['triacylglycerol', '甘油三酯'],
  ['highDensity', '高密度脂蛋白'], ['lowDensity', '低密度脂蛋白'],
  ['BMI', '体质指数（BMI）'], ['bodyFatPercentage', '体脂率'], ['fatMass', '脂肪量'], ['leanBodyMass', '去脂体重'],
  ['muscleRate', '肌肉率'], ['muscleMass', '肌肉量'], ['subcutaneousFat', '皮下脂肪'],
  ['bodyMoisture', '体水分'], ['waterContent', '水分含量'], ['skeletalMuscleRate', '骨骼肌率'],
  ['boneMass', '骨量'], ['proportionOfProtein', '蛋白质占比'], ['proteinAmount', '蛋白质量'],
  ['basalMetabolicRate', '基础代谢率'], ['fatigueLevel', '疲劳指数'], ['hrv', '心率变异性'],
]);

const archiveDefaults = {
  savedRecords: [], savedLoading: false, savedError: '', savedHasMore: false,
  savedDetail: null, savedDetailId: '', savedDetailLoading: false, savedDetailError: '',
  savedHistoryItems: [], savedHistoryPage: 0, savedHistoryPageCount: 0,
};

function summarize(row) {
  const kind = row.metadata?.kind;
  const isBatch = row.data_type === 'veepoo_history';
  const historyName = isBatch && HISTORY_NAMES.get(kind);
  const ecg = row.data_type === 'ecg_waveform' || (isBatch && kind === 'ecgRecord');
  const historical = isBatch && (ecg || historyName || !getMeasurement(kind));
  const captureId = row.metadata?.capture_id;
  return {
    id: idOf(row), ecg, captureId: typeof captureId === 'string' && captureId.length <= 128 ? captureId : '',
    title: ecg ? '心电（ECG）' : (isBatch
      ? (historyName || getMeasurement(kind)?.label || '手表历史')
      : (READING_NAMES.get(row.data_type) || row.data_type || '设备读数')),
    source: historical ? '手表历史' : '设备测量',
    timeLabel: historical ? '读取时间' : '测量时间',
    time: localRecordTime(row.timestamp),
    watchTime: historical && ecg ? watchEcgTime(row.metadata?.watch_record_time) : '',
    savedAt: localRecordTime(row.created_at),
    value: isBatch || ecg ? '' : displayValue(row.value),
    unit: isBatch || ecg ? '' : displayValue(row.unit),
    count: isBatch && Number.isInteger(row.metadata?.record_count) ? row.metadata.record_count : 0,
  };
}

function displayValue(value) {
  if (typeof value === 'string') return value.trim().slice(0, 140);
  return Number.isFinite(value) ? String(value) : '';
}

function historyFields(record, depth = 0, fields = new Map()) {
  if (!record || typeof record !== 'object' || depth > 3) return fields;
  for (const [key, value] of Object.entries(record)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      historyFields(value, depth + 1, fields);
      continue;
    }
    const label = HISTORY_FIELDS.get(key);
    const text = displayValue(value);
    if (label && text && !fields.has(label)) fields.set(label, text);
  }
  return fields;
}

function createCaptureArchiveActions(api, wxRuntime) {
  const { request } = api;
  return {
    resetArchive() {
      this._archiveGeneration = (this._archiveGeneration || 0) + 1;
      this._archiveHistory = [];
      this.setData({ ...archiveDefaults });
    },
    archiveContext() {
      const deviceId = this.data.selectedDeviceId;
      const device = this.data.devices[this.data.deviceIndex];
      if (this.data.captureTab !== 'saved' || !deviceId || idOf(device) !== deviceId || !this.isCurrentSession()) return null;
      const session = this._session;
      const generation = this._archiveGeneration;
      const patientId = idOf(this.data.patients[this.data.patientIndex]);
      if (!patientId) return null;
      const bindingId = device.patient_id;
      const sameContext = () => generation === this._archiveGeneration && !this._unloaded
        && this.data.captureTab === 'saved' && this.data.selectedDeviceId === deviceId
        && idOf(this.data.patients[this.data.patientIndex]) === patientId
        && this.data.devices[this.data.deviceIndex]?.patient_id === bindingId;
      return { deviceId, current: () => sameContext() && this.isCurrentSession(session),
        expired: error => error.statusCode === 401 && sameContext() && !this.isCurrentSession(session)
          && this._session === session && !api.getSession() };
    },
    async loadSavedPage(loadMore = false) {
      if (loadMore && (this.data.savedLoading || !this.data.savedHasMore)) return;
      if (!loadMore) this.resetArchive();
      const context = this.archiveContext();
      if (!context) return;
      const records = this.data.savedRecords;
      const cursor = loadMore ? records[records.length - 1]?.id : '';
      if (loadMore && !objectId(cursor)) return;
      this.setData({ savedLoading: true, savedError: '' });
      try {
        const data = await request('/devices/' + encodeURIComponent(context.deviceId) + '/data?summary_only=true&limit='
          + (PAGE_SIZE + 1) + (cursor ? '&before_id=' + encodeURIComponent(cursor) : ''));
        if (!context.current()) return;
        const seen = new Set(records.map(row => row.id));
        if (!Array.isArray(data) || data.length > PAGE_SIZE + 1 || data.some(row => {
          const id = idOf(row);
          if (!objectId(id) || row.device_id !== context.deviceId || seen.has(id)) return true;
          seen.add(id);
          return false;
        })) throw new Error('设备记录列表异常，请重试。');
        this.setData({ savedRecords: records.concat(data.slice(0, PAGE_SIZE).map(summarize)), savedHasMore: data.length > PAGE_SIZE });
      } catch (error) {
        if (context.expired(error)) return this.expireSession();
        if (context.current()) {
          if ([403, 404].includes(error.statusCode)) this.resetArchive();
          this.setData({ savedError: error.message || '无法读取设备记录。' });
        }
      } finally {
        if (context.current()) this.setData({ savedLoading: false });
      }
    },
    loadMoreSavedRecords() { return this.loadSavedPage(true); },
    retrySavedRecords() { return this.loadSavedPage(this.data.savedHasMore); },
    openSavedRecord(event) {
      const id = event.currentTarget.dataset.id;
      const selected = this.data.savedRecords.find(row => row.id === id);
      if (!selected || !this.archiveContext()) return;
      if (selected.ecg) {
        const device = encodeURIComponent(this.data.selectedDeviceId);
        wxRuntime().navigateTo({ url: '/pages/capture/ecg/index?deviceId=' + device + '&observationId=' + encodeURIComponent(id) });
        return;
      }
      return this.loadSavedDetail(id);
    },
    async loadSavedDetail(id) {
      const context = this.archiveContext();
      if (!context || !objectId(id) || this.data.savedDetailLoading) return;
      // A detail response belongs to this tap, even when the same row is reopened.
      const serial = this._archiveDetailSerial = (this._archiveDetailSerial || 0) + 1;
      const selected = () => this._archiveDetailSerial === serial;
      const current = () => selected() && context.current();
      this._archiveHistory = [];
      this.setData({ savedDetailId: id, savedDetail: null, savedDetailLoading: true,
        savedDetailError: '', savedHistoryItems: [], savedHistoryPage: 0, savedHistoryPageCount: 0 });
      try {
        const row = await request('/devices/' + encodeURIComponent(context.deviceId) + '/data/' + encodeURIComponent(id));
        if (!current()) return;
        if (idOf(row) !== id || row.device_id !== context.deviceId) throw new Error('无法核对这条设备记录。');
        const detail = summarize(row);
        const isBatch = row.data_type === 'veepoo_history';
        if (detail.ecg || (isBatch && !Array.isArray(row.value))) throw new Error('设备记录格式异常，请重试。');
        this._archiveHistory = isBatch ? row.value : [];
        this.setData({ savedDetail: { ...detail, isBatch, count: this._archiveHistory.length,
          value: displayValue(row.value), unit: displayValue(row.unit) } });
        if (isBatch) this.showSavedHistory(0);
      } catch (error) {
        if (selected() && context.expired(error)) return this.expireSession();
        if (current()) {
          if (error.statusCode === 403) {
            this.resetArchive();
            return this.setData({ savedError: error.message || '当前账号无法查看该设备记录。' });
          }
          this.setData({ savedDetailError: error.message || '无法读取这条记录。' });
        }
      } finally {
        if (current()) this.setData({ savedDetailLoading: false });
      }
    },
    retrySavedDetail() { return this.loadSavedDetail(this.data.savedDetailId); },
    closeSavedDetail() {
      this._archiveDetailSerial = (this._archiveDetailSerial || 0) + 1;
      this._archiveHistory = [];
      this.setData({ savedDetailId: '', savedDetail: null, savedDetailLoading: false,
        savedDetailError: '', savedHistoryItems: [], savedHistoryPage: 0, savedHistoryPageCount: 0 });
    },
    changeSavedHistoryPage(event) {
      const step = Number(event.currentTarget.dataset.step);
      if (step === -1 || step === 1) this.showSavedHistory(this.data.savedHistoryPage + step);
    },
    showSavedHistory(page) {
      if (!this.archiveContext() || !this.data.savedDetail?.isBatch) return;
      const count = Math.ceil(this._archiveHistory.length / DETAIL_PAGE_SIZE);
      if (page < 0 || page >= count) return;
      const start = page * DETAIL_PAGE_SIZE;
      const items = this._archiveHistory.slice(start, start + DETAIL_PAGE_SIZE).map((record, index) => ({
        number: start + index + 1,
        fields: Array.from(historyFields(record), ([label, value]) => ({ label, value })),
      }));
      this.setData({ savedHistoryItems: items, savedHistoryPage: page, savedHistoryPageCount: count });
    },
  };
}

module.exports = { archiveDefaults, createCaptureArchiveActions };
