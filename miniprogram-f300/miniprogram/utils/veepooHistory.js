const DAYS = Object.freeze([0, 1, 2]);
const MANUAL_DATA_TYPES = Object.freeze({
  bloodPressure: 0,
  heartRate: 1,
  bloodGlucose: 2,
  pressure: 3,
  bloodOxygen: 4,
  bodyTemperature: 5,
  microExam: 9,
});

const COMMANDS = Object.freeze({
  daily: { type: 5, manager: 'veepooSendReadDailyDataManager', kind: 'daily' },
  sleep: { type: 4, manager: 'veepooSendReadPreciseSleepManager', kind: 'sleep' },
  steps: { type: 8, manager: 'veepooReadStepNumberManager', kind: 'steps' },
  stepActivity: { type: 9, manager: 'veepooReadStepCalorieDistanceManager', kind: 'stepActivity' },
  temperatureHistory: { type: 7, manager: 'veepooReadAutoTemperatureMeasurementDataManager', kind: 'temperatureHistory' },
  manual: { type: 35, manager: 'veepooSendManualMeasurementDataReadManager', kind: 'manual' },
  ecgIds: { type: 41, manager: 'veepooSendReadTestSeavDataIdDataManager', kind: 'ecgIds' },
  ecgRecord: { type: 42, manager: 'veepooSendReadIdTestSeavDataManager', kind: 'ecgRecord' },
  bodyCompositionIds: { type: 32, manager: 'veepooSendReadBodyCompositionTestIdDataManager', kind: 'bodyCompositionIds' },
  bodyCompositionRecord: { type: 32, manager: 'veepooSendBodyCompositionIdReadDataManager', kind: 'bodyCompositionRecord' },
  motionCrc: { type: 14, manager: 'veepooSendAppStartMovementPatternD3DataManager', kind: 'motionCrc' },
  motionRecord: { type: 16, manager: 'veepooSendReadMovementPatternD4DataManager', kind: 'motionRecord' },
  battery: { type: 2, manager: 'veepooReadElectricQuantityManager', kind: 'battery' },
});

const MAX_DEPTH = 6;
const MAX_ARRAY_LENGTH = 10000;
const MAX_ECG_SAMPLES = 120000;
const MAX_OBJECT_KEYS = 100;
const MAX_STRING_LENGTH = 2048;
const MAX_CAPTURE_RECORDS = 2000;
const MAX_CAPTURE_BYTES = 1024 * 1024;
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

// A full day can contain 288 mostly ASCII packets. Counting every character
// as three bytes can incorrectly reject an otherwise complete day.
function utf8Bytes(text) {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
  }
  return bytes;
}

function sanitize(value, state, depth = 0, ancestors = new Set(), arrayLimit = MAX_ARRAY_LENGTH) {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') {
    if (value.length > MAX_STRING_LENGTH) state.truncated = true;
    return value.slice(0, MAX_STRING_LENGTH);
  }
  if (typeof value !== 'object') return undefined;
  if (depth >= MAX_DEPTH || ancestors.has(value)) {
    state.truncated = true;
    return undefined;
  }

  ancestors.add(value);
  let result;
  if (Array.isArray(value)) {
    if (value.length > arrayLimit) state.truncated = true;
    result = value.slice(0, arrayLimit)
      .map((item) => sanitize(item, state, depth + 1, ancestors))
      .filter((item) => item !== undefined);
  } else {
    result = {};
    if (Object.keys(value).length > MAX_OBJECT_KEYS) state.truncated = true;
    Object.keys(value).slice(0, MAX_OBJECT_KEYS).forEach((key) => {
      if (UNSAFE_KEYS.has(key) || /^(?:userData|basicInfo)$/i.test(key) || /diag|disease/i.test(key)) return;
      const limit = state.ecg && depth === 0 && key === 'wavefrom' ? MAX_ECG_SAMPLES : MAX_ARRAY_LENGTH;
      const item = sanitize(value[key], state, depth + 1, ancestors, limit);
      if (item !== undefined) result[key] = item;
    });
  }
  ancestors.delete(value);
  return result;
}

function progressOf(event) {
  const raw = event.Progress === undefined ? event.progress : event.Progress;
  const progress = Number(raw);
  return Number.isFinite(progress) && progress >= 0 && progress <= 100 ? progress : null;
}

function localMidnightEpochSeconds(now, daysAgo) {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo);
  return Math.floor(date.getTime() / 1000) + 1;
}

function isEcgRecordId(id) {
  return Number.isInteger(id) && id > 0 && id <= 65535;
}

function watchEcgTime(value) {
  if (typeof value !== 'string') return '';
  // Type 42 supplies a watch-local calendar time. Saved metadata may use ISO form.
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})-(\d{1,2})-(\d{1,2})-(\d{1,2})$/.exec(value)
    || /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{1,2}):(\d{1,2})$/.exec(value);
  if (!match) return '';
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const wallTime = new Date(0);
  wallTime.setUTCFullYear(year, month - 1, day);
  if (!year || wallTime.getUTCMonth() !== month - 1 || wallTime.getUTCDate() !== day
      || hour > 23 || minute > 59 || second > 59) return '';
  const pad = field => String(field).padStart(2, '0');
  return match[1] + '-' + pad(month) + '-' + pad(day) + ' ' + [hour, minute, second].map(pad).join(':');
}

