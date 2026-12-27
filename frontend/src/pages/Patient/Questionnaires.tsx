import DemoForms from './DemoForms';
import { QuizOutlined, ChevronRight, RefreshOutlined, ArrowBackOutlined } from '@mui/icons-material';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Card, CardContent, Chip, CircularProgress, Container, Stack, Typography } from '@mui/material';
import { useSelector } from 'react-redux';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { API_BASE_URL } from '../../config/api';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { formIntegrationService, type PatientSelfTask } from '../../services/formIntegrationService';
import { apiErrorMessage } from '../../services/patientErrors';
import type { RootState } from '../../store';
import { formatAppDate } from '../../utils/dateTime';
import { patientQuestionnairePath, patientQuestionnaireStatus, patientQuestionnaireTitle, patientSelfBridgeUrl,
  validQuestionnaireTaskId } from '../../utils/patientSelfQuestionnaire';
import { useInterface } from '../../interface/InterfaceProvider';

const PAGE_SIZE = 20;

function TaskInfo({ task }: { task: PatientSelfTask }) {
  const { text } = useInterface();
  const englishStatus: Record<string, string> = {
    pending_plan_publication: 'Awaiting plan publication', assigned: 'Assigned', active: 'In progress',
    submitted: 'Submitted · awaiting care team review', confirmed: 'Confirmed', revoking: 'Cancelling',
    revoked: 'Cancelled', cancelled: 'Cancelled', revoke_failed: 'Cancellation pending', expired: 'Expired',
  };
  return <Stack spacing={1}>
    <Typography variant="h6">{patientQuestionnaireTitle(task)}</Typography>
    <Stack direction="row" alignItems="center" spacing={1} flexWrap="wrap" useFlexGap>
      <Chip size="small" label={text(patientQuestionnaireStatus[task.status] || task.status, englishStatus[task.status] || task.status)} />
      {task.submittedAt && <Typography variant="body2" color="text.secondary">
        {text('提交时间', 'Submitted')} {formatAppDate(task.submittedAt, 'minute')}
      </Typography>}
      {task.createdAt && !task.submittedAt && <Typography variant="body2" color="text.secondary">
        {text('分配时间', 'Assigned')} {formatAppDate(task.createdAt, 'minute')}
      </Typography>}
    </Stack>
  </Stack>;
}

