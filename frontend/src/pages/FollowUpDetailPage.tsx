import WorkspaceHeading from '../components/common/WorkspaceHeading';
import { useEffect, useState } from 'react';
import { Alert, Box, Button, Chip, CircularProgress, Paper, Stack, Typography } from '@mui/material';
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

/** Deliberately projects the patient-facing appointment summary only. */
export function FollowUpReadOnlySummary({ record }: { record: FollowUpRecord }) {
  const { text } = useInterface();
  const type = getFollowUpTypeLabel(record.follow_up_type);
  const typeEnglish: Record<string, string> = { '电话随访': 'Phone', '线上随访': 'Online', '门诊随访': 'In person', '家庭访视': 'Home visit', '远程监测': 'Remote monitoring', '小组随访': 'Group', '其他': 'Other' };
  const status = getFollowUpStatusInfo(record.status).label;
  const statusEnglish: Record<string, string> = { '待安排': 'Pending scheduling', '已计划': 'Scheduled', '待填写': 'Awaiting completion', '待医护审阅': 'Awaiting care-team review', '已完成': 'Completed', '已取消': 'Cancelled', '已错过': 'Missed', '已逾期': 'Overdue', '已失访': 'Lost to follow-up', '已重新安排': 'Rescheduled' };
  return <Stack spacing={2}>
    <Box><Chip label={text(status, statusEnglish[status] || status)} /></Box>
    <Typography>{text('随访方式：', 'Type: ')}{text(type, typeEnglish[type] || type)}</Typography>
    <Typography>{text('计划时间：', 'Scheduled: ')}{formatFollowUpSchedule(record.scheduled_date)}</Typography>
    <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text('随访说明：', 'Notes: ')}{record.description || text('未填写', 'Not provided')}</Typography>
    <Typography variant="body2" color="text.secondary">{text('如需调整随访安排，请联系负责的医护人员。', 'Contact your care team if you need to change this appointment.')}</Typography>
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
  return <Paper sx={{ p: { xs: 2, md: 3 } }}>
    <Stack spacing={3}>
      <WorkspaceHeading mb={0} title={text('随访安排', 'Follow-up appointment')} />
      {loading && <Box role="status"><CircularProgress size={24} aria-label={text('正在加载随访', 'Loading follow-up')} /></Box>}
      {error && <Alert severity="error">{error}</Alert>}
      {record && <FollowUpReadOnlySummary record={record} />}
      {record && actor?.role === 'patient' && followUpId && <PatientDoctorHandoff compact
        followUpReturn={{ path: '/app/follow-ups/' + followUpId, returnTo: returnToValue }} />}
      <Stack useFlexGap flexWrap="wrap" direction={{ xs: 'column', sm: 'row' }} spacing={1}
        sx={{ position: { xs: 'sticky', sm: 'static' }, bottom: 0, zIndex: 2, pt: 1.5, pb: { xs: 'max(12px, env(safe-area-inset-bottom))', sm: 0 }, bgcolor: 'background.paper', borderTop: { xs: 1, sm: 0 }, borderColor: 'divider' }}>
        {resume && <Button onClick={() => navigate(resume, {state:{
          returnTo:location.state?.returnTo, patientDirectory:location.state?.patientDirectory,
        }})}>{text('返回康复方案','Return to plan')}</Button>}
        {taskReturn && <Button onClick={() => navigate(taskReturn)}>{taskReturn === '/app/patient/todos' ? text('返回待办中心','Back to tasks') : text('返回患者首页','Back to home')}</Button>}
        {patientListReturn && <Button onClick={() => navigate(patientListReturn, { state: { followUpId } })}>{text('返回我的随访', 'Back to my follow-ups')}</Button>}
        <Button onClick={() => navigate('/app/notifications')}>
          {resume || taskReturn || patientListReturn ? text('通知中心', 'Notifications') : text('返回通知中心', 'Back to notifications')}
        </Button>
        <Button disabled={loading} onClick={() => setReload(value => value + 1)}>{text('重新加载', 'Reload')}</Button>
        {workspaceUrl && <Button variant={record ? 'contained' : 'text'} onClick={() => navigate(workspaceUrl, { state: planContext ? location.state : null })}>{text('前往随访工作台', 'Open follow-up workspace')}</Button>}
      </Stack>
    </Stack>
  </Paper>;
}
