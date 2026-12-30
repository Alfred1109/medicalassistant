import { formatAppDate } from '../../utils/dateTime';
import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useInterface } from '../../interface/InterfaceProvider';
import React, { useEffect, useId, useRef, useState } from 'react';
import { usePageBack } from '../../components/Layout/useWorkspaceHistory';
import { useParams, useLocation, useNavigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { RootState } from '../../store';
import { Alert, Box, Button, CircularProgress, Paper, Stack, Typography } from '@mui/material';
import { formIntegrationService, isTrustedFormPlatformFillStatusEvent, submitFillLaunch, EmbedUrlResult, FillTask } from '../../services/formIntegrationService';

import { FORM_FILL_STATUSES, fillTaskStatus, sourceAttentionMessage } from './fillTaskStatus';

type Phase = 'loading' | 'idle' | 'launching' | 'ready' | 'confirming' | 'confirmed' | 'error';

const EXPIRED_SOURCE_STATUSES = ['expired', 'superseded'];

function fillLaunchError(error: unknown): string {
  const detail = (error as { response?: { data?: { detail?: { message?: unknown } } } })?.response?.data?.detail;
  return typeof detail?.message === 'string' ? detail.message : '填报入口暂不可用，请重新核实任务状态后重试。';
}

export function resolveFormFillReturnTo(value: unknown, rolePrefix: string): string {
  const listPath = `/app/${rolePrefix}/form-fill`;
  if (!['doctor', 'health-manager', 'admin'].includes(rolePrefix) || typeof value !== 'string') return listPath;
  try {
    const target = new URL(value, 'https://form-fill.local');
    if (target.origin !== 'https://form-fill.local' || target.pathname !== listPath || target.hash) return listPath;
    const allowed = new Set(['status', 'page', 'pageSize']);
    if (rolePrefix !== 'admin') allowed.add('patientId');
    const patient = target.searchParams.get('patientId');
    if (patient !== null && !/^[\w-]{1,128}$/.test(patient)) return listPath;
    for (const key of target.searchParams.keys()) {
      if (!allowed.has(key) || target.searchParams.getAll(key).length !== 1) return listPath;
    }
    const status = target.searchParams.get('status');
    const page = target.searchParams.get('page');
    const pageSize = target.searchParams.get('pageSize');
    if (status && !FORM_FILL_STATUSES.includes(status)) return listPath;
    if (pageSize && !['10', '20', '50', '100'].includes(pageSize)) return listPath;
    const pageNumber = page ? Number(page) : 0;
    const pageSizeNumber = pageSize ? Number(pageSize) : 20;
    if (page && (!/^\d+$/.test(page) || !Number.isSafeInteger(pageNumber)
        || !Number.isSafeInteger(pageNumber * pageSizeNumber))) return listPath;
    const params = new URLSearchParams();
    if (patient) params.set('patientId', patient);
    if (status) params.set('status', status);
    if (pageNumber > 0) params.set('page', String(pageNumber));
    if (pageSize && pageSize !== '20') params.set('pageSize', pageSize);
    const search = params.toString();
    return `${listPath}${search ? `?${search}` : ''}`;
  } catch {
    return listPath;
  }
}

const FormFillEmbedPage: React.FC = () => {
  const { label: uiLabel, text } = useInterface();
  const { taskId } = useParams<{ taskId: string }>();
  const { returnTo: returnToList } = usePageBack();
  const location = useLocation();
  const role = useSelector((state: RootState) => state.auth.user?.role);
  const rolePrefix = role === 'admin' ? 'admin' : role === 'health_manager' ? 'health-manager' : 'doctor';
  const returnTo = resolveFormFillReturnTo((location.state as { returnTo?: unknown } | null)?.returnTo, rolePrefix);
  const navigate = useNavigate();
  const expectedPatient = location.state?.assessmentPatient;
  const scopedPatient = new URLSearchParams(returnTo.split('?')[1]).get('patientId')
    || (typeof expectedPatient === 'string' ? expectedPatient : null);
  const actorId = useSelector((state: RootState) => state.auth.user?.id);
  const authMode = useSelector((state: RootState) => state.auth.mode);
  const authToken = useSelector((state: RootState) => state.auth.token);
  const [phase, setPhase] = useState<Phase>('loading');
  const [task, setTask] = useState<FillTask | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const sequence = useRef(0);
  const busy = useRef(false);
  const embed = useRef<EmbedUrlResult | null>(null);
  const frameName = `form-fill-${useId()}`;

  useEffect(() => {
    const generation = ++sequence.current;
    busy.current = false;
    embed.current = null;
    setOpened(false);
    setTask(null);
    setMessage(null);
    setPhase('loading');
    if (iframeRef.current) iframeRef.current.src = 'about:blank';
    if (!taskId) {
      setMessage('缺少任务标识');
      setPhase('error');
      return;
    }
    formIntegrationService.getFillTask(taskId).then(loaded => {
      if (sequence.current !== generation) return;
      if (loaded.id !== taskId || (scopedPatient && loaded.patientId !== scopedPatient)) throw new Error('患者或任务不匹配');
      setTask(loaded);
      setPhase(loaded.status === 'confirmed' ? 'confirmed' : 'idle');
    }).catch(() => {
      if (sequence.current !== generation) return;
      setMessage('任务加载失败，请返回任务列表后重试');
      setPhase('error');
    });
    return () => { sequence.current += 1; };
  }, [taskId, actorId, authMode, authToken, scopedPatient]);

  const confirm = React.useCallback(async () => {
    if (!taskId || busy.current) return;
    const generation = sequence.current;
    busy.current = true;
    setPhase('confirming');
    setMessage(null);
    try {
      const result = await formIntegrationService.confirmFillTask(taskId);
      if (generation !== sequence.current) return;
      if (result.id !== taskId || result.patientId !== task?.patientId) throw new Error('患者或任务不匹配');
      setTask(result);
      setPhase(result.status === 'confirmed' ? 'confirmed' : opened ? 'ready' : 'idle');
      if (result.status !== 'confirmed') setMessage('尚未核实到已提交答卷，可以继续填写后再确认');
    } catch {
      if (generation !== sequence.current) return;
      setMessage('提交确认失败，可以保留当前填写页面并稍后重新确认');
      setPhase(opened ? 'ready' : 'idle');
    } finally {
      if (generation === sequence.current) busy.current = false;
    }
  }, [taskId, task, opened]);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (!embed.current || !isTrustedFormPlatformFillStatusEvent(event, iframeRef.current?.contentWindow ?? null, embed.current)) return;
      if (event.data.status === 'submitted') void confirm();
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [confirm]);

  const sourceExpired = Boolean(task?.remoteStatus && EXPIRED_SOURCE_STATUSES.includes(task.remoteStatus));
  const available = task && !sourceExpired && ['session_created', 'waiting_fill'].includes(task.status);
  const launch = async () => {
    if (!taskId || !available || busy.current) return;
    const generation = sequence.current;
    busy.current = true;
    setPhase('launching');
    setMessage(null);
    try {
      const result = await formIntegrationService.launchFillTask(taskId);
      if (generation !== sequence.current) return;
      if (result.taskId !== taskId || result.sessionUuid !== task?.session.sessionUuid || result.allowedOrigin !== window.location.origin || !iframeRef.current) throw new Error('填报会话不匹配');
      embed.current = { taskId, embedUrl: result.mode === 'launch' ? result.action : result.url, sessionUuid: result.sessionUuid, expiresAt: result.expiresAt, allowedOrigin: result.allowedOrigin };
      submitFillLaunch(result, iframeRef.current);
      setOpened(true);
      setPhase('ready');
    } catch (error) {
      if (generation !== sequence.current) return;
      setMessage(fillLaunchError(error));
      setPhase('idle');
      void formIntegrationService.getFillTask(taskId).then(loaded => {
        if (generation === sequence.current && loaded.id === taskId && loaded.patientId === task.patientId) setTask(loaded);
      }).catch(() => undefined);
    } finally {
      if (generation === sequence.current) busy.current = false;
    }
  };

  const needsReview = task?.assessment && (task.assessment.needsReview ||
    (task.status === 'confirmed' && !task.confirmation?.response_id));
  const context = task && <Stack spacing={1}>
    {task.visitName && <Typography sx={{ overflowWrap: 'anywhere' }}>{text('访视：', 'Visit: ')}{task.visitName}</Typography>}
    {task.remoteRefs?.questionnaire_id != null && <Typography sx={{overflowWrap:'anywhere'}}>
      {text('问卷编号', 'Questionnaire ID')} {task.remoteRefs.questionnaire_id}
    </Typography>}
    {task.assessment && (task.sourceAttention || needsReview)
      ? <Alert severity="warning">{text('评估回执待复核，请核对来源答卷。','Check the source response before proceeding.')}</Alert>
      : task.sourceAttention ? <Alert severity="warning">{sourceAttentionMessage(task.sourceAttention, text)}</Alert>
      : task.assessment && task.status === 'confirmed' ? null
      : <Typography>{text('任务状态：', 'Task status: ')}{fillTaskStatus(task.status, text)}</Typography>}
  </Stack>;

  const assessment = task?.assessment;
  const clinicalAssessment = assessment && (role === 'doctor' || role === 'health_manager');
  if (phase === 'confirmed') return <Paper sx={{ p: { xs: 2, sm: 4 }, maxWidth: 720, mx: 'auto', mt: 4 }}>
    <WorkspaceHeading title={clinicalAssessment ? text('评估回执', 'Assessment receipt') : text('问卷填报任务', 'Form filling task')} />
    {clinicalAssessment && task && <Stack spacing={1} mb={1} sx={{overflowWrap:'anywhere'}}>
      <Typography>{assessment.title} · {assessment.purpose === 'initial_assessment' ? text('初评','Initial') : text('复评','Reassessment')}
        {assessment.version && text(' · 版本 ', ' · Version ') + assessment.version}</Typography>
      <Typography>{text('患者编号尾号 ', 'Patient ID ending ')}{task.patientId.slice(-4)}
        {text(' · 项目 ', ' · Project ')}{task.remoteRefs.project_id}{text(' · 受试者 ', ' · Subject ')}{task.remoteRefs.subject_id}</Typography>
      {task.confirmation?.submitted_at && <Typography>{text('提交时间 ', 'Submitted ')}
        {formatAppDate(task.confirmation.submitted_at, 'minute', { assumeUtc:true, invalid:'—' })}</Typography>}
      {task.confirmedAt && <Typography>{text('核实时间 ', 'Verified ')}
        {formatAppDate(task.confirmedAt, 'minute', { assumeUtc:true, invalid:'—' })}</Typography>}
    </Stack>}
    {context}
    {task?.confirmation && <Typography sx={{mt:1, overflowWrap:'anywhere'}}>
      {text('答卷标识', 'Response ID')} {task.confirmation.response_id}
    </Typography>}
    {!task?.sourceAttention && !needsReview && <Alert sx={{mt:2}} severity="success">
      {assessment ? text('评估答卷已核实提交。','Assessment submission verified.') : text('答卷已核实提交，等待医护审阅。', 'Submission verified. Awaiting clinical review.')}
    </Alert>}
    {clinicalAssessment && !task?.sourceAttention && !needsReview && <Button
      sx={{mt:2}} variant="contained" onClick={() => navigate(`/app/${rolePrefix}/form-fill?start=assessment`, { replace:true })}>
      {text('继续评估下一位', 'Assess next patient')}
    </Button>}
    <Button sx={{ mt: 3 }} onClick={() => returnToList(returnTo)}>{uiLabel("返回任务列表")}</Button>
  </Paper>;

  return <Box sx={{ p: 2 }}>
    <Stack spacing={2}>
      <WorkspaceHeading mb={0} title={text('问卷填报任务', 'Form filling task')} />
      {context}
      {message && <Alert severity="warning">{message}</Alert>}
      {(phase === 'loading' || phase === 'launching' || phase === 'confirming') && <CircularProgress size={24} />}
      {sourceExpired ? <Alert severity="info">{uiLabel('来源问卷会话已失效。请返回任务列表，为同一患者新建填报任务。')}</Alert>
        : task && !available && <Alert severity="info">{text('可以返回任务列表核查。', 'Return to the task list to review it.')}</Alert>}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} flexWrap="wrap">
        {available && <Button variant="contained" disabled={busy.current} onClick={launch}>打开或继续填写</Button>}
        {task && !sourceExpired && <Button disabled={busy.current} onClick={confirm}>核实提交状态</Button>}
        <Button onClick={() => returnToList(returnTo)}>{uiLabel(sourceExpired ? '返回任务列表新建' : '返回任务列表')}</Button>
      </Stack>
    </Stack>
    {!sourceExpired && (available || opened) && <Box sx={{ mt: 2, display: opened ? 'block' : 'none', height: '72vh', border: '1px solid', borderColor: 'divider' }}>
      <iframe key={`${actorId}-${taskId}`} ref={iframeRef} name={frameName} title="问卷填报表单" style={{ width: '100%', height: '100%', border: 'none' }} sandbox="allow-forms allow-scripts allow-same-origin allow-popups" />
    </Box>}
  </Box>;
};
export default FormFillEmbedPage;
