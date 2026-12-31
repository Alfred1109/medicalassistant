import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useInterface } from '../../interface/InterfaceProvider';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Chip,
  Paper, Stack, Switch, Table, TableBody, TableCell, TableContainer, TableHead,
  TableRow, Typography,
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { Link } from 'react-router-dom';
import { recordTable } from '../../components/common/recordTable';
import httpClient from '../../services/httpClient';
import { formCatalog, formCatalogError } from '../../services/formCatalog';
import type { CatalogProject, IntegrationRunItem, ProjectSyncState } from '../../types/formCatalog';
import AdminQuestionnaireFlow from '../../components/Admin/AdminQuestionnaireFlow';
import { formatAppDate } from '../../utils/dateTime';

import AnswerReconciliation from './AnswerReconciliation';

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
      <Typography component="h2" variant="h6">{text('答卷变更同步', 'Response change sync')}</Typography>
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
        <Button size="small" disabled={busy} onClick={() => void run()}>{text('刷新状态', 'Refresh status')}</Button>
        {status && <Button size="small" variant="contained" disabled={busy || expired}
          onClick={() => void run(status.initialized ? 'pull' : 'bootstrap')}>
          {status.initialized ? text('同步下一页', 'Sync next page') : text('初始化同步', 'Initialize sync')}
        </Button>}
      </Stack>
    </Stack>
  </Paper><Accordion id={reconciliationSection} expanded={reconciliationOpen} onChange={(_, open) => setReconciliationOpen(open)} variant="outlined" sx={{ mb: 2 }}>
    <AccordionSummary expandIcon={<ExpandMoreIcon />} aria-controls="reconciliation-content" id="reconciliation-heading">
      <Typography fontWeight={600}>{text('历史答卷对账', 'Historical response reconciliation')}</Typography>
    </AccordionSummary>
    <AccordionDetails id="reconciliation-content"><AnswerReconciliation embedded onApplied={() => void run()} /></AccordionDetails>
  </Accordion></>;
}

function runKindLabel(kind: string, text: ReturnType<typeof useInterface>['text']) {
  if (kind === 'people_import') return text('人员导入', 'People import');
  if (kind === 'forms_sync') return text('问卷同步', 'Forms sync');
  return kind;
}

