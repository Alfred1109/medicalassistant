import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import VisitDayPicker from '../../components/HealthManager/VisitDayPicker';
import { formatAppDate } from '../../utils/dateTime';
import React, { useCallback, useState, useEffect, useRef } from 'react';
import { useSelector } from 'react-redux';
import { taskReturn } from '../../utils/clinicalTasks';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import {
  Box,
  Typography,
  Divider,
  Snackbar,
  Alert,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  TextField,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  FormHelperText,
  Stack,
  CircularProgress
} from '@mui/material';
import { DateTimePicker } from '@mui/x-date-pickers';
import { AppPickerProvider } from '../../interface/AppPickerProvider';
import { useInterface } from '../../interface/InterfaceProvider';
import type { RootState } from '../../store';
import { apiService } from '../../services/api';
import { apiErrorMessage } from '../../services/patientErrors';
import { useScopedPatientOption, type PatientOption } from '../../hooks/usePatientOptions';
import PatientSelect from '../../components/common/PatientSelect';

// 导入组件
import FollowUpList from '../../components/HealthManager/FollowUpList';
import FollowUpReviewDialog from '../../components/HealthManager/FollowUpReviewDialog';
import FollowUpManualEntryDialog from '../../components/HealthManager/FollowUpManualEntryDialog';
import FollowUpReEvaluateDialog from '../../components/HealthManager/FollowUpReEvaluateDialog';
import FollowUpDetailsDialog from '../../components/HealthManager/FollowUpDetailsDialog';

import type { FollowUpFilters, FollowUpRecord } from '../../types/followup';
import { followUpStatuses, followUpTypes, getFollowUpStatusInfo, manualEntryText } from '../../constants/followup';
import { canReEvaluateFollowUp, canReviewFollowUp } from '../../utils/followupReview';
import { useFollowUpWorkbench } from '../../hooks/useFollowUpWorkbench';
import { validFollowUpId } from '../../utils/notificationTarget';
import { formDialogSx, useFormExit } from '../../hooks/useFormExit';
import { useDraftExitGuard } from '../../components/Layout/DraftExitGuard';
import PatientJourneyBar from '../../components/common/PatientJourneyBar';
import TaskCategoryTabs from '../Clinical/TaskCategoryTabs';
import { operationId } from '../../utils/rehabClinicalWorkbench';

const ALL_PATIENTS = 'all';

const FollowUpManagement: React.FC = () => {
  const currentUser = useSelector((state: RootState) => state.auth.user);
  const [params] = useSearchParams();
  const scope = params.get('patientId') || ALL_PATIENTS;
  return <FollowUpWorkspace key={JSON.stringify([currentUser?.id, currentUser?.role, scope])} currentUser={currentUser} />;
};

