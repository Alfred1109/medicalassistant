import React from 'react';
import UpcomingFollowUp from './UpcomingFollowUp';
import TaskAvailability, { loadPatientTasks } from './TaskAvailability';
import { Link } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { rehabPublications } from '../../services/rehabPublications';
import { useInterface } from '../../interface/InterfaceProvider';
import { menuPathFor } from '../../config/appRoutes';
import type { RootState } from '../../store';
import {
  Box,
  Typography,
  Paper,
  Button,
  Stack,
  CircularProgress,
} from '@mui/material';

const PanelLoading: React.FC<{ label: string }> = ({ label }) => (
  <Stack direction="row" spacing={1} alignItems="center" sx={{ py: 2 }}>
    <CircularProgress size={18} />
    <Typography color="text.secondary">{label}</Typography>
  </Stack>
);

const PanelError: React.FC<{ message: string; retryLabel: string; onRetry: () => void }> = ({ message, retryLabel, onRetry }) => (
  <Stack spacing={1} alignItems="flex-start" sx={{ py: 1 }}>
    <Typography color="error">{message}</Typography>
    <Button size="small" onClick={onRetry}>{retryLabel}</Button>
  </Stack>
);

async function loadPublishedPlans(signal: AbortSignal) {
  const { data } = await rehabPublications.myPlans(0, 5, signal);
  const active = data.status_counts?.active;
  if (!Array.isArray(data.items) || !Number.isSafeInteger(active) || active < 0 ||
      data.items.some(plan => !plan?.id || !plan.content)) throw Error('Invalid plan response');
  return data;
}

