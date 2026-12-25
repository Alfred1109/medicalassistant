const { request, getSession } = require('../../services/api');

// WeChat has one recorder for the whole app. Install listeners once, and
// drain a cancelled recording before allowing another field to acquire it.
let manager;
let owner;
function recorder() {
  if (manager) return manager;
  const device = wx.getRecorderManager();
  device.onStart(() => {
    if (!owner || owner.cancelled) { device.stop(); return; }
    owner.started = true;
    owner.page.recording();
  });
  device.onStop(({ tempFilePath }) => {
    const current = owner;
    owner = null;
    if (current && !current.cancelled) current.page.recorded(tempFilePath);
    else discard(tempFilePath);
  });
  device.onError(() => {
    const current = owner;
    owner = null;
    if (current && !current.cancelled) current.page.failed('无法录音，请检查微信麦克风权限');
  });
  device.onInterruptionBegin?.(() => {
    if (owner && !owner.cancelled) owner.page.failed('录音中断，请重录');
  });
  manager = device;
  return manager;
}

function discard(filePath) {
  if (filePath) wx.getFileSystemManager().unlink({ filePath, fail() {} });
}

const initial = { stage: '', seconds: 0, error: '', transcript: '', standard: '', formatted: false, playing: false };
Component({
  properties: {
    value: String, limit: { type: Number, value: 2000 }, compact: Boolean,
    disabled: { type: Boolean, observer(disabled) { if (disabled && this.data.stage) this.cancel(); } },
    target: { type: String, observer() { if (this.data.stage) this.cancel(); } },
  },
  data: { ...initial },
  lifetimes: { detached() { this.release(); } },
  pageLifetimes: { hide() { this.cancel(); } },
  methods: {
    release() {
      this._token = null;
      clearInterval(this._timer);
      if (owner?.page === this && !owner.cancelled) {
        owner.cancelled = true;
        if (owner.started && !owner.stopping) manager.stop();
      }
      this._player?.destroy();
      this._player = null;
      discard(this._file);
      this._file = '';
    },
    cancel() {
      this.release();
      this.setData({ ...initial });
    },
    failed(error) {
      this.release();
      this.setData({ ...initial, stage: 'failed', error });
    },
    current(token) {
      return !!token && token === this._token && token.session === getSession() && !this.data.disabled;
    },
    start() {
      if (this.data.disabled || owner) return;
      const session = getSession();
      if (session?.role !== 'patient') return;
      this.cancel();
      const token = this._token = { session };
      this.setData({ stage: 'asking' });
      wx.authorize({
        scope: 'scope.record',
        success: () => {
          if (!this.current(token) || owner) return;
          try {
            const device = recorder();
            owner = { page: this };
            device.start({ duration: 30000, sampleRate: 16000, numberOfChannels: 1, encodeBitRate: 48000, format: 'mp3' });
          } catch {
            owner = null;
            this.failed('当前环境无法录音，请检查麦克风');
          }
        },
        fail: () => { if (this.current(token)) this.failed('请在设置中允许使用麦克风'); },
      });
    },
    recording() {
      this.setData({ stage: 'recording' });
      this._timer = setInterval(() => this.setData({ seconds: Math.min(30, this.data.seconds + 1) }), 1000);
    },
    stop() {
      if (owner?.page !== this || this.data.stage !== 'recording') return;
      owner.stopping = true;
      this.setData({ stage: 'stopping' });
      manager.stop();
    },
    recorded(path) {
      clearInterval(this._timer);
      this._file = path;
      if (!this.current(this._token)) { this.cancel(); return; }
      if (!path) { this.failed('录音为空，请重录'); return; }
      const convertNow = this.data.stage === 'stopping';
      this.setData({ stage: 'ready' });
      if (convertNow) this.convert();
    },
    play() {
      if (!this._file || !this.current(this._token)) return;
      if (!this._player) {
        const player = this._player = wx.createInnerAudioContext();
        player.src = this._file;
        const finish = () => { if (player === this._player) this.setData({ playing: false }); };
        player.onEnded(finish);
        player.onError(finish);
      }
      if (this.data.playing) this._player.stop();
      else this._player.play();
      this.setData({ playing: !this.data.playing });
    },
    async convert() {
      const token = this._token;
      if (!this.current(token) || this.data.stage !== 'ready') return;
      this.setData({ stage: 'working', error: '' });
      try {
        const audio = await new Promise((resolve, reject) => wx.getFileSystemManager().readFile({
          filePath: this._file, success: res => resolve(res.data), fail: reject,
        }));
        if (!this.current(token)) return;
        const result = await request('/patient-voice/transcribe', {
          method: 'POST', header: { 'content-type': 'audio/mpeg' }, data: audio, timeout: 45000,
        });
        if (!this.current(token)) return;
        if (!result.transcript?.trim() || !result.standard_text?.trim()) throw new Error();
        this.setData({ stage: 'review', transcript: result.transcript, standard: result.standard_text });
      } catch (e) {
        if (this.current(token)) this.setData({ stage: 'ready',
          error: e?.statusCode === 422 ? '没听清，请靠近麦克风重录' : '转写失败，请重试或改用键盘' });
      }
    },
    mode(e) { this.setData({ formatted: e.currentTarget.dataset.mode === 'standard', error: '' }); },
    edit(e) { this.setData({ [this.data.formatted ? 'standard' : 'transcript']: e.detail.value, error: '' }); },
    insert() {
      if (this.data.stage !== 'review' || !this.current(this._token)) return;
      const { formatted, standard, transcript, value, limit } = this.data;
      const addition = (formatted ? standard : transcript).trim();
      if (!addition) return;
      const combined = value + (value && !/[\s，。！？,.!?]$/.test(value) ? ' ' : '') + addition;
      if (combined.length > limit) { this.setData({ error: '加上已有内容超出字数，请缩短后填入' }); return; }
      this.cancel();
      this.triggerEvent('insert', { value: combined });
    },
    noop() {},
  },
});
