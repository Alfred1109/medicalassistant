import WorkspaceHeading from '../components/common/WorkspaceHeading';
import { useEffect, useState } from 'react';
import { Alert, Box, Button, Chip, CircularProgress, Container, Paper, Stack, Typography } from '@mui/material';
import {
  ArrowBack,
  CheckCircleOutline,
  EventAvailable,
  Schedule,
  VideocamOutlined,
  PhoneOutlined,
  LocalHospitalOutlined,
  HomeOutlined,
  MonitorHeartOutlined,
  GroupsOutlined,
} from '@mui/icons-material';
import { useSelector } from 'react-redux';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import type { RootState } from '../store';
import type { FollowUpRecord } from '../types/followup';
import { apiService } from '../services/api';
import { getFollowUpStatusInfo, getFollowUpTypeLabel } from '../constants/followup';
import { canReadFollowUp, followUpDetailError, validFollowUpId, formatFollowUpSchedule } from '../utils/notificationTarget';
import { planReturn, scopedPlanContext } from '../utils/clinicalNavigation';
import { useInterface } from '../interface/InterfaceProvider';
import PatientDoctorHandoff from '../components/Communication/PatientDoctorHandoff';

function followUpTypeIcon(type?: string) {
  switch (type) {
    case 'online':
    case 'video': return <VideocamOutlined />;
    case 'phone': return <PhoneOutlined />;
    case 'clinic':
    case 'in_person':
    case 'outpatient': return <LocalHospitalOutlined />;
    case 'home':
    case 'home_visit': return <HomeOutlined />;
    case 'remote_monitoring': return <MonitorHeartOutlined />;
    case 'group': return <GroupsOutlined />;
    default: return <EventAvailable />;
  }
}

function followUpStageIndex(status?: string): number {
  if (status === 'completed') return 2;
  if (status === 'in_review' || status === 'pending_completion' || status === 'awaiting_completion') return 1;
  return 0;
}

