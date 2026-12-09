import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useSelector } from 'react-redux';
import dashboardService, { type ActionableTodo } from '../../services/dashboardService';
import { rehabPublications, PublishedRehabPlan } from '../../services/rehabPublications';
import { useInterface } from '../../interface/InterfaceProvider';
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

function PatientHome() {
  const { text } = useInterface();
  const actor = useSelector((state: RootState) => state.auth.user);
  const [rehabPlans, setRehabPlans] = useState<PublishedRehabPlan[]>([]);
  const [activePlanCount, setActivePlanCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [rehabPlansError, setRehabPlansError] = useState(false);
  const [planReload, setPlanReload] = useState(0);
  const [todoItems, setTodoItems] = useState<ActionableTodo[]>([]);
  const [todoLoading, setTodoLoading] = useState(true);
  const [todoError, setTodoError] = useState(false);
  const [todoSourceErrors, setTodoSourceErrors] = useState<string[]>([]);
  const [todoReload, setTodoReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setTodoLoading(true);
    setTodoError(false);
    dashboardService.getTodoCenter(controller.signal).then(data => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(data?.items)) throw new Error('Invalid task list');
      setTodoItems(data.items);
      setTodoSourceErrors(data.source_errors ?? []);
    }).catch(() => {
      if (!controller.signal.aborted) {
        setTodoItems([]);
        setTodoError(true);
      }
    }).finally(() => {
      if (!controller.signal.aborted) setTodoLoading(false);
    });
    return () => controller.abort();
  }, [todoReload]);

  useEffect(() => {
    let cancelled = false;
    const loadPlans = async () => {
      setLoading(true);
      try {
        const plansRes = await rehabPublications.myPlans(0, 5);
        if (cancelled) return;
        const plansData = plansRes.data;
        setRehabPlans(plansData.items ?? []);
        setActivePlanCount(plansData.status_counts?.active ?? 0);
        setRehabPlansError(false);
      } catch {
        if (cancelled) return;
        setRehabPlans([]);
        setActivePlanCount(0);
        setRehabPlansError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    loadPlans();
    return () => { cancelled = true; };
  }, [planReload]);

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
  const latestPlan = rehabPlans[0];
  const latestPlanHref = latestPlan ? `/app/rehab-plans/${encodeURIComponent(latestPlan.id)}` : '/app/rehab-plans';
  const latestCompletion = activePlanCount === 0 ? latestPlan?.completion : undefined;
  let stage = text('暂无已发布的康复方案', 'No published rehabilitation plan yet');
  if (rehabPlansError) stage = text('方案状态暂不可用', 'Plan status unavailable');
  else if (activePlanCount > 0) stage = text('康复方案进行中', 'Rehabilitation plan in progress');
  else if (latestCompletion) stage = text('最近的康复方案已完成', 'Latest rehabilitation plan completed');
  else if (latestPlan) stage = text('医护已发布方案', 'Your care team published a plan');
  else if (loading) stage = text('正在读取方案状态…', 'Loading plan status…');
  const planAction = !todoLoading && !taskAction && latestPlan ? {
    label: latestCompletion
      ? text('回看已完成方案', 'Review completed plan')
      : text('查看康复方案', 'View rehabilitation plan'),
    href: activePlanCount > 1 || (activePlanCount > 0 && latestPlan.completion)
      ? '/app/rehab-plans' : latestPlanHref,
  } : latestPlan ? { label: text('查看康复方案', 'View rehabilitation plan'), href: latestPlanHref } : null;

  return (
    <Box sx={{ maxWidth: 720, mx: 'auto' }}>
      <Typography component="h1" aria-label={text('患者首页', 'Patient home')} variant="h5" fontWeight={700} sx={{ overflowWrap: 'anywhere' }}>
        {text(`${actor?.name || '患者'}，你好`, `Hello, ${actor?.name || 'patient'}`)}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 2 }}>
        {todoLoading ? text('正在读取健康任务…', 'Loading your health tasks…') :
          todoError || todoSourceErrors.length ? text('部分健康任务暂时无法读取', 'Some health tasks are unavailable') :
          todoItems.length ? text(`你有 ${todoItems.length} 项健康任务待处理`, `You have ${todoItems.length} health tasks`) :
            text('目前没有待处理的健康任务', 'You have no pending health tasks')}
      </Typography>

      <Paper component="section" aria-labelledby="patient-todos-title" sx={{ p: { xs: 2, sm: 2.5 }, mb: 2 }}>
        <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
          <Typography id="patient-todos-title" component="h2" variant="h6">{text('待办', 'Tasks')}</Typography>
          <Button component={Link} to="/app/patient/todos" state={homeReturn} size="small">
            {text('全部待办', 'All tasks')}
          </Button>
        </Stack>
        {todoLoading ? <PanelLoading label={text('正在读取健康任务…', 'Loading health tasks…')} /> :
          todoError ? <PanelError message={text('健康任务加载失败', 'Health tasks failed to load')} retryLabel={text('重试', 'Retry')} onRetry={() => setTodoReload(value => value + 1)} /> :
          taskAction ? <Stack spacing={0.75} alignItems="flex-start">
            <Typography fontWeight={700} sx={{ overflowWrap: 'anywhere' }}>{taskAction.title}</Typography>
            {taskAction.description && <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{taskAction.description}</Typography>}
            <Button component={Link} to={taskAction.href} state={homeReturn} variant="contained">{taskAction.label}</Button>
            {todoItems.length > 1 && <Typography variant="body2" color="text.secondary">
              {text(`另有 ${todoItems.length - 1} 项待办`, `${todoItems.length - 1} more tasks`)}
            </Typography>}
          </Stack> : <Typography color="text.secondary">{todoSourceErrors.length
            ? text('部分任务暂时无法读取，请稍后重试。', 'Some tasks are unavailable. Please retry.')
            : text('暂时没有待处理事项', 'No pending tasks')}</Typography>}
      </Paper>

      <Paper component="section" aria-labelledby="patient-plan-title" sx={{ p: { xs: 2, sm: 2.5 } }}>
        <Typography id="patient-plan-title" component="h2" variant="h6" sx={{ mb: 1 }}>{text('当前方案', 'Current plan')}</Typography>
        {loading ? <PanelLoading label={text('正在读取方案状态…', 'Loading plan status…')} /> :
          rehabPlansError ? <PanelError message={text('方案状态暂不可用', 'Plan status unavailable')} retryLabel={text('重试', 'Retry')} onRetry={() => setPlanReload(value => value + 1)} /> :
          <Stack spacing={1} alignItems="flex-start">
            <Typography component="h3" variant="subtitle1" fontWeight={700}>{stage}</Typography>
            {latestPlan && <Typography sx={{ overflowWrap: 'anywhere' }}>{latestPlan.content?.name || text('未命名方案', 'Untitled plan')}</Typography>}
            {planAction && <Button component={Link} to={planAction.href} state={homeReturn} variant={taskAction ? 'text' : 'contained'}>{planAction.label}</Button>}
          </Stack>}
      </Paper>
    </Box>
  );
}

export default function PatientMainDashboard() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <PatientHome key={actor.id} /> : null;
}
