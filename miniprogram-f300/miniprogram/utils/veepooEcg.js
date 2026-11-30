const MAX_WAVEFORM_PACKETS = 480;
const MAX_PACKET_SAMPLES = 1000;
const MAX_WAVEFORM_SAMPLES = 120000;

function isEcgEvent(event) {
  return Boolean(event && Number(event.type) === 42);
}

function createEcgCapture() {
  let active = false;
  let packets = [];
  let droppedPackets = 0;
  let sampleCount = 0;
  let progress = 0;
  let latestStatus = null;

  function begin() {
    packets = [];
    droppedPackets = 0;
    sampleCount = 0;
    progress = 0;
    latestStatus = null;
    active = true;
    return snapshot();
  }

  function consume(event) {
    if (!active || !isEcgEvent(event)) return null;
    const name = String(event.name || '').toLowerCase();
    const content = event.content;

    if (name === 'ecg波形数据' && Array.isArray(content)) {
      if (!content.length || content.length > MAX_PACKET_SAMPLES || !content.every(Number.isFinite)
          || packets.length >= MAX_WAVEFORM_PACKETS || sampleCount + content.length > MAX_WAVEFORM_SAMPLES) {
        droppedPackets += 1;
      } else {
        packets.push(content.slice());
        sampleCount += content.length;
      }
      return { kind: 'waveform', capture: snapshot() };
    }

    if (name !== 'ecg测量' && name !== 'ecg测量结果') return null;
    if (!content || typeof content !== 'object' || Array.isArray(content)) return null;

    if (Number(content.leadOffType) > 4 || ['testPPG', 'charging', 'lowVoltage'].includes(content.wristbandStatus)) {
      active = false;
      return { kind: 'failure', capture: snapshot() };
    }
    const completed = 'diagParamBuf' in content
      || (Number(event.progress) === 100 && 'eightDiagnosticData' in content)
      || (!('progress' in event) && 'leadOffType' in content);
    if (completed) {
      active = false;
      progress = 100;
      return { kind: 'complete', capture: snapshot() };
    }
    if (Number.isFinite(event.progress)) {
      progress = Math.max(progress, Math.min(100, Number(event.progress)));
      latestStatus = {
        wristbandStatus: content.wristbandStatus,
        wearStatus: content.wearStatus,
      };
      return { kind: 'progress', capture: snapshot() };
    }

    return null;
  }

  function finish() {
    if (!active) return snapshot();
    active = false;
    return snapshot();
  }

  function cancel() {
    active = false;
    packets = [];
    droppedPackets = 0;
    sampleCount = 0;
    progress = 0;
    latestStatus = null;
    return snapshot();
  }

  function snapshot() {
    return {
      active,
      progress,
      waveformPackets: packets.slice(),
      droppedWaveformPackets: droppedPackets,
      status: latestStatus && { ...latestStatus },
    };
  }

  return { begin, consume, finish, cancel, snapshot };
}

module.exports = { createEcgCapture, isEcgEvent, MAX_WAVEFORM_PACKETS };