function QuestionnaireList() {
  const { text } = useInterface();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawPage = Number(searchParams.get('page'));
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 0;
  const load = useCallback(async (signal: AbortSignal) => {
    const skip = page * PAGE_SIZE;
    const result = await formIntegrationService.listPatientSelfTasks(skip, PAGE_SIZE, signal);
    if (!Array.isArray(result?.items) || !Number.isSafeInteger(result.total) || result.total < 0 ||
        result.skip !== skip || result.limit !== PAGE_SIZE || result.items.length > PAGE_SIZE ||
        result.items.some(task => !validQuestionnaireTaskId(task.id) || !task.remoteRefs || typeof task.status !== 'string')) {
      throw new Error('问卷任务列表格式异常。');
    }
    return result;
  }, [page]);
  const { data, error, loading, reload } = useAsyncResource(load);
  return <Stack spacing={2} sx={{ maxWidth: '48rem' }}>
    {loading && <CircularProgress size={24} aria-label={text('正在读取问卷', 'Loading questionnaires')} />}
    {!!error && <Alert severity="error" action={<Button onClick={reload}>{text('重试', 'Retry')}</Button>}>
      {apiErrorMessage(error, text('无法读取本人问卷任务。', 'Could not load your questionnaire tasks.'))}
    </Alert>}
    {data && data.items.length === 0 && <Alert severity="info">{page ? text('当前页暂无问卷任务。', 'No questionnaire tasks on this page.') : text('医护尚未分配问卷任务。', 'Your care team has not assigned any questionnaire tasks.')}</Alert>}
    {data?.items.map(task => <Card key={task.id} variant="outlined"><CardContent sx={{ display: 'flex', alignItems: 'center', gap: 2,
      '@container workspace (max-width: 30rem)': { flexDirection: 'column', alignItems: 'flex-start' } }}>
      <Box sx={{ flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' }}><TaskInfo task={task} /></Box>
      <Button variant="outlined" endIcon={<ChevronRight />} component={Link} sx={{ minHeight:44, flexShrink:0 }} to={`${patientQuestionnairePath}/${task.id}?page=${page}`}>{text('查看任务', 'View task')}</Button>
    </CardContent></Card>)}
    {(page > 0 || (data && data.total > PAGE_SIZE)) && <Stack direction="row" spacing={2} alignItems="center">
      <Button onClick={() => setSearchParams(page > 1 ? { page: String(page - 1) } : {})} disabled={loading || page === 0}>{text('上一页', 'Previous')}</Button>
      <Typography variant="body2">{text(`第 ${page + 1} 页`, `Page ${page + 1}`)}</Typography>
      <Button onClick={() => setSearchParams({ page: String(page + 1) })} disabled={loading || !data || (page + 1) * PAGE_SIZE >= data.total}>{text('下一页', 'Next')}</Button>
    </Stack>}
  </Stack>;
}

function QuestionnaireDetail({ taskId }: { taskId: string }) {
  const { text } = useInterface();
  const [searchParams] = useSearchParams();
  const rawPage = Number(searchParams.get('page'));
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 0;
  const [launching, setLaunching] = useState(false);
  const [opened, setOpened] = useState(false);
  const [launchError, setLaunchError] = useState('');
  const activeLaunch = useRef<AbortController | null>(null);
  const load = useCallback(async (signal: AbortSignal) => {
    const task = await formIntegrationService.getPatientSelfTask(taskId, signal);
    if (task?.id !== taskId || !task.remoteRefs || typeof task.status !== 'string') throw new Error('问卷响应与当前任务不匹配。');
    return task;
  }, [taskId]);
  const { data, error, loading, reload } = useAsyncResource(load);
  useEffect(() => () => activeLaunch.current?.abort(), []);
  useEffect(() => {
    if (!opened) return;
    const onVisible = () => { if (document.visibilityState === 'visible') reload(); };
    window.addEventListener('focus', reload);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', reload);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [opened, reload]);

  const canLaunch = data && (data.status === 'assigned' || data.status === 'active');
  const launch = async () => {
    if (!canLaunch || activeLaunch.current) return;
    const tab = window.open('about:blank', '_blank');
    if (!tab) { setLaunchError(text('浏览器拦截了新标签页，请允许本站弹出窗口后重试。', 'The browser blocked the new tab. Allow pop-ups for this site and try again.')); return; }
    tab.opener = null;
    const controller = new AbortController();
    activeLaunch.current = controller;
    setLaunching(true);
    setLaunchError('');
    try {
      const result = await formIntegrationService.launchPatientSelfTask(taskId, controller.signal);
      const url = patientSelfBridgeUrl(result, taskId, window.location.origin, API_BASE_URL);
      if (controller.signal.aborted || tab.closed) { tab.close(); return; }
      tab.location.replace(url.href);
      setOpened(true);
    } catch (failure) {
      tab.close();
      if (!controller.signal.aborted) setLaunchError(apiErrorMessage(failure, text('暂时无法打开问卷。', 'The questionnaire cannot be opened right now.')));
    } finally {
      activeLaunch.current = null;
      if (!controller.signal.aborted) setLaunching(false);
    }
  };

  return <Stack spacing={2} alignItems="flex-start" sx={{ maxWidth: 720, width: '100%' }}>
    <Button startIcon={<ArrowBackOutlined />} component={Link} to={page ? `${patientQuestionnairePath}?page=${page}` : patientQuestionnairePath}>{text('返回我的问卷', 'Back to my questionnaires')}</Button>
    {loading && <CircularProgress size={24} aria-label={text('正在读取问卷任务', 'Loading questionnaire task')} />}
    {!!error && <Alert severity="error" action={<Button onClick={reload}>{text('重试', 'Retry')}</Button>}>
      {apiErrorMessage(error, text('无法读取这项问卷任务。', 'Could not load this questionnaire task.'))}
    </Alert>}
    {data && <TaskInfo task={data} />}
    {launchError && <Alert severity="error">{launchError}</Alert>}
    {opened && canLaunch && <Alert severity="info">{text('已在新标签页打开问卷。提交后返回这里查看状态。', 'The questionnaire opened in a new tab. Return here after submitting to check its status.')}</Alert>}
    <Stack direction="row" spacing={2} useFlexGap sx={{ width: '100%', flexWrap: 'wrap',
      '@container workspace (max-width: 28rem)': { flexDirection: 'column', alignItems: 'stretch', '& > .MuiButton-root': { width: '100%' } },
    }}>
      {canLaunch && <Button variant="contained" disabled={launching} onClick={() => void launch()}>
        {launching ? text('正在打开', 'Opening...') : data.status === 'active' ? text('继续填写', 'Continue') : text('开始填写', 'Start')}
      </Button>}
      {data && <Button startIcon={<RefreshOutlined />} onClick={reload} disabled={launching}>{text('刷新提交状态', 'Refresh submission status')}</Button>}
    </Stack>
  </Stack>;
}

export default function Questionnaires() {
  const { text } = useInterface();
  const actor = useSelector((state: RootState) => state.auth.user);
  const mode = useSelector((state: RootState) => state.auth.mode);
  const { taskId } = useParams();
  return <Container maxWidth="md"><Stack spacing={2}>
    <Typography variant="h5" component="h1" sx={theme => ({ display:'flex', alignItems:'center', gap:1,
      [theme.breakpoints.down('md')]: { position:'absolute', width:'1px', height:'1px', padding:0, margin:'-1px',
        overflow:'hidden', clip:'rect(0, 0, 0, 0)', whiteSpace:'nowrap', border:0 },
    })}><QuizOutlined color="primary" />{text('我的问卷', 'My questionnaires')}</Typography>
    {import.meta.env.DEV && import.meta.env.VITE_DEMO_JOURNEY === "true" && !taskId ? <DemoForms key={actor?.id} /> : mode !== 'oidc' ? <Alert severity="info">{text('请使用患者本人的 MedVault 账号登录后填写问卷。', 'Sign in with the patient’s own MedVault account to complete questionnaires.')}</Alert> :
      taskId ? validQuestionnaireTaskId(taskId) ? <QuestionnaireDetail key={`${actor?.id}:${taskId}`} taskId={taskId.toLowerCase()} />
        : <Alert severity="error" action={<Button component={Link} to={patientQuestionnairePath}>{text('返回问卷', 'Back to questionnaires')}</Button>}>{text('问卷任务标识无效。', 'Invalid questionnaire task ID.')}</Alert>
      : <QuestionnaireList key={actor?.id} />}
  </Stack></Container>;
}
