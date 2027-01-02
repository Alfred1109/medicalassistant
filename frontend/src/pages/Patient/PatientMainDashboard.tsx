import { AutoAwesome, ChevronRight, EditNote, EventNote, FitnessCenter } from '@mui/icons-material';
import {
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
  Chip,
  Skeleton,
  Stack,
} from '@mui/material';

const PanelLoading: React.FC<{ label: string }> = ({ label }) => (
  <Stack spacing={1} role="status" aria-label={label} sx={{ py: 1 }}>
    <Skeleton variant="rounded" height={44} sx={{ borderRadius: 'var(--radius-inset)' }} />
    <Skeleton variant="rounded" height={44} width="82%" sx={{ borderRadius: 'var(--radius-inset)' }} />
  </Stack>
);

const PanelError: React.FC<{ message: string; retryLabel: string; onRetry: () => void }> = ({ message, retryLabel, onRetry }) => (
  <Stack spacing={0.75} alignItems="flex-start" sx={{ py: 0.75 }}>
    <Typography variant="body2" color="error">{message}</Typography>
    <Button size="small" onClick={onRetry}>{retryLabel}</Button>
  </Stack>
);

const sectionBadge = (tone: 'accent' | 'sage') => ({
  display: 'inline-grid',
  placeItems: 'center',
  width: 30,
  height: 30,
  flexShrink: 0,
  borderRadius: 'var(--radius-control)',
  color: 'var(--rehab-' + tone + ')',
  bgcolor: 'color-mix(in srgb, var(--rehab-' + tone + ') 10%, var(--rehab-surface))',
  '& svg': { fontSize: 18 },
});