function PatientHome() {
  const { text } = useInterface();
  const actor = useSelector((state: RootState) => state.auth.user);
  const { data: plans, loading, error: rehabPlansError, reload: retryPlans } = useAsyncResource(loadPublishedPlans);
  const rehabPlans = plans?.items ?? [];
  const activePlanCount = plans?.status_counts.active ?? 0;
  const { data: tasks, loading: todoLoading, error: todoError, reload: retryTasks } = useAsyncResource(loadPatientTasks);
  const todoItems = tasks?.items ?? [];
  const todoSourceErrors = tasks?.source_errors ?? [];

  const nextTodo = todoItems[0];
  const homeReturn = { returnTo: '/app/patient/main-dashboard' };
  const taskAction = !todoLoading && nextTodo ? {
    title: nextTodo.title,
    label: nextTodo.type === 'training_supplement'
      ? text('补交训练视频', 'Add training evidence')
      : nextTodo.type === 'questionnaire'
        ? text('填写问卷', 'Complete questionnaire')
        : text('查看知情同意', 'Review consent'),
    description: nextTodo.description,
    href: nextTodo.href,
  } : null;
  // Published pages are ordered by publication date, not by current activity.
  const inProgress = rehabPlans.filter(plan => !plan.completion);
  const latestCompleted = rehabPlans.find(plan => plan.completion);
  const visiblePlans = activePlanCount > 0
    ? inProgress.slice(0, 2)
    : latestCompleted ? [latestCompleted] : [];
  const stage = activePlanCount > 0 ? text('康复方案进行中', 'Rehabilitation plan in progress')
    : latestCompleted ? text('最近的康复方案已完成', 'Latest rehabilitation plan completed')
    : rehabPlans.length ? text('医护已发布方案', 'Your care team published a plan')
    : text('暂无已发布的康复方案', 'No published rehabilitation plan yet');

  return (
    <Box sx={{ maxWidth: 720, mx: 'auto' }}>
      <Typography component="h1" aria-label={text('患者首页', 'Patient home')} variant="h5" fontWeight={700} sx={{ overflowWrap: 'anywhere' }}>
        {text(`${actor?.name || '患者'}，你好`, `Hello, ${actor?.name || 'patient'}`)}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 2 }}>
        {todoLoading ? text('正在读取健康任务…', 'Loading your health tasks…') :
          todoError || todoSourceErrors.length ? text('部分健康任务暂时无法读取', 'Some health tasks are unavailable') :
          todoItems.length ? text(`你有 ${todoItems.length} 项健康任务待处理`, `You have ${todoItems.length} health tasks`) :
            text('查看康复方案和近期随访', 'Review your plans and upcoming visits')}
      </Typography>

      <Paper component="section" aria-labelledby="patient-todos-title" sx={{ p: { xs: 2, sm: 2.5 }, mb: 2 }}>
        <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
          <Typography id="patient-todos-title" component="h2" variant="h6">{text('待办', 'Tasks')}</Typography>
          <Button component={Link} to="/app/patient/todos" state={homeReturn} size="small">
            {text('全部待办', 'All tasks')}
          </Button>
        </Stack>
        {todoLoading ? <PanelLoading label={text('正在读取健康任务…', 'Loading health tasks…')} /> :
          todoError ? <PanelError message={text('健康任务加载失败', 'Health tasks failed to load')} retryLabel={text('重试', 'Retry')} onRetry={retryTasks} /> :
          taskAction ? <Stack spacing={0.75} alignItems="flex-start">
            <Typography fontWeight={700} sx={{ overflowWrap: 'anywhere' }}>{taskAction.title}</Typography>
            {taskAction.description && <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{taskAction.description}</Typography>}
            <Button component={Link} to={taskAction.href} state={homeReturn} variant="contained">{taskAction.label}</Button>
            {todoItems.length > 1 && <Typography variant="body2" color="text.secondary">
              {text(`另有 ${todoItems.length - 1} 项待办`, `${todoItems.length - 1} more tasks`)}
            </Typography>}
          </Stack> : !todoSourceErrors.length && <Typography color="text.secondary">
            {text('暂无待填问卷、待签同意书或待补交视频', 'No questionnaires, consents or training supplements due')}</Typography>}
        {!todoLoading && !todoError && <TaskAvailability codes={todoSourceErrors} retry={retryTasks} />}
      </Paper>

      <Paper component="section" aria-labelledby="patient-plan-title" sx={{ p: { xs: 2, sm: 2.5 }, mb: 2 }}>
        <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1} mb={1}>
          <Typography id="patient-plan-title" component="h2" variant="h6">{text('当前方案', 'Current plan')}</Typography>
          <Button component={Link} to="/app/rehab-plans" state={homeReturn} size="small">
            {text('查看全部方案','All plans')}
          </Button>
        </Stack>
        {loading ? <PanelLoading label={text('正在读取方案状态…', 'Loading plan status…')} /> :
          rehabPlansError ? <PanelError message={text('方案状态暂不可用', 'Plan status unavailable')} retryLabel={text('重试', 'Retry')} onRetry={retryPlans} /> :
          <Stack spacing={1} alignItems="flex-start">
            <Typography component="h3" variant="subtitle1" fontWeight={700}>{stage}</Typography>
            {visiblePlans.map(plan => <Box key={plan.id} sx={{ width:'100%', overflowWrap:'anywhere',
              '& + &': { borderTop: 1, borderColor:'divider', pt:1.5 } }}>
              <Typography fontWeight={600}>{plan.content.name || text('未命名方案','Untitled plan')}</Typography>
              {!plan.completion && plan.content.goal && <Typography variant="body2" color="text.secondary">
                {text('目标：','Goal: ')}{plan.content.goal}
              </Typography>}
              <Button component={Link} to={'/app/rehab-plans/' + encodeURIComponent(plan.id)} state={homeReturn}
                variant={!taskAction && visiblePlans.length === 1 ? 'contained' : 'text'}
                aria-label={visiblePlans.length > 1 ? text('查看方案：','View plan: ') + plan.content.name : undefined}>
                {plan.completion ? text('回看已完成方案','Review completed plan') : text('查看康复方案','View rehabilitation plan')}
              </Button>
            </Box>)}
            {activePlanCount > visiblePlans.length && <Typography variant="body2" color="text.secondary">
              {text(`还有 ${activePlanCount - visiblePlans.length} 份进行中的方案，请查看全部方案。`,
                `Open all plans to see ${activePlanCount - visiblePlans.length} more active plans.`)}
            </Typography>}
          </Stack>}
      </Paper>

      <Paper sx={{ p: { xs: 2, sm: 2.5 }, mb: 2 }}>
        <UpcomingFollowUp returnTo={homeReturn.returnTo} />
      </Paper>
      <Typography component="h2" variant="h6" sx={{ mb: 1.5, mt: 1 }}>{text('常用功能', 'Quick actions')}</Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' }, gap: 1.5 }}>
        {[
          { id: 'patient.daily-records' as const, mark: '记', title: text('日常记录', 'Daily log'), desc: text('疼痛、心情与睡眠', 'Pain, mood & sleep'), bg: 'var(--rehab-sage-soft)', fg: 'var(--rehab-sage)' },
          { id: 'patient.education' as const, mark: '课', title: text('健康课堂', 'Education'), desc: text('医护分配的课程', 'Assigned lessons'), bg: 'var(--rehab-butter-soft)', fg: 'var(--rehab-butter)' },
          { id: 'patient.assistant' as const, mark: '问', title: text('康复助手', 'Assistant'), desc: text('提问与康复咨询', 'Ask rehab questions'), bg: 'var(--rehab-mist-soft)', fg: 'var(--rehab-mist)' },
        ].map(item => (
          <Paper key={item.id} component={Link} to={menuPathFor(item.id)} state={homeReturn}
            sx={{ p: 2, display: 'flex', flexDirection: { xs: 'row', sm: 'column' }, alignItems: { xs: 'center', sm: 'flex-start' }, gap: 1.25, textDecoration: 'none', color: 'text.primary', '@media (prefers-reduced-motion: no-preference)': { transition: 'transform 0.15s', '&:hover': { transform: 'translateY(-2px)' } } }}>
            <Box sx={{ width: 42, height: 42, borderRadius: 2.5, display: 'grid', placeItems: 'center', bgcolor: item.bg, color: item.fg, fontWeight: 700, fontSize: '1.05rem', flexShrink: 0 }}>
              {item.mark}
            </Box>
            <Box sx={{ minWidth: 0 }}>
              <Typography fontWeight={700}>{item.title}</Typography>
              <Typography variant="body2" color="text.secondary">{item.desc}</Typography>
            </Box>
          </Paper>
        ))}
      </Box>
    </Box>
  );
}

export default function PatientMainDashboard() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <PatientHome key={actor.id} /> : null;
}
