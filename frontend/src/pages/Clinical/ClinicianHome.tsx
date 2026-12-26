import ProfileMenu from '../../components/Layout/ProfileMenu';
import { AppsOutlined } from '@mui/icons-material';
import WorkspaceLead from '../../components/common/WorkspaceLead';
import WorkBrief from '../../components/Agent/WorkBrief';
import { useCallback } from 'react';
import { Alert, Box, Button, CardActionArea, CircularProgress, Paper, Stack, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import {
  PhoneOutlined,
  PendingActionsOutlined,
  EditCalendarOutlined,
  MenuBookOutlined,
  AutoAwesomeOutlined,
  FactCheckOutlined,
  ArrowForward as ArrowForwardIcon,
  AssignmentOutlined as AssignmentIcon,
  ChatBubbleOutline as ChatIcon,
  EventNoteOutlined as FollowUpIcon,
  FitnessCenterOutlined as TrainingIcon,
  MonitorHeartOutlined as MonitorIcon,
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

const card = { border:0, boxShadow: 'none', borderRadius: '18px', bgcolor: 'background.paper' };
const REVIEW = { status: 'in_review' };
const OVERDUE = { status: 'overdue' };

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
  const followupSource = taskSource(actor, !tasks, 'followups');
  const categories = [
    ['episode', text('疗程跟踪', 'Episodes')],
    ['preparation', text('入组与方案准备', 'Intake and planning')],
    ['alerts', text('监测预警', 'Alerts')],
    ['followups', text('随访处理', 'Follow-ups')],
    ['training', text('训练核验', 'Training')],
  ];
  const category = categories.find(([key]) => key === params.get('queue')) ?? categories[0];
  const show = (key: string) => (tasks ? category[0] === key : key !== 'episode');
  const taskPath = basePath + '/tasks';
  const identity = `${actor.id}:${actor.role}`;
  const noPageChange = useCallback(() => {}, []);
  const followupScope = show('followups') ? identity : '';
  const review = useFollowUpWorkbench(followupScope, '', REVIEW, 0, 3, noPageChange);
  const overdue = useFollowUpWorkbench(followupScope, '', OVERDUE, 0, 3, noPageChange);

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
    { id: REVIEW.status, caption: text('待医护审阅', 'Awaiting clinical review'), resource: review },
    { id: OVERDUE.status, caption: text('逾期随访', 'Overdue follow-ups'), resource: overdue },
  ];
  if (isManager) queues.reverse();
  const today = formatAppDate(new Date(), 'yyyy-MM-dd');
  const dayPath = followupsPath + '?start=' + today + '&end=' + today;
  const visibleFollowups = queues.filter(({ resource }) => resource.loading || resource.error || resource.total);
  const empty = !visibleFollowups.length && alerts.data?.rows.length === 0 && training.data?.total === 0;
  const name = actor.name?.trim() || text(isManager ? '康复治疗师' : '医生', isManager ? 'Rehabilitation therapist' : 'Doctor');

  const preparationPanel = show('preparation') && <PreparationQueue actor={actor} preview={!tasks} taskPath={taskPath} />;
  const trainingPanel = show('training') && (
    <Box id="clinical-work-training">
      <ClinicalReviewQueue kind="training" basePath={basePath} queue={training} source={taskSource(actor, !tasks, 'training', { page: training.page })} />
    </Box>
  );
  const alertPanel = show('alerts') && (
    <Box id="clinical-work-alerts">
      <ClinicalReviewQueue kind="alerts" basePath={basePath} queue={alerts} source={taskSource(actor, !tasks, 'alerts', { page: alerts.page })} />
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
      {!tasks && (
        <Stack direction="row" alignItems="center" flexWrap="wrap" gap={0.5} sx={{ '& a': { minHeight: 44 } }}>
          <Button component={Link} to={isManager ? dayPath : taskPath}
            variant={isManager && !overdue.loading && !overdue.error && overdue.total ? 'outlined' : 'contained'} endIcon={<ArrowForwardIcon />}>
            {isManager ? text('今日随访', 'Today’s visits') : text('全部任务', 'All tasks')}
          </Button>
          {isManager && <Button component={Link} to={taskPath} startIcon={<AssignmentIcon />}>{text('全部任务', 'All tasks')}</Button>}
          <Button component={Link} to="?view=tools" startIcon={<AppsOutlined />} sx={{ ml: 'auto' }}>{text('全部功能', 'All tools')}</Button>
        </Stack>
      )}

      {tasks ? (
        <Stack
          component="nav"
          aria-label={text('任务分类', 'Task categories')}
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: 'repeat(2,minmax(0,1fr))', sm: 'repeat(5,minmax(0,1fr))' },
            gap: 0.5,
          }}
        >
          {categories.map(([key, label]) => (
            <Button
              key={key}
              component={Link}
              to={taskPath + '?queue=' + key}
              aria-current={category[0] === key ? 'page' : undefined}
              sx={{
                minHeight: 42,
                fontWeight: 600,
                color: 'text.secondary',
                '&[aria-current]': { bgcolor:'primary.main', color:'primary.contrastText', borderColor:'primary.main' },
              }}
            >
              {label}
            </Button>
          ))}
        </Stack>
      ) : (
        <Stack component="nav" aria-label={isManager ? text('随访日程', 'Visit schedule') : text('临床核对', 'Clinical review')}
          direction="row" flexWrap="wrap" useFlexGap gap={1} sx={{
            display: 'flex', bgcolor: 'background.paper', borderRadius: '16px', p: 0.5,
            '& a': {
              flex: { xs: isManager ? '1 1 max(7rem, 45%)' : '1 1 5.5rem', sm: '1 1 0' },
              minHeight: 44, minWidth: 0, px: 0.5, py: 1, textAlign: 'center', overflowWrap: 'anywhere',
              flexDirection: isManager ? 'row' : { xs: 'column', sm: 'row' }, gap: 0.75, color: 'text.primary',
            },
          }}>
          {(isManager ? [
            { label: text('待安排', 'Unscheduled'), to: followupsPath + '?status=pending_schedule', Icon: EditCalendarOutlined },
            { label: text('待填写', 'Awaiting response'), to: followupsPath + '?status=awaiting_fill', Icon: FactCheckOutlined },
            { label: text('逾期跟进', 'Overdue'), to: followupsPath + '?status=overdue', Icon: PendingActionsOutlined,
              count: !overdue.loading && !overdue.error ? overdue.total : null },
            { label: text('失访联系', 'Lost contact'), to: followupsPath + '?status=lost', Icon: PhoneOutlined },
          ] : [
            { label: text('监测预警', 'Alerts'), to: taskPath + '?queue=alerts', Icon: MonitorIcon },
            { label: text('训练核验', 'Training'), to: taskPath + '?queue=training', Icon: TrainingIcon,
              count: !training.loading && !training.error ? training.data?.total : null },
            { label: text('随访审阅', 'Reviews'), to: followupsPath + '?status=in_review', Icon: FollowUpIcon,
              count: !review.loading && !review.error ? review.total : null },
          ]).map(({ label, to, Icon, count }) => (
            <Button key={to} variant="text" data-navigation component={Link} to={to}
              sx={count && to.endsWith('status=overdue') ? {'&&': { bgcolor:'primary.main', color:'primary.contrastText', '& svg':{color:'inherit'} }}
                : count ? {bgcolor:'action.selected'} : undefined}>
              <Icon color="primary" />
              <Box component="span">
                {label}
                {count != null && count > 0 && (
                  <Typography component="span" variant="caption" sx={{
                    display: 'inline-block', ml: 0.5, px: 0.75, minWidth: '1.5em', borderRadius: '1em',
                    fontWeight: 700, bgcolor: 'var(--rehab-accent-soft)', color: 'primary.main',
                  }}>{count}</Typography>
                )}
              </Box>
            </Button>
          ))}
        </Stack>
      )}

      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: 'minmax(0,1fr)', md: 'minmax(0,1.9fr) minmax(265px,1fr)' },
          gap: 2,
          alignItems: 'start',
        }}
      >
        <Paper
          component="section"
          elevation={0}
          aria-labelledby="clinical-tasks-title"
          sx={{ ...card, p: { xs: 1.5, sm: 2.5 } }}
        >
          <Stack direction="row" alignItems="center" flexWrap="wrap" justifyContent="space-between" gap={1}>
            <Typography id="clinical-tasks-title" variant="h6" component="h2" fontWeight={700}>
              {tasks ? category[1] : text('待处理工作', 'Work to do')}
            </Typography>
            {tasks && show('followups') && <Button component={Link} to="/app/agents/builtin-followup" state={{ fromTasks: true }}>
              {text('随访准备助手', 'Follow-up assistant')}
            </Button>}
            {tasks && show('training') && <Button component={Link} to="/app/agents/builtin-training" state={{ fromTasks: true }}>
              {text('训练反馈助手', 'Training assistant')}
            </Button>}
            {!tasks && !review.loading && !overdue.loading && !training.loading && <WorkBrief taskPath={taskPath}
              scope={isManager ? 'health_manager' : 'doctor'}
              facts={{ review:review.error ? null : review.total, overdue:overdue.error ? null : overdue.total,
                training:training.data?.total ?? null }} />}
            {!tasks && (
              <Button component={Link} to={taskPath + '?queue=followups'}>
                {text('处理随访', 'Review follow-ups')}
              </Button>
            )}
          </Stack>
          <Stack spacing={2} sx={{ mt: 2 }}>
            {show('episode') && <EpisodeInbox embedded actor={actor} initialAfter={taskPosition(actor, false, 'episode', position).after} />}
            {tasks && show('followups') && !visibleFollowups.length && (
              <Typography>{text('暂无待审阅或逾期随访。', 'No pending or overdue follow-ups.')}</Typography>
            )}
            {tasks && show('training') && training.data?.total === 0 && (
              <Typography>{text('暂无待核验训练。', 'No training awaiting review.')}</Typography>
            )}
            {!tasks && empty && (
              <Typography variant="body2" color="text.secondary">
                {text(
                  '暂无预警、待审阅或逾期随访及待核验训练。',
                  'No alerts, follow-ups or training pending here.',
                )}
              </Typography>
            )}
            {!isManager && alertPanel}
            {!isManager && preparationPanel}
            {!isManager && trainingPanel}
            {show('followups') &&
              visibleFollowups.map(({ id, caption, resource }) => (
                <Box key={id} component="section" aria-label={caption}>
                  <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
                    <Typography variant="subtitle1" component="h3" fontWeight={600}>
                      {caption}
                      {!resource.loading && !resource.error ? ` · ${resource.total}` : ''}
                    </Typography>
                    <Button component={Link} to={`${followupsPath}?status=${id}`} size="small">
                      {text('查看全部', 'View all')}
                    </Button>
                  </Stack>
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
                  {resource.records.map((record) => {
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
                        sx={{ py: 1, ...(isManager && {pl: 1.5, borderLeft: 3, borderLeftColor: 'primary.main'}), borderTop: '1px solid', borderColor: 'divider' }}
                      >
                        <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                          <TaskTitle patient={record.patient_name || record.patient_id}
                            title={getFollowUpTypeLabel(record.follow_up_type)} />
                          <Typography variant="caption" color="text.secondary">
                            {reviewable ? text('待我审阅', 'My review') : id === REVIEW.status
                              ? text('待责任医护审阅', 'Assigned reviewer needed') : followUpOwner(record, actor.id, text)}<br />
                            {formatAppDate(record.scheduled_date, 'minute', {
                              empty: text('时间未记录', 'Time unavailable'),
                            })}
                          </Typography>
                        </Box>
                        <Button component={Link} state={followupSource(record.patient_id)} to={`${followupsPath}?${query}`} size="small" sx={{ flexShrink: 0 }}>
                          {action}
                        </Button>
                      </Stack>
                    );
                  })}
                </Box>
              ))}
            {isManager && alertPanel}
            {isManager && trainingPanel}
            {isManager && preparationPanel}
            {!tasks && <Box component="section" aria-label={categories[0][1]}>
              <Stack direction="row" alignItems="center" justifyContent="space-between">
                <Typography variant="subtitle1" component="h3" fontWeight={600}>{categories[0][1]}</Typography>
                <Button size="small" component={Link} to={taskPath + '?queue=episode'}>{text('全部疗程待办','All episode tasks')}</Button>
              </Stack>
              <EpisodeInbox embedded preview actor={actor} />
            </Box>}
          </Stack>
        </Paper>
        <Stack spacing={2} minWidth={0}>
          {!tasks && (
            <Paper
              component="section"
              variant="outlined"
              aria-labelledby="clinical-patient-work"
              sx={{
                ...card,
                p: { xs: 1.5, sm: 2 },
                display: 'grid',
                alignItems: 'center',
                gap: 1.5,
                gridTemplateColumns: 'minmax(0,1fr)',
              }}
            >
              <Stack spacing={1.5}>
                <Stack direction="row" alignItems="center" justifyContent="space-between">
                  <Typography id="clinical-patient-work" variant="subtitle1" component="h2" fontWeight={700}>
                    {text('患者工作', 'Patient work')}
                  </Typography>
                  <Button variant="text" data-navigation component={Link} to={basePath + '/patients'} size="small" endIcon={<ArrowForwardIcon />}>
                    {text('打开患者目录', 'Open patient directory')}
                  </Button>
                </Stack>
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
                {Boolean(patientCount.error) && (
                  <Button size="small" onClick={patientCount.reload}>
                    {text('患者数量读取失败，重试', 'Patient count unavailable. Retry')}
                  </Button>
                )}
              </Stack>
              <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3,minmax(0,1fr))' }}>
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
                    sx={{
                      py: 1,
                      px: 0.5,
                      textDecoration: 'none',
                      color: 'text.primary',
                      alignItems: 'center',
                      '&:not(:first-of-type)': { borderLeft: 1, borderColor: 'divider' },
                      '&:hover': { bgcolor: 'action.hover' },
                    }}
                  >
                    <Typography variant="body2" color="text.secondary" textAlign="center">
                      {stat.label}
                    </Typography>
                    <Typography fontSize="var(--rehab-metric)" fontWeight={700} sx={{ fontVariantNumeric: 'tabular-nums' }}>
                      {stat.loading ? '…' : (stat.value ?? '—')}
                    </Typography>
                  </Stack>
                ))}
              </Box>
            </Paper>
          )}
          <ClinicalTools basePath={basePath} isManager={isManager} />
        </Stack>
      </Box>
    </Stack>
  );
}