function PatientHome() {
  const { text } = useInterface();
  const actor = useSelector((state: RootState) => state.auth.user);
  const { data: plans, loading, error: rehabPlansError, reload: retryPlans } = useAsyncResource(loadPublishedPlans);
  const rehabPlans = plans?.items ?? [];
  const activePlanCount = plans?.status_counts.active ?? 0;
  const { data: tasks, loading: todoLoading, error: todoError, reload: retryTasks } = useAsyncResource(loadPatientTasks);
  // The full task center also carries optional daily suggestions.
  const todoItems = (tasks?.items ?? []).filter(item => item.type !== 'diary' && item.type !== 'intake');
  const todoSourceErrors = tasks?.source_errors ?? [];

  const homeReturn = { returnTo: '/app/patient/main-dashboard' };
  const previewTodos = !todoLoading ? todoItems.slice(0, 3) : [];
  const hasTodoFocus = previewTodos.length > 0;
  const remainingTodoCount = Math.max(0, todoItems.length - previewTodos.length);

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
  const highlightPlan = !hasTodoFocus && !todoLoading && !todoError && !todoSourceErrors.length && (visiblePlans.length > 0 || !!waiting);

  const panelStyle = {
    px: { xs: 2, sm: 2.5 },
    py: { xs: 1.75, sm: 2.25 },
    borderRadius: 'var(--radius-panel)',
    bgcolor: 'var(--rehab-surface-lowest)',
    boxShadow: '0 1px 2px color-mix(in srgb, var(--rehab-ink) 4%, transparent), 0 4px 14px color-mix(in srgb, var(--rehab-ink) 3%, transparent)',
    minWidth: 0,
  };
  const focusStyle = {
    bgcolor: 'color-mix(in srgb, var(--rehab-accent-soft) 52%, var(--rehab-surface-lowest))',
    boxShadow: '0 2px 10px color-mix(in srgb, var(--rehab-accent) 10%, transparent)',
  };

  const hasTraining = (plan: typeof rehabPlans[number]) =>
    !plan.completion && Array.isArray(plan.items) && plan.items.some(item => item?.intervention_type === 'exercise');

  const statusSummary = todoLoading ? text('正在读取健康任务…', 'Loading your health tasks…')
    : todoError || todoSourceErrors.length ? text('部分健康任务暂时无法读取', 'Some health tasks are unavailable')
    : todoItems.length > 0 ? <>
      {text('你有 ', 'You have ')}{todoItems.length}{text(' 项', ' ')}
      <Box component="span" sx={{ display: 'inline-block' }}>{text('健康任务', 'health tasks')}</Box>
      {text('待处理', '')}
    </>
    : '';

  const todosPanel = (
    <Paper elevation={0} component="section" aria-labelledby="patient-todos-title"
      sx={{ ...panelStyle, ...(hasTodoFocus && focusStyle) }}>
      <Stack direction="row" flexWrap="wrap" useFlexGap justifyContent="space-between" alignItems="center" gap={1}
        sx={{ mb: hasTodoFocus || todoLoading || todoError || todoSourceErrors.length ? 1 : 0.5 }}>
        <Typography id="patient-todos-title" component="h2" variant="h6" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Box component="span" aria-hidden="true" sx={sectionBadge('accent')}><FactCheckOutlined /></Box>
          {text('待办', 'Tasks')}
        </Typography>
        <Button component={Link} to="/app/patient/todos" state={homeReturn} variant="text" size="small" endIcon={<ChevronRight />} sx={{ minHeight: 40, px: 0.75 }}>
          {text('全部待办', 'All tasks')}
        </Button>
      </Stack>
      {todoLoading ? <PanelLoading label={text('正在读取健康任务…', 'Loading health tasks…')} /> :
        todoError ? <PanelError message={text('健康任务加载失败', 'Health tasks failed to load')} retryLabel={text('重试', 'Retry')} onRetry={retryTasks} /> :
        hasTodoFocus ? <Stack spacing={0}>
          {previewTodos.map((item, index) => {
            const label = taskLabel(item.type, text);
            const isPrimary = index === 0;
            return (
              <Stack
                key={item.id}
                direction={{ xs: isPrimary ? 'column' : 'row', md: isPrimary ? 'column' : 'row', sm: 'row' }}
                alignItems={{ xs: isPrimary ? 'stretch' : 'center', sm: 'center', md: isPrimary ? 'flex-start' : 'center' }}
                justifyContent="space-between"
                gap={isPrimary ? 1 : 1}
                sx={{
                  py: isPrimary ? 0.5 : 1.25,
                  ...(index > 0 && { borderTop: 1, borderColor: 'divider', mt: index === 1 ? 1.25 : 0 }),
                }}
              >
                <Box sx={{ minWidth: 0, flex: 1 }}>
                  <Typography component="p" variant={isPrimary ? 'subtitle1' : 'body1'} fontWeight={600} sx={{ overflowWrap: 'anywhere' }}>
                    {item.title}
                  </Typography>
                  {item.description && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25, overflowWrap: 'anywhere' }}>
                    {item.description}
                  </Typography>}
                </Box>
                <Button
                  component={Link}
                  to={item.href}
                  state={homeReturn}
                  variant={isPrimary ? 'contained' : 'outlined'}
                  size={isPrimary ? 'medium' : 'small'}
                  sx={{
                    flexShrink: 0,
                    minHeight: 44,
                    width: { xs: isPrimary ? '100%' : 'auto', sm: 'auto' },
                    whiteSpace: 'nowrap',
                  }}
                >
                  {label}
                </Button>
              </Stack>
            );
          })}
          {remainingTodoCount > 0 && <Typography variant="body2" color="text.secondary" sx={{ pt: 1, borderTop: 1, borderColor: 'divider' }}>
            {text(`另有 ${remainingTodoCount} 项待办`, `${remainingTodoCount} more tasks`)}
          </Typography>}
        </Stack> : !todoSourceErrors.length && <Typography variant="body2" color="text.secondary">
          {text('暂无待办', 'No pending tasks')}
        </Typography>}
      {!todoLoading && !todoError && <TaskAvailability codes={todoSourceErrors} retry={retryTasks} />}
    </Paper>
  );

  const plansPanel = (
    <Paper elevation={0} component="section" aria-labelledby="patient-plan-title"
      sx={{ ...panelStyle, ...(highlightPlan && focusStyle) }}>
      <Stack direction="row" flexWrap="wrap" useFlexGap justifyContent="space-between" alignItems="center" gap={1} mb={1}>
        <Typography id="patient-plan-title" component="h2" variant="h6" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Box component="span" aria-hidden="true" sx={sectionBadge('sage')}><FitnessCenterOutlined /></Box>
          {waiting ? text('康复进度', 'Care status') : text('当前方案', 'Current plan')}
        </Typography>
        <Button component={Link} to="/app/rehab-plans" state={homeReturn} variant="text" size="small" endIcon={<ChevronRight />} sx={{ minHeight: 40, px: 0.75 }}>
          {text('查看全部方案', 'All plans')}
        </Button>
      </Stack>
      {loading ? <PanelLoading label={text('正在读取方案状态…', 'Loading plan status…')} /> :
        rehabPlansError ? <PanelError message={text('方案状态暂不可用', 'Plan status unavailable')} retryLabel={text('重试', 'Retry')} onRetry={retryPlans} /> :
        <Stack spacing={1.25} alignItems="stretch">
          {waiting ? <WaitingStage stage={waiting} /> :
            <Chip
              size="small"
              color={activePlanCount ? 'success' : 'default'}
              sx={{ alignSelf: 'flex-start', fontWeight: 600 }}
              label={<Typography component={rehabPlans.length ? 'h3' : 'span'} variant="caption"
                sx={{ '&&': { fontSize: '0.8125rem', fontWeight: 600, lineHeight: 1.4 } }}>{stage}</Typography>}
            />}
          {visiblePlans.map(plan => {
            const training = hasTraining(plan);
            const hasDiet = !plan.completion && plan.items?.some(item => item.intervention_type === 'diet');
            const hasAsk = /^[a-f0-9]{24}$/i.test(plan.version_id);
            return (
              <Box key={plan.id} sx={{
                width: '100%',
                overflowWrap: 'anywhere',
                '& + &': { borderTop: 1, borderColor: 'divider', pt: 1.5 },
              }}>
                <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ xs: 'stretch', sm: 'center' }}
                  justifyContent="space-between" gap={1.5}>
                  <Box sx={{ minWidth: 0, flex: 1 }}>
                    <Typography component="h4" variant="h6" sx={{ textWrap: 'balance' }}>
                      {plan.content.name || text('未命名方案', 'Untitled plan')}
                    </Typography>
                    {!plan.completion && plan.content.goal && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
                      {text('目标：', 'Goal: ')}{plan.content.goal}
                    </Typography>}
                  </Box>
                  <Box sx={{ flexShrink: 0 }}>
                    {training &&
                      <Button component={Link} to={'/app/rehab-plans/' + encodeURIComponent(plan.id) + '#patient-feedback'}
                        sx={{ width: { xs: '100%', sm: 'auto' }, minHeight: 44 }}
                        state={homeReturn} variant={highlightPlan ? 'contained' : 'outlined'}
                        aria-label={visiblePlans.length > 1 ? text('查看训练：', 'Training: ') + plan.content.name : undefined}>
                        {text('开始训练', 'Start training')}
                      </Button>}
                    {plan.completion && <Button component={Link} to={'/app/rehab-progress?expanded=' + encodeURIComponent(plan.id)}
                      state={{ ...homeReturn, outcomeId: tasks?.outcome_plan_id === plan.id ? tasks.outcome_report_id : undefined }}
                      variant={highlightPlan ? 'contained' : 'outlined'}
                      sx={{ width: { xs: '100%', sm: 'auto' }, minHeight: 44 }}>
                      {tasks?.outcome_plan_id === plan.id ? text('查看康复效果报告', 'View outcome report') : text('查看进展与报告', 'View progress and reports')}
                    </Button>}
                    {!plan.completion && !training && <Button component={Link} to={'/app/rehab-plans/' + encodeURIComponent(plan.id)}
                      state={homeReturn} variant={highlightPlan ? 'contained' : 'outlined'}
                      sx={{ width: { xs: '100%', sm: 'auto' }, minHeight: 44 }}
                      aria-label={visiblePlans.length > 1 ? text('查看方案：', 'View plan: ') + plan.content.name : undefined}>
                      {text('查看方案', 'View plan')}
                    </Button>}
                  </Box>
                </Stack>
                <Stack direction="row" flexWrap="wrap" alignItems="center" columnGap={0.5} rowGap={0.25} mt={1}
                  sx={{ '& a': { minHeight: 40, px: 0.75, fontSize: '0.875rem' } }}>
                  {hasDiet &&
                    <Button variant="text" size="small" component={Link} state={homeReturn}
                      to={'/app/rehab-plans/' + encodeURIComponent(plan.id) + '#diet-feedback'}>
                      {text('饮食记录', 'Food log')}
                    </Button>}
                  {!plan.completion && <Button variant="text" size="small" component={Link} state={homeReturn}
                    to={'/app/rehab-plans/' + encodeURIComponent(plan.id) + '#execution-history'}>
                    {text('执行记录', 'Activity log')}
                  </Button>}
                  {!plan.completion && <Button variant="text" size="small" component={Link} state={homeReturn}
                    to={'/app/rehab-progress?expanded=' + encodeURIComponent(plan.id)}>
                    {text('康复报告', 'Rehabilitation reports')}
                  </Button>}
                  {(plan.completion || training) && <Button component={Link} to={'/app/rehab-plans/' + encodeURIComponent(plan.id)}
                    state={homeReturn} variant="text" size="small"
                    aria-label={visiblePlans.length > 1 ? text('查看方案：', 'View plan: ') + plan.content.name : undefined}>
                    {plan.completion ? text('回看已完成方案', 'Review completed plan') : text('查看方案', 'View plan')}
                  </Button>}
                  {hasAsk && <Button variant="text" size="small" component={Link}
                    to={'/app/patient/assistant?version=' + encodeURIComponent(plan.version_id)}
                    aria-label={visiblePlans.length > 1 ? text('就此方案提问：', 'Ask about this plan: ') + plan.content.name : undefined}>
                    {text('就此方案提问', 'Ask about this plan')}
                  </Button>}
                </Stack>
              </Box>
            );
          })}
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
          {text('', 'Hello, ')}<Box component="span" sx={{ display: 'inline-block', maxWidth: '100%', overflowWrap: 'anywhere', verticalAlign: 'top' }}>
            {actor?.name || text('患者', 'patient')}{text('，', '')}
          </Box>{text('你好', '')}
        </Typography>
        {statusSummary && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          {statusSummary}
        </Typography>}
      </WorkspaceLead>

      <Stack spacing={1.5} mt={1}>
        <Box component="nav" aria-label={text('快捷入口', 'Quick actions')}
          sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(4, minmax(0, 1fr))' }, gap: 1.25 }}>
          {[
            { label: text('我的方案', 'Plans'), to: '/app/rehab-plans', color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.14)', Icon: FitnessCenter },
            { label: text('日常记录', 'Daily log'), to: menuPathFor('patient.daily-records') + '?action=today', color: '#34d399', bg: 'rgba(52, 211, 153, 0.14)', Icon: EditNote },
            { label: text('康复助手', 'Assistant'), to: '/app/patient/assistant', color: '#a78bfa', bg: 'rgba(167, 139, 250, 0.15)', Icon: AutoAwesome },
            { label: text('我的随访', 'Follow-ups'), to: '/app/patient/follow-ups', color: '#2dd4bf', bg: 'rgba(45, 212, 191, 0.14)', Icon: EventNote },
          ].map(({ label, to, color, bg, Icon }) => (
            <Paper key={to} elevation={0} component={Link} to={to} state={homeReturn}
              sx={{
                display: 'flex', alignItems: 'center', gap: 1.25,
                p: 1.5, borderRadius: 'var(--radius-panel)',
                bgcolor: 'var(--rehab-surface-lowest)',
                boxShadow: '0 1px 2px color-mix(in srgb, var(--rehab-ink) 4%, transparent), 0 4px 12px color-mix(in srgb, var(--rehab-ink) 3%, transparent)',
                color: 'text.primary', textDecoration: 'none',
                transition: 'background-color 180ms cubic-bezier(.2, 0, 0, 1), transform 180ms cubic-bezier(.2, 0, 0, 1), box-shadow 180ms ease',
                '&:hover': { bgcolor: 'var(--rehab-surface-container)', transform: 'translateY(-1px)', boxShadow: '0 4px 16px color-mix(in srgb, var(--rehab-ink) 7%, transparent)' },
              }}>
              <Box sx={{ width: 38, height: 38, borderRadius: 'var(--radius-control)', bgcolor: bg, color, display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                <Icon fontSize="small" />
              </Box>
              <Typography variant="body2" fontWeight={700} noWrap>{label}</Typography>
            </Paper>
          ))}
        </Box>
        {!highlightPlan && todosPanel}
        {(loading || rehabPlansError || waiting || visiblePlans.length > 0 || activePlanCount > 0) && plansPanel}
        {highlightPlan && todosPanel}
        <Box sx={{ ...panelStyle, '&:empty': { display: 'none' } }}>
          <UpcomingFollowUp returnTo={homeReturn.returnTo} hideEmpty />
        </Box>
      </Stack>
    </Box>
  );
}

export default function PatientMainDashboard() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <PatientHome key={actor.id} /> : null;
}
