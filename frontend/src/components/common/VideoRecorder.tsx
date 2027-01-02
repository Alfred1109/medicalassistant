import { useEffect, useId, useRef, useState } from 'react';
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions,
  DialogContent, DialogTitle, IconButton, Stack, Typography, useMediaQuery, useTheme,
} from '@mui/material';
import { Close, Videocam } from '@mui/icons-material';
import { useInterface } from '../../interface/InterfaceProvider';

type Props = {
  disabled?: boolean;
  maxSeconds?: number;
  onRecorded: (file: File) => void;
};

type Stage = 'closed' | 'asking' | 'recording' | 'stopping' | 'ready' | 'failed';

const CANDIDATE_MIME_TYPES = [
  'video/mp4',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
];

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return undefined;
  }
  return CANDIDATE_MIME_TYPES.find(type => MediaRecorder.isTypeSupported(type));
}

export default function VideoRecorder({ disabled = false, maxSeconds = 60, onRecorded }: Props) {
  const { text } = useInterface();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const titleId = useId();
  const [stage, setStage] = useState<Stage>('closed');
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const clip = useRef<Blob>();
  const active = useRef<AbortController>();
  const recorder = useRef<MediaRecorder>();
  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream>();
  const urlRef = useRef('');
  const label = text('录制训练视频', 'Record video');

  function dispose() {
    active.current?.abort();
    active.current = undefined;
    if (recorder.current?.state === 'recording') {
      recorder.current.stop();
    }
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = undefined;
    recorder.current = undefined;
    if (liveVideoRef.current) {
      liveVideoRef.current.srcObject = null;
    }
    clip.current = undefined;
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = '';
    }
    setPreviewUrl('');
  }

  function close() {
    dispose();
    setStage('closed');
    setError('');
  }

  useEffect(() => {
    const hide = () => { if (document.hidden && active.current) close(); };
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      dispose();
    };
  }, []);

  useEffect(() => {
    if (disabled) close();
  }, [disabled]);

  useEffect(() => {
    if (stage === 'recording' && liveVideoRef.current && streamRef.current) {
      liveVideoRef.current.srcObject = streamRef.current;
      void liveVideoRef.current.play().catch(() => {});
    }
  }, [stage]);

  function stop() {
    const device = recorder.current;
    if (device?.state !== 'recording') return;
    setStage('stopping');
    device.stop();
  }

  async function start() {
    dispose();
    setError('');
    setSeconds(0);
    setStage('asking');
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;

    const fail = (message: string) => {
      if (signal.aborted) return;
      dispose();
      setError(message);
      setStage('failed');
    };

    const unavailable = text(
      '无法打开摄像头，请检查摄像头连接与浏览器权限。',
      'Check your camera and browser permissions.',
    );
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      fail(text(
        '当前环境不支持网页录像，请使用 HTTPS/localhost 和现代浏览器，或改用“上传图片或视频”。',
        'Use a modern browser over HTTPS/localhost, or select a video file instead.',
      ));
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      const release = () => {
        stream.getTracks().forEach(track => track.stop());
        if (liveVideoRef.current) liveVideoRef.current.srcObject = null;
      };
      if (signal.aborted || document.hidden) {
        release();
        if (!signal.aborted) close();
        return;
      }
      signal.addEventListener('abort', release, { once: true });

      const mimeType = pickMimeType();
      const options: MediaRecorderOptions = mimeType
        ? { mimeType, videoBitsPerSecond: 1_200_000 }
        : { videoBitsPerSecond: 1_200_000 };
      const device = new MediaRecorder(stream, options);
      recorder.current = device;

      const chunks: Blob[] = [];
      device.ondataavailable = event => {
        if (!signal.aborted && event.data.size > 0) chunks.push(event.data);
      };
      device.onerror = () => fail(unavailable);
      device.onstop = () => {
        release();
        if (signal.aborted) return;
        if (!chunks.length) {
          fail(text('录像为空，请重录。', 'No video captured. Record again.'));
          return;
        }
        const rawType = (device.mimeType || chunks[0].type || 'video/webm').split(';', 1)[0].trim().toLowerCase();
        const safeType = rawType === 'video/mp4' ? 'video/mp4' : 'video/webm';
        const blob = new Blob(chunks, { type: safeType });
        clip.current = blob;
        const nextUrl = URL.createObjectURL(blob);
        urlRef.current = nextUrl;
        setPreviewUrl(nextUrl);
        setStage('ready');
      };

      device.start();
      setStage('recording');
      const began = Date.now();
      const timer = window.setInterval(() => {
        const elapsed = Math.floor((Date.now() - began) / 1000);
        setSeconds(Math.min(maxSeconds, elapsed));
        if (elapsed >= maxSeconds) stop();
      }, 250);
      const clear = () => window.clearInterval(timer);
      signal.addEventListener('abort', clear, { once: true });
      device.addEventListener('stop', clear, { once: true });
    } catch {
      fail(unavailable);
    }
  }

  function confirm() {
    const blob = clip.current;
    if (!blob) return;
    const ext = blob.type === 'video/mp4' ? 'mp4' : 'webm';
    const file = new File([blob], `recorded-training-${Date.now()}.${ext}`, { type: blob.type });
    onRecorded(file);
    close();
  }

  const busy = stage === 'asking' || stage === 'stopping';
  const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');
  const maxMm = String(Math.floor(maxSeconds / 60)).padStart(2, '0');
  const maxSs = String(maxSeconds % 60).padStart(2, '0');

  return <>
    <Button
      startIcon={<Videocam />}
      variant="outlined"
      disabled={disabled}
      onClick={start}
      sx={{ minHeight: 44 }}
    >
      {label}
    </Button>
    <Dialog
      open={stage !== 'closed'}
      onClose={close}
      aria-labelledby={titleId}
      fullScreen={isMobile}
      fullWidth
      maxWidth="sm"
      PaperProps={{ sx: isMobile ? { bgcolor: 'background.default' } : { m: 2, width: 'calc(100% - 32px)' } }}
    >
      <DialogTitle id={titleId} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', py: isMobile ? 1.25 : 2, borderBottom: 1, borderColor: 'divider' }}>
        <Box component="span">{label}</Box>
        <IconButton aria-label={text('关闭', 'Close')} onClick={close} size="small" sx={{ width: 36, height: 36 }}>
          <Close fontSize="small" />
        </IconButton>
      </DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', px: isMobile ? 1.5 : 3 }}>
        <Stack spacing={2} sx={{ width: '100%' }}>
          {busy && (
            <Stack direction="row" gap={1} alignItems="center" role="status">
              <CircularProgress size={20} />
              {stage === 'asking'
                ? text('请允许使用摄像头', 'Allow camera access')
                : text('正在结束录像…', 'Finishing…')}
            </Stack>
          )}
          {stage === 'recording' && (
            <Stack spacing={1.25} alignItems="center">
              <Box
                component="video"
                ref={liveVideoRef}
                muted
                playsInline
                autoPlay
                sx={{ width: '100%', maxHeight: isMobile ? '62dvh' : 360, borderRadius: 2, bgcolor: 'black', objectFit: 'contain' }}
              />
              <Typography sx={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700 }} role="status">
                {mm}:{ss} / {maxMm}:{maxSs}
              </Typography>
            </Stack>
          )}
          {stage === 'ready' && previewUrl && (
            <Box
              component="video"
              src={previewUrl}
              controls
              playsInline
              sx={{ width: '100%', maxHeight: isMobile ? '62dvh' : 360, borderRadius: 2, bgcolor: 'black', objectFit: 'contain' }}
            />
          )}
          {(stage === 'recording' || stage === 'ready') && (
            <Typography color="text.secondary" variant="body2">
              {text(
                '录像仅用于随本条执行记录提交，提交后后端会自动进行动作姿态分析；不会开启麦克风录音。',
                'Silent video only. After you submit, the server runs asynchronous pose analysis.',
              )}
            </Typography>
          )}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap' }}>
        <Button onClick={close}>{text('取消', 'Cancel')}</Button>
        {stage === 'failed' && (
          <Button variant="contained" onClick={start}>{text('重试', 'Retry')}</Button>
        )}
        {stage === 'recording' && (
          <Button variant="contained" color="error" onClick={stop}>{text('停止录制', 'Stop')}</Button>
        )}
        {stage === 'ready' && <>
          <Button onClick={start}>{text('重录', 'Re-record')}</Button>
          <Button variant="contained" onClick={confirm}>{text('使用该视频', 'Use video')}</Button>
        </>}
      </DialogActions>
    </Dialog>
  </>;
}
