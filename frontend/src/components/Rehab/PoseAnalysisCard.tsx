import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Button, Chip, CircularProgress, Paper, Stack, Typography } from '@mui/material';
import { rehabPublications, type PoseAnalysisResult, type PoseEvaluation } from '../../services/rehabPublications';

const ASSESSMENT_META: Record<PoseEvaluation['assessment'], { label: string; color: 'success' | 'warning' | 'error' | 'default' }> = {
  adequate: { label: '动作基本到位', color: 'success' },
  partial: { label: '动作部分到位', color: 'warning' },
  inadequate: { label: '幅度偏小/需复核', color: 'error' },
  unverified_quality: { label: '画面质量待改善', color: 'default' },
};

function SamplingDetails({ item }: { item: PoseAnalysisResult }) {
  const meta = item.video_meta;
  if (item.status !== 'completed' || !meta?.sampled_frames || meta.detected_frames == null) return null;
  const labels: Record<string, string> = { shoulder: '肩', elbow: '肘', hip: '髋', knee: '膝' };
  const pairs = Object.entries(item.quality?.paired_angle_gaps || {}).filter(([key, pair]) => labels[key] && pair.samples >= 3);
  return <>
    <Typography variant="caption" color="text.secondary">
      服务器采样 {meta.sampled_frames} 帧，其中 {meta.detected_frames} 帧检测到人体
      {meta.sample_limit_reached && ` · 仅分析到第 ${meta.last_sample_sec} 秒，未覆盖全程`}
    </Typography>
    {pairs.length > 0 && <Box>
      <Typography variant="caption">同帧左右关节角度平均绝对差（二维画面，不判定异常）</Typography>
      <Stack direction="row" gap={1} flexWrap="wrap">
        {pairs.map(([key, pair]) => <Chip key={key} size="small" label={`${labels[key]} ${pair.mean_abs_deg}° · ${pair.samples} 帧`} />)}
      </Stack>
    </Box>}
  </>;
}

function SkeletonPreview({ planId, mediaId }: { planId: string; mediaId: string }) {
  const [image, setImage] = useState('');
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const toggle = async () => {
    if (image) return setImage('');
    setLoading(true);
    setFailed(false);
    try {
      const { data } = await rehabPublications.posePreview(planId, mediaId);
      if (!data.image?.startsWith('data:image/jpeg;base64,')) throw new Error();
      setImage(data.image);
    } catch { setFailed(true); }
    finally { setLoading(false); }
  };
  return <>
    <Button size="small" disabled={loading} onClick={toggle}>{image ? '收起骨架画面' : failed ? '重试读取骨架画面' : '查看骨架叠加帧'}</Button>
    {image && <Box component="img" alt="训练视频骨架叠加帧" src={image} sx={{ maxWidth: '100%', maxHeight: 360, objectFit: 'contain' }} />}
  </>;
}

interface PoseAnalysisProps {
  planId: string;
  feedbackId: string;
  allowReanalyze?: boolean;
  compact?: boolean;
}

export function PoseAnalysisCard(props: PoseAnalysisProps) {
  return <FeedbackAnalysis key={`${props.planId}/${props.feedbackId}`} {...props} />;
}

