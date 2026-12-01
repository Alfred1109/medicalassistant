import { useCallback } from 'react';
import { Alert, Box, Button, CircularProgress, Divider, Paper, Stack, Typography } from '@mui/material';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import { Link, useNavigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';
import { useFollowUpWorkbench } from '../../hooks/useFollowUpWorkbench';
import { getFollowUpTypeLabel } from '../../constants/followup';
import { formatAppDate } from '../../utils/dateTime';
import { canReviewFollowUp } from '../../utils/followupReview';
import PatientSelect from '../../components/common/PatientSelect';

import ClinicalReviewQueue, { useClinicalReviewQueue } from './ClinicalReviewQueues';

const REVIEW = { status: 'in_review' };
const OVERDUE = { status: 'overdue' };

export default function ClinicianHome() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <ClinicianDashboard key={actor.role + ':' + actor.id} actor={actor} /> : null;
}

function ClinicianDashboard({actor}: {actor:NonNullable<RootState['auth']['user']>}) {
  const { text } = useInterface();
  const navigate = useNavigate();
  const isManager = actor?.role === 'health_manager';
  const basePath = isManager ? '/app/health-manager' : '/app/doctor';
  const identity = actor ? `${actor.id}:${actor.role}` : '';
  const noPageChange = useCallback(() => {}, []);
  const review = useFollowUpWorkbench(identity, '', REVIEW, 0, 3, noPageChange);
  const overdue = useFollowUpWorkbench(identity, '', OVERDUE, 0, 3, noPageChange);

  const training = useClinicalReviewQueue('training');
  const alerts = useClinicalReviewQueue('alerts');
  const followupsPath = `${basePath}/follow-ups`;
  const queues = [
    { id: REVIEW.status, caption: text('待医护审阅', 'Awaiting clinical review'), resource: review },
    { id: OVERDUE.status, caption: text('逾期随访', 'Overdue follow-ups'), resource: overdue },
  ];
  const visibleFollowups = queues.filter(({resource}) => resource.loading || resource.error || resource.total);
  const empty = !visibleFollowups.length && alerts.data?.rows.length === 0 && training.data?.rows.length === 0;
  const links = [
    [text('安排或查看随访', 'Schedule or view follow-ups'), followupsPath],
    [text('问卷填报任务', 'Questionnaire tasks'), `${basePath}/form-fill`],
    [text('康复方案与训练核验', 'Rehabilitation plans and training review'), '/app/rehab-plans'],
    [text('数据监测', 'Monitoring'), `${basePath}/monitoring`],
    [text('医患沟通', 'Care messages'), `${basePath}/communications`],
  ];

  return <Stack spacing={2.5} sx={{ maxWidth: 1180, mx: 'auto' }}>
    <Typography variant="h4" component="h1" fontWeight={700}>
      {text(isManager ? '健康管理工作台' : '医生工作台', isManager ? 'Care management dashboard' : 'Doctor dashboard')}
    </Typography>
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: 'minmax(0, 1.55fr) minmax(260px, 1fr)' }, gap: 2, alignItems: 'start' }}>
      <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 2.5 } }}>
        <Typography variant="h6" component="h2" fontWeight={700}>{text('待处理工作', 'Work to do')}</Typography>
        <Stack spacing={2} sx={{ mt: 2 }}>
          {empty && <Typography variant="body2" color="text.secondary">{text('目前没有待处理事项。','You are all caught up.')}</Typography>}
          <ClinicalReviewQueue kind="alerts" basePath={basePath} queue={alerts} />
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
          <ClinicalReviewQueue kind="training" basePath={basePath} queue={training} />
        </Stack>
      </Paper>
      <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 2.5 } }}>
        <Typography variant="h6" component="h2" fontWeight={700} sx={{ mb: 1.5 }}>{text('患者管理', 'Patients')}</Typography>
        {actor && <PatientSelect key={identity} role={actor.role} actorId={actor.id} size="small" fullWidth
          label={text('搜索患者', 'Search patients')} onChange={patient => {
            if (patient) navigate(`${basePath}/clinical?patientId=${encodeURIComponent(patient.id)}`,
              { state: { workspacePatient: patient } });
          }} />}
        <Button component={Link} to={`${basePath}/patients`} size="small" endIcon={<ArrowForwardIcon />} sx={{ mt: 0.75 }}>
          {text('打开患者目录', 'Open patient directory')}
        </Button>
        <Divider sx={{ my: 1.5 }} />
        <Typography variant="subtitle1" component="h3" fontWeight={650}>{text('常用业务', 'Common tasks')}</Typography>
        <Stack>
          {links.map(([label, to]) => <Button key={to} component={Link} to={to} endIcon={<ArrowForwardIcon />}
            sx={{ justifyContent: 'space-between', textAlign: 'left', px: 0.5, minHeight: 42 }}>{label}</Button>)}
        </Stack>
      </Paper>
    </Box>
  </Stack>;
}