export default function IntegrationRuns() {
  const { label: uiLabel, text } = useInterface();
  const [runs, setRuns] = useState<IntegrationRunItem[]>([]);
  const [summary, setSummary] = useState<Array<{ project_id: number; attempts: number; last_success: IntegrationRunItem | null; last_failure: IntegrationRunItem | null }>>([]);
  const [projectStates, setProjectStates] = useState<ProjectSyncState[]>([]);
  const [catalogProjects, setCatalogProjects] = useState<CatalogProject[]>([]);
  const [catalogError, setCatalogError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loadingRuns, setLoadingRuns] = useState(true);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [syncingProjectId, setSyncingProjectId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoadingRuns(true);
    try {
      const [runsResult, summaryResult, statesResult, projectsResult] = await Promise.all([
        httpClient.get('/integrations/forms/catalog/runs'),
        httpClient.get('/integrations/forms/catalog/runs/summary'),
        formCatalog.projectSyncStates().catch(() => ({ data: { projects: [] as ProjectSyncState[] } })),
        formCatalog.projects({ limit: 200 }).then(res => ({ items: res.data.data || [], err: '' }))
          .catch(() => ({ items: [] as CatalogProject[], err: '无法读取上游获授权项目列表，当前仅展示已记录项目。' })),
      ]);
      setRuns(runsResult.data.runs || []);
      setSummary(summaryResult.data.projects || []);
      setProjectStates(statesResult.data.projects || []);
      setCatalogProjects(projectsResult.items);
      setCatalogError(projectsResult.err);
    } finally { setLoadingRuns(false); }
  }, []);

  useEffect(() => { load().catch(() => setError(text('同步记录没有加载出来。', 'Could not load sync history.'))); }, [load, text]);

  const latestSucceededByProjectKind = new Map<string, string>();
  for (const run of runs) {
    const key = `${run.project_id}:${run.kind}`;
    if (!latestSucceededByProjectKind.has(key) && run.status === 'succeeded') {
      latestSucceededByProjectKind.set(key, run.finished_at);
    }
  }

  const isSupersededFailure = (run: IntegrationRunItem) => {
    if (run.status !== 'failed') return false;
    const latestSuccessAt = latestSucceededByProjectKind.get(`${run.project_id}:${run.kind}`);
    return !!latestSuccessAt && latestSuccessAt > run.finished_at;
  };

  const handleRetry = async (run: IntegrationRunItem) => {
    if (retryingId) return;
    setRetryingId(run.id);
    setError('');
    setNotice('');
    try {
      const { data } = await formCatalog.retryRun(run.id);
      if (run.kind === 'forms_sync' && data.forms) {
        setNotice(text(
          `项目 #${run.project_id} 问卷同步重试成功：共 ${data.forms.total} 份，新增 ${data.forms.new}，变更 ${data.forms.updated}。`,
          `Project #${run.project_id} forms sync retried: ${data.forms.total} total, ${data.forms.new} new, ${data.forms.updated} updated.`,
        ));
      } else if (data.run) {
        setNotice(text(
          `项目 #${run.project_id} 人员导入重试成功：新增 ${data.run.created ?? 0} 人，已存在 ${data.run.existing ?? 0} 人。`,
          `Project #${run.project_id} people import retried: ${data.run.created ?? 0} created, ${data.run.existing ?? 0} existing.`,
        ));
      } else {
        setNotice(text(`项目 #${run.project_id} 重试已完成。`, `Project #${run.project_id} retry completed.`));
      }
      await load();
    } catch (cause) {
      setError(formCatalogError(cause, text('这次重试没有完成。来源目录可能仍不可用。', 'Retry failed. The source catalog may still be unavailable.')));
    } finally {
      setRetryingId(null);
    }
  };

  const handleSyncProject = async (state: ProjectSyncState) => {
    if (syncingProjectId !== null) return;
    setSyncingProjectId(state.project_id);
    setError('');
    setNotice('');
    try {
      const { data } = await formCatalog.triggerProjectSync(state.project_id, {
        project_name: state.project_name || undefined,
      });
      setNotice(text(
        `项目 #${state.project_id} 同步完成：人员新增 ${data.people?.created ?? 0}、已存在 ${data.people?.existing ?? 0}；问卷共 ${data.forms?.total ?? 0} 份（新增 ${data.forms?.new ?? 0}，变更 ${data.forms?.updated ?? 0}）。`,
        `Project #${state.project_id} synced: ${data.people?.created ?? 0} new / ${data.people?.existing ?? 0} existing people; ${data.forms?.total ?? 0} forms.`,
      ));
      await load();
    } catch (cause) {
      setError(formCatalogError(cause, text('项目同步失败，请稍后重试。', 'Project sync failed. Try again later.')));
    } finally {
      setSyncingProjectId(null);
    }
  };

  const handleToggleAutoSync = async (state: ProjectSyncState, enabled: boolean) => {
    setError('');
    setNotice('');
    try {
      const { data } = await formCatalog.updateProjectSync(state.project_id, {
        auto_sync_enabled: enabled,
        project_name: state.project_name || undefined,
        interval_seconds: state.interval_seconds,
      });
      setProjectStates(current => {
        const exists = current.some(item => item.project_id === state.project_id);
        return exists
          ? current.map(item => item.project_id === state.project_id ? data : item)
          : [...current, data];
      });
      setNotice(enabled
        ? text(`已开启项目 #${state.project_id} 的自动同步（每 ${Math.round(data.interval_seconds / 60)} 分钟）。`, `Enabled auto sync for project #${state.project_id}.`)
        : text(`已关闭项目 #${state.project_id} 的自动同步。`, `Disabled auto sync for project #${state.project_id}.`));
    } catch (cause) {
      setError(formCatalogError(cause, text('更新自动同步开关失败。', 'Failed to update auto sync setting.')));
    }
  };

  // Merge upstream authorized catalog projects with local sync states so every project can be configured here.
  const stateById = new Map(projectStates.map(item => [item.project_id, item]));
  const mergedProjects: ProjectSyncState[] = catalogProjects.map(proj => {
    const existing = stateById.get(proj.project_id);
    if (existing) {
      return { ...existing, project_name: existing.project_name || proj.name };
    }
    return {
      source_origin: '',
      project_id: proj.project_id,
      project_name: proj.name,
      auto_sync_enabled: false,
      interval_seconds: 300,
      status: 'idle',
      last_attempt_at: null,
      last_success_at: null,
      last_people_sync_at: null,
      last_forms_sync_at: null,
      last_people_result: null,
      last_forms_result: null,
      last_error_code: null,
      last_error_message: '',
      consecutive_failures: 0,
      next_attempt_at: null,
      scheduler_enabled: true,
    };
  });
  for (const state of projectStates) {
    if (!mergedProjects.some(item => item.project_id === state.project_id)) {
      mergedProjects.push(state);
    }
  }
  mergedProjects.sort((a, b) => a.project_id - b.project_id);

  return <Box>
    <WorkspaceHeading mb={1} title={uiLabel('同步记录')}>
      <AdminQuestionnaireFlow compact />
    </WorkspaceHeading>

    {error && <Alert severity="error" sx={{ mb: 2 }} action={<Button color="inherit" onClick={() => { setError(''); void load().catch(() => setError(text('同步记录没有加载出来。', 'Could not load sync history.'))); }}>{text('重试', 'Retry')}</Button>}>{error}</Alert>}
    {notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice('')}>{notice}</Alert>}

    <Paper component="section" variant="outlined" sx={{ p: 2, mb: 2 }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1} sx={{ mb: 1 }} flexWrap="wrap" useFlexGap>
        <Box>
          <Typography component="h2" variant="h6">{text('项目同步配置', 'Project sync configuration')}</Typography>
          <Typography variant="body2" color="text.secondary">
            {text('选择要同步进来的项目，开启每 5 分钟自动同步或点击立即同步；完成后点击「管理映射」进入该项目核实人员与问卷用途。',
              'Choose which projects to sync, toggle 5-minute auto sync or sync now, then open Manage mappings.')}
          </Typography>
        </Box>
        <Button size="small" disabled={loadingRuns} onClick={() => { setError(''); void load().catch(() => setError(text('同步记录没有加载出来。', 'Could not load sync history.'))); }}>
          {text('刷新列表', 'Refresh')}
        </Button>
      </Stack>
      {catalogError && <Alert severity="warning" sx={{ mb: 1 }}>{catalogError}</Alert>}
      {!loadingRuns && mergedProjects.length === 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
          {text('当前没有获授权的来源项目。请先在问卷平台将项目授权给本系统。', 'No authorized source projects found.')}
        </Typography>
      )}
      <Stack spacing={1.25}>
        {mergedProjects.map(state => <Box key={state.project_id} sx={{ borderTop: 1, borderColor: 'divider', pt: 1.25, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5 }}>
          <Box sx={{ flex: 1, minWidth: 220 }}>
            <Stack direction="row" alignItems="center" spacing={1} flexWrap="wrap" useFlexGap>
              <Typography fontWeight={600}>{state.project_name || text('项目', 'Project')} #{state.project_id}</Typography>
              <Chip size="small" label={state.status === 'succeeded' ? text('同步正常', 'Healthy') : state.status === 'failed' ? text('同步异常', 'Failed') : state.status === 'running' ? text('同步中', 'Running') : text('待同步', 'Not synced')}
                color={state.status === 'succeeded' ? 'success' : state.status === 'failed' ? 'error' : 'default'} />
              {!state.scheduler_enabled && state.auto_sync_enabled &&
                <Chip size="small" variant="outlined" color="warning" label={text('后台定时器未开启', 'Scheduler disabled')} />}
            </Stack>
            <Typography variant="body2" color="text.secondary">
              {text('人员', 'People')}: {state.last_people_sync_at ? formatAppDate(state.last_people_sync_at, 'minute') : '—'}
              {state.last_people_result ? ` (+${state.last_people_result.created}/${state.last_people_result.existing})` : ''}
              {' · '}
              {text('问卷', 'Forms')}: {state.last_forms_sync_at ? formatAppDate(state.last_forms_sync_at, 'minute') : '—'}
              {state.last_forms_result ? ` (${state.last_forms_result.total})` : ''}
            </Typography>
            {state.status === 'failed' && state.last_error_code &&
              <Typography variant="caption" color="error.main">{state.last_error_message || state.last_error_code}</Typography>}
          </Box>
          <Stack direction="row" alignItems="center" spacing={1} flexWrap="wrap" useFlexGap>
            <Typography variant="body2">{text('自动同步', 'Auto')}</Typography>
            <Switch size="small" checked={state.auto_sync_enabled}
              inputProps={{ 'aria-label': `${text('自动同步项目', 'Auto sync project')} ${state.project_id}` }}
              onChange={(_, checked) => void handleToggleAutoSync(state, checked)} />
            <Button size="small" variant="outlined" disabled={syncingProjectId !== null}
              onClick={() => void handleSyncProject(state)}>
              {syncingProjectId === state.project_id ? text('同步中…', 'Syncing…') : text('立即同步', 'Sync now')}
            </Button>
            <Button size="small" component={Link} to={`/app/admin/patient-links?project=${state.project_id}`}>
              {text('管理映射', 'Manage mappings')}
            </Button>
          </Stack>
        </Box>)}
      </Stack>
    </Paper>

    <AnswerChanges />

    <Paper component="section" variant="outlined" sx={{ p: 2 }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1} sx={{ mb: 1.5 }} flexWrap="wrap" useFlexGap>
        <Typography component="h2" variant="h6">{text('项目导入与同步明细', 'Project import & sync history')}</Typography>
        <Button size="small" disabled={loadingRuns} onClick={() => { setError(''); void load().catch(() => setError(text('同步记录没有加载出来。', 'Could not load sync history.'))); }}>
          {loadingRuns ? text('刷新中…', 'Refreshing…') : text('刷新记录', 'Refresh history')}
        </Button>
      </Stack>

      {summary.length > 0 && <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mb: 1.5 }}>
        {summary.map(item => <Chip key={item.project_id} variant="outlined"
          label={`${text('项目', 'Project')} #${item.project_id} · ${item.attempts} ${text('次', 'runs')} · ${text('最近成功', 'Last ok')}: ${item.last_success ? formatAppDate(item.last_success.finished_at, 'minute') : text('无', 'None')}${item.last_failure ? ` · ${text('最近失败', 'Last fail')}: ${item.last_failure.error_code || text('未知', 'Error')}` : ''}`} />)}
      </Stack>}

      <Box sx={{ display: { xs: 'block', md: 'none' } }}>
        {!error && loadingRuns && <Typography role="status">{text('正在读取同步记录…', 'Loading sync records…')}</Typography>}
        {!error && !loadingRuns && runs.length === 0 && <Typography color="text.secondary">{uiLabel('还没有导入记录。')}</Typography>}
        {runs.map(run => {
          const superseded = isSupersededFailure(run);
          return <Paper key={run.id} variant="outlined" sx={{ p: 1.5, mb: 1, overflowWrap: 'anywhere' }}>
            <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
              <Typography fontWeight={600}>{uiLabel('项目')} #{run.project_id} · {runKindLabel(run.kind, text)}</Typography>
              <Chip size="small" label={run.status === 'succeeded' ? uiLabel('成功') : uiLabel('失败')}
                color={run.status === 'succeeded' ? 'success' : 'error'} />
            </Stack>
            <Typography variant="caption" color="text.secondary">{formatAppDate(run.finished_at, 'minute', { empty: '—' })}</Typography>
            <Typography variant="body2">{uiLabel('新增')}: {run.created ?? '—'} · {uiLabel('已存在')}: {run.existing ?? '—'}</Typography>
            {(run.error_code || run.message) && <Typography variant="body2" color={run.status === 'failed' ? 'error.main' : 'text.secondary'}>{run.message || run.error_code}</Typography>}
            {run.status === 'failed' && <Button size="small" color={superseded ? 'inherit' : 'primary'} disabled={retryingId !== null}
              onClick={() => void handleRetry(run)}>
              {retryingId === run.id ? text('重试中…', 'Retrying…') : superseded ? text('再次重试', 'Retry again') : uiLabel('重试')}
            </Button>}
          </Paper>;
        })}
      </Box>

      <TableContainer tabIndex={0} role="region" aria-label={uiLabel('同步记录')} sx={{ display: { xs: 'none', md: 'block' } }}>
        <Table size="small" sx={recordTable}>
          <TableHead><TableRow>
            <TableCell>{text('时间', 'Time')}</TableCell>
            <TableCell>{uiLabel('项目')}</TableCell>
            <TableCell>{text('类型', 'Type')}</TableCell>
            <TableCell>{uiLabel('状态')}</TableCell>
            <TableCell>{uiLabel('新增')}</TableCell>
            <TableCell>{uiLabel('已存在')}</TableCell>
            <TableCell>{text('说明 / 错误', 'Details')}</TableCell>
            <TableCell></TableCell>
          </TableRow></TableHead>
          <TableBody>
            {runs.map(run => {
              const superseded = isSupersededFailure(run);
              return <TableRow key={run.id}>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatAppDate(run.finished_at, 'minute', { empty: '—' })}</TableCell>
                <TableCell>#{run.project_id}</TableCell>
                <TableCell>{runKindLabel(run.kind, text)}</TableCell>
                <TableCell>
                  <Chip size="small" label={run.status === 'succeeded' ? uiLabel('成功') : uiLabel('失败')}
                    color={run.status === 'succeeded' ? 'success' : 'error'} />
                </TableCell>
                <TableCell>{run.created ?? '—'}</TableCell>
                <TableCell>{run.existing ?? '—'}</TableCell>
                <TableCell>{run.message || run.error_code || '—'}</TableCell>
                <TableCell>{run.status === 'failed' && <Button size="small" color={superseded ? 'inherit' : 'primary'} disabled={retryingId !== null}
                  onClick={() => void handleRetry(run)}>
                  {retryingId === run.id ? text('重试中…', 'Retrying…') : superseded ? text('再次重试', 'Retry again') : uiLabel('重试')}
                </Button>}</TableCell>
              </TableRow>;
            })}
            {runs.length === 0 && <TableRow><TableCell colSpan={8}>{loadingRuns ? text('正在读取同步记录…', 'Loading sync records…') : error ? text('同步记录暂不可用。', 'Sync records unavailable.') : uiLabel('还没有导入记录。')}</TableCell></TableRow>}
          </TableBody>
        </Table>
      </TableContainer>
    </Paper>
  </Box>;
}
