import ProfileMenu from '../../components/Layout/ProfileMenu';
import { CLINICAL_QUEUES } from '../../config/appRoutes';
import { FeatureIcon } from '../../components/common/FeatureIcon';
import WorkspaceLead from '../../components/common/WorkspaceLead';
import WorkBrief from '../../components/Agent/WorkBrief';
import { useCallback, useState } from 'react';
import { Alert, Badge, Box, Button, ButtonBase, CircularProgress, Paper, Stack, Typography } from '@mui/material';
import {
  PeopleOutline,
  MenuBookOutlined,
  ArrowForward as ArrowForwardIcon,
  AssignmentOutlined as AssignmentIcon,
} from '@mui/icons-material';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';
import { useFollowUpWorkbench } from '../../hooks/useFollowUpWorkbench';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import httpClient from '../../services/httpClient';
import { followUpOwner, getFollowUpTypeLabel } from '../../constants/followup';
import { formatAppDate } from '../../utils/dateTime';
import { canReviewFollowUp } from '../../utils/followupReview';
import PatientSelect from '../../components/common/PatientSelect';

import ClinicalReviewQueue, { TaskTitle, useClinicalReviewQueue } from './ClinicalReviewQueues';

import { taskPosition, taskSource } from '../../utils/clinicalTasks';
import EpisodeInbox from '../RehabPlan/EpisodeInbox';
import PreparationQueue from './PreparationQueue';
import TaskGroupHeader, { TaskGroupLink, taskIcons } from './TaskGroupHeader';
import TaskCategoryTabs, { useTaskTabItems } from './TaskCategoryTabs';

const card = {
  boxShadow: '0 1px 2px color-mix(in srgb, var(--rehab-ink) 4%, transparent), 0 4px 14px color-mix(in srgb, var(--rehab-ink) 3%, transparent)',
  borderRadius: 'var(--radius-panel)',
  bgcolor: 'var(--rehab-surface-lowest)',
};
const REVIEW = { status: 'in_review' } as const;
const OVERDUE = { status: 'overdue' } as const;

function WorkbenchGrid({ basePath, therapist, training }: {
  therapist: boolean;
  basePath: string; training?: number | null;
}) {
  const { text, label, preferences } = useInterface();
  const taskPath = basePath + '/tasks';
  const items = therapist ? [
    { Icon: PeopleOutline, tone: 'sage', name: text('管理患者', 'Manage patients'), to: basePath + '/patients' },
    { ...taskIcons.followups, name: text('随访', 'Follow-ups'), to: basePath + '/follow-ups?queue=pending' },
    { ...taskIcons.training, name: text('指导训练', 'Guide training'), to: taskPath + '?queue=training' },
    { Icon: MenuBookOutlined, tone: 'butter', name: text('患教资料', 'Patient education'), to: basePath + '/clinical?tab=education' },
  ] as const : [
    { Icon: PeopleOutline, tone: 'sage', name: text('管理患者', 'Manage patients'), to: basePath + '/patients' },
    ...CLINICAL_QUEUES.filter(([id]) => id !== 'episode' && id !== 'followups').map(([id, name]) => ({
      ...taskIcons[id], name: label(name), short: id === 'preparation' && preferences.language === 'zh-CN' ? '入组准备' : undefined,
      to: taskPath + '?queue=' + id,
      count: id === 'training' ? training : undefined,
    })),
  ] as const;

  return (
    <Box component="nav" aria-label={therapist ? text('治疗师常用功能', 'Therapist shortcuts') : text('临床核对', 'Clinical review')} sx={{
      ...card, display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', p: 0.5,
      '@container workspace (max-width: 16rem)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
    }}>
      {items.map(item => {
        const { Icon, tone, name, to } = item;
        const count = 'count' in item ? item.count : undefined;
        const short = 'short' in item && item.short;
        return (
          <ButtonBase key={to} component={Link} to={to} data-tool-tile=""
            title={short ? name : undefined} aria-label={count ? name + ' · ' + count : undefined}
            sx={{
              flexDirection: 'column', justifyContent: 'flex-start', gap: 0.75, pt: 'max(10px, calc(1.25rem - 12px))', pb: 1.25, minWidth: 0,
              borderRadius: 'var(--radius-control)', fontSize: { xs: '0.875rem', sm: '1rem' }, fontWeight: 600,
              lineHeight: 1.4, textAlign: 'center', textWrap: 'balance', overflowWrap: 'anywhere',
              '&:hover': { bgcolor: 'action.hover' }, '&:active': { bgcolor: 'action.selected' },
              '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
            }}>
            <Badge color="primary" overlap="circular" badgeContent={count} sx={{
              // Keep the badge above the glyph as text scales, including the 99+ label.
              '& .MuiBadge-badge': {
                whiteSpace: 'nowrap', minWidth: '1.6em', height: '1.6em', borderRadius: 'var(--radius-pill)',
                top: 'calc(15px - 0.8em)', right: count && count > 99 ? '22%' : '14%',
              },
            }}>
              <FeatureIcon tone={tone}><Icon /></FeatureIcon>
            </Badge>
            {short ? (
              <>
                <Box component="span" sx={{ '@container workspace (max-width: 32rem)': { display: 'none' } }}>{name}</Box>
                <Box component="span" sx={{ display: 'none', '@container workspace (max-width: 32rem)': { display: 'block' } }}>{short}</Box>
              </>
            ) : <Box component="span">{name}</Box>}
          </ButtonBase>
        );
      })}
    </Box>
  );
}

