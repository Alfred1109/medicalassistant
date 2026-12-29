// One authenticated BLE link per mini-program. A page can attach/detach without
// owning the five-minute clock or the response to an in-flight history command.
const { createVeepooHistory, isEcgRecordId, canReadEcgHistory } = require('../utils/veepooHistory');
const { matchesVeepooDevice } = require('../utils/veepooConnection');
const { callbackTimestamp } = require('../utils/readings');

const PERIOD = 300000;
const labels = {
  battery: '电量', daily: '日常数据', stepActivity: '步数', sleep: '睡眠', temperatureHistory: '体温',
  manual: '手动记录', ecgIds: '心电编号', ecgRecord: '心电', bodyCompositionIds: '身体成分编号',
  bodyCompositionRecord: '身体成分', motionCrc: '运动索引', motionRecord: '运动记录',
};
const pad = n => String(n).padStart(2, '0');
function clock(ms) {
  const date = new Date(ms);
  return pad(date.getHours()) + ':' + pad(date.getMinutes());
}
function calendar(ms, ago) {
  const d = new Date(ms);
  d.setDate(d.getDate() - ago);
  return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-');
}
function tasks(features, sdk, backfill) {
  const jobs = [{ id: 'battery' }, { id: 'daily', day: 0 }, { id: 'stepActivity', day: 0 }];
  for (const day of backfill ? [0, 1, 2] : [0]) {
    if (day && day < (features.dailyDataReadDayType || 3)) jobs.push({ id: 'daily', day });
    if (day) jobs.push({ id: 'stepActivity', day });
    if (features.sleepFlagBitType !== 2) jobs.push({ id: 'sleep', day });
    if ([2, 4].includes(features.bodyTemperatureFunctionType)) jobs.push({ id: 'temperatureHistory', day });
  }
  // SDK 9.30 enumerates more codes than the firmware advertises.
  if ([3, 5].includes(features.bloodPressureType)) jobs.push({ id: 'manual', dataType: 0, day: backfill ? 2 : 0 });
  if (features.microCheckType === 1) jobs.push({ id: 'manual', dataType: 9, day: backfill ? 2 : 0 });
  if (features.ECGFunction !== 0 && canReadEcgHistory(sdk)) jobs.push({ id: 'ecgIds' });
  if (features.bodyCompositionType === 1) jobs.push({ id: 'bodyCompositionIds' });
  if (features.motionModeType !== undefined) jobs.push({ id: 'motionCrc' });
  return jobs;
}

