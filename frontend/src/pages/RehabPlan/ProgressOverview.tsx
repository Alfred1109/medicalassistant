import { alpha } from '@mui/material/styles';
import type { ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { CalendarMonth, FactCheck, PendingActions, Replay } from '@mui/icons-material';
import type { FeedbackOverview, PatientRehabFeedback } from '../../services/rehabPublications';

// All feedback carries a review object, even meals and skipped exercises.
export function trainingReview(row: PatientRehabFeedback) {
  return row.intervention_type === 'exercise' && row.execution_status !== 'not_done' ? row.clinical_review : null;
}

export default function ProgressOverview({ total, action, overview }: {
  rows: PatientRehabFeedback[]; total: number; patient?: boolean; action?: ReactNode; page?: number;
  overview?: FeedbackOverview | null;
}) {
  const days = overview?.days ?? [];
  const metrics = [
    { title: '待核验', status: 'pending', icon: PendingActions },
    { title: '待补交', status: 'return_for_supplement', icon: Replay },
    { title: '已通过', status: 'verified', icon: FactCheck },
  ].map(metric => ({ ...metric, count: overview?.review_counts[metric.status as keyof FeedbackOverview['review_counts']] }));
  if (!total) return <Typography role="status" color="text.secondary">等待首次执行反馈</Typography>;
  if (!overview) return <Stack spacing={1}><Typography color="text.secondary">反馈统计暂不可用</Typography>{action}</Stack>;
  return <Box component="section" aria-label="执行反馈概览" sx={{
    display:'grid', gridTemplateColumns:{xs:'minmax(0,1fr)',md:'1fr 1fr'}, gap:2.5, borderRadius:'var(--radius-panel)', fontVariantNumeric:'tabular-nums',
    bgcolor:theme => alpha(theme.palette.primary.main,0.065), p:{xs:1.75,sm:2.5}, overflowWrap:'anywhere',
  }}>
    <Stack spacing={1}>
      <Typography variant="body2" color="text.secondary">共 {total} 条反馈 · 当前筛选范围</Typography>
      <Typography variant="h6" component="h3" fontWeight={700}>执行反馈概览</Typography>
      <Typography variant="caption" color="text.secondary">训练记录审核状态（含历史，不代表当前待办）</Typography>
      {action}
      <Box sx={{display:'grid',gridTemplateColumns:'repeat(3,1fr)',pt:0.5}}>
        {metrics.map(({title,icon:Icon,count}) => <Box key={title}>
          <Stack direction="row" gap={0.4} alignItems="center"><Icon sx={{fontSize:16}} color="primary" />
            <Typography variant="caption">{title}</Typography></Stack>
          <Typography sx={{fontSize:'1.7rem',fontWeight:750}}>{count}</Typography>
        </Box>)}
      </Box>
    </Stack>
    <Stack spacing={1} justifyContent="center">
      <Stack direction="row" alignItems="center" gap={0.75}>
        <CalendarMonth fontSize="small" color="primary" />
        <Typography variant="body2" fontWeight={600}>每日反馈（条） · 北京时间</Typography>
      </Stack>
      {!!days.length && <Typography variant="caption" color="text.secondary">{days[0].date} 至 {days[days.length - 1].date}</Typography>}
      {days.length ? <Box sx={{display:'grid',gridTemplateColumns:'repeat(7,minmax(0,1fr))',gap:0.5}}>
        {days.map(({date,count}) => <Stack key={date} alignItems="center" justifyContent="space-between" sx={{
            bgcolor: theme => count ? alpha(theme.palette.primary.main, .08 + .13 * count / Math.max(...days.map(day => day.count))) : 'background.paper',
            borderRadius: 'var(--radius-inset)', py: 1, gap: .7,
          }} aria-label={date + '，' + count + '条反馈'}>
          <Typography variant="body2" fontWeight={700}>{count}</Typography>
          <Box sx={{width:7,height:7,borderRadius:'50%',bgcolor:count ? 'primary.main' : 'divider'}} />
          <Typography variant="caption" color="text.secondary">{date.slice(8)}</Typography>
        </Stack>)}
      </Box> : <Typography variant="body2" color="text.secondary">暂无可展示的日期分布</Typography>}
    </Stack>
  </Box>;
}
