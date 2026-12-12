import React from 'react';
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
import TaskAvailability, { loadPatientTasks } from './TaskAvailability';

function PatientTodos() {
  const { text } = useInterface();
  const { data, loading, error, reload } = useAsyncResource(loadPatientTasks);

  return <Paper sx={{ p: { xs: 2, md: 3 }, maxWidth: 900, mx: 'auto' }}>
    <Stack spacing={2}>
      <Box>
        <Typography variant="h5" component="h1">{text('待办中心', 'To-do center')}</Typography>
        <Typography color="text.secondary" variant="body2" sx={{ mt: 0.5 }}>
          {text('查看待补交的训练视频、待填写问卷和待签署的知情同意。', 'Find requested training evidence, pending questionnaires and consent documents.')}
        </Typography>
      </Box>
      {loading && <Box role="status"><CircularProgress size={24} aria-label={text('正在加载待办事项', 'Loading to-do items')} /></Box>}
      {!!error && <Alert severity="error" action={<Button onClick={reload}>{text('重试', 'Retry')}</Button>}>{text('待办事项加载失败，请稍后重试。', 'Could not load to-do items. Please try again.')}</Alert>}
      {data && !loading && <TaskAvailability codes={data.source_errors} retry={reload} />}
      {data?.items.length === 0 && data.source_errors.length === 0 && <Alert severity="info">{text('目前没有待处理事项。', 'There are no pending items right now.')}</Alert>}
      {data?.items.map(item => {
        const Icon = item.type === 'questionnaire' ? AssignmentTurnedInOutlinedIcon : FactCheckOutlinedIcon;
        return <Box key={item.id} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }}>
          <Stack direction="row" spacing={1.5} alignItems="flex-start">
            <Icon color="primary" />
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography fontWeight={600}>{item.title}</Typography>
              <Typography variant="body2" color="text.secondary">{item.description}</Typography>
              {item.created_at && <Typography variant="caption" color="text.secondary">
                {text('创建时间：', 'Created: ')}{formatAppDate(item.created_at, 'minute', { invalid: text('时间无效', 'Invalid time') })}
              </Typography>}
            </Box>
            <Button component={Link} to={item.href} state={{ returnTo: '/app/patient/todos' }} size="small" aria-label={`${text('处理：', 'Handle: ')}${item.title}`}>{text('去处理', 'Open')}</Button>
          </Stack>
        </Box>;
      })}
      <UpcomingFollowUp returnTo="/app/patient/todos" />
      <Button component={Link} to="/app/rehab-plans" state={{ returnTo: '/app/patient/todos' }}>{text('查看康复训练安排','View training plans')}</Button>
    </Stack>
  </Paper>;
}

export default function TodoCenter() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <PatientTodos key={actor.id} /> : null;
}
