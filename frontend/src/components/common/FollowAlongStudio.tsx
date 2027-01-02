import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert, Box, Button, Chip, CircularProgress, Stack, Typography,
} from '@mui/material';
import {
  AccessibilityNew, CheckCircle, FiberManualRecord, Replay, Stop, Videocam, VideocamOff,
} from '@mui/icons-material';
import { useInterface } from '../../interface/InterfaceProvider';

type Props = {
  videoUrl?: string | null;
  imageUrls?: string[];
  onRecorded?: (file: File) => void;
  disabled?: boolean;
  maxSeconds?: number;
};

type Landmark = { x: number; y: number; z: number; visibility?: number };

// Standard MediaPipe Pose skeleton connections (torso, arms, legs, shoulders/hips).
const POSE_CONNECTIONS: ReadonlyArray<[number, number]> = [
  [11, 12], [11, 23], [12, 24], [23, 24],
  [11, 13], [13, 15], [12, 14], [14, 16],
  [23, 25], [25, 27], [24, 26], [26, 28],
  [27, 29], [29, 31], [28, 30], [30, 32],
];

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

function jointAngle(a?: Landmark, b?: Landmark, c?: Landmark): number | null {
  if (!a || !b || !c) return null;
  if ((a.visibility ?? 1) < 0.4 || (b.visibility ?? 1) < 0.4 || (c.visibility ?? 1) < 0.4) return null;
  const abx = a.x - b.x;
  const aby = a.y - b.y;
  const cbx = c.x - b.x;
  const cby = c.y - b.y;
  const mag = Math.hypot(abx, aby) * Math.hypot(cbx, cby);
  if (mag < 1e-6) return null;
  const cos = Math.max(-1, Math.min(1, (abx * cbx + aby * cby) / mag));
  return Math.round((Math.acos(cos) * 180) / Math.PI);
}

type PoseState = 'idle' | 'loading' | 'ready' | 'unavailable';
type CamState = 'idle' | 'starting' | 'preview' | 'recording' | 'ready' | 'error';

