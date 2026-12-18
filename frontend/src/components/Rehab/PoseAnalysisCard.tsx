import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Button, Chip, CircularProgress, Paper, Stack, Typography } from '@mui/material';
import { rehabPublications, type PoseAnalysisResult, type PoseEvaluation } from '../../services/rehabPublications';

const ASSESSMENT_META: Record<PoseEvaluation['assessment'], { label: string; color: 'success' | 'warning' | 'error' | 'default' }> = {
  adequate: { label: '动作基本到位', color: 'success' },
  partial: { label: '动作部分到位', color: 'warning' },
  inadequate: { label: '幅度偏小/需复核', color: 'error' },
  unverified_quality: { label: '画面质量待改善', color: 'default' },
};

export function PoseAnalysisCard({
  planId,
  feedbackId,
  allowReanalyze = false,
  compact = false,
}: {
  planId: string;
  feedbackId: string;
  allowReanalyze?: boolean;
  compact?: boolean;
}) {
  const [items, setItems] = useState<PoseAnalysisResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [reanalyzingId, setReanalyzingId] = useState('');
  const pollCount = useRef(0);

  const load = useCallback((signal?: AbortSignal) => {
    return rehabPublications.feedbackPoseAnalyses(planId, feedbackId, signal).then(({ data }) => {
      if (signal?.aborted) return;
      const list = Array.isArray(data?.items) ? data.items : [];
      setItems(list);
    }).catch(() => {
      if (!signal?.aborted) setItems([]);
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
  }, [load]);

  useEffect(() => {
    const hasPending = items.some(item => item.status === 'pending' || item.status === 'processing');
    if (!hasPending || pollCount.current >= 6) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      pollCount.current += 1;
      load(controller.signal);
    }, 3000);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [items, load]);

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

  if (items.length === 0) return null;

  return (
    <Stack spacing={1} sx={{ mt: 0.5 }}>
      {items.map(item => {
        const evalData = item.evaluation;
        const badge = evalData ? ASSESSMENT_META[evalData.assessment] : null;
        const romEntries = Object.entries(item.joint_rom || {}).slice(0, compact ? 3 : 6);
        return (
          <Paper
            key={item.media_id}
            variant="outlined"
            sx={{ p: 1.5, bgcolor: 'action.hover', borderStyle: 'dashed' }}
          >
            <Stack spacing={0.75}>
              <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1}>
                <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
                  <Typography variant="subtitle2">AI 骨架预审参考</Typography>
                  {item.status === 'pending' || item.status === 'processing' ? (
                    <Chip size="small" label={item.status === 'pending' ? '排队分析中' : '骨架识别中'} />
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

              {evalData?.summary && (
                <Typography variant="body2">{evalData.summary}</Typography>
              )}

              {item.status === 'failed' && item.error && (
                <Typography variant="caption" color="error">失败原因：{item.error}</Typography>
              )}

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
