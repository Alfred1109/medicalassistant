import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useInterface } from '../../interface/InterfaceProvider';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { recordTable } from '../../components/common/recordTable';
import httpClient from '../../services/httpClient';
import AdminQuestionnaireFlow from '../../components/Admin/AdminQuestionnaireFlow';
import { formatAppDate } from '../../utils/dateTime';

import AnswerReconciliation from './AnswerReconciliation';

interface Run {
  id: string;
  kind: string;
  project_id: number;
  status: string;
  created?: number | null;
  existing?: number | null;
  error_code?: string | null;
  message?: string;
}

const changePath = '/integrations/forms/change-sync';
const reconciliationSection = 'answer-reconciliation';
const changeStatusPollMs = 15_000;

interface AutomaticChangeStatus {
  enabled: boolean;
  status: 'disabled' | 'waiting_for_cursor' | 'pending' | 'running' | 'succeeded' | 'retrying' | 'attention_required';
  last_attempt_at: string | null;
  last_success_at: string | null;
  failure_code: string | null;
  consecutive_failures: number;
  next_attempt_at: string | null;
}

interface ChangeStatus {
  initialized: boolean;
  last_seq: number | null;
  updated_at: string | null;
  last_page?: { accepted: number; duplicates: number; has_more: boolean } | null;
  automatic?: AutomaticChangeStatus;
}

function changeFailureMessage(code: string | null | undefined, text: ReturnType<typeof useInterface>['text']) {
  switch (code) {
    case 'CURSOR_EXPIRED':
      return text('变更游标已超出保留窗口。请完成历史答卷对账并应用检查点，随后继续同步。', 'The cursor is outside the retention window. Reconcile historical responses and apply the checkpoint to resume sync.');
    case 'CURSOR_CONFLICT':
    case 'CHANGE_SYNC_BUSY':
      return text('同步检查点正由另一操作处理。请稍后刷新状态。', 'Another operation is processing the checkpoint. Refresh in a moment.');
    case 'CURSOR_SOURCE_CHANGED':
    case 'CHANGE_SOURCE_FORBIDDEN':
    case 'FORM_PLATFORM_NOT_CONFIGURED':
      return text('无法校验问卷来源。请核对来源地址、服务配置和授权。', 'The form source could not be verified. Check its URL, service configuration and authorization.');
    case 'INVALID_CURSOR':
    case 'CHANGE_SEQUENCE_CONFLICT':
    case 'CHANGE_SEQUENCE_GAP':
    case 'CHANGE_EVENT_CONFLICT':
    case 'INVALID_CHANGE_PAGE':
    case 'INVALID_CHANGE_EVENT':
      return text('来源变更或检查点校验失败。请让运维核对来源事件和本地检查点。', 'Source events or the checkpoint could not be validated. Ask operations to check both.');
    case 'CURSOR_NOT_INITIALIZED':
      return text('尚未建立来源检查点。请刷新，然后初始化同步。', 'No source checkpoint exists. Refresh, then initialize sync.');
    case 'CHANGE_SYNC_INTERRUPTED':
      return text('上次自动同步中断。请确认后台任务仍在运行。', 'The last automatic sync was interrupted. Check that the background job is running.');
    default:
      return text('本次同步失败。请检查问卷来源和存储服务是否可用，再重试。', 'Sync failed. Check the form source and storage service, then retry.');
  }
}

function ChangeFailureAlert({ code, count, severity }: { code: string | null; count?: number; severity: 'error' | 'warning' }) {
  const { text } = useInterface();
  return <Alert severity={severity} action={code === 'CURSOR_EXPIRED' ?
    <Button color="inherit" size="small" href={'#' + reconciliationSection}>
      {text('前往历史对账', 'Go to reconciliation')}
    </Button> : undefined}
  >
    {changeFailureMessage(code, text)}
    {count != null && count > 1 && ` · ${text('连续失败', 'Consecutive failures')} ${count}`}
  </Alert>;
}

