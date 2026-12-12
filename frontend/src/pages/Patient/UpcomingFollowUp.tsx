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

export default function UpcomingFollowUp({ returnTo }: { returnTo: string }) {
  const { data, error, loading, reload } = useAsyncResource(nextVisit);
  const { text } = useInterface();
  return <Box component="section" aria-labelledby="patient-upcoming">
    <Stack direction="row" flexWrap="wrap" useFlexGap alignItems="center" justifyContent="space-between">
      <Typography id="patient-upcoming" component="h2" variant="h6">{text('未来 7 天随访', 'Next 7 days')}</Typography>
      <Button component={Link} to="/app/patient/follow-ups" size="small">{text('全部随访', 'All visits')}</Button>
    </Stack>
    <Box aria-live="polite" sx={{ overflowWrap: 'anywhere' }}>
      {loading ? text('正在读取随访…', 'Loading visits…') :
        error ? <Stack alignItems="flex-start">
          <Typography color="error">{text('随访安排暂时无法读取', 'Unable to load appointments')}</Typography>
          <Button onClick={reload}>{text('重试读取随访', 'Retry appointments')}</Button>
        </Stack> : data ? <Stack alignItems="flex-start">
          <Typography>{text(getFollowUpTypeLabel(data.follow_up_type), 'Upcoming visit')} · {formatAppDate(data.scheduled_date, 'minute', { assumeUtc: true })}</Typography>
          <Button component={Link} to={'/app/follow-ups/' + data.id} state={{ returnTo }}>{text('查看随访详情', 'View appointment')}</Button>
        </Stack> : <Typography color="text.secondary">{text('近期没有待进行的随访', 'No upcoming visits')}</Typography>}
    </Box>
  </Box>;
}