function ClinicalTools({ basePath, isManager }: { basePath: string; isManager: boolean }) {
  const { text } = useInterface();
  const followupsPath = basePath + '/follow-ups';
  const messages = {
    label: text('医患沟通', 'Care messages'),
    detail: text('查看消息与沟通记录', 'Messages and conversations'),
    to: `${basePath}/communications`,
    icon: ChatIcon,
  };
  const links = [
    ...(isManager ? [messages] : []),
    {
      label: text('随访管理', 'Follow-ups'),
      detail: text('安排或查看随访', 'Schedule or review follow-ups'),
      to: followupsPath,
      icon: FollowUpIcon,
    },
    {
      label: text('问卷填报', 'Questionnaires'),
      detail: text('处理问卷填报任务', 'Open questionnaire tasks'),
      to: `${basePath}/form-fill`,
      icon: AssignmentIcon,
    },
    {
      label: text('康复方案', 'Care plans'),
      detail: text('方案与训练核验', 'Plans and training review'),
      to: '/app/rehab-plans',
      icon: TrainingIcon,
    },
    {
      label: text('数据监测', 'Monitoring'),
      detail: text('查看患者健康数据', 'Review patient health data'),
      to: `${basePath}/monitoring`,
      icon: MonitorIcon,
    },
    ...(!isManager ? [messages] : []),
    ...(!isManager
      ? [
          {
            label: text('知识中心', 'Knowledge'),
            detail: text('查阅专业资料', 'Clinical resources'),
            to: '/app/doctor/knowledge',
            icon: MenuBookOutlined,
          },
        ]
      : []),
    {
      label: text('AI 助手', 'AI assistant'),
      detail: text('打开智能助手列表', 'Browse assistants'),
      to: '/app/agents',
      icon: AutoAwesomeOutlined,
    },
    {
      label: text('质量监管', 'Quality'),
      detail: text('核对过程与质量问题', 'Review process and issues'),
      to: '/app/quality-control',
      icon: FactCheckOutlined,
    },
  ];

  return (
    <Paper
      component="section"
      variant="outlined"
      aria-labelledby="clinical-links-title"
      sx={{ ...card, p: { xs: 1.5, sm: 2.5 } }}
    >
      <Typography id="clinical-links-title" variant="h6" component="h2" fontWeight={700}>
        {text('常用业务', 'Common tasks')}
      </Typography>
      <Stack sx={{ mt: 1.5, display: 'grid', gridTemplateColumns: {xs:'repeat(auto-fit,minmax(min(8rem,100%),1fr))',md:'1fr'}, gap: 0.5 }}>
        {links.map(({ label, detail, to, icon: Icon }) => (
          <CardActionArea
            key={to}
            component={Link}
            to={to}
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 0.75,
              borderRadius: 1,
              p: 1,
              minHeight: 58,
              flexWrap: 'wrap',
              justifyContent: 'flex-start',
            }}
          >
            <Box
              sx={{
                width: 30,
                height: 30,
                borderRadius: 1.5,
                display: 'grid',
                placeItems: 'center',
                flex: '0 0 auto',
                color: 'primary.main',
                bgcolor: (theme) => alpha(theme.palette.primary.main, 0.09),
              }}
            >
              <Icon fontSize="small" />
            </Box>
            <Typography variant="body2" fontWeight={600} title={detail} sx={{ overflowWrap: 'anywhere' }}>
              {label}
            </Typography>
          </CardActionArea>
        ))}
      </Stack>
    </Paper>
  );
}
