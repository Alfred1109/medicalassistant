const { track } = require('./tracking');
const limit = 15;
Component({
  properties: { title: String },
  data: { phase: 'opening', hint: '正在准备相机…', dots: [], live: false, seconds: 0, path: '' },
  lifetimes: {
    attached() { this.guard('相机启动超时，请检查权限或改选视频'); },
    detached() { this.dispose(); },
  },
  pageLifetimes: {
    hide() { this.cancel(); },
  },
  methods: {
    guard(message) {
      clearTimeout(this.timeout);
      this.timeout = setTimeout(() => this.fail(message), 10000);
    },
    dispose() {
      if (this.closed) return;
      this.closed = true;
      clearInterval(this.timer);
      clearTimeout(this.timeout);
      this.stopTracking?.();
      if (this.data.phase === 'recording') {
        try { this.camera.stopRecord({}); } catch (_) {}
      }
    },
    cancel() {
      this.dispose();
      this.triggerEvent('dismiss');
    },
    fail(message) {
      if (this.closed || this.data.phase === 'review') return;
      this.dispose();
      this.setData({ phase: 'error', live: false, dots: [], hint: message });
    },
    cameraError() {
      if (!['saving', 'checking'].includes(this.data.phase)) this.fail('相机不可用，请检查相机和麦克风权限或选择已有视频');
    },
    ready() {
      if (this.closed || this.data.phase !== 'opening') return;
      clearTimeout(this.timeout);
      try {
        this.camera = wx.createCameraContext();
        if (!this.camera?.startRecord || !this.camera.stopRecord) return this.cameraError();
      } catch (_) { return this.cameraError(); }
      this.setData({ phase: 'ready', hint: '正在检测本机辅助能力…' });
      this.stopTracking = track(this.camera, state => this.setData(state));
    },
    countdown() {
      if (this.closed || this.data.phase !== 'ready') return;
      this.setData({ phase: 'countdown', seconds: 3 });
      this.timer = setInterval(() => {
        if (this.data.seconds > 1) return this.setData({ seconds: this.data.seconds - 1 });
        clearInterval(this.timer);
        this.begin();
      }, 1000);
    },
    begin() {
      if (this.closed) return;
      this.setData({ phase: 'starting', seconds: 0 });
      this.guard('启动录像超时，请改选视频');
      try {
        this.camera.startRecord({
          timeout: limit + 2,
          timeoutCallback: res => this.finish(res),
          fail: () => this.fail('无法录像，请检查相机和麦克风权限或选择已有视频'),
          success: () => {
            if (this.closed) return this.camera.stopRecord({});
            if (this.data.phase !== 'starting') return;
            clearTimeout(this.timeout);
            this.setData({ phase: 'recording' });
            const start = Date.now();
            this.timer = setInterval(() => {
              const seconds = Math.floor((Date.now() - start) / 1000);
              if (seconds >= limit) return this.stop();
              if (seconds !== this.data.seconds) this.setData({ seconds });
            }, 250);
          },
        });
      } catch (_) { this.cameraError(); }
    },
    stop() {
      if (this.closed || this.data.phase !== 'recording') return;
      clearInterval(this.timer);
      this.stopTracking?.();
      this.setData({ phase: 'saving', live: false, dots: [], hint: '正在保存到本机…' });
      this.guard('录像保存超时，请重录');
      try {
        this.camera.stopRecord({ compressed: false, success: res => this.finish(res),
          fail: () => this.fail('未能保存视频，请重录') });
      } catch (_) { this.fail('未能保存视频，请重录'); }
    },
    finish(res) {
      if (this.closed || !['starting','recording','saving'].includes(this.data.phase)) return;
      clearInterval(this.timer);
      this.stopTracking?.();
      const path = res?.tempVideoPath;
      if (!path || !/\.(mp4|webm)$/i.test(path)) return this.fail('录像中断或格式不支持，请选择 MP4 或 WebM 视频');
      this.setData({ phase: 'checking', live: false, dots: [], hint: '正在检查视频…' });
      this.guard('视频检查超时，请重录');
      wx.getFileSystemManager().getFileInfo({ filePath: path,
        fail: () => this.fail('无法读取视频，请重录'),
        success: ({ size }) => {
          if (this.closed) return;
          if (!size || size > 20 * 1024 * 1024) return this.fail('视频为空或超过 20 MB，请缩短录制时间');
          clearTimeout(this.timeout);
          this.setData({ path, phase: 'review', hint: '仅保存在本机，提交反馈后才会上传供服务器分析和医护核验。' });
        },
      });
    },
    useVideo() {
      if (!this.closed && this.data.phase === 'review') this.triggerEvent('accept', { path: this.data.path });
    },
    noop() {},
  },
});
