const MAX_SAMPLES = 120000;

function extractWaveformSamples(records, sampleKey) {
  if (!Array.isArray(records)) return [];
  const samples = [];
  for (const record of records) {
    const values = record?.[sampleKey];
    if (!Array.isArray(values) || values.length + samples.length > MAX_SAMPLES) return [];
    for (const sample of values) {
      if (!Number.isFinite(sample)) return [];
      samples.push(sample);
    }
  }
  return samples;
}

function drawWaveform(context, width, height, samples) {
  context.setStrokeStyle('#e0e9e5');
  context.setLineWidth(1);
  context.beginPath();
  for (let x = 0; x < width; x += 16) {
    context.moveTo(x, 0);
    context.lineTo(x, height);
  }
  for (let y = 0; y < height; y += 16) {
    context.moveTo(0, y);
    context.lineTo(width, y);
  }
  context.stroke();

  let low = samples[0], high = low;
  for (const sample of samples) {
    low = Math.min(low, sample);
    high = Math.max(high, sample);
  }
  const span = high - low;
  const position = value => {
    if (high === low) return height / 2;
    const ratio = Number.isFinite(span) ? (value - low) / span : (value / 2 - low / 2) / (high / 2 - low / 2);
    return height - 8 - (height - 16) * ratio;
  };

  context.beginPath();
  context.setStrokeStyle('#076e50');
  const columns = Math.max(2, Math.min(Math.floor(width), samples.length));
  // Preserve the extrema in their original order so short spikes remain visible at display resolution.
  for (let i = 0; i < columns; i++) {
    const start = Math.floor(i * samples.length / columns);
    const end = Math.floor((i + 1) * samples.length / columns);
    let minimum = start, maximum = start;
    for (let j = start + 1; j < end; j++) {
      if (samples[j] < samples[minimum]) minimum = j;
      if (samples[j] > samples[maximum]) maximum = j;
    }
    const x = 1 + i * (width - 2) / (columns - 1);
    if (i === 0) context.moveTo(x, position(samples[start]));
    else context.lineTo(x, position(samples[start]));
    context.lineTo(x, position(samples[Math.min(minimum, maximum)]));
    context.lineTo(x, position(samples[Math.max(minimum, maximum)]));
    context.lineTo(x, position(samples[end - 1]));
  }
  context.stroke();
  context.draw();
}

function renderEcgWaveform(runtime, canvasId, samples, current, onError) {
  if (!current() || samples.length < 2) return;
  const fail = () => { if (current()) onError(); };
  try {
    runtime.createSelectorQuery().select('#' + canvasId).boundingClientRect(rect => {
      if (!current()) return;
      if (!Number.isFinite(rect?.width) || rect.width < 2 || !Number.isFinite(rect.height) || rect.height < 16) {
        fail();
        return;
      }
      try {
        drawWaveform(runtime.createCanvasContext(canvasId), rect.width, rect.height, samples);
      } catch (_) { fail(); }
    }).exec();
  } catch (_) { fail(); }
}

module.exports = { extractWaveformSamples, renderEcgWaveform };