export default function ClinicianHome({ tasks = false }: { tasks?: boolean }) {
  const actor = useSelector((state: RootState) => state.auth.user);
  const [params] = useSearchParams();
  if (actor && !tasks && params.get('view') === 'tools') {
    return <ProfileMenu role={actor.role} />;
  }
  return actor ? <ClinicianDashboard key={actor.role + ':' + actor.id + ':' + tasks} actor={actor} tasks={tasks} /> : null;
}

function ClinicianDashboard({ actor, tasks }: { tasks: boolean; actor: NonNullable<RootState['auth']['user']> }) {
  const { text } = useInterface();
  const navigate = useNavigate();
  const isManager = actor.role === 'health_manager';
  const basePath = isManager ? '/app/health-manager' : '/app/doctor';
  const [params] = useSearchParams();
  const position = useLocation().state?.taskPosition;
  const followupSource = (queue: 'followups' | 'in_review' | 'overdue', page = 0) =>
    taskSource(actor, !tasks, queue, page > 0 ? { page } : {});
  const tabItems = useTaskTabItems();
  const category = tabItems.find(item => item.key === params.get('queue')) ?? tabItems[0];
  const show = (key: string) => (tasks ? category.key === key : key !== 'episode');
  const isReviewTab = tasks && category.key === 'in_review';
  const isOverdueTab = tasks && category.key === 'overdue';
  const showReview = show('followups') || isReviewTab;
  const showOverdue = show('followups') || isOverdueTab;
  const singleFollowupTab = isReviewTab || isOverdueTab;
  const followupPageSize = singleFollowupTab ? 10 : 3;
  const taskPath = basePath + '/tasks';
  const identity = `${actor.id}:${actor.role}`;
  const noPageChange = useCallback(() => {}, []);
  const [reviewPage, setReviewPage] = useState(() => taskPosition(actor, !tasks, 'in_review', position).page ?? 0);
  const [overduePage, setOverduePage] = useState(() => taskPosition(actor, !tasks, 'overdue', position).page ?? 0);
  const review = useFollowUpWorkbench(
    showReview ? identity : '',
    '',
    REVIEW,
    isReviewTab ? reviewPage : 0,
    followupPageSize,
    isReviewTab ? setReviewPage : noPageChange,
  );
  const overdue = useFollowUpWorkbench(
    showOverdue ? identity : '',
    '',
    OVERDUE,
    isOverdueTab ? overduePage : 0,
    followupPageSize,
    isOverdueTab ? setOverduePage : noPageChange,
  );

  const training = useClinicalReviewQueue('training', 'active', show('training'), taskPosition(actor, !tasks, 'training', position).page);
  const alerts = useClinicalReviewQueue('alerts', 'active', show('alerts'), taskPosition(actor, !tasks, 'alerts', position).page);
  const patientCount = useAsyncResource(
    useCallback(
      async (signal: AbortSignal) => {
        const endpoint = isManager ? '/health-managers/statistics' : '/doctors/statistics';
        const { data } = await httpClient.get<{ patientCount: number }>(endpoint, { signal });
        if (!Number.isSafeInteger(data?.patientCount) || data.patientCount < 0)
          throw new Error('Invalid patient count');
        return data.patientCount;
      },
      [isManager],
    ),
    !tasks,
  );
  const followupsPath = `${basePath}/follow-ups`;
  const queues = [
    {
      id: REVIEW.status,
      caption: text('待医护审阅', 'Awaiting clinical review'),
      resource: review,
      enabled: showReview,
      queueKey: isReviewTab ? ('in_review' as const) : ('followups' as const),
      page: isReviewTab ? reviewPage : 0,
      setPage: setReviewPage,
    },
    {
      id: OVERDUE.status,
      caption: text('逾期随访', 'Overdue follow-ups'),
      resource: overdue,
      enabled: showOverdue,
      queueKey: isOverdueTab ? ('overdue' as const) : ('followups' as const),
      page: isOverdueTab ? overduePage : 0,
      setPage: setOverduePage,
    },
  ];
  if (isManager) queues.reverse();
  const today = formatAppDate(new Date(), 'yyyy-MM-dd');
  const dayPath = followupsPath + '?start=' + today + '&end=' + today;
  const visibleFollowups = queues.filter(({ enabled, resource }) => enabled && (resource.loading || resource.error || resource.total));
  const emptyMessage = !tasks && !visibleFollowups.length && training.data?.total === 0
    ? text('暂无预警、待审阅或逾期随访及待核验训练。', 'No alerts, pending or overdue visits, or training to review.')
    : undefined;
  const name = actor.name?.trim() || text(isManager ? '康复治疗师' : '医生', isManager ? 'Rehabilitation therapist' : 'Doctor');

  const preparationPanel = show('preparation') && <PreparationQueue actor={actor} preview={!tasks} taskPath={taskPath} />;
  const trainingPanel = show('training') && (
    <Box id="clinical-work-training" sx={{ '&:empty': { display: 'none' } }}>
      <ClinicalReviewQueue preview={!tasks} kind="training" basePath={basePath} queue={training} source={taskSource(actor, !tasks, 'training', { page: training.page })} />
    </Box>
  );
  // Keep alerts, errors and loading states in their usual position. Only
  // move a confirmed empty preview below the work that needs attention.
  const deferEmptyAlerts = !tasks && alerts.page === 0 && !alerts.loading && !alerts.error && alerts.data?.rows.length === 0;
  const alertPanel = show('alerts') && (
    <Box id="clinical-work-alerts">
      <ClinicalReviewQueue preview={!tasks} kind="alerts" basePath={basePath} queue={alerts}
        emptyMessage={emptyMessage} source={taskSource(actor, !tasks, 'alerts', { page: alerts.page })} />
    </Box>
  );

  return (
    <Stack spacing={{ xs: 1.5, md: 2 }}>
      <WorkspaceLead role={isManager ? 'health_manager' : 'doctor'}>
        <Stack
          direction="row"
          alignItems="center"
          justifyContent={{xs:"flex-start",md:"space-between"}}
          flexWrap="wrap"
          gap={1}
        >
          <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            <Typography variant="body2" color="text.secondary">
              {text(
                isManager ? '康复治疗师工作台' : '医生工作台',
                isManager ? 'Care management dashboard' : 'Doctor dashboard',
              )}{' '}
              <Box component="span" sx={{display:'inline-block', maxWidth:'100%'}}>· {name}</Box>
            </Typography>
            <Typography variant="h5" component="h1" fontWeight={700} mt={0.5}>
              {tasks
                ? text('任务中心', 'Task center')
                : text(
                    isManager ? '随访与训练指导' : '临床工作概览',
                    isManager ? 'Follow-ups and training' : 'Clinical overview',
                  )}
            </Typography>
          </Box>
        </Stack>
      </WorkspaceLead>
      {tasks ? (
        <TaskCategoryTabs basePath={basePath} activeKey={category.key} />
      ) : (
        <WorkbenchGrid basePath={basePath} therapist={isManager}
          training={!training.loading && !training.error ? training.data?.total : undefined}
        />
      )}
      {!tasks && (
        <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={0.5} sx={{ '& a': { minHeight: 44 } }}>
          <Button component={Link} to={basePath + '/form-fill?start=assessment'}>{text('开始评估','Start assessment')}</Button>
          <Button component={Link} to={dayPath}
            variant={!overdue.loading && !overdue.error && !overdue.total ? 'outlined' : 'text'} endIcon={<ArrowForwardIcon />}>
            {text('今日随访', 'Today’s visits')}
          </Button>
          <Button variant="text" component={Link} to={taskPath} startIcon={<AssignmentIcon />}>{text('全部任务', 'All tasks')}</Button>
        </Stack>
      )}

      <Stack useFlexGap spacing={{ xs: 1.5, md: 2 }}>
        <Paper
          component="section"
          elevation={0}
          aria-labelledby="clinical-tasks-title"
          sx={{ ...card, p: { xs: 1.5, sm: 2.5 }, order: 1 }}
        >
          {show('episode') ? (
            <EpisodeInbox embedded actor={actor} initialAfter={taskPosition(actor, false, 'episode', position).after}
              heading={<Typography id="clinical-tasks-title" variant="h6" component="h2" fontWeight={700}>
                {category.title}
              </Typography>} />
          ) : <Stack direction="row" alignItems="center" flexWrap="wrap" justifyContent="space-between" gap={1}>
            <Typography id="clinical-tasks-title" variant="h6" component="h2" fontWeight={700}>
              {tasks ? (isManager && show('training') ? text('指导训练', 'Guide training') : category.title) : text('待处理工作', 'Work to do')}
            </Typography>
            {tasks && (showReview || showOverdue) && <Button variant="text" component={Link} to="/app/agents/builtin-followup" state={{ fromTasks: true }}>
              {text('随访准备助手', 'Follow-up assistant')}
            </Button>}
            {tasks && show('training') && isManager && <Button component={Link} to="/app/rehab-progress?view=training">
              {text('按患者查找', 'Find by patient')}
            </Button>}
            {tasks && show('training') && <Button variant="text" component={Link} to="/app/agents/builtin-training" state={{ fromTasks: true }}>
              {text('训练反馈助手', 'Training assistant')}
            </Button>}
            {!tasks && <Stack direction="row" alignItems="center" flexWrap="wrap" columnGap={1} sx={{ '& a': { minHeight: 44 } }}>
              {!review.loading && !overdue.loading && !training.loading && <WorkBrief taskPath={taskPath}
                scope={isManager ? 'health_manager' : 'doctor'}
                facts={{ review:review.error ? null : review.total, overdue:overdue.error ? null : overdue.total,
                  training:training.data?.total ?? null }} />}
              <Button variant="text" size="small" component={Link} to={taskPath + '?queue=followups'}>
                {text('处理随访', 'Review follow-ups')}
              </Button>
            </Stack>}
          </Stack>}
          <Stack spacing={2} sx={{ mt: tasks ? (show('episode') ? 0 : 2) : 1 }}>
            {tasks && (showReview || showOverdue) && !visibleFollowups.length && (
              <Typography>{isReviewTab
                ? text('暂无待审阅随访。', 'No follow-ups awaiting review.')
                : isOverdueTab
                  ? text('暂无逾期随访。', 'No overdue follow-ups.')
                  : text('暂无待审阅或逾期随访。', 'No pending or overdue follow-ups.')}</Typography>
            )}
            {tasks && show('training') && training.data?.total === 0 && (
              <Typography>{text('暂无待核验训练。', 'No training awaiting review.')}</Typography>
            )}
            {!isManager && !deferEmptyAlerts && alertPanel}
            {!isManager && preparationPanel}
            {!isManager && trainingPanel}
            {(showReview || showOverdue) &&
              visibleFollowups.map(({ id, caption, resource, queueKey, page: queuePage, setPage: setQueuePage }) => (
                <Box key={id} component="section" aria-label={caption}>
                  <TaskGroupHeader kind={id} title={caption} count={!resource.loading && !resource.error ? resource.total : null}>
                    <TaskGroupLink to={followupsPath + '?status=' + id} name={text('查看全部', 'View all')} />
                  </TaskGroupHeader>
                  {resource.loading && (
                    <CircularProgress size={20} aria-label={text('正在读取随访', 'Loading follow-ups')} />
                  )}
                  {resource.error && (
                    <Alert
                      severity="warning"
                      action={
                        <Button color="inherit" size="small" onClick={resource.reload}>
                          {text('重试', 'Retry')}
                        </Button>
                      }
                    >
                      {resource.error}
                    </Alert>
                  )}
                  {resource.records.map((record, index) => {
                    const reviewable = canReviewFollowUp(record, actor);
                    const query = new URLSearchParams({
                      patientId: record.patient_id,
                      status: id,
                      followUp: record.id,
                      action: reviewable ? 'review' : 'details',
                    });
                    const action = reviewable ? text('审阅', 'Review') : text('查看', 'View');
                    return (
                      <Stack
                        key={record.id}
                        direction="row"
                        justifyContent="space-between"
                        alignItems="center"
                        gap={1}
                        flexWrap="wrap"
                        sx={{ py: 1, borderTop: tasks || index > 0 ? 1 : 0, borderColor: 'divider' }}
                      >
                        <Box sx={{ minWidth: 0, flex: tasks ? '1 1 12rem' : '1 1 9rem', overflowWrap: 'anywhere' }}>
                          <TaskTitle preview={!tasks} patient={record.patient_name || record.patient_id}
                            title={getFollowUpTypeLabel(record.follow_up_type)} />
                          <Typography component="div" variant="caption" color="text.secondary"
                            sx={{ display: tasks ? 'block' : 'flex', flexWrap: 'wrap', gap: '0 1em' }}>
                            <span>{reviewable ? text('待我审阅', 'My review') : id === REVIEW.status
                              ? text('待责任医护审阅', 'Assigned reviewer needed') : followUpOwner(record, actor.id, text)}</span>
                            {tasks && <br />}
                            <span>{formatAppDate(record.scheduled_date, 'minute', {
                              empty: text('时间未记录', 'Time unavailable'),
                            })}</span>
                          </Typography>
                        </Box>
                        <Button variant={tasks || reviewable ? 'contained' : 'outlined'} component={Link}
                          state={followupSource(queueKey, queuePage)(record.patient_id)} to={`${followupsPath}?${query}`} size="small"
                          sx={{ flexShrink: 0, minHeight: tasks ? undefined : 44 }}>
                          {action}
                        </Button>
                      </Stack>
                    );
                  })}
                  {singleFollowupTab && !resource.loading && !resource.error && resource.total > followupPageSize && (
                    <Stack direction="row" justifyContent="flex-end" spacing={1} sx={{ mt: 1 }}>
                      <Button size="small" disabled={queuePage === 0} onClick={() => setQueuePage(queuePage - 1)}>
                        {text('上一页', 'Previous')}
                      </Button>
                      <Button
                        size="small"
                        disabled={(queuePage + 1) * followupPageSize >= resource.total}
                        onClick={() => setQueuePage(queuePage + 1)}
                      >
                        {text('下一页', 'Next')}
                      </Button>
                    </Stack>
                  )}
                </Box>
              ))}
            {isManager && !deferEmptyAlerts && alertPanel}
            {isManager && trainingPanel}
            {isManager && preparationPanel}
            {!tasks && <Box component="section" aria-label={tabItems[0].title}>
              <TaskGroupHeader kind="episode" title={tabItems[0].title}>
                <TaskGroupLink to={taskPath + '?queue=episode'} name={text('全部疗程待办','All episode tasks')} />
              </TaskGroupHeader>
              <EpisodeInbox embedded preview actor={actor} />
            </Box>}
            {deferEmptyAlerts && alertPanel}
          </Stack>
        </Paper>
        {!tasks && (
          <Paper
            component="section"
            variant="outlined"
            aria-labelledby="clinical-patient-work"
            sx={{
              ...card,
              order: 2,
              px: { xs: 1.5, sm: 2 },
              py: { xs: 1, sm: 0.75 },
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              columnGap: { xs: 1, sm: 2 },
              rowGap: 1,
            }}
          >
            <Typography
              id="clinical-patient-work"
              variant="subtitle2"
              component="h2"
              fontWeight={700}
              sx={{ whiteSpace: 'nowrap', flexShrink: 0 }}
            >
              {text('患者工作', 'Patient work')}
            </Typography>
            <Stack
              direction="row"
              alignItems="center"
              flexWrap="wrap"
              useFlexGap
              columnGap={0.5}
              rowGap={0.25}
              sx={{ minWidth: 0 }}
            >
              {[
                {
                  label: text('在管患者', 'Patients in care'),
                  value: patientCount.data,
                  to: `${basePath}/patients`,
                  loading: patientCount.loading,
                },
                {
                  label: text('团队随访待审', 'Team reviews'),
                  value: review.error ? null : review.total,
                  to: `${followupsPath}?status=in_review`,
                  loading: review.loading,
                },
                {
                  label: text('逾期随访', 'Overdue follow-ups'),
                  value: overdue.error ? null : overdue.total,
                  to: `${followupsPath}?status=overdue`,
                  loading: overdue.loading,
                },
              ].map((stat) => (
                <Stack
                  key={stat.label}
                  component={Link}
                  data-tool-tile=""
                  to={stat.to}
                  direction="row"
                  alignItems="center"
                  spacing={0.5}
                  sx={{
                    minHeight: { xs: 36, sm: 40 },
                    px: { xs: 0.75, sm: 1.25 },
                    borderRadius: 'var(--radius-control)',
                    textDecoration: 'none',
                    color: 'text.primary',
                    whiteSpace: 'nowrap',
                    position: 'relative',
                    '&:first-of-type': { pl: { xs: 0, sm: 1 } },
                    '&:hover': { bgcolor: 'action.hover' },
                    '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
                    '&:not(:first-of-type)::before': {
                      content: '""',
                      display: { xs: 'none', sm: 'block' },
                      width: '1px',
                      height: '1em',
                      bgcolor: 'divider',
                      position: 'absolute',
                      left: 0,
                      top: '50%',
                      transform: 'translateY(-50%)',
                    },
                  }}
                >
                  <Typography component="span" variant="body2" color="text.secondary">
                    {stat.label}
                  </Typography>
                  <Typography
                    component="span"
                    variant="body2"
                    fontWeight={700}
                    sx={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    {stat.loading ? '…' : (stat.value ?? '—')}
                  </Typography>
                </Stack>
              ))}
              {Boolean(patientCount.error) && (
                <Button size="small" onClick={patientCount.reload} sx={{ whiteSpace: 'nowrap' }}>
                  {text('患者数量读取失败，重试', 'Patient count unavailable. Retry')}
                </Button>
              )}
            </Stack>
            <Box sx={{ width: { xs: '100%', md: 240 }, ml: { md: 'auto' }, flexShrink: 0 }}>
              <PatientSelect
                key={identity}
                role={actor.role}
                actorId={actor.id}
                size="small"
                fullWidth
                label={text('搜索患者', 'Search patients')}
                onChange={(patient) => {
                  if (patient)
                    navigate(`${basePath}/clinical?patientId=${encodeURIComponent(patient.id)}`, {
                      state: { workspacePatient: patient },
                    });
                }}
              />
            </Box>
          </Paper>
        )}
      </Stack>
    </Stack>
  );
}
