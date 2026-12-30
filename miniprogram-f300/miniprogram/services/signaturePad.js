// Store only the bounded, normalized lines in memory. No file or storage copy.
function createSignaturePad(onChange) {
  let ctx, width, height, line;
  const strokes = [];
  let count = 0;
  function ready() {
    return strokes.some(row => [0,1].some(axis => {
      const values = row.map(p => p[axis]);
      return Math.max(...values) - Math.min(...values) >= 20;
    }));
  }
  function clear() {
    strokes.length = count = 0;
    line = null;
    ctx?.clearRect(0, 0, width, height);
    onChange(false, false);
  }
  function point(event) {
    const touch = event.touches?.[0];
    if (!ctx || !line || !touch || count >= 4096) return;
    const x = Math.round(Math.min(1, Math.max(0, touch.x / width)) * 1000);
    const y = Math.round(Math.min(1, Math.max(0, touch.y / height)) * 500);
    if (!Number.isFinite(x + y)) return;
    const last = line[line.length - 1];
    if (last && last[0] === x && last[1] === y) return;
    if (last) {
      ctx.beginPath();
      ctx.moveTo(last[0] * width / 1000, last[1] * height / 500);
      ctx.lineTo(x * width / 1000, y * height / 500);
      ctx.stroke();
    }
    line.push([x,y]);
    count++;
  }
  return {
    mount({ node, width: w, height: h }) {
      if (!node || !w || !h) return false;
      width = w; height = h;
      node.width = w * 2; node.height = h * 2;
      ctx = node.getContext('2d');
      ctx.scale(2, 2);
      ctx.lineWidth = 2.5; ctx.lineCap = 'round'; ctx.strokeStyle = '#18243a';
      clear();
      return true;
    },
    start(event) {
      line = null;
      if (!ctx || strokes.length >= 100 || count >= 4096) return;
      line = [];
      strokes.push(line);
      point(event);
      onChange(false, true);
    },
    point,
    end() { line = null; onChange(ready(), !!count, count >= 4096 || strokes.length >= 100); },
    clear,
    snapshot() { return ready() ? strokes.filter(s => s.length > 1).map(s => s.slice()) : null; },
  };
}
module.exports = { createSignaturePad };
