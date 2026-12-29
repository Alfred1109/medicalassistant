import ProfileMenu from '../../components/Layout/ProfileMenu';
import { CLINICAL_QUEUES } from '../../config/appRoutes';
import { FeatureIcon } from '../../components/common/FeatureIcon';
import WorkspaceLead from '../../components/common/WorkspaceLead';
import WorkBrief from '../../components/Agent/WorkBrief';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Badge, Box, Button, ButtonBase, CircularProgress, Paper, Stack, Typography } from '@mui/material';
import {
  AppsOutlined,
  PhoneOutlined,
  PendingActionsOutlined,
  EditCalendarOutlined,
  FactCheckOutlined,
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

const card = { border: 1, borderColor: 'divider', boxShadow: 'none', borderRadius: 'var(--radius-panel)', bgcolor: 'background.paper' };
const REVIEW = { status: 'in_review' } as const;
const OVERDUE = { status: 'overdue' } as const;

// Keep the follow-up queue beside its two filtered views on the second row.
const homeQueues = [...CLINICAL_QUEUES].sort(([a], [b]) => Number(a === 'followups') - Number(b === 'followups'));

function DoctorTaskGrid({ basePath, training, review, overdue }: {
  basePath: string; training?: number | null; review?: number; overdue?: number;
}) {
  const { text, label, preferences } = useInterface();
  const taskPath = basePath + '/tasks';
  const items = [
    ...homeQueues.map(([id, name]) => ({
      ...taskIcons[id], name: label(name), short: id === 'preparation' && preferences.language === 'zh-CN' ? '入组准备' : undefined,
      to: taskPath + '?queue=' + id,
      count: id === 'training' ? training : undefined,
    })),
    { ...taskIcons.in_review, name: text('随访审阅', 'Reviews'), to: basePath + '/follow-ups?status=' + REVIEW.status, count: review },
    { ...taskIcons.overdue, name: text('逾期跟进', 'Overdue'), to: basePath + '/follow-ups?status=' + OVERDUE.status, count: overdue },
    { Icon: AppsOutlined, tone: 'accent', name: text('全部任务', 'All tasks'), to: taskPath, count: undefined },
  ] as const;

  return (
    <Box component="nav" aria-label={text('临床核对', 'Clinical review')} sx={{
      ...card, display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', p: 0.5,
      '@container workspace (max-width: 16rem)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
    }}>
      {items.map(item => {
        const { Icon, tone, name, to, count } = item;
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
                whiteSpace: 'nowrap', minWidth: '1.6em', height: '1.6em', borderRadius: '1em',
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
  const { text, label } = useInterface();
  const navigate = useNavigate();
  const isManager = actor.role === 'health_manager';
  const basePath = isManager ? '/app/health-manager' : '/app/doctor';
  const [params] = useSearchParams();
  const position = useLocation().state?.taskPosition;
  const followupSource = (queue: 'followups' | 'in_review' | 'overdue', page = 0) =>
    taskSource(actor, !tasks, queue, page > 0 ? { page } : {});
  const categories = CLINICAL_QUEUES.map(([id, name]) => [id, label(name)] as const);
  const tabItems = [
    ...categories.map(([key, title]) => ({ key, title })),
    { key: 'in_review' as const, title: text('随访审阅', 'Reviews') },
    { key: 'overdue' as const, title: text('逾期跟进', 'Overdue') },
  ];
  const category = tabItems.find(item => item.key === params.get('queue')) ?? tabItems[0];
  const categoryNav = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const nav = categoryNav.current;
    const current = nav?.querySelector<HTMLElement>('a[aria-current="page"]');
    if (!nav || !current) return;
    const reveal = () => {
      const navRect = nav.getBoundingClientRect();
      const itemRect = current.getBoundingClientRect();
      if (itemRect.left < navRect.left) nav.scrollLeft -= navRect.left - itemRect.left;
      else if (itemRect.right > navRect.right) nav.scrollLeft += itemRect.right - navRect.right;
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(current);
    return () => observer.disconnect();
  }, [category.key, tasks, expanded]);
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
                    isManager ? '随访与服务跟进' : '临床工作概览',
                    isManager ? 'Care coordination' : 'Clinical overview',
                  )}
            </Typography>
          </Box>
        </Stack>
      </WorkspaceLead>
      {!tasks && isManager && (
        <Stack direction="row" alignItems="center" flexWrap="wrap" gap={0.5} sx={{ '& a': { minHeight: 44 } }}>
          <Button component={Link} to={dayPath}
            variant={!overdue.loading && !overdue.error && !overdue.total ? 'outlined' : 'text'} endIcon={<ArrowForwardIcon />}>
            {text('今日随访', 'Today’s visits')}
          </Button>
          <Button variant="text" component={Link} to={taskPath} startIcon={<AssignmentIcon />}>{text('全部任务', 'All tasks')}</Button>
        </Stack>
      )}

      {tasks ? (
        <Box sx={{ minWidth: 0 }}>
          <Stack
            ref={categoryNav}
            component="nav"
            id="task-categories"
            direction="row"
            aria-label={text('任务分类', 'Task categories')}
            sx={{
              minWidth: 0, maxWidth: '100%', overflowX: 'auto', gap: 0.5,
              flexWrap: expanded ? 'wrap' : 'nowrap',
              scrollbarWidth: 'thin', scrollSnapType: 'x mandatory',
            }}
          >
            {tabItems.map(({ key, title }) => {
              const active = category.key === key;
              const to = taskPath + '?queue=' + key;
              const iconMeta = taskIcons[key as keyof typeof taskIcons];
              const Icon = iconMeta?.Icon;
              const tone = iconMeta?.tone;
              return (
                <Button
                  key={key}
                  component={Link}
                  to={to}
                  startIcon={Icon ? <Icon sx={{ color: active ? 'inherit' : tone ? `var(--rehab-${tone})` : undefined }} /> : undefined}
                  aria-current={active ? 'page' : undefined}
                  sx={{
                    minHeight: 44, flex: '1 1 0', scrollSnapAlign: 'start', whiteSpace: 'nowrap', px: 1,
                    '@container workspace (max-width: 48rem)': {
                      flex: '0 0 calc(50% - 2px)', fontSize: '0.875rem', px: 0.5, whiteSpace: 'normal',
                    },
                    '@container workspace (max-width: 16rem)': { flexBasis: '100%' },
                    fontWeight: 600,
                    color: 'text.secondary',
                    '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: '-2px' },
                    '&[aria-current]': { bgcolor:'primary.main', color:'primary.contrastText', borderColor:'primary.main' },
                  }}
                >
                  {title}
                </Button>
              );
            })}
          </Stack>
          <Button variant="text" aria-expanded={expanded} aria-controls="task-categories"
            onClick={() => setExpanded(open => !open)}
            sx={{ display:'none', '@container workspace (max-width: 48rem)': {display:'flex'},
              minHeight:44, ml:'auto', px:0.5, fontSize:'0.875rem' }}>
            {expanded ? text('收起分类', 'Show fewer') : text('查看全部分类', 'All categories')}
          </Button>
        </Box>
      ) : !isManager ? (
        <DoctorTaskGrid basePath={basePath}
          training={!training.loading && !training.error ? training.data?.total : undefined}
          review={!review.loading && !review.error ? review.total : undefined}
          overdue={!overdue.loading && !overdue.error ? overdue.total : undefined}
        />
      ) : (
        <Stack component="nav" aria-label={text('随访日程', 'Visit schedule')}
          direction="row" flexWrap="wrap" useFlexGap gap={1} sx={{
            display: 'flex', bgcolor: 'background.paper', border: 1, borderColor: 'divider', borderRadius: 'var(--radius-panel)', p: 0.5,
            '& a': {
              flex: { xs: '1 1 max(7rem, 45%)', sm: '1 1 0' },
              minHeight: 44, minWidth: 0, px: 0.5, py: 1, textAlign: 'center', overflowWrap: 'anywhere',
              flexDirection: 'row', gap: 0.75, color: 'text.primary',
            },
          }}>
          {[
            { label: text('待安排', 'Unscheduled'), to: followupsPath + '?status=pending_schedule', Icon: EditCalendarOutlined },
            { label: text('待填写', 'Awaiting response'), to: followupsPath + '?status=awaiting_fill', Icon: FactCheckOutlined },
            { label: text('逾期跟进', 'Overdue'), to: followupsPath + '?status=overdue', Icon: PendingActionsOutlined,
              count: !overdue.loading && !overdue.error ? overdue.total : null },
            { label: text('失访联系', 'Lost contact'), to: followupsPath + '?status=lost', Icon: PhoneOutlined },
          ].map(({ label, to, Icon, count }) => (
            <Button key={to} variant="text" data-navigation component={Link} to={to}
              sx={count && to.endsWith('status=overdue') ? {'&&': { bgcolor:'primary.main', color:'primary.contrastText', '& svg':{color:'inherit'} }}
                : undefined}>
              <Box component="span" sx={{display:'inline-flex',alignItems:'center',gap:0.5}}>
                <Icon color="primary" />
                {count != null && count > 0 && (
                  <Typography component="span" variant="caption" sx={{
                    px: 0.75, minWidth: '1.5em', borderRadius: '1em',
                    fontWeight: 700, bgcolor: 'var(--rehab-accent-soft)', color: 'primary.main',
                  }}>{count}</Typography>
                )}
              </Box>
              <Box component="span">{label}</Box>
            </Button>
          ))}
        </Stack>
      )}

      <Stack useFlexGap spacing={{ xs: 1.5, md: 2 }}>
        <Paper
          component="section"
          elevation={0}
          aria-labelledby="clinical-tasks-title"
          sx={{ ...card, p: { xs: 1.5, sm: 2.5 }, order: { xs: 1, md: 2 } }}
        >
          {show('episode') ? (
            <EpisodeInbox embedded actor={actor} initialAfter={taskPosition(actor, false, 'episode', position).after}
              heading={<Typography id="clinical-tasks-title" variant="h6" component="h2" fontWeight={700}>
                {category.title}
              </Typography>} />
          ) : <Stack direction="row" alignItems="center" flexWrap="wrap" justifyContent="space-between" gap={1}>
            <Typography id="clinical-tasks-title" variant="h6" component="h2" fontWeight={700}>
              {tasks ? category.title : text('待处理工作', 'Work to do')}
            </Typography>
            {tasks && (showReview || showOverdue) && <Button variant="text" component={Link} to="/app/agents/builtin-followup" state={{ fromTasks: true }}>
              {text('随访准备助手', 'Follow-up assistant')}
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
            {!tasks && <Box component="section" aria-label={categories[0][1]}>
              <TaskGroupHeader kind="episode" title={categories[0][1]}>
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
              order: { xs: 2, md: 1 },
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