/** Deliberately projects the patient-facing appointment summary only. */
export function FollowUpReadOnlySummary({ record }: { record: FollowUpRecord }) {
  const { text } = useInterface();
  const type = getFollowUpTypeLabel(record.follow_up_type);
  const typeEnglish: Record<string, string> = { '电话随访': 'Phone', '线上随访': 'Online', '门诊随访': 'In person', '家庭访视': 'Home visit', '远程监测': 'Remote monitoring', '小组随访': 'Group', '其他': 'Other' };
  const statusInfo = getFollowUpStatusInfo(record.status);
  const status = statusInfo.label;
  const statusEnglish: Record<string, string> = { '待安排': 'Pending scheduling', '已计划': 'Scheduled', '待填写': 'Awaiting completion', '待医护审阅': 'Awaiting care-team review', '已完成': 'Completed', '已取消': 'Cancelled', '已错过': 'Missed', '已逾期': 'Overdue', '已失访': 'Lost to follow-up', '已重新安排': 'Rescheduled' };
  const stage = followUpStageIndex(record.status);
  const isCompleted = record.status === 'completed';
  const isTerminalIssue = ['cancelled', 'missed', 'overdue', 'lost'].includes(record.status);
  const toneColor = isCompleted ? 'success' : isTerminalIssue ? 'error' : 'primary';
  const steps = [
    text('已安排', 'Scheduled'),
    text('待确认', 'In progress'),
    text('已完成', 'Done'),
  ];

  return <Stack spacing={2.5}>
    {/* Status hero */}
    <Box sx={{
      p: { xs: 2.5, sm: 3 },
      borderRadius: 'var(--radius-panel)',
      bgcolor: 'action.hover',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: 2,
    }}>
      <Stack direction="row" spacing={1.75} alignItems="center">
        <Box sx={{
          width: 48, height: 48, borderRadius: '50%',
          display: 'grid', placeItems: 'center',
          bgcolor: `${toneColor}.main`,
          color: `${toneColor}.contrastText`,
          flexShrink: 0,
          '& svg': { fontSize: 26 },
        }}>
          {isCompleted ? <CheckCircleOutline /> : followUpTypeIcon(record.follow_up_type)}
        </Box>
        <Box>
          <Typography variant="h6" fontWeight={700} sx={{ lineHeight: 1.25 }}>
            {text(type, typeEnglish[type] || type)}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, fontVariantNumeric: 'tabular-nums' }}>
            {formatFollowUpSchedule(record.scheduled_date)}
          </Typography>
        </Box>
      </Stack>
      <Chip
        color={toneColor}
        label={text(status, statusEnglish[status] || status)}
        sx={{ fontWeight: 700, px: 0.5 }}
      />
    </Box>

    {/* Visual 3-step progress bar (hidden for cancelled/missed/lost states) */}
    {!isTerminalIssue && (
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 1 }}>
        {steps.map((stepLabel, idx) => {
          const active = idx <= stage;
          return (
            <Stack key={stepLabel} spacing={0.75} alignItems="center">
              <Box sx={{
                width: '100%',
                height: 5,
                borderRadius: 'var(--radius-pill)',
                bgcolor: active ? (isCompleted ? 'success.main' : 'primary.main') : 'divider',
              }} />
              <Typography variant="caption" fontWeight={active ? 700 : 400} color={active ? 'text.primary' : 'text.secondary'}>
                {stepLabel}
              </Typography>
            </Stack>
          );
        })}
      </Box>
    )}

    {/* Clean metadata tiles */}
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 1.5 }}>
      <Stack direction="row" spacing={1.25} alignItems="center" sx={{ p: 1.75, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }}>
        <Schedule color="primary" fontSize="small" />
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="caption" color="text.secondary" display="block">{text('时间', 'Time')}</Typography>
          <Typography variant="body2" fontWeight={600} sx={{ fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>
            {formatFollowUpSchedule(record.scheduled_date)}
          </Typography>
        </Box>
      </Stack>
      <Stack direction="row" spacing={1.25} alignItems="center" sx={{ p: 1.75, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }}>
        <Box sx={{ color: 'primary.main', display: 'grid', placeItems: 'center', '& svg': { fontSize: 20 } }}>
          {followUpTypeIcon(record.follow_up_type)}
        </Box>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="caption" color="text.secondary" display="block">{text('方式', 'Type')}</Typography>
          <Typography variant="body2" fontWeight={600}>
            {text(type, typeEnglish[type] || type)}
          </Typography>
        </Box>
      </Stack>
    </Box>

    {/* Follow-up content / note */}
    {record.description && (
      <Box sx={{ p: 2, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }}>
        <Typography variant="caption" color="text.secondary" display="block" gutterBottom>
          {text('随访记录', 'Notes')}
        </Typography>
        <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.7 }}>
          {record.description}
        </Typography>
      </Box>
    )}
  </Stack>;
}

export default function FollowUpDetailPage() {
  const actor = useSelector((state: RootState) => state.auth.user);
  const { followUpId } = useParams<{ followUpId: string }>();
  // Changing accounts or records unmounts all fetched data before rendering.
  return <FollowUpDetail key={`${actor?.id}:${actor?.role}:${followUpId}`} actor={actor} followUpId={followUpId} />;
}

