import React from 'react';
import { Alert, Box, Button, CircularProgress, Paper, Stack, Typography } from '@mui/material';
import AssignmentTurnedInOutlinedIcon from '@mui/icons-material/AssignmentTurnedInOutlined';
import FactCheckOutlinedIcon from '@mui/icons-material/FactCheckOutlined';
import { Link } from 'react-router-dom';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import dashboardService from '../../services/dashboardService';
import { formatAppDate } from '../../utils/dateTime';
import { useInterface } from '../../interface/InterfaceProvider';

const sourceMessage: Record<string, string> = {
  questionnaires_unavailable: '问卷任务暂时无法读取。',
  questionnaires_incomplete: '问卷任务较多，本次未能完整读取。',
  consents_unavailable: '知情同意文档暂时无法读取。',
  training_unavailable: '训练补交任务暂时无法读取。',
  training_incomplete: '部分训练补交任务暂未列出。',
};

function PatientTodos() {
  const { text } = useInterface();
  const load = React.useCallback(async (signal: AbortSignal) => {
    const data = await dashboardService.getTodoCenter(signal);
    if (!Array.isArray(data?.items) || !Array.isArray(data?.source_errors)) {
      throw new Error('待办列表格式无效');
    }
    return data;
  }, []);
  const { data, loading, error, reload } = useAsyncResource(load);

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
      {data?.source_errors.length ? <Alert severity="warning">
        {data.source_errors.map(code => text(
          sourceMessage[code] || '部分待办来源暂时不可用。',
          ({ questionnaires_unavailable: 'Questionnaire tasks are temporarily unavailable.', questionnaires_incomplete: 'There are too many questionnaire tasks to load them all right now.', consents_unavailable: 'Consent documents are temporarily unavailable.', training_unavailable: 'Training requests are temporarily unavailable.', training_incomplete: 'Some training requests could not be listed.' } as Record<string, string>)[code] || 'Some to-do sources are temporarily unavailable.'
        )).join(' ')} {text('当前列表可能不完整。', 'This list may be incomplete.')}
      </Alert> : null}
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
    </Stack>
  </Paper>;
}

export default function TodoCenter() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <PatientTodos key={actor.id} /> : null;
}
