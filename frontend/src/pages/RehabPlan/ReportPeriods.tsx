import { Box, Stack, Typography } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';

type Period = { start: string; through: string; count: number };
export type Periods = [Period, Period];

export function ReportPeriods({ periods }: { periods: Periods }) {
  const { text } = useInterface();
  if (periods?.length !== 2 || !periods.every(p => Number.isSafeInteger(p?.count) && p.count >= 0)) return null;
  const delta = periods[1].count - periods[0].count;
  return <Box sx={{ bgcolor: 'action.hover', borderRadius: 1, p: 1.5 }}>
    <Typography variant="subtitle2">
      {text('自报对照 · 每 14 天', 'Reports · 14-day periods')}
      {' · '}{delta ? text((delta > 0 ? '增加 ' : '减少 ') + Math.abs(delta) + ' 条', (delta > 0 ? '+' : '') + delta) : text('持平', 'No change')}
    </Typography>
    {periods.map(p => <Stack key={p.start} direction="row" justifyContent="space-between"
      sx={{ fontVariantNumeric: 'tabular-nums', mt: 0.5, gap: 1, flexWrap: 'wrap' }}>
      <Typography variant="body2">{p.start} – {p.through}</Typography>
      <Typography variant="body2" fontWeight={700}>{p.count}{text(' 条', '')}</Typography>
    </Stack>)}
    <Typography variant="caption" color="text.secondary">
      {text('按北京时间统计完整日期。条数不代表依从性或疗效。', 'Full days in China time. Counts do not measure adherence or outcomes.')}
    </Typography>
  </Box>;
}
