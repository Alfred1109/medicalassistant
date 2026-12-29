const { matchesVeepooDevice } = require('../utils/veepooConnection');
const { localRecordTime } = require('../utils/recordTime');
const captureDraft = require('./captureDraft');

function idOf(row) { return row ? String(row.id || row._id || row.patient_id || '') : ''; }

function captureOwner(page, label) {
  const { devices, deviceIndex, patients, patientIndex, selectedDeviceId, authenticated, hardwareId } = page.data;
  const device = devices[deviceIndex];
  const patient = patients[patientIndex];
  const session = page._session;
  const hardwareMatch = matchesVeepooDevice(device, hardwareId);
  if (!page.isCurrentSession() || !idOf(session.user) || !authenticated || !hardwareId || !idOf(patient)
      || !device?.patient_id || idOf(device) !== selectedDeviceId || hardwareMatch === false
      || (hardwareMatch === null && !page.data.confirmBinding)) return null;
  return {
    actorId: idOf(session.user), role: session.role, patientId: idOf(patient), patientName: patient.name || '所选患者',
    bindingPatientId: String(device.patient_id), deviceId: selectedDeviceId, hardwareId, label,
    watchSuffix: hardwareId.replace(/[:-]/g, '').slice(-4),
    captureId: 'measure-' + Date.now() + '-' + Math.random().toString(36).slice(2, 12),
  };
}

function sameOwner(page, owner) {
  const { devices, deviceIndex, patients, patientIndex, selectedDeviceId } = page.data;
  const device = devices[deviceIndex];
  return !!owner && page.isCurrentSession() && owner.actorId === idOf(page._session.user)
    && owner.role === page._session.role && owner.patientId === idOf(patients[patientIndex])
    && owner.deviceId === selectedDeviceId && owner.deviceId === idOf(device)
    && !!owner.bindingPatientId && owner.bindingPatientId === String(device?.patient_id || '')
    && !!owner.hardwareId && matchesVeepooDevice(device, owner.hardwareId) !== false;
}

function readingOutcomes(result, count) {
  if (!result?.success || !Array.isArray(result.readings) || !Array.isArray(result.rejected)) return null;
  const byFrame = new Map();
  const validIndex = index => Number.isInteger(index) && index >= 0 && index < count;
  for (const row of result.readings) {
    if (!validIndex(row?.frame_index) || byFrame.has(row.frame_index)
        || !['written', 'duplicate', 'rejected'].includes(row.action)
        || (row.action !== 'rejected' && !row.data_id)) return null;
    byFrame.set(row.frame_index, row);
  }
  for (const rejection of result.rejected) {
    if (!validIndex(rejection?.frame_index)) return null;
    const prior = byFrame.get(rejection.frame_index);
    if (prior && prior.action !== 'rejected') return null;
    byFrame.set(rejection.frame_index, { ...prior, ...rejection, action: 'rejected' });
  }
  const rows = Array.from(byFrame.values()).sort((a, b) => a.frame_index - b.frame_index);
  if (rows.length !== count || [['written', 'accepted_count'], ['duplicate', 'duplicate_count'], ['rejected', 'rejected_count']]
    .some(([action, key]) => rows.filter(row => row.action === action).length !== result[key])) return null;
  return rows;
}