const FollowUpWorkspace: React.FC<{ currentUser: RootState['auth']['user'] }> = ({ currentUser }) => {
  const { text } = useInterface();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const followupLabel = (zh: string) => text(zh, ({
    '电话随访': 'Phone follow-up', '线上随访': 'Online follow-up', '门诊随访': 'Clinic visit', '家庭访视': 'Home visit',
    '远程监测': 'Remote monitoring', '小组随访': 'Group follow-up', '其他': 'Other', '待安排': 'Needs scheduling',
    '已计划': 'Scheduled', '待填写': 'Awaiting completion', '待医护审阅': 'Awaiting clinical review', '已完成': 'Completed',
    '已取消': 'Cancelled', '已错过': 'Missed', '已逾期': 'Overdue', '已失访': 'Lost to follow-up', '已重新安排': 'Rescheduled',
    '已逾期（系统自动）': 'Overdue (automatic)', '已逾期（手工标记）': 'Overdue (manual)',
    '已失访（系统自动认定）': 'Lost to follow-up (automatic)', '已失访（人工认定）': 'Lost to follow-up (manual)',
  } as Record<string, string>)[zh] ?? zh);

  const readNumber = (key: string, fallback: number, allowed?: number[]) => {
    const value = Number(searchParams.get(key));
    return Number.isSafeInteger(value) && value >= 0 && (!allowed || allowed.includes(value)) ? value : fallback;
  };
  const page = readNumber('page', 0);
  const pageSize = readNumber('pageSize', 10, [5, 10, 25, 50]);
  const selectedPatientId = searchParams.get('patientId') || ALL_PATIENTS;
  const sourceAlertId = selectedPatientId === ALL_PATIENTS ? undefined : searchParams.get('sourceAlertId') || undefined;
  const filters: FollowUpFilters = {
    pendingQueue: searchParams.get('queue') === 'pending' && !searchParams.has('status'),
    source_alert_id: sourceAlertId,
    status: followUpStatuses.find(item => item.value === searchParams.get('status'))?.value,
    follow_up_type: followUpTypes.find(item => item.value === searchParams.get('type'))?.value,
    start_date: searchParams.get('start') || undefined,
    end_date: searchParams.get('end') || undefined,
    patient_name: searchParams.get('name') || undefined,
  };
  const updateQuery = useCallback((updates: Record<string, string | undefined>) => {
    const next = new URLSearchParams(searchParams);
    Object.entries(updates).forEach(([key, value]) => value ? next.set(key, value) : next.delete(key));
    const changed = next.get('patientId') !== searchParams.get('patientId');
    if (changed) {
      for (const key of ['sourceAlertId', 'followUp', 'action', 'page', 'name', 'planId', 'stage', 'feedbackId']) next.delete(key);
    }
    setSearchParams(next, { state: changed ? null : location.state });
  }, [searchParams, setSearchParams, location.state]);
  const setPage = useCallback((nextPage: number) => updateQuery({ page: nextPage > 0 ? String(nextPage) : undefined }), [updateQuery]);

  const [createPatient, setCreatePatient] = useState<PatientOption | null>(null);
  const scoped = useScopedPatientOption(currentUser?.role, currentUser?.id,
    selectedPatientId === ALL_PATIENTS ? '' : selectedPatientId);
  const directoryPatient = scoped.data;
  const back = currentUser && taskReturn(currentUser, selectedPatientId, null, location.state?.taskOrigin);

  // 随访列表状态
  const selectedDay = filters.start_date && filters.start_date === filters.end_date ? filters.start_date : undefined;
  const today = formatAppDate(new Date(), 'yyyy-MM-dd');
  const hasFilters = Object.entries(filters).some(([key, value]) => key !== 'source_alert_id' && Boolean(value));
  const identity = currentUser ? `${currentUser.id}:${currentUser.role}` : '';
  const { records: followUps, total, loading, error, statusCounts, reload: loadFollowUps } = useFollowUpWorkbench(
    identity, selectedPatientId, filters, page, pageSize, setPage);
  const applyFilters = (next: FollowUpFilters) => {
    updateQuery({ page: undefined, queue: next.pendingQueue && !next.status ? 'pending' : undefined, status: next.status, type: next.follow_up_type, start: next.start_date || undefined,
      end: next.end_date || undefined, name: next.patient_name });
  };
  const changePageSize = (size: number) => updateQuery({ page: undefined, pageSize: String(size) });

  // 对话框状态
  const [createOpen, setCreateOpen] = useState(false);
  const createAttempt = useRef<string | null>(null);
  const [createSourceAlertId, setCreateSourceAlertId] = useState<string>();
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [reEvaluateId, setReEvaluateId] = useState<string | null>(null);
  const [manualEntryId, setManualEntryId] = useState<string | null>(null);
  const [editTarget, setEditTarget] = useState<FollowUpRecord | null>(null);
  const [cancelTarget, setCancelTarget] = useState<FollowUpRecord | null>(null);
  const [rescheduleTarget, setRescheduleTarget] = useState<FollowUpRecord | null>(null);
  const [disposition, setDisposition] = useState<{ id: string; kind: 'overdue' | 'lost' | 'restore' } | null>(null);
  const [dispositionReason, setDispositionReason] = useState('');

  // 新建随访表单
  const [createForm, setCreateForm] = useState<{
    patient_id: string;
    follow_up_type: string;
    scheduled_date: Date;
    description: string;
  }>({
    patient_id: '',
    follow_up_type: 'phone',
    scheduled_date: new Date(),
    description: ''
  });
  const [createError, setCreateError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [createEdited, setCreateEdited] = useState(false);
  const createExit = useFormExit(createOpen && createEdited, createOpen && submitting, () => setCreateOpen(false));
  useDraftExitGuard(createOpen && (createEdited || submitting), createExit.requestChange);

  // 编辑随访表单
  const [editForm, setEditForm] = useState<{
    follow_up_type: string;
    scheduled_date: Date;
    description: string;
  }>({
    follow_up_type: 'phone',
    scheduled_date: new Date(),
    description: ''
  });

  // 取消 / 重新安排表单
  const [cancelReason, setCancelReason] = useState('');
  const [rescheduleForm, setRescheduleForm] = useState<{ new_date: Date; reason: string }>({
    new_date: new Date(),
    reason: ''
  });

  const [snackbar, setSnackbar] = useState({
    open: false,
    message: '',
    severity: 'success' as 'success' | 'error' | 'info' | 'warning'
  });

  const showSnackbar = (message: string, severity: 'success' | 'error' | 'info' | 'warning') => {
    setSnackbar({ open: true, message, severity });
  };

  // 身份切换时关闭待处理操作；目录加载由共享 hook 负责。
  useEffect(() => {
    setCreateOpen(false); setReviewId(null); setDetailsId(null); setReEvaluateId(null);
    setManualEntryId(null); setEditTarget(null); setCancelTarget(null); setRescheduleTarget(null);
  }, [identity]);

  const linkedFollowUpId = searchParams.get('followUp');
  const linkedAction = searchParams.get('action');
  useEffect(() => {
    if (!identity || !validFollowUpId(linkedFollowUpId)) return;
    if (linkedAction === 'review') setReviewId(linkedFollowUpId);
    if (linkedAction === 'details') setDetailsId(linkedFollowUpId);
  }, [identity, linkedFollowUpId, linkedAction]);

  const clearLinkedFollowUp = () => {
    if (linkedFollowUpId) updateQuery({ followUp: undefined, action: undefined });
  };

  // -------- 新建随访 --------
  const canCreate = (selectedPatientId === ALL_PATIENTS || directoryPatient?.id === selectedPatientId)
    && !(sourceAlertId && (loading || error));
  const handleAddFollowUp = () => {
    if (!canCreate) return;
    createAttempt.current = null;
    setCreateSourceAlertId(sourceAlertId);
    setCreatePatient(directoryPatient);
    setCreateForm({
      patient_id: selectedPatientId !== ALL_PATIENTS
        ? selectedPatientId
        : '',
      follow_up_type: 'phone',
      scheduled_date: new Date(),
      description: ''
    });
    setCreateError(null);
    setCreateEdited(false);
    setCreateOpen(true);
  };

  const handleCreateSubmit = async () => {
    if (submitting || !createOpen) return;
    if (!createForm.patient_id) {
      setCreateError(text('请选择患者', 'Select a patient.'));
      return;
    }
    if (!createForm.description.trim()) {
      setCreateError(text('请填写随访说明', 'Enter a follow-up description.'));
      return;
    }
    if (!createForm.scheduled_date || Number.isNaN(createForm.scheduled_date.getTime())) {
      setCreateError(text('请选择有效的随访日期', 'Select a valid follow-up date.'));
      return;
    }
    try {
      setSubmitting(true);
      const body = {
        patient_id: createForm.patient_id,
        follow_up_type: createForm.follow_up_type,
        scheduled_date: createForm.scheduled_date.toISOString(),
        description: createForm.description.trim(),
        ...(createSourceAlertId && { source_alert_id: createSourceAlertId }),
        provider_id: currentUser?.id,
        created_by: currentUser?.id
      };
      if (!createAttempt.current) createAttempt.current = operationId();
      const { data } = await apiService.createFollowUp({ ...body, request_id: createAttempt.current });
      if (!data?.id || data.patient_id !== createForm.patient_id
          || (createSourceAlertId && data.source_alert_id !== createSourceAlertId)) {
        setCreateError(text('回执与随访对象不符，请先刷新列表核对，勿重复创建。', 'Response mismatch. Check the list before creating another follow-up.'));
        return;
      }
      setCreateOpen(false);
      createAttempt.current = null;
      showSnackbar(text('随访创建成功', 'Follow-up created.'), 'success');
      await loadFollowUps();
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      setCreateError(!status || status >= 500
        ? text('创建结果未确认，请重试同一操作或先刷新列表核对。', 'Creation is unconfirmed. Retry the same operation or check the list first.')
        : status === 409
          ? text('本次随访请求有冲突，请先刷新列表核对。', 'The request conflicts with an existing operation. Check the list first.')
          : apiErrorMessage(err, text('创建随访失败', 'Could not create follow-up.')));
    } finally {
      setSubmitting(false);
    }
  };

  // -------- 编辑随访（PUT /health-records/followups/{id}） --------
  const handleEditFollowUp = (id: string) => {
    const record = followUps.find(item => item.id === id);
    if (!record) return;
    setEditForm({
      follow_up_type: record.follow_up_type,
      scheduled_date: record.scheduled_date ? new Date(record.scheduled_date) : new Date(),
      description: record.description || ''
    });
    setEditTarget(record);
  };

  const handleEditSubmit = async () => {
    if (!editTarget) return;
    if (!editForm.description.trim()) {
      showSnackbar(text('请填写随访说明', 'Enter a follow-up description.'), 'warning');
      return;
    }
    if (!editForm.scheduled_date || Number.isNaN(editForm.scheduled_date.getTime())) {
      showSnackbar(text('请选择有效的随访日期', 'Select a valid follow-up date.'), 'warning');
      return;
    }
    try {
      setSubmitting(true);
      await apiService.updateFollowUp(editTarget.id, {
        follow_up_type: editForm.follow_up_type,
        scheduled_date: editForm.scheduled_date.toISOString(),
        description: editForm.description.trim()
      });
      setEditTarget(null);
      showSnackbar(text('随访更新成功', 'Follow-up updated.'), 'success');
      await loadFollowUps();
    } catch (err) {
      showSnackbar(apiErrorMessage(err, text('更新随访失败', 'Could not update follow-up.')), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // -------- 提交手工录入（POST /health-records/followups/{id}/complete） --------
  const handleCompleteFollowUp = (id: string) => setManualEntryId(id);

  // -------- 取消随访（POST /health-records/followups/{id}/cancel） --------
  const handleCancelFollowUp = (id: string) => {
    const record = followUps.find(item => item.id === id);
    setCancelReason('');
    setCancelTarget(record ?? null);
  };

  const handleCancelSubmit = async () => {
    if (!cancelTarget) return;
    if (!cancelReason.trim()) {
      showSnackbar(text('请填写取消原因', 'Enter a cancellation reason.'), 'warning');
      return;
    }
    try {
      setSubmitting(true);
      await apiService.cancelFollowUp(cancelTarget.id, {
        cancel_reason: cancelReason.trim()
      });
      setCancelTarget(null);
      showSnackbar(text('随访已取消', 'Follow-up cancelled.'), 'success');
      await loadFollowUps();
    } catch (err) {
      showSnackbar(apiErrorMessage(err, text('操作失败', 'Action failed.')), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // -------- 重新安排随访（POST /health-records/followups/{id}/reschedule） --------
  const handleRescheduleFollowUp = (id: string) => {
    const record = followUps.find(item => item.id === id);
    setRescheduleForm({ new_date: new Date(), reason: '' });
    setRescheduleTarget(record ?? null);
  };

  const handleRescheduleSubmit = async () => {
    if (!rescheduleTarget) return;
    if (!rescheduleForm.reason.trim()) {
      showSnackbar(text('请填写重新安排的原因', 'Enter a reason for rescheduling.'), 'warning');
      return;
    }
    if (!rescheduleForm.new_date || Number.isNaN(rescheduleForm.new_date.getTime())) {
      showSnackbar(text('请选择有效的随访日期', 'Select a valid follow-up date.'), 'warning');
      return;
    }
    try {
      setSubmitting(true);
      await apiService.rescheduleFollowUp(rescheduleTarget.id, {
        new_date: rescheduleForm.new_date.toISOString(),
        reason: rescheduleForm.reason.trim()
      });
      setRescheduleTarget(null);
      showSnackbar(text('随访已重新安排', 'Follow-up rescheduled.'), 'success');
      await loadFollowUps();
    } catch (err) {
      showSnackbar(apiErrorMessage(err, text('操作失败', 'Action failed.')), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const submitDisposition = async () => {
    if (!disposition || !dispositionReason.trim()) {
      showSnackbar(text('请填写原因', 'Enter a reason.'), 'warning');
      return;
    }
    try {
      setSubmitting(true);
      const payload = { reason: dispositionReason.trim() };
      if (disposition.kind === 'overdue') await apiService.markFollowUpOverdue(disposition.id, payload);
      else if (disposition.kind === 'lost') await apiService.markFollowUpLost(disposition.id, payload);
      else await apiService.restoreFollowUpLost(disposition.id, payload);
      setDisposition(null);
      showSnackbar(
        disposition.kind === 'overdue' ? text('随访已标记为逾期', 'Follow-up marked overdue.')
          : disposition.kind === 'lost' ? text('随访已认定为失访', 'Follow-up marked as lost to follow-up.') : text('失访随访已恢复为待填写', 'Follow-up restored to awaiting completion.'),
        'success');
      await loadFollowUps();
    } catch (err) {
      showSnackbar(apiErrorMessage(err, text('操作失败', 'Action failed.')), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // 关闭提示消息
  const handleCloseSnackbar = () => {
    setSnackbar(prev => ({ ...prev, open: false }));
  };

  const handlePatientChange = (patient: PatientOption | null) => {
    updateQuery({ page: undefined, patientId: patient?.id, sourceAlertId: undefined });
  };

  const changeCreatePatient = (patient: PatientOption | null) => {
    const patientId = patient?.id ?? '';
    if (patientId === createForm.patient_id || createSourceAlertId) return;
    const replacing = !!createForm.patient_id;
    createExit.requestChange(() => {
      setCreatePatient(patient);
      setCreateForm(previous => replacing
        ? { patient_id: patientId, follow_up_type: 'phone', scheduled_date: new Date(), description: '' }
        : { ...previous, patient_id: patientId });
      setCreateEdited(true);
      setCreateError(null);
    }, replacing && createEdited);
  };

  const handleCreateFormChange = (field: 'follow_up_type' | 'description', value: string) => {
    setCreateEdited(true);
    setCreateForm(prev => ({ ...prev, [field]: value }));
    if (createError) {
      setCreateError(null);
    }
  };


  return (
    <Box>
      {back && <Button component={Link} to={back.to} state={back.state}>
        {back.state.taskPosition.queue === 'monitoring' ? text('返回监测队列','Back to monitoring') : back.home ? text('返回工作台','Back to dashboard') : text('返回任务中心','Back to tasks')}
      </Button>}
      {currentUser && selectedPatientId !== ALL_PATIENTS && <PatientJourneyBar actor={currentUser}
        patient={directoryPatient ?? {id: selectedPatientId, name: ''}} current="visits" />}
      <WorkspaceHeading title={text('随访管理', 'Follow-up management')} />
      {currentUser && (currentUser.role === 'doctor' || currentUser.role === 'health_manager') && selectedPatientId === ALL_PATIENTS && (
        <Box sx={{ mb: 1.5 }}>
          <TaskCategoryTabs
            basePath={currentUser.role === 'health_manager' ? '/app/health-manager' : '/app/doctor'}
            activeKey={filters.status === 'in_review' ? 'in_review' : filters.status === 'overdue' ? 'overdue' : 'followups'}
            resetKey={filters.status ?? ''}
          />
        </Box>
      )}
      {scoped.loading && <Typography role="status">{text('正在核对患者范围…', 'Checking patient access…')}</Typography>}
      {!!scoped.error && <Alert severity="warning" action={<Button onClick={scoped.reload}>{text('重试', 'Retry')}</Button>}>
        {text('无法核对当前患者，请重试或重新选择患者。','Unable to verify this patient. Retry or select another patient.')}
      </Alert>}
      {statusCounts && Object.keys(statusCounts).length > 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          {text('当前范围统计：', 'Current scope: ')}
          {['in_review', 'overdue', 'lost'].map(status => statusCounts[status] ? ` ${followupLabel(getFollowUpStatusInfo(status).label)} ${statusCounts[status]}` : '').filter(Boolean).join(' ·') || text(' 无逾期/失访/待审阅随访', ' No overdue, lost, or awaiting-review follow-ups')}
        </Typography>
      )}
      <Divider sx={{ mb: 2 }} />
      {sourceAlertId && <Alert sx={{ mb: 2 }} severity={error ? 'warning' : 'info'}
        action={<Button size="small" onClick={() => updateQuery({ sourceAlertId: undefined, page: undefined })}>
          {text('取消预警筛选', 'Clear alert filter')}
        </Button>}>
        {error ? text('暂时无法核对来源预警和关联随访。', 'Could not verify the source alert and its follow-ups.')
          : loading ? text('正在核对来源预警和关联随访。', 'Checking the source alert and its follow-ups.')
          : text('当前显示此预警的随访。新建随访时将同时保存来源预警。', 'Showing follow-ups linked to this alert. New follow-ups will record the source alert.')}
      </Alert>}

      {currentUser && <PatientSelect size="small" sx={{ width: { xs: '100%', sm: 350 }, mb: 2 }}
        role={currentUser.role} actorId={currentUser.id} label={text('患者范围（默认全部）', 'Patient scope (all by default)')}
        value={selectedPatientId === ALL_PATIENTS ? undefined : directoryPatient ?? { id: selectedPatientId, name: selectedPatientId }}
        onChange={handlePatientChange} />}
      <Stack direction="row" alignItems="center" useFlexGap flexWrap="wrap" gap={0.5} sx={{ mb: 1, '& button': { minHeight: 44 } }}>
        <Typography variant="subtitle2">{text('随访安排', 'Visit schedule')}</Typography>
        <Button aria-pressed={selectedDay === today} variant={selectedDay === today ? 'contained' : 'text'} onClick={() => { const day = formatAppDate(new Date(), 'yyyy-MM-dd'); applyFilters({ ...filters, start_date: day, end_date: day }); }}>{text('今日安排', 'Today')}</Button>
      </Stack>
      <VisitDayPicker day={selectedDay}
        onDay={day => applyFilters({ ...filters, start_date:day, end_date:day })} />
      <Stack component="div" role="group" aria-label={text('随访状态筛选', 'Follow-up status filters')} direction="row" alignItems="center" flexWrap="wrap" useFlexGap gap={0.5} sx={{ mb: 2,
        '& button':{minHeight:44, maxWidth:'100%', whiteSpace:'normal', overflowWrap:'normal', wordBreak:'normal'},
        '& button[aria-pressed="true"]': { bgcolor: 'primary.main', color: 'primary.contrastText', fontWeight: 700 } }}>
        <Typography variant="body2" color="text.secondary" sx={{whiteSpace:'nowrap', flexShrink:0}}>{text('状态', 'Status')}</Typography>
        <Button aria-pressed={Boolean(filters.pendingQueue)} onClick={() => applyFilters({ ...filters, pendingQueue: true, status: undefined })}>{text('随访待办', 'Pending visits')}</Button>
        <Button aria-pressed={!hasFilters} onClick={() => applyFilters({})}>{text('全部随访', 'All follow-ups')}</Button>
        <Button aria-pressed={filters.status === 'pending_schedule'} onClick={() => applyFilters({ ...filters, status: 'pending_schedule' })}>{text('待安排', 'Needs scheduling')}</Button>
        <Button aria-pressed={filters.status === 'awaiting_fill'} onClick={() => applyFilters({ ...filters, status: 'awaiting_fill' })}>{text('待填写', 'Awaiting completion')}</Button>
        <Button aria-pressed={filters.status === 'in_review'} onClick={() => applyFilters({ ...filters, status: 'in_review' })}>{text('待医护审阅', 'Awaiting clinical review')}</Button>
        <Button aria-pressed={filters.status === 'overdue'} onClick={() => applyFilters({ ...filters, status: 'overdue' })}>{text('已逾期', 'Overdue')}</Button>
        <Button aria-pressed={filters.status === 'lost'} onClick={() => applyFilters({ ...filters, status: 'lost' })}>{text('已失访', 'Lost to follow-up')}</Button>
      </Stack>

      {(filters.start_date || filters.end_date || filters.status) && <Stack direction="row" gap={1} flexWrap="wrap" mb={1}>
        {(filters.start_date || filters.end_date) && <Button onClick={() => applyFilters({...filters, start_date:undefined, end_date:undefined})}>
          {text('清除日期', 'Clear dates')}
        </Button>}
        {filters.status && <Button onClick={() => applyFilters({...filters, status:undefined})}>
          {text('清除状态','Clear status')} · {followupLabel(getFollowUpStatusInfo(filters.status).label)}
        </Button>}
      </Stack>}
      <FollowUpList
        actorId={currentUser?.id}
        records={followUps}
        loading={loading}
        error={error || undefined}
        totalCount={total}
        page={page}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={changePageSize}
        onAdd={canCreate ? handleAddFollowUp : undefined}
        onEdit={handleEditFollowUp}
        onView={setDetailsId}
        onReEvaluate={setReEvaluateId}
        canReEvaluate={record => canReEvaluateFollowUp(record, currentUser)}
        onComplete={handleCompleteFollowUp}
        onReview={setReviewId}
        canReview={record => canReviewFollowUp(record, currentUser)}
        onCancel={handleCancelFollowUp}
        onReschedule={handleRescheduleFollowUp}
        onMarkOverdue={id => { setDispositionReason(''); setDisposition({ id, kind: 'overdue' }); }}
        onMarkLost={id => { setDispositionReason(''); setDisposition({ id, kind: 'lost' }); }}
        onRestoreLost={id => { setDispositionReason(''); setDisposition({ id, kind: 'restore' }); }}
        onFilterChange={applyFilters}
        onRefresh={loadFollowUps}
        currentFilters={filters}
      />

      <FollowUpDetailsDialog
        expectedPatientId={selectedPatientId === ALL_PATIENTS ? undefined : selectedPatientId}
        followUpId={detailsId}
        actor={currentUser ? { id: currentUser.id, role: currentUser.role } : null}
        onClose={() => { setDetailsId(null); clearLinkedFollowUp(); }}
        onOpen={setDetailsId}
        onHandoff={() => { void loadFollowUps(); }}
        onReEvaluate={id => { setDetailsId(null); setReEvaluateId(id); }}
      />
      <FollowUpReEvaluateDialog
        followUpId={reEvaluateId}
        actor={currentUser ? { id: currentUser.id, role: currentUser.role } : null}
        onClose={() => setReEvaluateId(null)}
        onCreated={async record => { setReEvaluateId(null); setDetailsId(record.id); showSnackbar(text('复评节点已创建', 'Reassessment follow-up created.'), 'success'); await loadFollowUps(); }}
      />

      <FollowUpManualEntryDialog
        followUpId={manualEntryId}
        onClose={() => setManualEntryId(null)}
        onSaved={async () => { setManualEntryId(null); showSnackbar(text(manualEntryText.success, 'Manual entry submitted and awaiting review.'), 'success'); await loadFollowUps(); }}
      />

      <FollowUpReviewDialog
        expectedPatientId={selectedPatientId === ALL_PATIENTS ? undefined : selectedPatientId}
        key={reviewId}
        followUpId={reviewId}
        actor={currentUser ? { id: currentUser.id, role: currentUser.role } : null}
        onClose={() => { setReviewId(null); clearLinkedFollowUp(); }}
        onReviewed={async () => { setReviewId(null); clearLinkedFollowUp(); showSnackbar(text('审阅结果已保存', 'Review saved.'), 'success'); await loadFollowUps(); }}
      />
      <Dialog open={!!disposition} onClose={() => setDisposition(null)} fullWidth maxWidth="sm">
        <DialogTitle>
          {disposition?.kind === 'lost' ? text('认定失访', 'Mark lost to follow-up')
            : disposition?.kind === 'restore' ? text('恢复失访随访', 'Restore lost follow-up') : text('标记逾期', 'Mark overdue')}
        </DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {disposition?.kind === 'lost'
              ? text('只有已经逾期的随访可以认定失访。认定后不能再复评，但可人工恢复。当前也会在计划时间过后 30 天且已提醒至少 3 次时自动认定。', 'Only overdue follow-ups can be marked as lost. They cannot be reassessed after this action, but can be restored manually. The current rule also marks a visit lost 30 days after the scheduled time once 3 reminders have been sent.')
              : disposition?.kind === 'restore'
                ? text('恢复后随访回到待填写状态，可继续补填或催办；若患者继续无响应，将按后台规则再次进入逾期/失访流转。', 'Restored follow-ups return to awaiting completion and can be completed or reminded. If the patient remains unresponsive, backend rules may mark them overdue or lost again.')
                : text('用于仍待填写、且医护确认已经超过应访时间的随访。当前也会在计划时间过后 1 天自动标记逾期。', 'Use for follow-ups awaiting completion that clinicians confirm are past due. The current rule also marks a visit overdue one day after the scheduled time.')}
          </Typography>
          <TextField fullWidth required label={text('原因（入审计）', 'Reason (recorded in audit log)')} value={dispositionReason} onChange={event => setDispositionReason(event.target.value)} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDisposition(null)}>{text('取消', 'Cancel')}</Button>
          <Button variant="contained" disabled={submitting || !dispositionReason.trim()} onClick={submitDisposition}>{text('确认', 'Confirm')}</Button>
        </DialogActions>
      </Dialog>

      {/* 新建随访对话框：对齐后端 FollowUpRecordCreate（第二代）必填字段 */}
      {createExit.prompt}
      <Dialog
        open={createOpen}
        sx={formDialogSx}
        onClose={createExit.requestClose}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>{text('新建随访', 'New follow-up')}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2} sx={{ mt: 1 }}>
            {currentUser && <PatientSelect fullWidth required error={!!createError && !createForm.patient_id}
              role={currentUser.role} actorId={currentUser.id} label={text('患者', 'Patient')} disabled={submitting || !!createSourceAlertId}
              value={createForm.patient_id ? createPatient ?? { id: createForm.patient_id, name: createForm.patient_id } : undefined}
              onChange={changeCreatePatient} />}
            {createForm.patient_id && <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {text('患者编号：', 'Patient ID: ')}{createForm.patient_id}
            </Typography>}
            {createSourceAlertId && <Typography variant="body2" color="text.secondary">
              {text('来源预警', 'Source alert')} · {createSourceAlertId}
            </Typography>}

            <FormControl fullWidth required>
              <InputLabel id="create-followup-type-label">{text('随访类型', 'Follow-up type')}</InputLabel>
              <Select
                labelId="create-followup-type-label"
                value={createForm.follow_up_type}
                label={text('随访类型', 'Follow-up type')}
                onChange={(e) => handleCreateFormChange('follow_up_type', e.target.value)}
                disabled={submitting}
              >
                {followUpTypes.map(type => (
                  <MenuItem key={type.value} value={type.value}>{followupLabel(type.label)}</MenuItem>
                ))}
              </Select>
            </FormControl>

            <AppPickerProvider>
              <DateTimePicker
                label={text('计划日期', 'Scheduled date')}
                value={createForm.scheduled_date}
                onChange={(date) => {
                  if (date) {
                    setCreateEdited(true);
                    setCreateForm(prev => ({ ...prev, scheduled_date: date }));
                  }
                }}
                disabled={submitting}
                slotProps={{ textField: { fullWidth: true } }}
              />
            </AppPickerProvider>

            <TextField
              fullWidth
              required
              multiline
              rows={3}
              label={text('随访说明', 'Follow-up description')}
              value={createForm.description}
              onChange={(e) => handleCreateFormChange('description', e.target.value)}
              disabled={submitting}
            />

            {createError && <FormHelperText error>{createError}</FormHelperText>}
            {!currentUser?.id && (
              <FormHelperText error>
                {text('未获取到当前医生身份，创建时后端将以登录用户作为随访负责人', 'The current clinician identity is unavailable; the signed-in user will be assigned as the follow-up owner.')}
              </FormHelperText>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={createExit.requestClose} disabled={submitting}>{text('取消', 'Cancel')}</Button>
          <Button
            onClick={handleCreateSubmit}
            variant="contained"
            disabled={submitting || !createForm.patient_id}
          >
            {submitting ? <CircularProgress size={22} /> : text('创建', 'Create')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 编辑随访对话框 */}
      <Dialog
        open={!!editTarget}
        onClose={() => setEditTarget(null)}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>{text('编辑随访', 'Edit follow-up')}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <FormControl fullWidth required>
              <InputLabel id="edit-followup-type-label">{text('随访类型', 'Follow-up type')}</InputLabel>
              <Select
                labelId="edit-followup-type-label"
                value={editForm.follow_up_type}
                label={text('随访类型', 'Follow-up type')}
                onChange={(e) => setEditForm(prev => ({ ...prev, follow_up_type: e.target.value }))}
                disabled={submitting}
              >
                {followUpTypes.map(type => (
                  <MenuItem key={type.value} value={type.value}>{followupLabel(type.label)}</MenuItem>
                ))}
              </Select>
            </FormControl>

            <TextField
              label={text('状态', 'Status')}
              value={followupLabel(getFollowUpStatusInfo(editTarget?.status ?? '').label)}
              InputProps={{ readOnly: true }}
              helperText={text('状态由对应的随访业务操作更新', 'Status changes through the corresponding follow-up action.')}
            />

            <AppPickerProvider>
              <DateTimePicker
                label={text('计划日期', 'Scheduled date')}
                value={editForm.scheduled_date}
                onChange={(date) => {
                  if (date) {
                    setEditForm(prev => ({ ...prev, scheduled_date: date }));
                  }
                }}
                disabled={submitting}
                slotProps={{ textField: { fullWidth: true } }}
              />
            </AppPickerProvider>

            <TextField
              fullWidth
              required
              multiline
              rows={3}
              label={text('随访说明', 'Follow-up description')}
              value={editForm.description}
              onChange={(e) => setEditForm(prev => ({ ...prev, description: e.target.value }))}
              disabled={submitting}
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditTarget(null)} disabled={submitting}>{text('取消', 'Cancel')}</Button>
          <Button onClick={handleEditSubmit} variant="contained" disabled={submitting}>
            {submitting ? <CircularProgress size={22} /> : text('保存', 'Save')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 取消随访对话框：后端要求 cancel_reason 必填 */}
      <Dialog
        open={!!cancelTarget}
        onClose={() => setCancelTarget(null)}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>{text('取消随访', 'Cancel follow-up')}</DialogTitle>
        <DialogContent dividers>
          <TextField
            autoFocus
            fullWidth
            required
            multiline
            rows={2}
            label={text('取消原因', 'Cancellation reason')}
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            disabled={submitting}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCancelTarget(null)} disabled={submitting}>{text('返回', 'Back')}</Button>
          <Button variant="contained" onClick={handleCancelSubmit} color="error" disabled={submitting}>
            {submitting ? <CircularProgress size={22} /> : text('确认取消随访', 'Confirm cancellation')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 重新安排随访对话框：对应后端 RescheduleFollowUpRequest */}
      <Dialog
        open={!!rescheduleTarget}
        onClose={() => setRescheduleTarget(null)}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>{text('重新安排随访', 'Reschedule follow-up')}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <AppPickerProvider>
              <DateTimePicker
                label={text('新的计划日期', 'New scheduled date')}
                value={rescheduleForm.new_date}
                onChange={(date) => {
                  if (date) {
                    setRescheduleForm(prev => ({ ...prev, new_date: date }));
                  }
                }}
                disabled={submitting}
                slotProps={{ textField: { fullWidth: true } }}
              />
            </AppPickerProvider>
            <TextField
              fullWidth
              required
              multiline
              rows={2}
              label={text('原因', 'Reason')}
              value={rescheduleForm.reason}
              onChange={(e) => setRescheduleForm(prev => ({ ...prev, reason: e.target.value }))}
              disabled={submitting}
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRescheduleTarget(null)} disabled={submitting}>{text('取消', 'Cancel')}</Button>
          <Button onClick={handleRescheduleSubmit} variant="contained" disabled={submitting}>
            {submitting ? <CircularProgress size={22} /> : text('确认', 'Confirm')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 提示消息 */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={5000}
        onClose={handleCloseSnackbar}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          onClose={handleCloseSnackbar}
          severity={snackbar.severity}
          variant="filled"
        >
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
};

export default FollowUpManagement;
