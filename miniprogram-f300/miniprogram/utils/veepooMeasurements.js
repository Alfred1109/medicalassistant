const { heartRateCallbackFailure, normalizeHeartRateCallback, callbackTimestamp } = require('./readings');

// SDK 9.28.1 reports bodyMoisture in percent and waterContent in kg.
const bodyPercentFields = new Set(['bodyFatPercentage', 'muscleRate', 'subcutaneousFat',
  'bodyMoisture', 'skeletalMuscleRate', 'proportionOfProtein']);

const measurements = [
  { id: 'heartRate', label: '心率', type: 51, manager: 'veepooSendHeartRateTestSwitchManager',
    mode: 'continuous', supported: (f) => f.heartRateFunctionType === undefined || f.heartRateFunctionType === 0 },
  { id: 'oxygen', label: '血氧', type: 31, manager: 'veepooSendBloodOxygenControlDataManager',
    mode: 'continuous', stringSwitch: true, supported: (f) => f.bloodOxygenType > 0,
    fields: [['bloodOxygen', 'spo2', '%', 70, 100]] },
  { id: 'bloodPressure', label: '血压', type: 18, manager: 'veepooSendReadUniversalBloodPressureDataManager',
    stringSwitch: true, supported: (f) => [1, 2, 4].includes(f.bloodPressureType),
    fields: [['bloodPressureHigh', 'systolic_pressure', 'mmHg', 50, 250],
      ['bloodPressureLow', 'diastolic_pressure', 'mmHg', 30, 150]] },
  { id: 'temperature', label: '体温', type: 6, manager: 'veepooSendTemperatureMeasurementSwitchManager',
    supported: (f) => [2, 4, 5].includes(f.bodyTemperatureFunctionType),
    fields: [['bodyTemperature', 'body_temperature', '°C', 30, 43]] },
  { id: 'pressure', label: '压力', type: 58, manager: 'veepooSendPressureTestManager',
    supported: (f) => [2, 3].includes(f.pressureFunctionType),
    fields: [['pressure', 'stress', 'score', 1, 99]] },
  { id: 'activity', label: '今日活动', type: 9, manager: 'veepooReadStepCalorieDistanceManager',
    mode: 'snapshot', supported: () => true,
    fields: [['step', 'steps', 'count', 0, 200000]] },
  { id: 'ecg', label: '心电 ECG', type: 42, manager: 'veepooSendECGmeasureStartDataManager',
    stopManager: 'veepooSendECGmeasureStopDataManager', mode: 'waveform',
    supported: (f) => f.ECGFunction === 1 },
  { id: 'bloodComponents', label: '血液成分', type: 21, manager: 'veepooSendBloodComponentDataManager',
    stringSwitch: true, calibration: false, supported: (f) => f.bloodComponentType > 0,
    rawFields: ['uricAcidVal', 'cholesterol', 'triacylglycerol', 'highDensity', 'lowDensity'] },
  { id: 'glucose', label: '手环血糖估计', type: 22, manager: 'veepooSendBloodGlucoseMeasurementDataManager',
    stringSwitch: true, calibration: false, supported: (f) => [4, 5, 8, 9].includes(f.bloodGlucoseFunction),
    rawFields: ['bloodGlucose'] },
  { id: 'bodyComposition', label: '身体成分', type: 32, manager: 'veepooSendBodyCompositionTestStartDataManager',
    stopManager: 'veepooSendBodyCompositionTestStopDataManager', supported: (f) => f.bodyCompositionType === 1,
    rawFields: ['BMI', 'bodyFatPercentage', 'fatMass', 'leanBodyMass', 'muscleRate', 'muscleMass',
      'subcutaneousFat', 'bodyMoisture', 'waterContent', 'skeletalMuscleRate', 'boneMass',
      'proportionOfProtein', 'proteinAmount', 'basalMetabolicRate'] },
  { id: 'microExam', label: '微体检', type: 53, manager: 'veepooSendMicroCheckDataManager',
    stringSwitch: true, supported: (f) => f.microCheckType === 1,
    rawFields: ['heartRate', 'bloodOxygen', 'pressure', 'emotion', 'fatigueLevel', 'bloodSugar',
      'bodyTemperature', 'highPressure', 'lowPressure', 'hrv'] },
];

function availableMeasurements(features, sdk) {
  return measurements.filter((entry) => entry.supported(features)
    && typeof sdk[entry.manager] === 'function'
    && (!entry.stopManager || typeof sdk[entry.stopManager] === 'function'))
    .map(({ id, label }) => ({ id, label }));
}

function getMeasurement(id) {
  const entry = measurements.find((option) => option.id === id);
  // Both flags belong to one attempt, never to the shared device catalogue.
  return entry?.id === 'bodyComposition' ? { ...entry, leadLosses: 0, sawProgress: false } : entry;
}