function savingActions(api) {
  return {
    async uploadReading() {
      const { pendingReading, pendingRaw, pendingOwner: owner, busy } = this.data;
      if (busy || (!pendingReading && !pendingRaw)) return;
      if (!sameOwner(this, owner)) return this.setData({ message: '无法核对本次采集的账号、患者或设备归属。请核对绑定后再保存。' });
      const raw = pendingRaw && this._rawCapture;
      if ((pendingRaw && !raw) || (raw?.payload.hardware_id || pendingReading?.captureHardwareId) !== owner.hardwareId) {
        return this.setData({ message: '无法核对原采集设备，请重新采集。' });
      }
      const route = raw ? raw.route : 'readings';
      const payload = raw ? raw.payload : { hardware_id: owner.hardwareId, readings: pendingReading.readings, capture_id: owner.captureId };
      return this.withBusy(async () => {
        let result;
        try {
          result = await api.request('/devices/' + encodeURIComponent(owner.deviceId) + '/veepoo/' + route, {
            method: 'POST', data: { ...payload, expected_patient_id: owner.bindingPatientId }, header: { 'content-type': 'application/json' },
          });
        } catch (error) {
          if (error.statusCode === 401) throw error;
          if (sameOwner(this, owner)) this.setData({ message: (error.statusCode ? error.message : '网络未确认保存结果。')
            + ' 本次采集已保留，可以重试保存。' });
          return;
        }
        if (!sameOwner(this, owner) || this.data.pendingOwner?.captureId !== owner.captureId) return;
        const matched = result?.patient_id === owner.bindingPatientId && result?.capture_id === payload.capture_id
          && (raw ? result.device_id : result.device?.id) === owner.deviceId;
        const rows = raw ? null : readingOutcomes(result, payload.readings.length);
        if (!matched || (raw ? !result.data_id || !['stored', 'duplicate'].includes(result.action) : !rows)) {
          return this.setData({ message: '服务器回执无法与本次读数可靠对应。原采集已保留，可重试保存。' });
        }
        let confirmed = pendingReading?.confirmed || [];
        let duplicate = result.action === 'duplicate';
        if (rows) {
          const failed = rows.filter(row => row.action === 'rejected');
          confirmed = confirmed.concat(rows.filter(row => row.action !== 'rejected').map(row => ({
            id: row.data_id, savedAt: row.saved_at, duplicate: row.action === 'duplicate',
            captureId: typeof row.capture_id === 'string' && row.capture_id.length <= 128
              && row.capture_id === row.capture_id.trim() ? row.capture_id : '',
          })));
          if (failed.length) {
            const remaining = failed.map(row => payload.readings[row.frame_index]);
            const reason = [...new Set(failed.map(row => row.error || row.reason).filter(Boolean))].join('、');
            const retryHint = failed.some(row => row.error_code === 'VEEPOO_READING_CONFLICT')
              ? ' 请放弃冲突结果后重新测量。' : ' 下次只会重试这些记录。';
            return this.setData({ pendingReading: { ...pendingReading, readings: remaining, confirmed },
              message: '已确认 ' + confirmed.length + ' 条，' + failed.length + ' 条未保存。' + (reason || '')
                + retryHint + (result.device_status_updated === false ? '设备连接状态未刷新。' : '') });
          }
          duplicate = confirmed.every(row => row.duplicate);
        }
        const savedAt = raw ? result.saved_at : confirmed.map(row => row.savedAt).filter(Boolean).sort().pop();
        const isEcg = raw && (route === 'ecg' || payload.kind === 'ecgRecord');
        const references = [...new Set(confirmed.map(row => row.captureId))];
        const original = isEcg && duplicate && typeof result.original_capture_id === 'string'
          && result.original_capture_id.length <= 128 && result.original_capture_id.trim();
        const captureId = raw ? (original || result.capture_id) : (references.length === 1 ? (references[0] || '') : '');
        const recordIds = raw ? [result.data_id] : [...new Set(confirmed.map(row => row.id))];
        this._rawCapture = null;
        captureDraft.clear();
        this.setData({ pendingReading: null, pendingRaw: null, pendingOwner: null, message: '',
          saveReceipt: { owner, captureId, label: pendingRaw?.label || owner.label, time: pendingRaw?.time || localRecordTime(pendingReading?.measured_at),
            timeLabel: pendingRaw?.timeLabel || '测量时间', savedAt: localRecordTime(savedAt), duplicate,
            recordIds, detail: '' },
          ecgReceipt: isEcg ? { deviceId: owner.deviceId, captureId } : null }, () => this.armLeaveReminder?.());
      });
    },
    viewSavedResult() {
      const receipt = this.data.saveReceipt;
      if (!receipt || this.data.busy || !sameOwner(this, receipt.owner)) return;
      if (this.data.ecgReceipt) return this.openEcgArchive({ currentTarget: { dataset: { receipt: true } } });
      return this.withBusy(async () => {
        const lines = [];
        for (const id of receipt.recordIds) {
          const row = await api.request('/devices/' + encodeURIComponent(receipt.owner.deviceId) + '/data/' + encodeURIComponent(id));
          if (!sameOwner(this, receipt.owner) || this.data.saveReceipt?.owner.captureId !== receipt.owner.captureId) return;
          if (idOf(row) !== id || row.device_id !== receipt.owner.deviceId) throw new Error('未能核对这条记录的归属。');
          const value = Array.isArray(row.value) ? row.value.length + ' 条记录' : String(row.value) + ' ' + (row.unit || '');
          const pressureLabel = { systolic_pressure: '收缩压 ', diastolic_pressure: '舒张压 ' };
          lines.push((pressureLabel[row.data_type] || '') + value + ' · ' + localRecordTime(row.timestamp));
        }
        this.setData({ saveReceipt: { ...receipt, detail: lines.join('\n') } });
      });
    },
  };
}

module.exports = { captureOwner, sameOwner, savingActions };