function FollowUpDetail({ actor, followUpId }: {
  actor: RootState['auth']['user']; followUpId: string | undefined;
}) {
  const { text } = useInterface();
  const navigate = useNavigate();
  const location = useLocation();
  const returnToValue = (location.state as { returnTo?: unknown } | null)?.returnTo;
  const taskReturn = actor?.role === 'patient' && (returnToValue === '/app/patient/todos' || returnToValue === '/app/patient/main-dashboard')
    ? returnToValue : null;
  const patientListReturn = actor?.role === 'patient' && typeof returnToValue === 'string'
    && /^\/app\/patient\/follow-ups(?:\?(?:status=(?:pending|completed)(?:&page=[1-9]\d*)?|page=[1-9]\d*))?$/.test(returnToValue)
    ? returnToValue : null;
  const [record, setRecord] = useState<FollowUpRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setRecord(null); setError(null); setLoading(true);
    if (!canReadFollowUp(actor?.role) || !validFollowUpId(followUpId)) {
      setError(text('无法查看此随访。', 'This follow-up is unavailable.')); setLoading(false);
      return;
    }
    // A notification reference is never an authorization grant. Always read
    // the live endpoint, which checks current self/medical patient access.
    apiService.getFollowUp(followUpId).then(({ data }) => {
      if (cancelled) return;
      if (data?.id?.toLowerCase() !== followUpId.toLowerCase() || !data.patient_id) {
        setError(text('随访记录不匹配，请重新加载。', 'Unexpected record. Please reload.'));
        return;
      }
      setRecord(data);
    }).catch(loadError => {
      if (!cancelled) setError(followUpDetailError(loadError));
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [actor?.id, actor?.role, followUpId, reload, text]);
  const workspace = actor?.role === 'doctor' ? '/app/doctor/follow-ups' :
    actor?.role === 'health_manager' ? '/app/health-manager/follow-ups' : null;
  const planContext = actor && workspace && record
    ? scopedPlanContext(actor, record.patient_id, location.state?.planContext) : undefined;
  const resume = record && planReturn(record.patient_id, planContext);
  const workspaceUrl = workspace && record
    ? `${workspace}?patientId=${encodeURIComponent(record.patient_id)}&followUp=${encodeURIComponent(record.id)}`
    : workspace;
  return <Container maxWidth="md" disableGutters>
    <Paper sx={{ p: { xs: 2, sm: 3 } }}>
      <Stack spacing={2.5}>
        <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1}>
          <Button startIcon={<ArrowBack />} variant="text" sx={{ px: 0.5, minHeight: 40 }}
            onClick={() => navigate(patientListReturn || taskReturn || resume || '/app/notifications')}>
            {patientListReturn ? text('返回我的随访', 'My follow-ups')
              : taskReturn === '/app/patient/todos' ? text('返回待办中心', 'Tasks')
              : taskReturn ? text('返回首页', 'Home')
              : resume ? text('返回方案', 'Plan')
              : text('返回通知', 'Notifications')}
          </Button>
          <Button size="small" disabled={loading} onClick={() => setReload(value => value + 1)}>{text('刷新', 'Reload')}</Button>
        </Stack>
        <WorkspaceHeading mb={0} title={text('随访详情', 'Follow-up')} />
        {loading && <Box role="status" sx={{ py: 3, display: 'flex', justifyContent: 'center' }}><CircularProgress size={24} aria-label={text('正在加载随访', 'Loading follow-up')} /></Box>}
        {error && <Alert severity="error">{error}</Alert>}
        {record && <FollowUpReadOnlySummary record={record} />}
        <Stack direction="row" flexWrap="wrap" useFlexGap spacing={1.25} alignItems="center"
          sx={{
            pt: 2,
            borderTop: 1,
            borderColor: 'divider',
            position: { xs: 'sticky', sm: 'static' },
            bottom: 0,
            zIndex: 2,
            pb: { xs: 'max(10px, env(safe-area-inset-bottom))', sm: 0 },
            bgcolor: 'background.paper',
          }}>
          {record && actor?.role === 'patient' && followUpId && (
            <Box sx={{ '& > button, & > a': { minHeight: 44, px: 2.5 } }}>
              <PatientDoctorHandoff compact
                followUpReturn={{ path: '/app/follow-ups/' + followUpId, returnTo: returnToValue }} />
            </Box>
          )}
          {workspaceUrl && (
            <Button variant="contained" sx={{ minHeight: 44 }}
              onClick={() => navigate(workspaceUrl, { state: planContext ? location.state : null })}>
              {text('前往随访工作台', 'Open follow-up workspace')}
            </Button>
          )}
          <Button variant="outlined" sx={{ minHeight: 44 }} onClick={() => navigate('/app/notifications')}>
            {text('通知中心', 'Notifications')}
          </Button>
        </Stack>
      </Stack>
    </Paper>
  </Container>;
}
