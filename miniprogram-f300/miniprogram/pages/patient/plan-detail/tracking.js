// One camera owner: VisionKit receives sampled RGBA frames, never opens a second camera.
const plain = { dots: [], hint: '普通录像 · 提交后由服务器分析', live: false };
function guidance(anchors) {
  const result = { dots: [], live: true };
  if (!anchors?.length) return { ...result, hint: '未检测到人体，请检查入镜范围' };
  if (anchors.length !== 1) return { ...result, hint: '画面中有多人，请单人入镜' };
  const { points, confidence, origin, size } = anchors[0];
  const dots = (points || []).filter((p, i) => p && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 &&
    Number.isFinite(p.x) && Number.isFinite(p.y) && confidence?.[i] >= 0.5
  ).map(p => ({ x: Math.round(p.x * 100), y: Math.round(p.y * 100) }));
  if (dots.length < 4) return { ...result, hint: '关键点不清晰，请检查光线和遮挡' };
  const edge = origin && size && (origin.x < .025 || origin.y < .025 ||
    origin.x + size.width > .975 || origin.y + size.height > .975);
  return { ...result, dots, hint: edge ? '身体靠近画面边缘，请调整取景' : '已检测到人体，请保持入镜' };
}
function track(camera, display) {
  let session, listener, watchdog, closed = false, pending = false, last = -Infinity;
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(watchdog);
    try { listener?.stop(); } catch (_) {}
    try { session?.stop(); } catch (_) {}
    try { session?.destroy(); } catch (_) {}
  }
  function fallback() {
    if (closed) return;
    close();
    display(plain);
  }
  function reset() {
    clearTimeout(watchdog);
    watchdog = setTimeout(fallback, 3000);
  }
  function update(anchors) {
    if (closed) return;
    pending = false;
    reset();
    display(guidance(anchors));
  }
  try {
    reset();
    session = wx.createVKSession({ version: 'v1', track: { body: { mode: 2 } } });
    session.start(err => {
      if (closed) return;
      if (err) return fallback();
      try {
        session.on('addAnchors', update);
        session.on('updateAnchors', update);
        session.on('removeAnchors', () => update([]));
        listener = camera.onCameraFrame(({ data, width, height }) => {
          if (closed || pending || Date.now() - last < 150) return;
          pending = true;
          last = Date.now();
          try {
            session.detectBody({ frameBuffer: data, width, height, sourceType: 0 });
          } catch (_) { fallback(); }
        });
        listener.start({ fail: fallback });
      } catch (_) { fallback(); }
    });
  } catch (_) { fallback(); }
  return close;
}
module.exports = { track, guidance, plain };
