import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { Alert, Box, Button, CircularProgress, Paper, Stack, Typography } from '@mui/material';
import AssignmentTurnedInOutlinedIcon from '@mui/icons-material/AssignmentTurnedInOutlined';
import FactCheckOutlinedIcon from '@mui/icons-material/FactCheckOutlined';
import { Link } from 'react-router-dom';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { formatAppDate } from '../../utils/dateTime';
import { useInterface } from '../../interface/InterfaceProvider';

import UpcomingFollowUp from './UpcomingFollowUp';
import TaskAvailability, { loadPatientTasks, taskLabel, WaitingStage } from './TaskAvailability';

function PatientTodos() {
  const { text } = useInterface();
  const { data, loading, error, reload } = useAsyncResource(loadPatientTasks);

  return <Paper variant="outlined" sx={{ p: { xs: 2, md: 3 }, maxWidth: '52rem' }}>
    <Stack spacing={2}>
      <WorkspaceHeading mb={0} title={text('待办中心', 'To-do center')} />
      {loading && <Box role="status"><CircularProgress size={24} aria-label={text('正在加载待办事项', 'Loading to-do items')} /></Box>}
      {!!error && <Alert severity="error" action={<Button onClick={reload}>{text('重试', 'Retry')}</Button>}>{text('待办事项加载失败，请稍后重试。', 'Could not load to-do items. Please try again.')}</Alert>}
      {data && !loading && <TaskAvailability codes={data.source_errors} retry={reload} />}
      {data?.items.length === 0 && !data.care_stage && !data.outcome_plan_id && data.source_errors.length === 0 && <Alert severity="info">{text('目前没有待处理事项。', 'There are no pending items right now.')}</Alert>}
      {data?.items.map(item => {
        const Icon = item.type === 'questionnaire' ? AssignmentTurnedInOutlinedIcon : FactCheckOutlinedIcon;
        return <Box key={item.id} sx={{ borderBottom: 1, borderColor: 'divider', py: 1.5, maxWidth: '48rem' }}>
          <Stack direction="row" gap={1} flexWrap="wrap" alignItems="flex-start"
            sx={{'@container workspace (max-width: 23rem)': {
              '& > a': {flexBasis:'100%'},
              '& > svg': {width:'min(1.5rem,24px)'},
            }}}>
            <Icon color="primary" />
            <Box sx={{ flex: 1, minWidth: 0, overflowWrap:'anywhere' }}>
              <Typography fontWeight={600}>{item.title}</Typography>
              <Typography variant="body2" color="text.secondary">{item.description}</Typography>
              {item.created_at && <Typography variant="caption" color="text.secondary">
                {text('创建时间：', 'Created: ')}{formatAppDate(item.created_at, 'minute', { invalid: text('时间无效', 'Invalid time') })}
              </Typography>}
            </Box>
            <Button component={Link} to={item.href} state={{ returnTo: '/app/patient/todos' }} variant="outlined" sx={{minHeight:44}}
              aria-label={taskLabel(item.type, text) + '：' + item.title}>{taskLabel(item.type, text)}</Button>
          </Stack>
        </Box>;
      })}
      {data?.care_stage && <WaitingStage stage={data.care_stage} />}
      {data?.outcome_plan_id && <Button component={Link} variant="outlined"
        to={'/app/rehab-progress?expanded=' + encodeURIComponent(data.outcome_plan_id)}
        state={{ returnTo: '/app/patient/todos', outcomeId: data.outcome_report_id }}>{text('查看康复效果报告','View outcome report')}</Button>}
      <UpcomingFollowUp returnTo="/app/patient/todos" />
      {!data?.care_stage && !data?.outcome_plan_id && <Button component={Link} to="/app/rehab-plans" state={{ returnTo: '/app/patient/todos' }}>{text('查看康复训练安排','View training plans')}</Button>}
    </Stack>
  </Paper>;
}

export default function TodoCenter() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <PatientTodos key={actor.id} /> : null;
}
