import { useEffect, useId, useRef, useState } from 'react';
import { Alert, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  IconButton, Stack, TextField, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import httpClient from '../../services/httpClient';
import { Microphone } from './LineIcons';

type Props = {
  value: string; onChange: (value: string) => void;
  disabled: boolean; limit: number; compact?: boolean;
};
type Texts = { transcript: string; standard_text: string };
type Stage = 'closed' | 'asking' | 'recording' | 'stopping' | 'ready' | 'working' | 'review' | 'failed';

export default function VoiceInput({ value, onChange, disabled, limit, compact }: Props) {
  const { text } = useInterface();
  const title = useId();
  const [stage, setStage] = useState<Stage>('closed');
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const [texts, setTexts] = useState<Texts>({ transcript: '', standard_text: '' });
  const [mode, setMode] = useState<keyof Texts>('transcript');
  const clip = useRef<Blob>();
  const url = useRef('');
  const active = useRef<AbortController>();
  const recorder = useRef<MediaRecorder>();
  const label = text('语音录入', 'Voice input');
  const combined = value + (value && !/[\s，。！？,.!?]$/.test(value) ? ' ' : '') + texts[mode].trim();

  function dispose() {
    active.current?.abort();
    active.current = undefined;
    if (recorder.current?.state === 'recording') recorder.current.stop();
    recorder.current?.stream.getTracks().forEach(track => track.stop());
    recorder.current = undefined;
    clip.current = undefined;
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = '';
  }

  function close() {
    dispose();
    setStage('closed');
    setTexts({ transcript: '', standard_text: '' });
  }
  useEffect(() => {
    const hide = () => { if (document.hidden && active.current) close(); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); dispose(); };
  }, []);
  useEffect(() => { if (disabled) close(); }, [disabled]);

  async function convert() {
    const audio = clip.current;
    const controller = active.current;
    if (!audio || !controller) return;
    setError('');
    setStage('working');
    try {
      const { data } = await httpClient.post<Texts>('/patient-voice/transcribe', audio, {
        headers: { 'Content-Type': audio.type }, timeout: 45000, signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!data.transcript?.trim() || !data.standard_text?.trim()) throw new Error();
      setTexts(data);
      setMode('transcript');
      setStage('review');
    } catch (err) {
      if (controller.signal.aborted) return;
      const status = (err as { response?: { status: number } }).response?.status;
      setError(status === 422 ? text('没听清，请靠近麦克风重录。', 'Please record again closer to the mic.')
        : text('转写失败，请重试或改用键盘。', 'Could not transcribe. Retry or type instead.'));
      setStage('ready');
    }
  }

  function stop(convertNow: boolean) {
    const device = recorder.current;
    if (device?.state !== 'recording') return;
    setStage('stopping');
    device.stop();
    if (convertNow) device.addEventListener('stop', () => {
      if (recorder.current === device && clip.current) void convert();
    }, { once: true });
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
    const unavailable = text('无法录音，请检查麦克风和浏览器权限。', 'Check your microphone and browser permissions.');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      fail(text('当前环境不支持录音，请用支持录音的浏览器打开 HTTPS 页面。', 'Use a browser with microphone support over HTTPS.'));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const release = () => stream.getTracks().forEach(track => track.stop());
      if (signal.aborted || document.hidden) { release(); if (!signal.aborted) close(); return; }
      signal.addEventListener('abort', release, { once: true });
      const device = new MediaRecorder(stream, { audioBitsPerSecond: 64000 });
      recorder.current = device;
      const chunks: Blob[] = [];
      device.ondataavailable = event => { if (!signal.aborted && event.data.size) chunks.push(event.data); };
      device.onerror = () => fail(unavailable);
      device.onstop = () => {
        release();
        if (signal.aborted) return;
        if (!chunks.length) { fail(text('录音为空，请重录。', 'No audio. Record again.')); return; }
        clip.current = new Blob(chunks, { type: device.mimeType || chunks[0].type });
        url.current = URL.createObjectURL(clip.current);
        setStage('ready');
      };
      device.start();
      setStage('recording');
      const began = Date.now();
      const timer = window.setInterval(() => {
        const elapsed = Math.floor((Date.now() - began) / 1000);
        setSeconds(Math.min(30, elapsed));
        if (elapsed >= 30) stop(false);
      }, 250);
      const clear = () => window.clearInterval(timer);
      signal.addEventListener('abort', clear, { once: true });
      device.addEventListener('stop', clear, { once: true });
    } catch { fail(unavailable); }
  }

  const busy = ['asking', 'working', 'stopping'].includes(stage);
  return <>
    {compact ? <IconButton aria-label={label} title={label} color="primary" disabled={disabled} onClick={start}
      sx={{ width: 44, height: 44, alignSelf: 'center', bgcolor: 'action.hover' }}><Microphone /></IconButton>
      : <Button startIcon={<Microphone />} disabled={disabled} onClick={start}
          sx={{ alignSelf: 'flex-start', minHeight: 44 }}>{label}</Button>}
    <Dialog open={stage !== 'closed'} onClose={close} aria-labelledby={title} fullWidth maxWidth="xs"
      PaperProps={{ sx: { m: 2, width: 'calc(100% - 32px)' } }}>
      <DialogTitle id={title}>{label}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          {busy && <Stack direction="row" gap={1} alignItems="center" role="status"><CircularProgress size={20} />
            {stage === 'asking' ? text('请允许使用麦克风', 'Allow microphone access') :
              stage === 'working' ? text('正在转成文字…', 'Transcribing…') : text('正在结束录音…', 'Finishing…')}</Stack>}
          {stage === 'recording' && <Stack spacing={1} alignItems="center">
            <Microphone color="primary" sx={{ fontSize: 40 }} />
            <Typography variant="h6" role="status">{text('请说话', 'Speak now')}</Typography>
            <Typography sx={{ fontVariantNumeric: 'tabular-nums' }}>00:{String(seconds).padStart(2, '0')} / 00:30</Typography>
          </Stack>}
          {(stage === 'recording' || stage === 'ready') && <Typography color="text.secondary" variant="body2">
            {text('录音仅传到本系统转写，不会自动发送。', 'Audio goes to this system for transcription only. Nothing is sent as a message.')}
          </Typography>}
          {error && <Alert severity="error">{error}</Alert>}
          {url.current && <audio controls aria-label={text('回听录音', 'Play recording')} src={url.current} style={{ width: '100%' }} />}
          {stage === 'review' && <>
            <ToggleButtonGroup fullWidth exclusive value={mode} onChange={(_, next) => { if (next) setMode(next); }}>
              <ToggleButton value="transcript">{text('原话', 'Original')}</ToggleButton>
              <ToggleButton value="standard_text">{text('标准表达', 'Standard wording')}</ToggleButton>
            </ToggleButtonGroup>
            <TextField multiline minRows={3} maxRows={7} label={text('核对后填入', 'Review before inserting')}
              value={texts[mode]} onChange={e => setTexts({ ...texts, [mode]: e.target.value })}
              error={combined.length > limit} helperText={combined.length > limit
                ? text('加上已有内容超出字数，请缩短后填入。', 'Too long with existing text. Shorten before inserting.')
                : text('请核对数字、时间和有无不适。', 'Check numbers, timing and symptoms.')} />
          </>}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, p: 2 }} disableSpacing>
        <Button onClick={close}>{text('取消', 'Cancel')}</Button>
        {!busy && stage !== 'recording' && <Button onClick={start}>{text('重录', 'Record again')}</Button>}
        {stage === 'recording' && <Button variant="contained" onClick={() => stop(true)}>{text('结束并转文字', 'Stop & transcribe')}</Button>}
        {stage === 'ready' && <Button variant="contained" onClick={convert}>{text('转为文字', 'Transcribe')}</Button>}
        {stage === 'review' && <Button variant="contained" disabled={disabled || !texts[mode].trim() || combined.length > limit}
          onClick={() => { onChange(combined); close(); }}>{text('确认填入', 'Insert')}</Button>}
      </DialogActions>
    </Dialog>
  </>;
}
