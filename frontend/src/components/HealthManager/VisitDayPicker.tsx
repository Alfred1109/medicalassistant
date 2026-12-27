import { addDays, isValid, parseISO, startOfWeek } from 'date-fns';
import { Box, Button, Stack, Typography } from '@mui/material';
import { formatAppDate } from '../../utils/dateTime';
import { useInterface } from '../../interface/InterfaceProvider';

// Dates are local calendar days. The existing workbench query owns conversion to UTC.
export default function VisitDayPicker({ day, onDay }: { day?: string; onDay: (day: string) => void }) {
  const {text, preferences} = useInterface();
  const date = day && /^\d{4}-\d\d-\d\d$/.test(day) ? parseISO(day) : null;
  const anchor = date && isValid(date) ? date : new Date();
  const first = startOfWeek(anchor, { weekStartsOn:1 });
  const today = formatAppDate(new Date(), 'day');
  const move = (days: number) => onDay(formatAppDate(addDays(anchor, days), 'day'));
  const weekday = new Intl.DateTimeFormat(preferences.language, {weekday:preferences.language === 'zh-CN' ? 'narrow' : 'short'});
  const full = new Intl.DateTimeFormat(preferences.language, {dateStyle:'full'});
  return <Box component="nav" aria-label={text('随访日历','Follow-up calendar')}
    sx={{ maxWidth:720, mb:1.5, '& button': { minWidth:0, minHeight:44 } }}>
    <Stack direction="row" alignItems="center" flexWrap="wrap" useFlexGap gap={0.5}>
      <Typography fontWeight={600} variant="body2" sx={{flex:'1 1 9rem', minWidth:'max-content', whiteSpace:'nowrap', fontVariantNumeric:'tabular-nums'}}>
        {day || formatAppDate(first,'day').slice(0,7)}
      </Typography>
      <Button onClick={() => move(-7)} sx={{whiteSpace:'nowrap'}}>{text('上周','Prev week')}</Button>
      <Button onClick={() => move(7)} sx={{whiteSpace:'nowrap'}}>{text('下周','Next week')}</Button>
    </Stack>
    <Box sx={{display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,2.25rem),1fr))', gap:0.5}}>
      {Array.from({length:7}, (_,i) => {
        const value = addDays(first,i);
        const key = formatAppDate(value,'day');
        return <Button key={i} aria-label={full.format(value)} aria-pressed={key === day}
          aria-current={key === today ? 'date' : undefined} onClick={() => onDay(key)}
          sx={{py:0.75, px:0, flexDirection:'column', whiteSpace:'nowrap', overflowWrap:'normal', wordBreak:'keep-all', fontVariantNumeric:'tabular-nums', bgcolor:'background.paper', color:'text.primary',
            borderBottom:2, borderColor:key === today ? 'primary.main' : 'transparent',
            '&[aria-pressed=true]':{color:'primary.contrastText', bgcolor:'primary.main'} }}>
          <Typography component="span" variant="caption">{weekday.format(value).slice(0,2)}</Typography>
          <Typography component="span" variant="body2" fontWeight={700}>{value.getDate()}</Typography>
        </Button>;
      })}
    </Box>
  </Box>;
}
