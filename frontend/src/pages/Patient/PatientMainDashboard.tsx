import { FeatureIcon } from '../../components/common/FeatureIcon';
import { ChevronRight } from '@mui/icons-material';
import {
  Calendar as EditCalendarOutlined, Book as MenuBookOutlined, Assistant as SmartToyOutlined,
  Tasks as FactCheckOutlined, Rehab as FitnessCenterOutlined,
} from '../../components/common/LineIcons';
import WorkspaceLead from '../../components/common/WorkspaceLead';
import { hasWalkingActivity } from '../../shared/contracts';
import React from 'react';
import UpcomingFollowUp from './UpcomingFollowUp';
import TaskAvailability, { loadPatientTasks, taskLabel, WaitingStage } from './TaskAvailability';
import { Link } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { loadPublishedPlans } from '../../services/rehabPublications';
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
    label: taskLabel(nextTodo.type, text),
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

  const waiting = plans && !plans.total ? tasks?.care_stage : undefined;
  const highlightPlan = !taskAction && !todoLoading && !todoError && !todoSourceErrors.length && (visiblePlans.length > 0 || !!waiting);
  const panelStyle = { px: { xs: 2, sm: 2.5 }, py: 1.5, border: 1, borderColor: 'divider', borderRadius: 'var(--radius-panel)' };
  const focusStyle = {
    py: 2, boxShadow:'0 4px 18px color-mix(in srgb, var(--rehab-blossom, transparent) 10%, transparent)',
  };

  const hasTraining = (plan: typeof rehabPlans[number]) =>
    !plan.completion && Array.isArray(plan.items) && plan.items.some(item => item?.intervention_type === 'exercise');
  const todosPanel = (
    <Paper elevation={0} component="section" aria-labelledby="patient-todos-title" sx={{ ...panelStyle, ...(taskAction && focusStyle) }}>
      <Stack direction="row" flexWrap="wrap" useFlexGap justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
        <Typography id="patient-todos-title" component="h2" variant="h6" sx={{display:"flex",alignItems:"center",gap:1}}><FactCheckOutlined color="info" />{text('待办', 'Tasks')}</Typography>
        <Button component={Link} to="/app/patient/todos" state={homeReturn} variant="text" size="small" endIcon={<ChevronRight />} sx={{minHeight:44}}>
          {text('全部待办', 'All tasks')}
        </Button>
      </Stack>
      {todoLoading ? <PanelLoading label={text('正在读取健康任务…', 'Loading health tasks…')} /> :
        todoError ? <PanelError message={text('健康任务加载失败', 'Health tasks failed to load')} retryLabel={text('重试', 'Retry')} onRetry={retryTasks} /> :
        taskAction ? <Stack spacing={0.75} alignItems="flex-start">
          <Typography component="p" variant="h6" fontWeight={600} sx={{ overflowWrap: 'anywhere' }}>{taskAction.title}</Typography>
          {taskAction.description && <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{taskAction.description}</Typography>}
          <Button component={Link} to={taskAction.href} state={homeReturn} variant="contained" sx={{ minHeight: 46, width: {xs:"100%", sm:"auto"} }}>{taskAction.label}</Button>
          {todoItems.length > 1 && <Typography variant="body2" color="text.secondary">
            {text(`另有 ${todoItems.length - 1} 项待办`, `${todoItems.length - 1} more tasks`)}
          </Typography>}
        </Stack> : !todoSourceErrors.length && <Typography color="text.secondary">
          {text('暂无待办', 'No pending tasks')}</Typography>}
      {!todoLoading && !todoError && <TaskAvailability codes={todoSourceErrors} retry={retryTasks} />}
    </Paper>
  );
  const plansPanel = (
    <Paper elevation={0} component="section" aria-labelledby="patient-plan-title" sx={{ ...panelStyle, ...(highlightPlan && focusStyle) }}>
      <Stack direction="row" flexWrap="wrap" useFlexGap justifyContent="space-between" alignItems="center" gap={1} mb={1}>
        <Typography id="patient-plan-title" component="h2" variant="h6" sx={{display:"flex",alignItems:"center",gap:1}}><FitnessCenterOutlined color="success" />{waiting ? text('康复进度', 'Care status') : text('当前方案', 'Current plan')}</Typography>
        <Button component={Link} to="/app/rehab-plans" state={homeReturn} variant="text" size="small" endIcon={<ChevronRight />} sx={{minHeight:44}}>
          {text('查看全部方案','All plans')}
        </Button>
      </Stack>
      {loading ? <PanelLoading label={text('正在读取方案状态…', 'Loading plan status…')} /> :
        rehabPlansError ? <PanelError message={text('方案状态暂不可用', 'Plan status unavailable')} retryLabel={text('重试', 'Retry')} onRetry={retryPlans} /> :
        <Stack spacing={1} alignItems="flex-start">
          {waiting ? <WaitingStage stage={waiting} /> :
            <Typography component={rehabPlans.length ? "h3" : "p"} variant="body2" sx={{ "&&": {fontSize:"0.875rem", fontWeight:500} }} color={activePlanCount ? 'success.main' : 'text.secondary'}>{stage}</Typography>}
          {visiblePlans.map(plan => <Box key={plan.id} sx={{ width:'100%', overflowWrap:'anywhere',
            '& + &': { borderTop: 1, borderColor:'divider', pt:1.5 } }}>
            <Typography component="h4" variant="h6" sx={{textWrap:"balance", mb:0.5}}>{plan.content.name || text('未命名方案','Untitled plan')}</Typography>
            {!plan.completion && plan.content.goal && <Typography variant="body2" color="text.secondary">
              {text('目标：','Goal: ')}{plan.content.goal}
            </Typography>}
            <Stack direction="row" flexWrap="wrap" gap={0.5} mt={2} sx={{ justifyContent:{ xs:'center', sm:'flex-start' }, '& a': { minHeight:44 } }}>
              {hasTraining(plan) &&
                <Button component={Link} to={'/app/rehab-plans/' + encodeURIComponent(plan.id) + '#patient-feedback'}
                  sx={{width:{xs:'100%',sm:'auto'}, minHeight:48, borderRadius:'var(--radius-control)'}} state={homeReturn} variant={highlightPlan ? 'contained' : 'outlined'}
                  aria-label={visiblePlans.length > 1 ? text('查看训练：','Training: ') + plan.content.name : undefined}>
                  {text('开始训练', 'Start training')}
                </Button>}
              {!plan.completion && plan.items?.some(item => item.intervention_type === 'diet') &&
                <Button component={Link} state={homeReturn} to={'/app/rehab-plans/' + encodeURIComponent(plan.id) + '#diet-feedback'}>
                  {text('饮食记录','Food log')}
                </Button>}
              {!plan.completion && <Button component={Link} state={homeReturn} to={'/app/rehab-plans/' + encodeURIComponent(plan.id) + '#execution-history'}>
                {text('执行记录','Activity log')}
              </Button>}
              {!plan.completion && <Button component={Link} state={homeReturn} to={'/app/rehab-progress?expanded=' + encodeURIComponent(plan.id)}>
                {text('康复报告','Rehabilitation reports')}
              </Button>}
              {plan.completion && <Button component={Link} to={'/app/rehab-progress?expanded=' + encodeURIComponent(plan.id)}
                state={{ ...homeReturn, outcomeId: tasks?.outcome_plan_id === plan.id ? tasks.outcome_report_id : undefined }}
                variant={highlightPlan ? 'contained' : 'outlined'} sx={{ minHeight: 46 }}>
                {tasks?.outcome_plan_id === plan.id ? text('查看康复效果报告','View outcome report') : text('查看进展与报告','View progress and reports')}
              </Button>}
              <Button component={Link} to={'/app/rehab-plans/' + encodeURIComponent(plan.id)} state={homeReturn}
                variant={highlightPlan && !plan.completion && !hasTraining(plan) ? 'contained' : 'text'}
                aria-label={visiblePlans.length > 1 ? text('查看方案：','View plan: ') + plan.content.name : undefined}>
                {plan.completion ? text('回看已完成方案','Review completed plan') : text('查看方案','View plan')}
              </Button>
              {/^[a-f0-9]{24}$/i.test(plan.version_id) && <Button variant="text" component={Link} to={'/app/patient/assistant?version=' + encodeURIComponent(plan.version_id)}
                  aria-label={visiblePlans.length > 1 ? text('就此方案提问：','Ask about this plan: ') + plan.content.name : undefined}>
                {text('就此方案提问', 'Ask about this plan')}
              </Button>}
            </Stack>
          </Box>)}
          {activePlanCount > visiblePlans.length && <Typography variant="body2" color="text.secondary">
            {text(`还有 ${activePlanCount - visiblePlans.length} 份进行中的方案，请查看全部方案。`,
              `Open all plans to see ${activePlanCount - visiblePlans.length} more active plans.`)}
          </Typography>}
        </Stack>}
    </Paper>

  );
  return (
    <Box>
      <WorkspaceLead role="patient" scene={highlightPlan && activePlanCount > 0 && hasWalkingActivity(visiblePlans[0]) ? 'walk' : 'patient'}>
        <Typography component="h1" aria-label={text('患者首页', 'Patient home')} variant="h5" fontWeight={700} sx={{ overflowWrap: 'anywhere' }}>
          {text('', 'Hello, ')}<Box component="span" sx={{ display:'inline-block', maxWidth:'100%', overflowWrap:'anywhere', verticalAlign:'top' }}>
            {actor?.name || text('患者', 'patient')}{text('，', '')}
          </Box>{text('你好', '')}
        </Typography>
        {(todoLoading || todoError || todoSourceErrors.length > 0 || todoItems.length > 0) && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          {todoLoading ? text('正在读取健康任务…', 'Loading your health tasks…') :
            todoError || todoSourceErrors.length ? text('部分健康任务暂时无法读取', 'Some health tasks are unavailable') :
            <>{text('你有 ', 'You have ')}{todoItems.length}{text(' 项', ' ')}<Box component="span" sx={{ display:'inline-block' }}>{text('健康任务', 'health tasks')}</Box>{text('待处理', '')}</>}
        </Typography>}
      </WorkspaceLead>

      <Box sx={{ display: 'grid', gap: 2, mt: 1, alignItems: 'start',
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1.8fr) minmax(20rem, 1fr)' } }}>
        <Stack spacing={2}>
          {highlightPlan ? plansPanel : todosPanel}
          {highlightPlan ? todosPanel : plansPanel}
        </Stack>
        <Box>
          <Paper elevation={0} sx={panelStyle}>
            <UpcomingFollowUp returnTo={homeReturn.returnTo} />
          </Paper>
          <Typography component="h2" variant="h6" sx={{ mb: 1.5, mt: 2 }}>{text('常用功能', 'Quick actions')}</Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 0, bgcolor:'background.paper', border:1, borderColor:'divider', borderRadius:'var(--radius-panel)', overflow:'hidden', '@container workspace (max-width: 19rem)': { gridTemplateColumns: '1fr' } }}>
            {[
              { id: 'patient.daily-records' as const, mark: <EditCalendarOutlined />, title: text('日常记录', 'Daily log'), desc: text('疼痛、心情与睡眠', 'Pain, mood & sleep'), tone: 'sage' as const },
              { id: 'patient.education' as const, mark: <MenuBookOutlined />, title: text('健康教育', 'Education'), desc: text('医护分配的课程', 'Assigned lessons'), tone: 'butter' as const },
              { id: 'patient.assistant' as const, mark: <SmartToyOutlined />, title: text('康复助手', 'Assistant'), desc: text('提问与康复咨询', 'Ask rehab questions'), tone: 'lavender' as const },
            ].map(item => (
              <Paper elevation={0} key={item.id} component={Link} to={menuPathFor(item.id) + (item.id === 'patient.daily-records' ? '?action=today' : '')} state={homeReturn}
                sx={{ px: 1, py: 2, borderRadius: 0, boxShadow: 'none', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', overflowWrap: 'anywhere', '@container workspace (max-width: 19rem)': { flexDirection: 'row', textAlign: 'left' }, gap: 1, textDecoration: 'none', '&:focus-visible': {outline:'2px solid',outlineColor:'primary.main',outlineOffset:-2}, '&:active':{bgcolor:'action.selected'}, color: 'text.primary', '@media (prefers-reduced-motion: no-preference)': { transition: 'transform 0.15s', '&:hover': { transform: 'translateY(-2px)' } } }}>
                <FeatureIcon tone={item.tone}>{item.mark}</FeatureIcon>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="body2" fontWeight={500}>{item.title}</Typography>
                  <Typography sx={{ display: { xs: "none", sm: "block" } }} variant="body2" color="text.secondary">{item.desc}</Typography>
                </Box>
              </Paper>
            ))}
          </Box>
        </Box>
      </Box>
    </Box>
  );
}

export default function PatientMainDashboard() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <PatientHome key={actor.id} /> : null;
}