function sendMeasurementCommand(sdk, entry, starting) {
  if (entry.mode === 'snapshot') {
    if (starting) sdk[entry.manager]({ day: 0 });
  } else if (entry.stopManager) {
    sdk[starting ? entry.manager : entry.stopManager]();
  } else {
    const args = { switch: entry.stringSwitch ? (starting ? 'start' : 'stop') : starting };
    if (entry.calibration !== undefined) args.calibration = entry.calibration;
    sdk[entry.manager](args);
  }
}

function parseMeasurement(entry, event, hardwareId, receivedAt) {
  if (Number(event.type) !== entry.type) return null;
  // SDK 1.2.1, section 9.28. Live progress and results are separate type-32
  // packets. History, saved IDs and unsolicited reports also use type 32.
  const liveBody = entry.id === 'bodyComposition';
  if (liveBody && event.name !== '身体成分检测') return null;
  if (liveBody && event.lead === 'leadShedding') {
    entry.leadLosses += 1;
    if (entry.leadLosses > 4) return { failure: '导联多次脱落，已停止测量。请核对佩戴和接触后重试。' };
  }
  const content = event.content || {};
  const failure = heartRateCallbackFailure(event);
  if (failure) return { failure: failure === 'not_worn' ? '手环未检测到佩戴。' : '设备正忙。' };
  const deviceError = event.deviceAck || event.deviceDetectionInfo;
  if (deviceError && deviceError !== 'usable') return { failure: '设备未能完成本次测量。' };
  if (entry.id === 'pressure' && ([2, 3, 4].includes(event.ack)
      || ['deviceLowVoltage', 'deviceBusy', 'notPassTheWearing'].includes(event.ack))) {
    return { failure: '设备低电、正忙或佩戴检测未通过。' };
  }
  if (entry.id === 'bloodPressure' && Number(event.state) >= 6) return { failure: '设备正忙、低电或佩戴检测未通过。' };
  const rawProgress = event.progress ?? event.Progress ?? event.Progrss;
  const progress = Number(rawProgress);
  const state = { progress: Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) : null };

  if (entry.id === 'heartRate') {
    const reading = normalizeHeartRateCallback(event, hardwareId, receivedAt);
    return reading ? { ...state, readings: [reading] } : state;
  }
  if (entry.rawFields) {
    if (entry.id === 'microExam') {
      if (event.runState !== 'ReportSuccess' || Number(event.dataType) !== 1) return state;
    } else if (liveBody) {
      // The SDK has no measurement ID. Ignore any result already in flight
      // when a new attempt starts, until this attempt sees live progress.
      if (rawProgress != null) {
        if (!Number.isFinite(progress) || progress < 0 || progress > 100
            || typeof rawProgress === 'boolean' || !String(rawProgress).trim()) return null;
        entry.sawProgress = true;
        if (progress !== 100) return state;
      }
      if (!entry.sawProgress) return state;
      if (progress === 100) state.message = '正在等待手表返回身体成分结果。';
    } else if (progress !== 100) return state;
    const metrics = {};
    for (const key of entry.rawFields) {
      const candidate = key === 'bloodGlucose' && content[key] && typeof content[key] === 'object'
        ? content[key].bloodGlucose : content[key];
      if (typeof candidate !== 'number' && !(typeof candidate === 'string' && candidate.trim())) continue;
      const value = Number(candidate);
      if (liveBody && (!Number.isFinite(value) || value < 0 || (key === 'BMI' && value === 0)
          || (bodyPercentFields.has(key) && value > 100))) {
        return { failure: '手表返回的身体成分数据超出范围，请重新测量。' };
      }
      if (Number.isFinite(value)) metrics[key] = value;
    }
    return Object.keys(metrics).length ? { progress: state.progress, raw: metrics, complete: true } : state;
  }
  if (!entry.fields || (entry.mode !== 'continuous' && entry.mode !== 'snapshot' && progress !== 100)) return state;
  if (entry.id === 'activity' && content.day !== 'today') return state;
  const timestamp = callbackTimestamp(receivedAt);
  if (!timestamp || !hardwareId) return state;
  const readings = [];
  for (const [field, dataType, unit, minimum, maximum] of entry.fields) {
    const raw = content[field];
    if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return state;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < minimum || value > maximum) return state;
    readings.push({
      data_type: dataType, value: String(value), unit, sdk_type: entry.type,
      measured_at: timestamp.localTimestamp,
      record_key: `${hardwareId}:${dataType}:${receivedAt}`,
      raw_payload: { [field]: value, capture_time_source: 'phone_callback',
        phone_timezone_offset_minutes: timestamp.offsetMinutes },
    });
  }
  if (entry.id === 'bloodPressure' && Number(readings[0].value) <= Number(readings[1].value)) return state;
  return { ...state, readings, complete: entry.mode !== 'continuous' };
}

module.exports = { availableMeasurements, getMeasurement, sendMeasurementCommand, parseMeasurement };
