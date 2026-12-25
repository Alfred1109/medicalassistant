import { alpha } from '@mui/material/styles';
import type { ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { CalendarMonth, FactCheck, PendingActions, Replay } from '@mui/icons-material';
import type { PatientRehabFeedback } from '../../services/rehabPublications';

const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });

// All feedback carries a review object, even meals and skipped exercises.
export function trainingReview(row: PatientRehabFeedback) {
  return row.intervention_type === 'exercise' && row.execution_status !== 'not_done' ? row.clinical_review : null;
}

export default function ProgressOverview({ rows, total, patient, action, page = 0 }: {
  rows: PatientRehabFeedback[]; total: number; patient?: boolean; action?: ReactNode; page?: number;
}) {
  const dates = rows.map(row => Date.parse(row.performed_at)).filter(Number.isFinite);
  const last = Math.max(...dates);
  const days = dates.length ? Array.from({length: 7}, (_, i) => day.format(last - (6 - i) * 86400000)) : [];
  const counts = days.map(date => dates.filter(time => day.format(time) === date).length);
  const reviews = rows.map(trainingReview);
  const metrics = [
    { title: '待核验', status: 'pending', icon: PendingActions },
    { title: '待补交', status: 'return_for_supplement', icon: Replay },
    { title: '已通过', status: 'verified', icon: FactCheck },
  ].map(metric => ({ ...metric, count: reviews.filter(review => review?.status === metric.status).length }));
  const [pending, returned] = metrics;
  const scope = patient ? '最近 ' + rows.length + ' 条' : '第 ' + (page + 1) + ' 页 · ' + rows.length + ' 条';
  if (!total) return <Typography role="status" color="text.secondary">等待首次执行反馈</Typography>;
  const focus = patient && returned.count ? '待补交训练记录'
    : pending.count ? patient ? '训练记录等待医护核验' : '有训练记录待核验'
    : returned.count ? '等待患者补充训练记录' : '执行反馈概览';
  return <Box component="section" aria-label="执行反馈概览" sx={{
    display:'grid', gridTemplateColumns:{xs:'minmax(0,1fr)',md:'1fr 1fr'}, gap:2.5, borderRadius:'20px', fontVariantNumeric:'tabular-nums',
    bgcolor:theme => alpha(theme.palette.primary.main,0.065), p:{xs:1.75,sm:2.5}, overflowWrap:'anywhere',
  }}>
    <Stack spacing={1}>
      <Typography variant="body2" color="text.secondary">共 {total} 条反馈{total > rows.length && ' · 仅统计' + scope}</Typography>
      <Typography variant="h6" component="h3" fontWeight={700}>{focus}</Typography>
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
      {!!days.length && <Typography variant="caption" color="text.secondary">{days[0]} 至 {days[6]}</Typography>}
      {days.length ? <Box sx={{display:'grid',gridTemplateColumns:'repeat(7,minmax(0,1fr))',gap:0.5}}>
        {days.map((date,i) => <Stack key={date} alignItems="center" justifyContent="space-between" sx={{
            bgcolor: theme => counts[i] ? alpha(theme.palette.primary.main, .08 + .13 * counts[i] / Math.max(...counts)) : 'background.paper',
            borderRadius: '14px', py: 1, gap: .7,
          }} aria-label={date + '，' + counts[i] + '条反馈'}>
          <Typography variant="body2" fontWeight={700}>{counts[i]}</Typography>
          <Box sx={{width:7,height:7,borderRadius:'50%',bgcolor:counts[i] ? 'primary.main' : 'divider'}} />
          <Typography variant="caption" color="text.secondary">{date.slice(8)}</Typography>
        </Stack>)}
      </Box> : <Typography variant="body2" color="text.secondary">暂无可展示的日期分布</Typography>}
    </Stack>
  </Box>;
}
