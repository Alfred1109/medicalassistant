import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, Chip, CircularProgress, Paper, Stack, Typography } from '@mui/material';
import { useSelector } from 'react-redux';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import type { RootState } from '../store';
import type { FollowUpRecord } from '../types/followup';
import { apiService } from '../services/api';
import { getFollowUpStatusInfo, getFollowUpTypeLabel } from '../constants/followup';
import { canReadFollowUp, followUpDetailError, validFollowUpId, formatFollowUpSchedule } from '../utils/notificationTarget';
import { useInterface } from '../interface/InterfaceProvider';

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
  const patientListReturn = typeof returnToValue === 'string'
    && /^\/app\/patient\/follow-ups(?:\?page=[1-9]\d*)?$/.test(returnToValue)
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
      if (!cancelled) setRecord(data);
    }).catch(loadError => {
      if (!cancelled) setError(followUpDetailError(loadError));
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [actor?.id, actor?.role, followUpId, reload, text]);
  const workspace = actor?.role === 'doctor' ? '/app/doctor/follow-ups' :
    actor?.role === 'health_manager' ? '/app/health-manager/follow-ups' : null;
  const workspaceUrl = workspace && record
    ? `${workspace}?patientId=${encodeURIComponent(record.patient_id)}&followUp=${encodeURIComponent(record.id)}`
    : workspace;
  return <Paper sx={{ p: { xs: 2, md: 3 }, maxWidth: 850, mx: 'auto' }}>
    <Stack spacing={3}>
      <Typography variant="h5" component="h1">{text('随访安排', 'Follow-up appointment')}</Typography>
      {loading && <Box role="status"><CircularProgress size={24} aria-label={text('正在加载随访', 'Loading follow-up')} /></Box>}
      {error && <Alert severity="error">{error}</Alert>}
      {record && <FollowUpReadOnlySummary record={record} />}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
        {patientListReturn && <Button onClick={() => navigate(patientListReturn)}>{text('返回我的随访', 'Back to my follow-ups')}</Button>}
        <Button onClick={() => navigate('/app/notifications')}>{text('返回通知中心', 'Back to notifications')}</Button>
        <Button disabled={loading} onClick={() => setReload(value => value + 1)}>{text('重新加载', 'Reload')}</Button>
        {workspaceUrl && <Button onClick={() => navigate(workspaceUrl)}>{text('前往随访工作台', 'Open follow-up workspace')}</Button>}
      </Stack>
    </Stack>
  </Paper>;
}
