import { ChevronRight } from '@mui/icons-material';
import { Calendar as EventNoteOutlined } from "../../components/common/LineIcons";
import { Box, Button, Stack, Typography } from '@mui/material';
import { Link } from 'react-router-dom';
import { getFollowUpTypeLabel } from '../../constants/followup';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import { apiService } from '../../services/api';
import { validFollowUpId } from '../../utils/notificationTarget';
import { formatAppDate } from '../../utils/dateTime';

async function nextVisit(signal: AbortSignal) {
  // The self-scoped endpoint returns scheduled and rescheduled visits, nearest first.
  const { data } = await apiService.upcomingFollowUps(signal);
  if (!Array.isArray(data)) throw Error('Invalid schedule');
  if (!data.length) return null;
  const visit = data[0];
  if (!validFollowUpId(visit?.id) || !visit.scheduled_date || !Number.isFinite(Date.parse(visit.scheduled_date)))
    throw Error('Invalid visit');
  return visit;
}

const sectionBadge = {
  display: 'inline-grid',
  placeItems: 'center',
  width: 30,
  height: 30,
  flexShrink: 0,
  borderRadius: '10px',
  color: 'var(--rehab-accent)',
  bgcolor: 'color-mix(in srgb, var(--rehab-accent) 10%, var(--rehab-surface))',
  '& svg': { fontSize: 18 },
};

export default function UpcomingFollowUp({ returnTo, hideEmpty = false }: { returnTo: string; hideEmpty?: boolean }) {
  const { data, error, loading, reload } = useAsyncResource(nextVisit);
  const { text } = useInterface();
  if (hideEmpty && !data && !error && !loading) return null;
  return <Box component="section" aria-labelledby="patient-upcoming">
    <Stack direction="row" flexWrap="wrap" useFlexGap alignItems="center" justifyContent="space-between" gap={1} mb={data || error || loading ? 1.25 : 0.75}>
      <Typography id="patient-upcoming" component="h2" variant="h6" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Box component="span" aria-hidden="true" sx={sectionBadge}><EventNoteOutlined /></Box>
        {text('未来 7 天随访', 'Next 7 days')}
      </Typography>
      <Button variant="text" component={Link} to="/app/patient/follow-ups" size="small" sx={{ minHeight: 40, px: 0.75 }} endIcon={<ChevronRight />}>
        {text('全部随访', 'All visits')}
      </Button>
    </Stack>
    <Box aria-live="polite" sx={{ overflowWrap: 'anywhere' }}>
      {loading ? <Typography variant="body2" color="text.secondary">{text('正在读取随访…', 'Loading visits…')}</Typography> :
        error ? <Stack spacing={0.5} alignItems="flex-start">
          <Typography variant="body2" color="error">{text('随访安排暂时无法读取', 'Unable to load appointments')}</Typography>
          <Button size="small" onClick={reload}>{text('重试读取随访', 'Retry appointments')}</Button>
        </Stack> : data ? <Button component={Link} to={'/app/follow-ups/' + data.id} state={{ returnTo }}
          variant="text" data-navigation fullWidth endIcon={<ChevronRight color="action" />}
          aria-label={text('查看随访详情', 'View appointment') + ' · ' + formatAppDate(data.scheduled_date, 'minute', { assumeUtc: true })}
          sx={{
            px: 1.5, py: 1.25, justifyContent: 'space-between', color: 'text.primary', textAlign: 'left',
            bgcolor: 'color-mix(in srgb, var(--rehab-accent) 6%, var(--rehab-surface))',
            border: 1,
            borderColor: 'color-mix(in srgb, var(--rehab-accent) 18%, var(--rehab-line))',
            borderRadius: 'var(--radius-control)',
            '&:hover': { bgcolor: 'color-mix(in srgb, var(--rehab-accent) 11%, var(--rehab-surface))' },
          }}>
          <Box component="span" sx={{ minWidth: 0 }}>
            <Box component="span" sx={{ display: 'block', fontWeight: 600 }}>
              {text(getFollowUpTypeLabel(data.follow_up_type), 'Upcoming visit')}
            </Box>
            <Typography component="span" display="block" variant="body2" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
              {formatAppDate(data.scheduled_date, 'minute', { assumeUtc: true })}
            </Typography>
          </Box>
        </Button> : <Typography variant="body2" color="text.secondary">{text('近期没有待进行的随访', 'No upcoming visits')}</Typography>}
    </Box>
  </Box>;
}
