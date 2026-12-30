import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Checkbox, FormControlLabel, Paper, Stack, Typography } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import httpClient from '../../services/httpClient';

const path = '/integrations/forms/change-sync/reconciliation';

interface Difference {
  task_id?: string | null;
  response_id: number;
  reason: string;
  local_revision?: number | null;
  source_revision?: number | null;
  local_status?: string | null;
  source_status?: string | null;
}

interface DifferencePage {
  items: Difference[];
  next_offset: number | null;
}

interface Run {
  run_id: string;
  status: 'source_scan' | 'local_scan' | 'ready' | 'applied' | 'stale';
  counts: Record<string, number>;
  differences: Difference[];
}

function DifferenceDetails({ runId, reasons }: { runId: string; reasons: Record<string, string> }) {
  const { text } = useInterface();
  const [offset, setOffset] = useState<number | null>(null);
  const [page, setPage] = useState<DifferencePage | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (offset === null) return;
    const controller = new AbortController();
    setFailed(false);
    setPage(null);
    httpClient.get<DifferencePage>(path + '/' + runId + '/differences', {
      params: { offset, limit: 50 }, signal: controller.signal,
    }).then(({ data }) => {
      if (!controller.signal.aborted) setPage(data);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [runId, offset]);

  if (offset === null) return <Button sx={{ alignSelf: 'start' }} onClick={() => setOffset(0)}>
    {text('查看差异明细', 'View differences')}
  </Button>;
  return <Stack spacing={1}>
    {failed && <Alert severity="error">{text('差异明细读取失败，请重新打开。', 'Could not load differences. Close and reopen.')}</Alert>}
    {page?.items.map(d => <Typography variant="body2" key={[d.task_id, d.response_id, d.reason].join('-')}>
      {text('答卷', 'Response')} {d.response_id} · {reasons[d.reason] || d.reason}
      {d.task_id && ' · ' + text('任务', 'Task') + ' ' + d.task_id}
      {(d.local_revision != null || d.source_revision != null) &&
        ' · ' + text('本地修订', 'Local revision') + ' ' + (d.local_revision ?? '—') +
        ' / ' + text('来源修订', 'Source revision') + ' ' + (d.source_revision ?? '—')}
      {d.reason === 'status_changed' &&
        ' · ' + text('本地状态', 'Local status') + ' ' + (d.local_status ?? '—') +
        ' / ' + text('来源状态', 'Source status') + ' ' + (d.source_status ?? '—')}
    </Typography>)}
    <Stack direction="row" spacing={1}>
      {offset > 0 && <Button onClick={() => setOffset(Math.max(offset - 50, 0))}>{text('上一页', 'Previous')}</Button>}
      {page?.next_offset != null && <Button onClick={() => setOffset(page.next_offset)}>{text('下一页', 'Next')}</Button>}
      <Button onClick={() => { setOffset(null); setPage(null); }}>{text('收起明细', 'Hide details')}</Button>
    </Stack>
  </Stack>;
}

export default function AnswerReconciliation({ onApplied, embedded = false }: { onApplied: () => void; embedded?: boolean }) {
  const { text } = useInterface();
  const [run, setRun] = useState<Run | null>(null);
  const [busy, setBusy] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    try {
      const result = await httpClient.get<Run | null>(path, { signal: controller.signal });
      if (!controller.signal.aborted) {
        setRun(result.data);
        setLoaded(true);
        setAcknowledged(false);
      }
    } catch {
      if (!controller.signal.aborted) setError('load');
    } finally {
      if (active.current === controller) { active.current = null; setBusy(false); }
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => { active.current?.abort(); active.current = null; };
  }, [refresh]);

  const execute = async (action: 'start' | 'page' | 'apply') => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    try {
      const target = action === 'start' ? path + '/start' : path + '/' + run!.run_id + '/' + action;
      const result = await httpClient.post<Run>(target,
        action === 'apply' ? { acknowledge_differences: acknowledged } : undefined, { signal: controller.signal });
      if (!controller.signal.aborted) {
        setRun(result.data);
        setAcknowledged(false);
        if (action === 'apply' && result.data.status === 'applied') onApplied();
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        const detail = (failure as { response?: { data?: { detail?: { error?: string; message?: string } } } }).response?.data?.detail;
        if (detail?.error === 'CHANGE_RECONCILIATION_EXPIRED') {
          setRun(current => current && { ...current, status: 'stale' });
          setAcknowledged(false);
        }
        setError(detail?.message || 'load');
      }
    } finally {
      if (active.current === controller) { active.current = null; setBusy(false); }
    }
  };

  const phases = {
    source_scan: text('正在核对来源答卷', 'Checking source responses'),
    local_scan: text('正在核对本地任务', 'Checking local tasks'),
    ready: text('核对完成，等待确认检查点', 'Ready to apply checkpoint'),
    applied: text('已接续增量同步', 'Incremental sync resumed'),
    stale: text('来源或检查点已变化，请重新对账', 'Source or checkpoint changed. Start a new run.'),
  };
  const reasons: Record<string, string> = {
    revision_changed: text('修订不同', 'Revision changed'), status_changed: text('状态不同', 'Status changed'),
    unknown_revision: text('历史修订未知', 'Unknown revision'), missing_source: text('来源缺少答卷', 'Missing at source'),
    reference_mismatch: text('引用不一致', 'References differ'), source_only: text('仅来源有提交记录', 'Source submission without confirmed task'),
  };
  const hasDifferences = !!run && (run.differences.length > 0 || Object.keys(reasons).some(key => run.counts[key] > 0));
  const content = <Stack spacing={1}>
      {!embedded && <Typography variant="h6">{text('历史答卷对账', 'Response reconciliation')}</Typography>}
      {run && <>
        <Typography role="status">{phases[run.status]}</Typography>
        <Typography variant="body2">{text('已核对来源答卷', 'Source responses')} {run.counts.source_rows}
          {' · '}{text('本地任务', 'Local tasks')} {run.counts.local_rows}</Typography>
        {Object.entries(reasons).filter(([key]) => run.counts[key] > 0).map(([key, label]) =>
          <Typography variant="body2" key={key}>{label} · {run.counts[key]}</Typography>)}
        {hasDifferences && ['ready', 'applied'].includes(run.status) &&
          <DifferenceDetails key={run.run_id} runId={run.run_id} reasons={reasons} />}
      </>}
      {error && <Alert severity="error">{error === 'load' ? text('对账请求失败，请刷新状态。', 'Request failed. Refresh the status.') : error}</Alert>}
      {run?.status === 'ready' && hasDifferences &&
        <FormControlLabel control={<Checkbox checked={acknowledged} onChange={e => setAcknowledged(e.target.checked)} />}
          label={text('已核对差异，确认接续同步', 'I reviewed the differences and confirm resuming sync')} />}
      <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
        <Button disabled={busy} onClick={() => void refresh()}>{text('刷新对账状态', 'Refresh reconciliation')}</Button>
        {loaded && (!run || ['applied', 'stale'].includes(run.status)) &&
          <Button disabled={busy} onClick={() => void execute('start')}>{text('开始历史对账', 'Start reconciliation')}</Button>}
        {run && ['source_scan', 'local_scan'].includes(run.status) &&
          <Button disabled={busy} onClick={() => void execute('page')}>{text('核对下一批', 'Check next batch')}</Button>}
        {run?.status === 'ready' && <Button disabled={busy || (hasDifferences && !acknowledged)}
          onClick={() => void execute('apply')}>{text('应用检查点', 'Apply checkpoint')}</Button>}
      </Stack>
    </Stack>;
  return embedded ? content : <Paper component="section" variant="outlined" sx={{ p: 2, mb: 2 }}>{content}</Paper>;
}
