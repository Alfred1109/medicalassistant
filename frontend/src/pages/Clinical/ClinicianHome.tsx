import { useCallback } from 'react';
import { Alert, Box, Button, CardActionArea, CircularProgress, Divider, Paper, Stack, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import {
  ArrowForward as ArrowForwardIcon,
  AssignmentOutlined as AssignmentIcon,
  ChatBubbleOutline as ChatIcon,
  EventNoteOutlined as FollowUpIcon,
  FitnessCenterOutlined as TrainingIcon,
  MonitorHeartOutlined as MonitorIcon,
} from '@mui/icons-material';
import { Link, useNavigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';
import { useFollowUpWorkbench } from '../../hooks/useFollowUpWorkbench';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import httpClient from '../../services/httpClient';
import { getFollowUpTypeLabel } from '../../constants/followup';
import { formatAppDate } from '../../utils/dateTime';
import { canReviewFollowUp } from '../../utils/followupReview';
import PatientSelect from '../../components/common/PatientSelect';

import ClinicalReviewQueue, { useClinicalReviewQueue } from './ClinicalReviewQueues';

const REVIEW = { status: 'in_review' };
const OVERDUE = { status: 'overdue' };
const purple = '#563391';

export default function ClinicianHome() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <ClinicianDashboard key={actor.role + ':' + actor.id} actor={actor} /> : null;
}

function ClinicianDashboard({actor}: {actor:NonNullable<RootState['auth']['user']>}) {
  const { text } = useInterface();
  const navigate = useNavigate();
  const isManager = actor.role === 'health_manager';
  const basePath = isManager ? '/app/health-manager' : '/app/doctor';
  const identity = `${actor.id}:${actor.role}`;
  const noPageChange = useCallback(() => {}, []);
  const review = useFollowUpWorkbench(identity, '', REVIEW, 0, 3, noPageChange);
  const overdue = useFollowUpWorkbench(identity, '', OVERDUE, 0, 3, noPageChange);

  const training = useClinicalReviewQueue('training');
  const alerts = useClinicalReviewQueue('alerts');
  const patientCount = useAsyncResource(useCallback(async (signal: AbortSignal) => {
    const endpoint = isManager ? '/health-managers/statistics' : '/doctors/statistics';
    const { data } = await httpClient.get<{ patientCount: number }>(endpoint, { signal });
    if (!Number.isSafeInteger(data?.patientCount) || data.patientCount < 0) throw new Error('Invalid patient count');
    return data.patientCount;
  }, [isManager, identity]));
  const followupsPath = `${basePath}/follow-ups`;
  const queues = [
    { id: REVIEW.status, caption: text('待医护审阅', 'Awaiting clinical review'), resource: review },
    { id: OVERDUE.status, caption: text('逾期随访', 'Overdue follow-ups'), resource: overdue },
  ];
  const visibleFollowups = queues.filter(({resource}) => resource.loading || resource.error || resource.total);
  const empty = !visibleFollowups.length && alerts.data?.rows.length === 0 && training.data?.rows.length === 0;
  const links = [
    { label: text('随访管理', 'Follow-ups'), detail: text('安排或查看随访', 'Schedule or review follow-ups'), to: followupsPath, icon: FollowUpIcon },
    { label: text('问卷填报', 'Questionnaires'), detail: text('处理问卷填报任务', 'Open questionnaire tasks'), to: `${basePath}/form-fill`, icon: AssignmentIcon },
    { label: text('康复方案', 'Care plans'), detail: text('方案与训练核验', 'Plans and training review'), to: '/app/rehab-plans', icon: TrainingIcon },
    { label: text('数据监测', 'Monitoring'), detail: text('查看患者健康数据', 'Review patient health data'), to: `${basePath}/monitoring`, icon: MonitorIcon },
    { label: text('医患沟通', 'Care messages'), detail: text('查看消息与沟通记录', 'Messages and conversations'), to: `${basePath}/communications`, icon: ChatIcon },
  ];
  const summary = [
    {
      title: text('健康预警', 'Monitoring alerts'),
      detail: alerts.error ? text('读取失败，请查看下方', 'Could not load') : alerts.loading ? text('正在读取', 'Loading')
        : alerts.data?.rows.length ? text('有待处置预警', 'Alerts need attention') : text('暂无待处置预警', 'No active alerts'),
      value: null, to: '#clinical-work-alerts', icon: MonitorIcon, color: '#b64a50',
    },
    {
      title: text('待医护审阅', 'Awaiting review'),
      detail: review.error ? text('读取失败，请查看下方', 'Could not load') : review.loading ? text('正在读取', 'Loading')
        : text('项待审阅', 'awaiting review'),
      value: review.loading || review.error ? null : review.total,
      to: `${followupsPath}?status=in_review`, icon: FollowUpIcon, color: '#a36a2a',
    },
    {
      title: text('训练核验', 'Training review'),
      detail: training.error ? text('读取失败，请查看下方', 'Could not load') : training.loading ? text('正在读取', 'Loading')
        : training.data ? text('项待核验', 'awaiting review') : text('正在读取', 'Loading'),
      value: training.loading || training.error ? null : training.data?.total ?? null,
      to: '#clinical-work-training', icon: TrainingIcon, color: purple,
    },
  ];
  const card = { borderColor: 'divider', boxShadow: 'none', borderRadius: 2, bgcolor: 'background.paper' };
  const name = actor.name?.trim() || text(isManager ? '健康管理师' : '医生', isManager ? 'Care manager' : 'Doctor');

  return <Stack spacing={{ xs: 2, md: 3 }} sx={{ width: '100%', maxWidth: 1180, mx: 'auto' }}>
    <Box component="header">
      <Typography sx={{ color: theme => theme.palette.mode === 'dark' ? '#c6b2ed' : purple, fontSize: 18, fontWeight: 750, letterSpacing: '.02em' }}>
        e智同行
      </Typography>
      <Typography variant="h4" component="h1" fontWeight={700} sx={{ mt: 1 }}>
        {text(`${name}，你好`, `Hello, ${name}`)}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>
        {text(isManager ? '健康管理工作台' : '医生工作台', isManager ? 'Care management dashboard' : 'Doctor dashboard')}
      </Typography>
    </Box>

    <Paper component="section" variant="outlined" aria-labelledby="clinical-patient-work" sx={{ ...card, p: { xs: 1.5, sm: 2.5 } }}>
      <Stack direction="row" justifyContent="space-between" alignItems="baseline" gap={1} flexWrap="wrap">
        <Typography id="clinical-patient-work" variant="h6" component="h2" fontWeight={700}>{text('患者工作', 'Patient work')}</Typography>
        <Typography variant="caption" color="text.secondary">{text('待办与患者管理', 'Tasks and patient management')}</Typography>
      </Stack>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(3,minmax(0,1fr))' }, gap: { xs: 0.75, sm: 1.5 }, mt: 2 }}>
        {summary.map(({title, detail, value, to, icon: Icon, color}) =>
          <CardActionArea key={title} component={to.startsWith('#') ? 'a' : Link} href={to.startsWith('#') ? to : undefined}
            to={to.startsWith('#') ? undefined : to} sx={{
              minWidth: 0, minHeight: { xs: 100, sm: 108 }, p: { xs: 1, sm: 1.5 }, border: 1, borderColor: 'divider',
              borderRadius: 1.5, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.5,
            }}>
            <Icon aria-hidden sx={{ color, fontSize: 20 }} />
            <Typography variant="body2" fontWeight={700} sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
            {value !== null && <Typography component="span" sx={{ fontSize: { xs: 24, sm: 27 }, fontWeight: 750, lineHeight: 1.1, fontVariantNumeric: 'tabular-nums' }}>{value}</Typography>}
            <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{detail}</Typography>
          </CardActionArea>)}
      </Box>
      <Divider sx={{ my: 2 }} />
      <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ sm: 'center' }} gap={1.5}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="subtitle1" component="h3" fontWeight={700}>{text('患者管理', 'Patients')}</Typography>
          <Typography variant="body2" color="text.secondary">{text('搜索或打开已授权的患者档案', 'Search or open authorized patient records')}</Typography>
          {patientCount.data !== null && <Typography variant="body2" sx={{ mt: 0.5 }}>
            {text('在管患者', 'Patients in your care')} <Box component="span" sx={{ fontSize: 20, fontWeight: 750, fontVariantNumeric: 'tabular-nums' }}>{patientCount.data}</Box>
          </Typography>}
          {Boolean(patientCount.error) && <Button size="small" onClick={patientCount.reload} sx={{ px: 0 }}>
            {text('患者数量读取失败，重试', 'Patient count unavailable. Retry')}
          </Button>}
        </Box>
        <Box sx={{ width: { xs: '100%', sm: 290 } }}>
          <PatientSelect key={identity} role={actor.role} actorId={actor.id} size="small" fullWidth
            label={text('搜索患者', 'Search patients')} onChange={patient => {
              if (patient) navigate(`${basePath}/clinical?patientId=${encodeURIComponent(patient.id)}`,
                { state: { workspacePatient: patient } });
            }} />
        </Box>
        <Button component={Link} to={`${basePath}/patients`} endIcon={<ArrowForwardIcon />} sx={{ flexShrink: 0 }}>
          {text('打开患者目录', 'Open patient directory')}
        </Button>
      </Stack>
    </Paper>

    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr)', lg: 'minmax(0,1.55fr) minmax(275px,1fr)' }, gap: 2, alignItems: 'start' }}>
      <Paper component="section" variant="outlined" aria-labelledby="clinical-tasks-title" sx={{ ...card, p: { xs: 1.5, sm: 2.5 } }}>
        <Stack direction="row" alignItems="baseline" justifyContent="space-between" gap={1}>
          <Typography id="clinical-tasks-title" variant="h6" component="h2" fontWeight={700}>{text('待处理工作', 'Work to do')}</Typography>
          <Typography variant="caption" color="text.secondary">{text('预警、随访与训练', 'Alerts, follow-ups and training')}</Typography>
        </Stack>
        <Stack spacing={2} sx={{ mt: 2 }}>
          {empty && <Typography variant="body2" color="text.secondary">{text('目前没有待处理事项。','You are all caught up.')}</Typography>}
          <Box id="clinical-work-alerts"><ClinicalReviewQueue kind="alerts" basePath={basePath} queue={alerts} /></Box>
          {visibleFollowups.map(({ id, caption, resource }) => <Box key={id} component="section" aria-label={caption}>
            <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
              <Typography variant="subtitle1" component="h3" fontWeight={650}>
                {caption}{!resource.loading && !resource.error ? ` · ${resource.total}` : ''}
              </Typography>
              <Button component={Link} to={`${followupsPath}?status=${id}`} size="small">{text('查看全部', 'View all')}</Button>
            </Stack>
            {resource.loading && <CircularProgress size={20} aria-label={text('正在读取随访', 'Loading follow-ups')} />}
            {resource.error && <Alert severity="warning" action={<Button color="inherit" size="small" onClick={resource.reload}>{text('重试', 'Retry')}</Button>}>
              {resource.error}
            </Alert>}
            {resource.records.map(record => {
              const reviewable = canReviewFollowUp(record, actor);
              const query = new URLSearchParams({ patientId: record.patient_id, status: id, followUp: record.id, action: reviewable ? 'review' : 'details' });
              const action = reviewable ? text('审阅', 'Review') : text('查看', 'View');
              return <Stack key={record.id} direction="row" justifyContent="space-between" alignItems="center" gap={1}
                sx={{ py: 1, borderTop: '1px solid', borderColor: 'divider' }}>
                <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <Typography variant="body2" fontWeight={600}>{record.patient_name || text('患者', 'Patient')} · {getFollowUpTypeLabel(record.follow_up_type)}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {formatAppDate(record.scheduled_date, 'minute', { empty: text('时间未记录', 'Time unavailable') })}
                  </Typography>
                </Box>
                <Button component={Link} to={`${followupsPath}?${query}`} size="small" sx={{ flexShrink: 0 }}>{action}</Button>
              </Stack>;
            })}
          </Box>)}
          <Box id="clinical-work-training"><ClinicalReviewQueue kind="training" basePath={basePath} queue={training} /></Box>
        </Stack>
      </Paper>
      <Paper component="section" variant="outlined" aria-labelledby="clinical-links-title" sx={{ ...card, p: { xs: 1.5, sm: 2.5 } }}>
        <Typography id="clinical-links-title" variant="h6" component="h2" fontWeight={700}>{text('常用业务', 'Common tasks')}</Typography>
        <Stack spacing={0.5} sx={{ mt: 1.5 }}>
          {links.map(({label, detail, to, icon: Icon}) => <CardActionArea key={to} component={Link} to={to}
            sx={{ display: 'flex', alignItems: 'center', gap: 1.5, borderRadius: 1, p: 1, minHeight: 62 }}>
            <Box sx={{ width: 38, height: 38, borderRadius: 1.5, display: 'grid', placeItems: 'center', flex: '0 0 auto',
              color: theme => theme.palette.mode === 'dark' ? '#c6b2ed' : purple,
              bgcolor: theme => alpha(theme.palette.primary.main, 0.09) }}><Icon fontSize="small" /></Box>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="body2" fontWeight={650}>{label}</Typography>
              <Typography variant="caption" color="text.secondary">{detail}</Typography>
            </Box>
            <ArrowForwardIcon fontSize="small" color="action" />
          </CardActionArea>)}
        </Stack>
      </Paper>
    </Box>
  </Stack>;
}