function AutomaticSyncSummary({ automatic }: { automatic: AutomaticChangeStatus }) {
  const { text } = useInterface();
  const phases = {
    disabled: text('自动同步未启用', 'Automatic sync is disabled'),
    waiting_for_cursor: text('自动同步等待初始化检查点', 'Automatic sync is waiting for a checkpoint'),
    pending: text('自动同步等待运行', 'Automatic sync is waiting to run'),
    running: text('正在自动同步', 'Automatic sync is running'),
    succeeded: text('自动同步已完成最近一次检查', 'The last automatic sync check completed'),
    retrying: text('自动同步失败，等待重试', 'Automatic sync failed and will retry'),
    attention_required: text('自动同步需要人工处理', 'Automatic sync needs attention'),
  };
  const failed = automatic.status === 'retrying' || automatic.status === 'attention_required';
  const timestamps = [
    automatic.last_attempt_at && [text('最近尝试', 'Last attempt'), automatic.last_attempt_at],
    automatic.last_success_at && [text('最近成功', 'Last success'), automatic.last_success_at],
    automatic.enabled && automatic.next_attempt_at && [text('下次尝试', 'Next attempt'), automatic.next_attempt_at],
  ];
  return <Stack spacing={0.5}>
    <Typography role="status" variant="body2">{phases[automatic.status]}</Typography>
    {timestamps.map(item => item && (
      <Typography key={item[0]} variant="body2" color="text.secondary">
        {item[0]} {formatAppDate(item[1], 'minute', { empty: '—' })}
      </Typography>
    ))}
    {failed && <ChangeFailureAlert code={automatic.failure_code} count={automatic.consecutive_failures}
      severity={automatic.status === 'attention_required' ? 'error' : 'warning'} />}
  </Stack>;
}

