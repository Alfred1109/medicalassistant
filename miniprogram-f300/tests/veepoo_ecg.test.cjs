const assert = require('node:assert/strict');
const { createEcgCapture, MAX_WAVEFORM_PACKETS } = require('../miniprogram/utils/veepooEcg');

const capture = createEcgCapture();
capture.begin();

assert.equal(capture.consume({ type: 51, name: '心率', content: {} }), null);
const progress = capture.consume({
  type: 42,
  name: 'ecg测量',
  progress: 25,
  content: { wristbandStatus: 'open', wearStatus: 'wearPass' },
});
assert.equal(progress.kind, 'progress');
assert.equal(progress.capture.progress, 25);
assert.equal(progress.capture.status.wearStatus, 'wearPass');

const sourcePacket = [1, 2, 3];
assert.equal(capture.consume({ type: 42, name: 'ecg波形数据', content: sourcePacket }).kind, 'waveform');
sourcePacket.push(4);
assert.deepEqual(capture.snapshot().waveformPackets, [[1, 2, 3]]);

for (let index = 1; index < MAX_WAVEFORM_PACKETS; index += 1) {
  capture.consume({ type: 42, name: 'ecg波形数据', content: [index] });
}
capture.consume({ type: 42, name: 'ecg波形数据', content: ['overflow'] });
assert.equal(capture.snapshot().waveformPackets.length, MAX_WAVEFORM_PACKETS);
assert.equal(capture.snapshot().droppedWaveformPackets, 1);

const result = { leadOffType: 0, diagParamBuf: [0, 1] };
const complete = capture.consume({ type: 42, name: 'ecg测量', content: result });
assert.equal(complete.kind, 'complete');
assert.equal(complete.capture.active, false);
assert.equal(complete.capture.progress, 100);
assert.equal(capture.consume({ type: 42, name: 'ecg波形数据', content: [9] }), null);

capture.begin();
assert.equal(capture.snapshot().waveformPackets.length, 0);
assert.equal(capture.cancel().progress, 0);
console.log('PASS: Veepoo ECG progress, waveform cap, completion, and cancellation');
