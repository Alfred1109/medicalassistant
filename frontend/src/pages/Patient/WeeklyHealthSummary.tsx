import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';

const dayLength = 86_400_000;
const shanghaiDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
export const weeklyTimelineLimit = 500;

export function weeklyHealthWindow(now = new Date()) {
  const lastDay = shanghaiDay.format(now);
  const first = new Date(new Date(`${lastDay}T00:00:00+08:00`).getTime() - 6 * dayLength);
  return {
    firstDay: shanghaiDay.format(first), lastDay, start: first.toISOString(), end: now.toISOString(),
  };
}

const categories = [
  { zh: '生命体征', en: 'Vital signs', types: ['health_data_vital_sign', 'vital_sign'] },
  { zh: '检验记录', en: 'Lab results', types: ['health_data_lab_result', 'lab_result'] },
  { zh: '饮食记录', en: 'Diet records', types: ['health_data_diet'] },
  { zh: '用药记录', en: 'Medication records', types: ['health_data_medication', 'medication'] },
  { zh: '随访记录', en: 'Follow-up records', types: ['follow_up'] },
  { zh: '康复评估', en: 'Rehabilitation assessments', types: ['rehabilitation_assessment', 'icf_assessment'] },
];

type TimelineSource = {
  id: string;
  item_type?: string;
  timestamp?: string | null;
  data?: { source?: { view?: string } };
};

export function summarizeWeeklyHealth(items: TimelineSource[], window: ReturnType<typeof weeklyHealthWindow>) {
  const start = Date.parse(window.start);
  const end = Date.parse(window.end);
  const groups = categories.map(category => ({
    category, count: 0, days: new Set<string>(), latest: '',
  }));
  const seen = new Set<string>();
  for (const item of items) {
    if (item.data?.source?.view !== 'current' || !item.timestamp || !item.id || seen.has(item.id)) continue;
    const stamp = item.timestamp;
    // BSON dates without an offset are stored and interpreted as UTC by the timeline API.
    const timestamp = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(stamp) ? stamp : `${stamp}Z`);
    if (!Number.isFinite(timestamp) || timestamp < start || timestamp > end) continue;
    const group = groups.find(({ category }) => category.types.includes(item.item_type ?? ''));
    if (!group) continue;
    const day = shanghaiDay.format(timestamp);
    group.count += 1;
    group.days.add(day);
    if (day > group.latest) group.latest = day;
    seen.add(item.id);
  }
  return {
    ...window,
    limited: items.length >= weeklyTimelineLimit,
    groups: groups.map(({ category, count, days, latest }) => ({ category, count, days: days.size, latest })),
  };
}

export const weeklyHealthItemTypes = categories.flatMap(category => category.types);

export function WeeklyHealthSummary({ summary, onTimeline }: {
  summary: ReturnType<typeof summarizeWeeklyHealth>;
  onTimeline: () => void;
}) {
  const { text } = useInterface();
  return <Stack spacing={2}>
    <Box>
      <Typography component="h2" variant="h6">{text('近 7 天记录概览', 'Your last 7 days')}</Typography>
      <Typography variant="body2" color="text.secondary">
        {summary.firstDay} – {summary.lastDay} · {text('北京时间，截至本次读取', 'UTC+8, through the time of loading')}
      </Typography>
    </Box>
    {summary.limited && <Alert severity="info">{text(
      `本次最多读取 ${weeklyTimelineLimit} 条记录，下方只统计已读取的条目。`,
      `This view reads up to ${weeklyTimelineLimit} records. The counts below cover the retrieved entries.`,
    )}</Alert>}
    <Box component="dl" sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(3, minmax(0, 1fr))' }, gap: 1.25, m: 0 }}>
      {summary.groups.map(({ category, count, days, latest }) => <Box key={category.en}
        sx={{ bgcolor: 'action.hover', borderRadius: 'var(--radius-inset)', p: 1.75 }}>
        <Typography component="dt" variant="caption" color="text.secondary" fontWeight={600}>
          {text(category.zh, category.en)}
        </Typography>
        <Typography component="dd" variant="h6" fontWeight={700}
          sx={{ m: 0, mt: 0.5, fontVariantNumeric: 'tabular-nums', color: count ? 'text.primary' : 'text.secondary' }}>
          {count}
          <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 0.5 }}>
            {text('条', count === 1 ? 'entry' : 'entries')}
          </Typography>
        </Typography>
        <Typography component="dd" variant="caption" color="text.secondary" sx={{ m: 0, display: 'block', mt: 0.25 }}>
          {count
            ? text(`涉及 ${days} 天${latest ? ` · ${latest}` : ''}`, `${days} ${days === 1 ? 'day' : 'days'}${latest ? ` · ${latest}` : ''}`)
            : summary.limited ? text('已读取条目中暂无', 'None in retrieved')
              : text('本时段暂无记录', 'No records')}
        </Typography>
      </Box>)}
    </Box>
    <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ xs: 'flex-start', sm: 'center' }} gap={1}>
      <Button size="small" onClick={onTimeline} sx={{ flexShrink: 0 }}>{text('查看健康时间线', 'View health timeline')}</Button>
    </Stack>
  </Stack>;
}