function FeedbackAnalysis({
  planId, feedbackId, allowReanalyze = false, compact = false,
}: PoseAnalysisProps) {
  const [items, setItems] = useState<PoseAnalysisResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [bindingPending, setBindingPending] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [reanalyzingId, setReanalyzingId] = useState('');
  const pollCount = useRef(0);

  const load = useCallback((signal?: AbortSignal) => {
    return rehabPublications.feedbackPoseAnalyses(planId, feedbackId, signal).then(({ data }) => {
      if (signal?.aborted) return;
      const list = Array.isArray(data?.items) ? data.items : [];
      setReadFailed(false);
      setBindingPending(!!data?.pose_binding_pending);
      setItems(list);
    }).catch(() => {
      if (!signal?.aborted) {
        setReadFailed(true);
        setItems([]);
      }
    }).finally(() => {
      if (!signal?.aborted) setLoading(false);
    });
  }, [planId, feedbackId]);

  useEffect(() => {
    pollCount.current = 0;
    const controller = new AbortController();
    setLoading(true);
    load(controller.signal);
    return () => controller.abort();
  }, [load, retry]);

  useEffect(() => {
    const hasPending = items.some(item => item.status === 'pending' || item.status === 'processing');
    if (loading || !hasPending || pollCount.current >= 6) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      pollCount.current += 1;
      load(controller.signal);
    }, 3000);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [items, load, loading]);

  const handleReanalyze = async (mediaId: string) => {
    setReanalyzingId(mediaId);
    try {
      const { data } = await rehabPublications.reanalyzeMediaPose(planId, mediaId);
      pollCount.current = 0;
      setItems(prev => prev.map(item => (item.media_id === mediaId ? data : item)));
    } finally {
      setReanalyzingId('');
    }
  };

  if (loading && items.length === 0) {
    return (
      <Stack direction="row" spacing={1} alignItems="center" sx={{ py: 0.5 }}>
        <CircularProgress size={14} />
        <Typography variant="caption" color="text.secondary">正在读取 AI 骨架预审结果…</Typography>
      </Stack>
    );
  }

  if (!items.length && !bindingPending && !readFailed) return null;

  return (
    <Stack spacing={1} sx={{ mt: 0.5 }}>
      {(bindingPending || readFailed) && <Box role="status">
        <Typography variant="body2">{readFailed ? '暂时无法读取视频分析，反馈已保存。' : '反馈已保存，部分视频分析尚未关联。'}</Typography>
        <Button size="small" disabled={loading} onClick={() => setRetry(value => value + 1)}>{readFailed ? '重新读取视频分析' : '重试关联'}</Button>
      </Box>}
      {items.map(item => {
        const evalData = item.evaluation;
        const badge = evalData ? ASSESSMENT_META[evalData.assessment] : null;
        const romEntries = Object.entries(item.joint_rom || {}).sort((a, b) => b[1].range_deg - a[1].range_deg).slice(0, compact ? 3 : 6);
        const main = romEntries.find(([, rom]) => rom.motion_cycles)?.[1];
        return (
          <Paper
            key={item.media_id}
            variant="outlined"
            sx={{ p: 2, bgcolor: 'background.default', border: 0 }}
          >
            <Stack spacing={0.75}>
              <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1}>
                <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
                  <Typography variant="subtitle2">AI 骨架预审参考</Typography>
                  {item.status === 'pending' || item.status === 'processing' ? (
                    <Chip role="status" color="info" size="small" icon={<CircularProgress size={14} color="inherit" />} label={item.status === 'pending' ? '排队分析中' : '骨架识别中'} />
                  ) : item.status === 'failed' ? (
                    <Chip size="small" color="error" label="分析失败" />
                  ) : badge ? (
                    <Chip size="small" color={badge.color} label={`${badge.label}${evalData ? ` · ${evalData.score}分` : ''}`} />
                  ) : null}
                  {evalData?.rule_label && (
                    <Typography variant="caption" color="text.secondary">{evalData.rule_label}</Typography>
                  )}
                </Stack>
                {allowReanalyze && (
                  <Button
                    size="small"
                    disabled={reanalyzingId === item.media_id}
                    onClick={() => handleReanalyze(item.media_id)}
                  >
                    {reanalyzingId === item.media_id ? '提交中…' : '重新分析'}
                  </Button>
                )}
              </Stack>

              <SamplingDetails item={item} />
              {evalData?.summary && (
                <Typography variant="body2">{evalData.summary}</Typography>
              )}

              {item.status === 'failed' && item.error && (
                <Typography variant="caption" color="error">失败原因：{item.error}</Typography>
              )}

              {item.status === 'completed' && item.has_preview && <SkeletonPreview key={item.media_id + item.updated_at} planId={planId} mediaId={item.media_id} />}
              {item.quality?.person_detected && main && Boolean(main.motion_cycles) &&
                <Typography variant="body2">{main.label}约 {main.motion_cycles} 次往返（仅采样片段，不代表完成次数）</Typography>}
              {compact && item.quality?.warnings?.[0] && <Typography variant="caption">{item.quality.warnings[0]}</Typography>}
              {!compact && evalData?.key_findings && evalData.key_findings.length > 0 && (
                <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                  {evalData.key_findings.map((finding, idx) => (
                    <Typography key={idx} component="li" variant="caption" color="text.secondary">
                      {finding}
                    </Typography>
                  ))}
                </Box>
              )}

              {romEntries.length > 0 && (
                <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap>
                  {romEntries.map(([key, rom]) => (
                    <Chip
                      key={key}
                      size="small"
                      variant="outlined"
                      label={`${rom.label} ${rom.min_deg}°–${rom.max_deg}°`}
                    />
                  ))}
                </Stack>
              )}

              <Typography variant="caption" color="text.secondary">
                {evalData?.disclaimer || 'AI 骨架预审仅作辅助参考，最终以医护人工核验为准。'}
              </Typography>
            </Stack>
          </Paper>
        );
      })}
    </Stack>
  );
}