function createWatchSync(api) {
  let link = null;
  let foreground = true;
  let pending = null;
  const current = l => !!l && link === l && l.session === api.getSession();
  function publish(l, patch) {
    if (!current(l)) return;
    if (l.state.paused && patch.paused !== false) {
      patch.status = '已暂停自动同步';
      patch.next = '';
      patch.running = false;
    }
    Object.assign(l.state, patch);
    l.page?.setData({ watchSync: { ...l.state } });
  }
  function stop(close = false, reason = '') {
    const l = link;
    if (!l) return;
    link = null;
    clearTimeout(l.timer);
    clearTimeout(l.timeout);
    clearTimeout(l.midnight);
    l.active?.history.cancel();
    if (l.page && !l.page._unloaded) {
      l.page.setData({ watchSync: null });
      if (reason) l.page.watchLost(reason);
    }
    l.page = null;
    if (close) l.ble.veepooWeiXinSDKloseBluetoothAdapterManager(() => {});
  }
  api.onSessionEnd?.(() => { pending = null; stop(true, '登录已失效'); });

  function schedule(l, delay) {
    clearTimeout(l.timer);
    if (foreground && current(l)) l.timer = setTimeout(() => advance(l), delay);
  }
  function begin(l) {
    l.started = Date.now();
    const today = calendar(l.started, 0);
    const backfill = l.lastDay !== today || l.backfill;
    l.jobs = tasks(l.features, l.sdk, backfill);
    // Re-read the last packet: a five-minute group can still be incomplete.
    if (!backfill && l.cursor?.day === today) l.jobs.find(job => job.id === 'daily').startPackage = l.cursor.last;
    l.backfill = false;
    l.lastDay = today;
    if (l.stepsDay !== today) publish(l, { steps: null });
    l.failures = new Set();
    l.uploads = 0;
    l.added = 0;
    publish(l, { running: true, status: '正在读取手表…', next: '' });
  }
  function complete(l) {
    l.jobs = null;
    const now = Date.now();
    l.due = Math.max(l.started + PERIOD, now + 1000);
    const status = l.blocked.size ? [...l.blocked].map(id => labels[id]).join('、') + '未读完，请断开重连'
      : l.failures.size ? [...l.failures].join('、') + '未完成，下次自动补读'
      : !l.uploads ? '手表暂无可同步的记录' : l.added ? '已保存 ' + l.added + ' 条新记录' : '没有新增记录';
    publish(l, { running: false, status, next: clock(l.due),
      last: !l.failures.size && !l.blocked.size && l.uploads ? clock(now) : l.state.last });
    schedule(l, l.due - now);
  }
  function failRead(l, job) {
    clearTimeout(l.timeout);
    l.active?.history.cancel();
    l.active = null;
    l.failures.add(labels[job.id]);
    if (job.day) l.backfill = true;
    schedule(l, 250);
  }
  function advance(l) {
    if (!current(l) || !foreground || l.active) return;
    if (l.manual) {
      const run = l.manual;
      l.manual = null;
      run();
    }
    if (l.sending || l.state.paused) return;
    if (l.stepsDay && l.stepsDay !== calendar(Date.now(), 0)) {
      l.stepsDay = null;
      publish(l, { steps: null });
    }
    if (l.page?.data.measuring) {
      publish(l, { status: '手动采集结束后继续同步' });
      return schedule(l, 1000);
    }
    if (!l.state.running && l.jobs) publish(l, { running: true, next: '' });
    if (!l.jobs) {
      if (Date.now() < l.due) return schedule(l, l.due - Date.now());
      begin(l);
    }
    if (pending) return upload(l, pending);
    if (!l.jobs.length) return complete(l);
    const job = l.jobs.shift();
    if (l.blocked.has(job.id)) return schedule(l, 0);
    const history = createVeepooHistory();
    const cmd = history.start(job.id, job.day || 0, job);
    if (!cmd || typeof l.sdk[cmd.manager] !== 'function') return failRead(l, job);
    const active = { job, history, date: calendar(Date.now(), job.day || 0) };
    publish(l, { status: '正在读取' + labels[job.id] + '…' });
    l.active = active;
    l.timeout = setTimeout(() => {
      if (current(l) && l.active === active) {
        // The SDK does not echo request IDs. A late reply cannot be attributed
        // to the next record of the same kind, even if its waveform looks valid.
        l.blocked.add(job.id);
        failRead(l, job);
      }
    }, ['ecgRecord', 'daily', 'motionRecord'].includes(job.id) ? 60000 : 12000);
    try { l.sdk[cmd.manager](cmd.args); }
    catch (_) { if (l.active === active) failRead(l, job); }
  }
  async function upload(l, item) {
    l.sending = true;
    publish(l, { status: '正在保存到我的健康档案…' });
    const data = item.payload;
    try {
      const receipt = await api.request('/devices/' + encodeURIComponent(l.deviceId) + '/veepoo/sync',
        { method: 'POST', data, header: { 'content-type': 'application/json' } });
      if (!current(l)) return;
      if (!['stored', 'duplicate', 'unchanged'].includes(receipt?.action)
          || receipt.capture_id !== data.capture_id || receipt.device_id !== l.deviceId
          || receipt.patient_id !== l.patientId || (receipt.action !== 'unchanged' && !receipt.data_id)) {
        throw new Error('未确认保存结果');
      }
      pending = null;
      l.uploads++;
      l.added += receipt.new_records || 0;
      if (item.key) l.seen.add(item.key);
      if (item.cursor) l.cursor = item.cursor;
      const latest = receipt.latest;
      if (latest?.at && (!l.state.latest || latest.at >= l.state.latest.at)) {
        const time = new Date(latest.at).getTime();
        if (Number.isFinite(time)) publish(l, { latest, measured: calendar(time, 0).slice(5) + ' ' + clock(time) });
      }
      if (item.steps !== undefined && item.day === calendar(Date.now(), 0)) {
        l.stepsDay = item.day;
        publish(l, { steps: item.steps });
        // A paused link may stay visible all night without another sync or onShow.
        clearTimeout(l.midnight);
        const midnight = new Date();
        midnight.setHours(24, 0, 0, 0);
        l.midnight = setTimeout(() => {
          if (current(l) && l.stepsDay !== calendar(Date.now(), 0)) publish(l, { steps: null });
        }, midnight.getTime() - Date.now() + 1);
      }
    } catch (error) {
      if (!current(l)) return;
      if ([401, 403, 404, 409].includes(error.statusCode)) {
        pending = null;
        return stop(true, '无法核对同步权限或手表绑定，请刷新后重连');
      }
      if ([400, 413, 422].includes(error.statusCode)) {
        pending = null;
        l.failures.add(labels[data.kind]);
        l.backfill = true;
      } else {
        l.due = Date.now() + PERIOD;
        publish(l, { running: false, status: '保存未确认，联网后自动重试', next: clock(l.due) });
        schedule(l, PERIOD);
        return;
      }
    } finally { l.sending = false; }
    if (current(l)) schedule(l, 100);
  }
  function receive(l, event) {
    if (!current(l) || !event) return;
    if (event.name === '手环功能汇总') {
      for (const [k, v] of Object.entries(event.FeatureType || {})) {
        if (typeof v === 'number' || (k === 'ECGFunction' && ['0', '1'].includes(v))) l.features[k.trim()] = Number(v);
      }
      l.page?.onSdkEvent(event);
      return;
    }
    if (Number(event.type) === 1) {
      if (event.content?.VPDeviceAck !== 'successfulVerification'
          || event.content.VPDeviceMAC?.trim() !== l.hardwareId) stop(true, '设备认证变化，请重新连接');
      return;
    }
    if (!l.active) return l.page?.onSdkEvent(event);
    const { job, history, date: day } = l.active;
    const result = history.consume(event);
    if (!result?.complete) return;
    if (result.truncated) return failRead(l, job);
    clearTimeout(l.timeout);
    l.active = null;
    let records = result.records;
    const first = records[0] || {};
    const now = Date.now();

    if (job.id === 'battery') {
      const level = first.VPDeviceElectricPercent;
      if (first.VPDeviceIsPercent !== false && Number.isInteger(level) && level >= 0 && level <= 100)
        publish(l, { battery: level });
    } else if (job.id === 'ecgIds' || job.id === 'bodyCompositionIds') {
      const id = job.id === 'ecgIds' ? 'ecgRecord' : 'bodyCompositionRecord';
      for (const dataId of new Set(records.map(row => row.dataId))) {
        if (id === 'ecgRecord' ? !isEcgRecordId(dataId) : !(Number.isSafeInteger(dataId) && dataId > 0)) continue;
        const key = id + ':' + dataId;
        if (!l.seen.has(key)) l.jobs.push({ id, dataId, key });
      }
    } else if (job.id === 'motionCrc') {
      for (let i = 0; i < 3; i++) {
        const crc = first['CRC' + i];
        const key = 'motion:' + i + ':' + crc;
        if (crc && !l.seen.has(key)) l.jobs.push({ id: 'motionRecord', module: i + 1, key });
      }
    } else if (records.length) {
      if (job.id === 'ecgRecord' && (!Array.isArray(first.wavefrom) || !first.wavefrom.length)) return failRead(l, job);
      if (job.dataId) records = records.map(row => ({ ...row, watch_record_id: job.dataId }));
      if (job.id === 'manual') records = records.map(row => ({ ...row, measurement_type: job.dataType }));
      if (['sleep', 'stepActivity', 'temperatureHistory'].includes(job.id)) {
        records = records.map(row => ({ ...row, day }));
      }
      const item = { owner: l.owner, key: job.key, day };
      if (job.id === 'stepActivity' && !job.day && Number.isInteger(first.step) && first.step >= 0) item.steps = first.step;
      if (job.id === 'daily' && !job.day) {
        const last = records[records.length - 1].currentPackageNum;
        if (Number.isInteger(last) && last >= 1 && last <= 288) item.cursor = { day, last };
      }
      item.payload = {
        hardware_id: l.hardwareId, expected_patient_id: l.patientId, kind: job.id,
        sdk_type: result.type, records, read_at: callbackTimestamp(now).localTimestamp,
        capture_id: 'sync-' + now + '-' + Math.random().toString(36).slice(2),
        ...(l.state.battery != null && { battery_level: l.state.battery }),
      };
      pending = item;
    }
    schedule(l, 100);
  }
  function attach(l, page) {
    l.page = page;
    page._features = { ...l.features };
    page.setData({ connected: true, authenticated: true, hardwareId: l.hardwareId, firmware: l.firmware,
      watchSync: { ...l.state }, bleStatus: '已连接并通过设备认证', needsHardwareConfirmation: false });
    page.refreshCaptureOptions();
  }
  function available(page) {
    const d = page.data;
    const device = d.devices[d.deviceIndex];
    return page.isCurrentSession() && page._session.role === 'patient' && d.identityConfirmed
      && !!d.selectedDeviceId && String(device?.id || device?._id || '') === d.selectedDeviceId
      && !!device.patient_id && matchesVeepooDevice(device, d.hardwareId) === true;
  }
  function start(page, bridge, sdk, ble) {
    if (!bridge || !available(page) || !page.data.authenticated || !page.data.connected || link) return;
    const d = page.data;
    const patientId = String(d.devices[d.deviceIndex].patient_id);
    const owner = JSON.stringify([page._session.sessionId, patientId, d.selectedDeviceId, d.hardwareId]);
    if (pending?.owner !== owner) pending = null;
    const l = { session: page._session, deviceId: d.selectedDeviceId, patientId, owner, sdk, ble,
      hardwareId: d.hardwareId, firmware: d.firmware, features: { ...page._features }, due: 0, seen: new Set(), blocked: new Set(),
      state: { status: '正在确认可读取的指标…', running: true, battery: null, steps: null, last: '', next: '' } };
    link = l;
    bridge.notify = event => receive(l, event);
    bridge.lost = () => { if (current(l)) stop(false, '连接已断开，重连后补同步'); };
    attach(l, page);
    schedule(l, 800); // capability flags may arrive in several packets after authentication
  }
  function resume(page) {
    if (!current(link) || page._session !== link.session) return false;
    const d = page.data;
    const device = d.devices[d.deviceIndex];
    if (d.selectedDeviceId !== link.deviceId || String(device?.patient_id) !== link.patientId
        || matchesVeepooDevice(device, link.hardwareId) !== true) {
      stop(true, '手表绑定已变化，请核对后重连');
      return false;
    }
    attach(link, page);
    return true;
  }
  function now() {
    const l = link;
    if (!current(l) || l.sending || l.active) return;
    l.due = 0;
    publish(l, { running: true, paused: false, status: '正在同步…', next: '' });
    schedule(l, 0);
  }
  return {
    start, resume, now,
    deviceId: () => link?.deviceId,
    detach(page) { if (link?.page !== page) return false; link.page = null; link.manual = null; return true; },
    release(page) { if (link?.page === page) stop(); },
    block(id) { if (link && id) link.blocked.add(id); },
    blocked(id) { return !!link?.blocked.has(id); },
    defer(page, run) {
      if (link?.page !== page || !link.active) return false;
      link.manual = run;
      publish(link, { status: '读完当前项目后开始手动采集' });
      return true;
    },
    toggle() {
      if (!link) return;
      if (link.state.paused) {
        publish(link, { paused: false, status: '正在继续同步…' });
        return now();
      }
      publish(link, { paused: true, running: false, status: '已暂停自动同步', next: '' });
      if (!link.manual) clearTimeout(link.timer);
    },
    hide() { foreground = false; if (link) clearTimeout(link.timer); },
    show() {
      foreground = true;
      if (link && link.stepsDay && link.stepsDay !== calendar(Date.now(), 0)) publish(link, { steps: null });
      if (link && (!link.state.paused || link.manual)) {
        if (link.lastDay !== calendar(Date.now(), 0)) link.backfill = true;
        schedule(link, 100);
      }
    },
    online() { if (pending && link && !link.state.paused) now(); },
  };
}

module.exports = { createWatchSync };