export default function FollowAlongStudio({
  videoUrl,
  imageUrls = [],
  onRecorded,
  disabled = false,
  maxSeconds = 60,
}: Props) {
  const { text } = useInterface();
  const [camState, setCamState] = useState<CamState>('idle');
  const [poseState, setPoseState] = useState<PoseState>('idle');
  const [skeletonOn, setSkeletonOn] = useState(true);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const [videoError, setVideoError] = useState(false);
  const [previewUrl, setPreviewUrl] = useState('');
  const [poseTip, setPoseTip] = useState<{ label: string; tone: 'success' | 'warning' | 'default' }>({
    label: '',
    tone: 'default',
  });
  const [angles, setAngles] = useState<{ shoulderTilt?: number; leftElbow?: number | null; rightElbow?: number | null; leftKnee?: number | null; rightKnee?: number | null }>({});

  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream>();
  const recorderRef = useRef<MediaRecorder>();
  const clipRef = useRef<Blob>();
  const previewUrlRef = useRef('');
  const rafRef = useRef<number>();
  const landmarkerRef = useRef<{ detectForVideo: (video: HTMLVideoElement, timestampMs: number) => { landmarks?: Landmark[][] }; close?: () => void } | null>(null);
  const lastFrameRef = useRef(0);

  const stopCamera = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = undefined;
    }
    if (recorderRef.current?.state === 'recording') {
      recorderRef.current.stop();
    }
    recorderRef.current = undefined;
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = undefined;
    if (liveVideoRef.current) liveVideoRef.current.srcObject = null;
    const canvas = overlayRef.current;
    if (canvas) canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    setPoseTip({ label: '', tone: 'default' });
    setAngles({});
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
      landmarkerRef.current?.close?.();
      landmarkerRef.current = null;
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    };
  }, [stopCamera]);

  useEffect(() => {
    if (camState !== 'recording') return;
    const timer = window.setInterval(() => {
      setSeconds(prev => {
        if (prev + 1 >= maxSeconds) {
          recorderRef.current?.stop();
          return maxSeconds;
        }
        return prev + 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [camState, maxSeconds]);

  const loadLandmarker = useCallback(async () => {
    if (landmarkerRef.current) {
      setPoseState('ready');
      return landmarkerRef.current;
    }
    setPoseState('loading');
    try {
      const cdnBase = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18';
      const mod = await import(/* @vite-ignore */ `${cdnBase}/vision_bundle.mjs`) as {
        FilesetResolver: { forVisionTasks: (base: string) => Promise<unknown> };
        PoseLandmarker: {
          createFromOptions: (vision: unknown, opts: Record<string, unknown>) => Promise<{
            detectForVideo: (video: HTMLVideoElement, timestampMs: number) => { landmarks?: Landmark[][] };
            close?: () => void;
          }>;
        };
      };
      const vision = await mod.FilesetResolver.forVisionTasks(`${cdnBase}/wasm`);
      const landmarker = await mod.PoseLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        numPoses: 1,
      });
      landmarkerRef.current = landmarker;
      setPoseState('ready');
      return landmarker;
    } catch {
      setPoseState('unavailable');
      return null;
    }
  }, []);

  const drawFrame = useCallback(() => {
    const video = liveVideoRef.current;
    const canvas = overlayRef.current;
    const landmarker = landmarkerRef.current;
    if (!video || !canvas || !streamRef.current) return;

    if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
      }
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (skeletonOn && landmarker) {
          const now = performance.now();
          if (now - lastFrameRef.current >= 50) {
            lastFrameRef.current = now;
            try {
              const result = landmarker.detectForVideo(video, now);
              const pts = result.landmarks?.[0];
              if (pts && pts.length >= 25) {
                const lSh = pts[11];
                const rSh = pts[12];
                const tilt = lSh && rSh ? Math.round(Math.abs(lSh.y - rSh.y) * 100) : 0;
                const balanced = tilt <= 6;
                const lineColor = balanced ? '#22c55e' : '#f59e0b';

                ctx.save();
                ctx.lineWidth = Math.max(3, canvas.width / 180);
                ctx.lineCap = 'round';
                ctx.strokeStyle = lineColor;
                for (const [i, j] of POSE_CONNECTIONS) {
                  const a = pts[i];
                  const b = pts[j];
                  if (!a || !b || (a.visibility ?? 1) < 0.35 || (b.visibility ?? 1) < 0.35) continue;
                  ctx.beginPath();
                  ctx.moveTo(a.x * canvas.width, a.y * canvas.height);
                  ctx.lineTo(b.x * canvas.width, b.y * canvas.height);
                  ctx.stroke();
                }
                for (let k = 11; k <= 32; k++) {
                  const p = pts[k];
                  if (!p || (p.visibility ?? 1) < 0.35) continue;
                  ctx.beginPath();
                  ctx.fillStyle = '#ffffff';
                  ctx.strokeStyle = lineColor;
                  ctx.lineWidth = 2;
                  ctx.arc(p.x * canvas.width, p.y * canvas.height, Math.max(4, canvas.width / 140), 0, Math.PI * 2);
                  ctx.fill();
                  ctx.stroke();
                }
                ctx.restore();

                setAngles({
                  shoulderTilt: tilt,
                  leftElbow: jointAngle(pts[11], pts[13], pts[15]),
                  rightElbow: jointAngle(pts[12], pts[14], pts[16]),
                  leftKnee: jointAngle(pts[23], pts[25], pts[27]),
                  rightKnee: jointAngle(pts[24], pts[26], pts[28]),
                });
                setPoseTip({
                  label: balanced
                    ? text('双肩平稳，姿态良好', 'Shoulders level')
                    : text('请保持双肩水平', 'Level your shoulders'),
                  tone: balanced ? 'success' : 'warning',
                });
              } else {
                setPoseTip({
                  label: text('请退后一点，让上半身/全身入镜', 'Step back into frame'),
                  tone: 'default',
                });
              }
            } catch {
              // Ignore occasional single-frame decode hiccups.
            }
          }
        }
      }
    }
    rafRef.current = requestAnimationFrame(drawFrame);
  }, [skeletonOn, text]);

  useEffect(() => {
    if ((camState === 'preview' || camState === 'recording') && streamRef.current && liveVideoRef.current) {
      liveVideoRef.current.srcObject = streamRef.current;
      void liveVideoRef.current.play().catch(() => {});
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(drawFrame);
    }
  }, [camState, drawFrame]);

  async function openCamera() {
    setError('');
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = '';
      setPreviewUrl('');
    }
    clipRef.current = undefined;
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(text('当前浏览器不支持摄像头访问，请使用新版 Chrome / Safari 或手机浏览器。', 'Camera is not supported in this browser.'));
      setCamState('error');
      return;
    }
    setCamState('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      setCamState('preview');
      if (skeletonOn) {
        void loadLandmarker();
      }
    } catch {
      setError(text('无法打开摄像头，请检查浏览器权限或确认未被其他应用占用。', 'Unable to open camera. Check browser permissions.'));
      setCamState('error');
    }
  }

  function startRecording() {
    const stream = streamRef.current;
    if (!stream || typeof MediaRecorder === 'undefined') {
      setError(text('当前环境不支持直接录像，可直接提交反馈或上传本地视频。', 'Recording is not supported here.'));
      return;
    }
    const mimeType = pickMimeType();
    const chunks: BlobPart[] = [];
    const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    recorderRef.current = rec;
    setSeconds(0);
    rec.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data); };
    rec.onstop = () => {
      const blob = new Blob(chunks, { type: rec.mimeType || mimeType || 'video/webm' });
      clipRef.current = blob;
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      const url = URL.createObjectURL(blob);
      previewUrlRef.current = url;
      setPreviewUrl(url);
      stopCamera();
      setCamState('ready');
    };
    rec.start(500);
    setCamState('recording');
  }

  function stopRecording() {
    if (recorderRef.current?.state === 'recording') {
      recorderRef.current.stop();
    }
  }

  function useRecording() {
    const blob = clipRef.current;
    if (!blob || !onRecorded) return;
    const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
    const file = new File([blob], `follow-along-${Date.now()}.${ext}`, { type: blob.type || `video/${ext}` });
    onRecorded(file);
  }

  const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');
  const hasMedia = Boolean(videoUrl) || imageUrls.length > 0;

  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) minmax(0, 1fr)' },
        gap: 2,
        alignItems: 'start',
      }}
    >
      {/* Left / Top: Reference demo playback */}
      <Box
        sx={{
          p: 1.5,
          borderRadius: 'var(--radius-panel)',
          bgcolor: 'var(--rehab-surface-container)',
        }}
      >
        <Stack direction="row" alignItems="center" justifyContent="space-between" mb={1}>
          <Typography variant="subtitle2" fontWeight={700}>
            {text('示范动作', 'Reference demo')}
          </Typography>
          <Chip size="small" label={text('循环跟练', 'Loop')} color="primary" />
        </Stack>
        {videoUrl ? (
          <Box sx={{ borderRadius: 'var(--radius-control)', overflow: 'hidden', bgcolor: '#000' }}>
            <video
              src={videoUrl}
              controls
              loop
              playsInline
              preload="metadata"
              aria-label={text('本项示范动作视频', 'Reference exercise video')}
              onError={() => setVideoError(true)}
              style={{ width: '100%', maxHeight: 300, display: 'block' }}
            />
          </Box>
        ) : !hasMedia ? (
          <Typography variant="body2" color="text.secondary" sx={{ py: 3, textAlign: 'center' }}>
            {text('本项没有发布指导视频或图片。', 'No demo video or images published for this item.')}
          </Typography>
        ) : null}
        {videoError && (
          <Alert severity="warning" sx={{ mt: 1 }}>
            {text('示范视频暂时无法播放，可先参考下方图示或文字安排。', 'Video unavailable; check the illustrations below.')}
          </Alert>
        )}
        {imageUrls.length > 0 && (
          <Stack direction="row" spacing={1} mt={1.25} sx={{ overflowX: 'auto', pb: 0.5 }}>
            {imageUrls.map((imgUrl, idx) => (
              <Box
                key={`${imgUrl}-${idx}`}
                component="img"
                src={imgUrl}
                alt={text(`动作图示 ${idx + 1}`, `Step ${idx + 1}`)}
                sx={{
                  height: 72,
                  width: 96,
                  flexShrink: 0,
                  objectFit: 'cover',
                  borderRadius: 'var(--radius-inset)',
                  bgcolor: 'var(--rehab-surface-lowest)',
                }}
              />
            ))}
          </Stack>
        )}
      </Box>

      {/* Right / Bottom: Same-screen camera + live skeleton overlay */}
      <Box
        sx={{
          p: 1.5,
          borderRadius: 'var(--radius-panel)',
          bgcolor: 'var(--rehab-surface-container)',
        }}
      >
        <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1} mb={1} flexWrap="wrap">
          <Typography variant="subtitle2" fontWeight={700}>
            {text('我的跟练镜头', 'Live follow-along')}
          </Typography>
          <Chip
            size="small"
            icon={<AccessibilityNew />}
            label={
              poseState === 'loading'
                ? text('骨架加载中…', 'Loading pose…')
                : poseState === 'unavailable'
                  ? text('骨架离线不可用', 'Pose offline')
                  : skeletonOn
                    ? text('实时骨架已开', 'Skeleton ON')
                    : text('实时骨架已关', 'Skeleton OFF')
            }
            color={skeletonOn && poseState === 'ready' ? 'success' : 'default'}
            onClick={() => {
              const next = !skeletonOn;
              setSkeletonOn(next);
              if (next && (camState === 'preview' || camState === 'recording') && !landmarkerRef.current) {
                void loadLandmarker();
              }
            }}
          />
        </Stack>

        <Box
          sx={{
            position: 'relative',
            borderRadius: 'var(--radius-control)',
            overflow: 'hidden',
            bgcolor: '#111827',
            minHeight: 220,
            display: 'grid',
            placeItems: 'center',
          }}
        >
          {(camState === 'preview' || camState === 'recording') && (
            <>
              <video
                ref={liveVideoRef}
                muted
                playsInline
                style={{
                  width: '100%',
                  maxHeight: 300,
                  objectFit: 'cover',
                  display: 'block',
                  transform: 'scaleX(-1)',
                }}
              />
              <canvas
                ref={overlayRef}
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  pointerEvents: 'none',
                  transform: 'scaleX(-1)',
                }}
              />
              {camState === 'recording' && (
                <Chip
                  size="small"
                  color="error"
                  icon={<FiberManualRecord />}
                  label={`${mm}:${ss}`}
                  sx={{ position: 'absolute', top: 10, left: 10, fontVariantNumeric: 'tabular-nums' }}
                />
              )}
              {skeletonOn && poseTip.label && (
                <Chip
                  size="small"
                  color={poseTip.tone}
                  label={poseTip.label}
                  sx={{ position: 'absolute', bottom: 10, left: 10 }}
                />
              )}
            </>
          )}

          {camState === 'ready' && previewUrl && (
            <video
              src={previewUrl}
              controls
              playsInline
              style={{ width: '100%', maxHeight: 300, display: 'block' }}
            />
          )}

          {camState === 'starting' && (
            <Stack alignItems="center" spacing={1} sx={{ color: '#e5e7eb', py: 4 }}>
              <CircularProgress size={26} color="inherit" />
              <Typography variant="body2">{text('正在打开摄像头…', 'Opening camera…')}</Typography>
            </Stack>
          )}

          {(camState === 'idle' || camState === 'error') && (
            <Stack alignItems="center" spacing={1.25} sx={{ color: '#e5e7eb', p: 3, textAlign: 'center' }}>
              <Videocam sx={{ fontSize: 36, opacity: 0.75 }} />
              <Typography variant="body2" sx={{ maxWidth: 240, opacity: 0.9 }}>
                {text('打开镜头即可与左侧示范同屏跟练，并开启本地实时骨架提示', 'Open your camera to follow along side-by-side with live pose hints')}
              </Typography>
              <Button variant="contained" size="small" startIcon={<Videocam />} disabled={disabled} onClick={() => void openCamera()}>
                {text('开启同屏跟练', 'Start camera')}
              </Button>
            </Stack>
          )}
        </Box>

        {error && <Alert severity="warning" sx={{ mt: 1 }}>{error}</Alert>}

        {(camState === 'preview' || camState === 'recording') && skeletonOn && poseState === 'ready' && (angles.leftElbow || angles.rightElbow || angles.leftKnee || angles.rightKnee) && (
          <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap mt={1}>
            {angles.leftElbow != null && <Chip size="small" variant="outlined" label={`${text('左肘', 'L elbow')} ${angles.leftElbow}°`} />}
            {angles.rightElbow != null && <Chip size="small" variant="outlined" label={`${text('右肘', 'R elbow')} ${angles.rightElbow}°`} />}
            {angles.leftKnee != null && <Chip size="small" variant="outlined" label={`${text('左膝', 'L knee')} ${angles.leftKnee}°`} />}
            {angles.rightKnee != null && <Chip size="small" variant="outlined" label={`${text('右膝', 'R knee')} ${angles.rightKnee}°`} />}
          </Stack>
        )}

        {camState === 'preview' && (
          <Stack direction="row" spacing={1} mt={1.25} flexWrap="wrap" useFlexGap>
            <Button variant="contained" color="error" startIcon={<FiberManualRecord />} disabled={disabled} onClick={startRecording}>
              {text('开始录制', 'Record')}
            </Button>
            <Button variant="outlined" startIcon={<VideocamOff />} onClick={() => { stopCamera(); setCamState('idle'); }}>
              {text('关闭镜头', 'Close')}
            </Button>
          </Stack>
        )}

        {camState === 'recording' && (
          <Stack direction="row" spacing={1} mt={1.25}>
            <Button variant="contained" color="error" startIcon={<Stop />} onClick={stopRecording}>
              {text('停止录制', 'Stop')} ({mm}:{ss})
            </Button>
          </Stack>
        )}

        {camState === 'ready' && (
          <Stack direction="row" spacing={1} mt={1.25} flexWrap="wrap" useFlexGap>
            {onRecorded && (
              <Button variant="contained" startIcon={<CheckCircle />} disabled={disabled} onClick={useRecording}>
                {text('用于反馈并分析', 'Use for feedback')}
              </Button>
            )}
            <Button variant="outlined" startIcon={<Replay />} onClick={() => void openCamera()}>
              {text('重新录制', 'Retake')}
            </Button>
          </Stack>
        )}
      </Box>
    </Box>
  );
}