function canReadEcgHistory(sdk) {
  return [COMMANDS.ecgIds, COMMANDS.ecgRecord].every(({ manager }) => typeof sdk[manager] === 'function');
}

function createVeepooHistory(now = () => new Date()) {
  let active = null;

  function start(commandId, day = 0, extra = {}) {
    const definition = COMMANDS[commandId];
    if (!definition || !Number.isInteger(day) || !DAYS.includes(day)) return null;
    let args;
    if (commandId === 'daily') {
      const start = extra.startPackage ?? 1;
      if (!Number.isInteger(start) || start < 1 || start > 288) return null;
      args = { day, package: start };
    } else if (commandId === 'manual') {
      const dataType = extra.dataType;
      if (!Number.isInteger(dataType) || !Object.values(MANUAL_DATA_TYPES).includes(dataType)) return null;
      args = { timestamp: localMidnightEpochSeconds(now(), day), dataType };
    } else if (commandId === 'sleep' || commandId === 'steps' || commandId === 'stepActivity') args = { day };
    else if (commandId === 'ecgIds') args = { IdType: '02' };
    else if (commandId === 'ecgRecord') {
      if (!isEcgRecordId(extra.dataId)) return null;
      args = { dataId: extra.dataId };
    } else if (commandId === 'bodyCompositionRecord') {
      if (!Number.isSafeInteger(extra.dataId) || extra.dataId <= 0) return null;
      args = { dataId: String(extra.dataId) };
    } else if (commandId === 'motionCrc' || commandId === 'battery' || commandId === 'bodyCompositionIds') {
      args = {};
    } else if (commandId === 'motionRecord') {
      if (!Number.isInteger(extra.module) || extra.module < 1 || extra.module > 3) return null;
      args = { module: extra.module };
    } else if (commandId === 'temperatureHistory') args = { day, package: 1 };

    active = { commandId, kind: definition.kind, type: definition.type, day, args, records: [], progress: 0, bytes: 0, truncated: false };
    return { manager: definition.manager, args, expectedType: definition.type };
  }

  function consume(event) {
    if (!active || !event || Number(event.type) !== active.type) return null;
    if (active.kind === 'battery' && event.name !== '电池电量读取') return null;
    if (active.kind === 'motionCrc' && event.name !== '读取运动数据的CRC') return null;
    if (active.kind === 'motionRecord' && event.name !== '读取运动数据') return null;
    if (active.kind === 'bodyCompositionIds' && event.name !== '身体成分读取测量保存的数据ID') return null;
    if (active.kind === 'bodyCompositionRecord' && event.name !== '根据Id获取身体成分数据') return null;
    if (active.kind === 'ecgRecord' && event.name !== 'ECG根据ID获取手动测量数据') return null;
    if (active.kind === 'ecgIds' && !['ECG 手动测量保存数据ID', 'ECG 手动测量保存的数据ID'].includes(event.name)) return null;
    if (active.kind === 'steps' && event.name !== '读取计步数') return null;
    if (active.kind === 'stepActivity' && event.name !== '读取实时计步数，卡路里，距离') return null;
    if (active.kind === 'manual' && Number(event.dataType) !== active.args.dataType) return null;
    if (active.kind === 'motionRecord' && event.Module !== undefined && Number(event.Module) !== active.args.module) return null;
    if (event.readDay !== undefined && Number(event.readDay) !== active.day) return null;
    if (['steps', 'stepActivity'].includes(active.kind) && event.content?.day !== ['today', 'yesterday', 'theDayBeforeYesterday'][active.day]) return null;

    const payloadState = { truncated: false, ecg: active.kind === 'ecgRecord' };
    const clean = sanitize(event.content, payloadState);
    active.truncated = active.truncated || payloadState.truncated;
    const progress = progressOf(event);
    if (progress !== null) active.progress = progress;
    const incoming = Array.isArray(clean) ? clean : [clean];
    incoming.forEach((record) => {
      if (!record || typeof record !== 'object' || Array.isArray(record)) return;
      if (active.records.length >= MAX_CAPTURE_RECORDS) {
        active.truncated = true;
        return;
      }
      const encoded = JSON.stringify(record);
      const size = utf8Bytes(encoded) + (active.records.length ? 1 : 2);
      if (active.bytes + size > MAX_CAPTURE_BYTES) {
        active.truncated = true;
        return;
      }
      active.records.push(record);
      active.bytes += size;
    });

    const discrete = ['battery', 'motionCrc', 'bodyCompositionIds', 'bodyCompositionRecord', 'steps', 'stepActivity'];
    let done = active.progress === 100;
    if (discrete.includes(active.kind)) done = Boolean(clean);
    if (active.kind === 'ecgIds' || active.kind === 'ecgRecord') done = true;
    const snapshot = {
      commandId: active.commandId,
      kind: active.kind,
      type: active.type,
      ...(active.kind === 'ecgRecord' && { requestedRecordId: active.args.dataId }),
      progress: active.progress,
      records: active.records.slice(),
      truncated: active.truncated || payloadState.truncated,
      complete: done,
    };
    if (done) active = null;
    return snapshot;
  }

  function cancel() {
    active = null;
  }

  return { start, consume, cancel };
}

module.exports = { createVeepooHistory, canReadEcgHistory, isEcgRecordId, watchEcgTime, MANUAL_DATA_TYPES, DAYS };