function AnswerChanges() {
  const { text } = useInterface();
  const [status, setStatus] = useState<ChangeStatus | null>(null);
  const [busy, setBusy] = useState(true);
  const [requestError, setRequestError] = useState<{ code: string; checkpointTime: string | null } | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [reconciliationOpen, setReconciliationOpen] = useState(() => window.location.hash === '#' + reconciliationSection);
  const lastCheckpointTime = useRef<string | null>(null);
  const pending = useRef<{ controller: AbortController; background: boolean } | null>(null);

  const run = useCallback(async (action?: 'bootstrap' | 'pull', background = false) => {
    if (pending.current) {
      if (background || !pending.current.background) return;
      pending.current.controller.abort();
    }
    const controller = new AbortController();
    pending.current = { controller, background };
    if (!background) {
      setBusy(true);
      setRequestError(null);
    }
    try {
      if (action) {
        try {
          await httpClient.post(action === 'bootstrap' ? changePath + '/bootstrap' : changePath,
            undefined, { signal: controller.signal });
        } catch (failure) {
          if (controller.signal.aborted) return;
          const code = (failure as { response?: { data?: { detail?: { error?: string } } } }).response?.data?.detail?.error;
          setRequestError({ code: code || 'CHANGE_SYNC_FAILED', checkpointTime: lastCheckpointTime.current });
        }
      }
      const { data } = await httpClient.get<ChangeStatus>(changePath, { signal: controller.signal });
      if (!controller.signal.aborted) {
        lastCheckpointTime.current = data.updated_at;
        setStatus(data);
        setStatusFailed(false);
      }
    } catch {
      if (!controller.signal.aborted) setStatusFailed(true);
    } finally {
      if (pending.current?.controller === controller) {
        pending.current = null;
        if (!background) setBusy(false);
      }
    }
  }, []);

  useEffect(() => {
    void run();
    const refreshVisible = () => {
      if (document.visibilityState === 'visible') void run(undefined, true);
    };
    const timer = window.setInterval(refreshVisible, changeStatusPollMs);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
      pending.current?.controller.abort();
      pending.current = null;
    };
  }, [run]);

  useEffect(() => {
    const openLinkedSection = () => {
      if (window.location.hash === '#' + reconciliationSection) setReconciliationOpen(true);
    };
    const openLinkedClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest(`a[href="#${reconciliationSection}"]`)) setReconciliationOpen(true);
    };
    window.addEventListener('hashchange', openLinkedSection);
    document.addEventListener('click', openLinkedClick);
    return () => { window.removeEventListener('hashchange', openLinkedSection); document.removeEventListener('click', openLinkedClick); };
  }, []);

  const automaticFailure = status?.automatic?.status === 'attention_required' || status?.automatic?.status === 'retrying'
    ? status.automatic.failure_code : null;
  const manualFailure = requestError?.checkpointTime === status?.updated_at ? requestError?.code : null;
  const expired = manualFailure === 'CURSOR_EXPIRED' || automaticFailure === 'CURSOR_EXPIRED';

  return <><Paper component="section" variant="outlined" sx={{ p: 2, mb: 2 }}>
    <Stack spacing={1}>
      <WorkspaceHeading mb={0} title={text('答卷变更同步', 'Response change sync')} />
      {status && <Typography variant="body2" color="text.secondary">
        {status.initialized
          ? text('已建立来源检查点', 'Source checkpoint configured')
          : text('初始化从来源现有的事件窗口开始。历史答卷另行对账。', 'Initialization starts with the available source events. Reconcile older responses separately.')}
        {status.last_seq != null && ` · ${text('末次事件序号', 'Last event')} ${status.last_seq}`}
      </Typography>}
      {status?.last_page && <Typography variant="body2" role="status">
        {text('最近一页新增', 'Added on last page')} {status.last_page.accepted} · {text('已记录', 'Already recorded')} {status.last_page.duplicates}
        {status.last_page.has_more && ` · ${text('还有待同步事件', 'More events are available')}`}
      </Typography>}
      {statusFailed && <Alert severity="warning">
        {text('暂时无法刷新同步状态。请刷新重试。', 'Sync status could not be refreshed. Try again.')}
      </Alert>}
      {status?.automatic && <AutomaticSyncSummary automatic={status.automatic} />}
      {manualFailure && manualFailure !== automaticFailure && <ChangeFailureAlert code={manualFailure} severity="error" />}
      <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
        <Button disabled={busy} onClick={() => void run()}>{text('刷新状态', 'Refresh status')}</Button>
        {status && <Button variant="contained" disabled={busy || expired}
          onClick={() => void run(status.initialized ? 'pull' : 'bootstrap')}>
          {status.initialized ? text('同步下一页', 'Sync next page') : text('初始化同步', 'Initialize sync')}
        </Button>}
      </Stack>
    </Stack>
  </Paper><Accordion id={reconciliationSection} expanded={reconciliationOpen} onChange={(_, open) => setReconciliationOpen(open)} variant="outlined" sx={{ mb: 2 }}>
    <AccordionSummary expandIcon={<ExpandMoreIcon />} aria-controls="reconciliation-content" id="reconciliation-heading">
      <Typography fontWeight={600}>{text('历史答卷对账', 'Historical response reconciliation')}</Typography>
    </AccordionSummary>
    <AccordionDetails><AnswerReconciliation onApplied={() => void run()} /></AccordionDetails>
  </Accordion></>;
}

export default function IntegrationRuns() {
  const { label: uiLabel, text } = useInterface();
  const [runs, setRuns] = useState<Run[]>([]);
  const [summary, setSummary] = useState<Array<{ project_id: number; attempts: number; last_success: Run | null; last_failure: Run | null }>>([]);
  const [error, setError] = useState('');
  const [loadingRuns, setLoadingRuns] = useState(true);

  const load = useCallback(async () => {
    setLoadingRuns(true);
    try {
      const [runsResult, summaryResult] = await Promise.all([
        httpClient.get('/integrations/forms/catalog/runs'),
        httpClient.get('/integrations/forms/catalog/runs/summary'),
      ]);
      setRuns(runsResult.data.runs || []);
      setSummary(summaryResult.data.projects || []);
    } finally { setLoadingRuns(false); }
  }, []);

  useEffect(() => { load().catch(() => setError('同步记录没有加载出来。')); }, [load]);

  return <Box>
    <AnswerChanges />
    <AdminQuestionnaireFlow compact />
    <Typography component="h2" variant="h6" gutterBottom>{uiLabel("同步记录")}</Typography>
    {summary.map(item => <Typography key={item.project_id}>{uiLabel("项目")}{' '}{item.project_id}{uiLabel("：共")}{' '}{item.attempts} {uiLabel("次，最近成功")}{' '}{item.last_success ? '有' : '无'}{uiLabel("，最近失败")}{' '}{item.last_failure?.error_code || '无'}</Typography>)}
    {error && <Alert severity="error" sx={{ mb: 2 }} action={<Button color="inherit" onClick={() => { setError(''); void load().catch(() => setError('同步记录没有加载出来。')); }}>{text('重试', 'Retry')}</Button>}>{error}</Alert>}
    <Box sx={{ display: { xs: 'block', md: 'none' } }}>
      {!error && loadingRuns && <Typography role="status">{text('正在读取同步记录…', 'Loading sync records…')}</Typography>}
      {!error && !loadingRuns && runs.length === 0 && <Paper variant="outlined" sx={{ p: 2 }}>{uiLabel('还没有导入记录。')}</Paper>}
      {runs.map(run => <Paper key={run.id} variant="outlined" sx={{ p: 2, mb: 1, overflowWrap: 'anywhere' }}>
        <Typography fontWeight={600}>{uiLabel('项目')} {run.project_id} · {run.status === 'succeeded' ? uiLabel('成功') : uiLabel('失败')}</Typography>
        <Typography variant="body2">{uiLabel('新增')}: {run.created ?? '—'} · {uiLabel('已存在')}: {run.existing ?? '—'}</Typography>
        <Typography variant="body2">{uiLabel('错误')}: {run.error_code || run.message || '—'}</Typography>
        {run.status === 'failed' && <Button size="small" onClick={async () => {
          setError('');
          try { await httpClient.post(`/integrations/forms/catalog/runs/${run.id}/retry`); await load(); }
          catch { setError('这次重试没有完成。来源目录可能仍不可用。'); }
        }}>{uiLabel('重试')}</Button>}
      </Paper>)}
    </Box>
    <TableContainer tabIndex={0} role="region" aria-label={uiLabel("同步记录")} sx={{ display: { xs: 'none', md: 'block' } }}>
      <Table size="small" sx={recordTable}>
        <TableHead><TableRow>
          <TableCell>{uiLabel("项目")}</TableCell><TableCell>{uiLabel("状态")}</TableCell><TableCell>{uiLabel("新增")}</TableCell><TableCell>{uiLabel("已存在")}</TableCell><TableCell>{uiLabel("错误")}</TableCell><TableCell></TableCell>
        </TableRow></TableHead>
        <TableBody>
          {runs.map(run => <TableRow key={run.id}>
            <TableCell>{run.project_id}</TableCell>
            <TableCell>{run.status === 'succeeded' ? uiLabel("成功") : uiLabel("失败")}</TableCell>
            <TableCell>{run.created ?? '—'}</TableCell>
            <TableCell>{run.existing ?? '—'}</TableCell>
            <TableCell>{run.error_code || run.message || '—'}</TableCell>
            <TableCell>{run.status === 'failed' && <Button size="small" onClick={async () => {
              setError('');
              try { await httpClient.post(`/integrations/forms/catalog/runs/${run.id}/retry`); await load(); }
              catch { setError('这次重试没有完成。来源目录可能仍不可用。'); }
            }}>{uiLabel("重试")}</Button>}</TableCell>
          </TableRow>)}
          {runs.length === 0 && <TableRow><TableCell colSpan={6}>{loadingRuns ? text('正在读取同步记录…', 'Loading sync records…') : error ? text('同步记录暂不可用。', 'Sync records unavailable.') : uiLabel("还没有导入记录。")}</TableCell></TableRow>}
        </TableBody>
      </Table>
    </TableContainer>
  </Box>;
}
