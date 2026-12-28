import { useCallback, useEffect, useRef, useState } from 'react';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Tab, Tabs, TextField, Typography } from '@mui/material';
import { Link } from 'react-router-dom';
import http from '../../services/httpClient';
import { formatAppDate } from '../../utils/dateTime';
import { dataTypeLabelMap } from '../../utils/healthDataTimeline';
import { patientDomainErrorCopy } from '../../services/patientErrors';
import { operationId } from '../../utils/rehabClinicalWorkbench';
import { useInterface } from '../../interface/InterfaceProvider';

import TaskGroupHeader from './TaskGroupHeader';
import type { taskSource } from '../../utils/clinicalTasks';

type Source = ReturnType<typeof taskSource>;
const PAGE_SIZE = 3;

interface TrainingReview {
  id: string; patient_id: string; patient_name?: string; plan_id: string; plan_name: string;
  item_name?: string; performed_at: string;
}
interface MonitoringAlert {
  id: string; patient_id: string; vital_type?: string; test_name?: string; data_type: string;
  value: number | Record<string, number>; unit?: string; recorded_at: string; alert_level: string;
  status: AlertStatus; version: number; resolved_at?: string; resolved_by?: string; resolution_notes?: string;
}
type AlertStatus = 'active' | Disposition;
type Disposition = 'resolved' | 'ignored';
interface WorkItem {
  id: string; patientId: string; planId?: string; patientName?: string; title: string; description: string; to?: string; alert?: MonitoringAlert;
}
type Queue = 'training' | 'alerts';

function alertReading(alert: MonitoringAlert) {
  const value = typeof alert.value === 'number' ? alert.value
    : Object.entries(alert.value).map(([key, number]) =>
        (key === 'systolic' ? '收缩压' : key === 'diastolic' ? '舒张压' : key) + ' ' + number).join(' / ');
  return [value, alert.unit].filter(part => part != null && part !== '').join(' ');
}

function alertTitle(alert: MonitoringAlert) {
  return alert.test_name || dataTypeLabelMap[alert.vital_type || alert.data_type] || alert.vital_type || alert.data_type;
}

async function loadQueue(kind: Queue, page: number, signal: AbortSignal, status: AlertStatus) {
  const skip = page * PAGE_SIZE;
  if (kind === 'training') {
    const {data} = await http.get<{items:TrainingReview[];total:number}>('/rehabilitation/plans/training-review-queue',
      {params:{skip, limit:PAGE_SIZE}, signal});
    if (!Array.isArray(data.items) || !Number.isSafeInteger(data.total) || data.total < data.items.length ||
        data.items.some(row => !row?.patient_id || !row.plan_id || !row.id)) throw Error('Invalid training queue');
    const rows = data.items.map((row): WorkItem => ({
      id: row.id, patientId: row.patient_id, planId: row.plan_id, patientName: row.patient_name || row.patient_id,
      title: row.item_name || row.plan_name,
      description: formatAppDate(row.performed_at, 'minute'),
      to: '/app/rehab-progress?' + new URLSearchParams({patientId:row.patient_id, planId:row.plan_id, feedbackId:row.id}),
    }));
    return {rows, more: skip + rows.length < data.total, total:data.total};
  }
  const {data} = await http.get<MonitoringAlert[]>('/health/alerts/alerts',
    {params:{status, skip, limit:PAGE_SIZE + 1}, signal});
  if (!Array.isArray(data) || data.some(row => !row?.patient_id || !row.id || (row.status && row.status !== status)))
    throw Error('Invalid alert queue');
  const rows = data.slice(0, PAGE_SIZE).map((alert): WorkItem => ({
    id: alert.id, patientId: alert.patient_id, title: alertTitle(alert),
    description: formatAppDate(alert.recorded_at, 'minute', {assumeUtc:true}), alert,
  }));
  return {rows, more:data.length > PAGE_SIZE, total:null};
}

export function useClinicalReviewQueue(kind: Queue, status: AlertStatus = 'active', enabled = true, initialPage = 0) {
  const [page, setPage] = useState(initialPage);
  const resource = useAsyncResource(useCallback((signal: AbortSignal) => loadQueue(kind, page, signal, status), [kind, page, status]), enabled);
  useEffect(() => {
    if (page > 0 && resource.data && !resource.data.rows.length) {
      const total = resource.data.total;
      setPage(total === null ? 0 : Math.max(0, Math.min(page - 1, Math.ceil(total / PAGE_SIZE) - 1)));
    }
  }, [page, resource.data]);
  return {...resource, page, setPage};
}

// Wrap at the patient/action boundary before splitting either label on narrow screens.
export function TaskTitle({ patient, title, preview }: { patient?: string; title: string; preview?: boolean }) {
  if (!patient) return <Typography variant="body2" fontWeight={600}>{title}</Typography>;
  return <Typography variant={preview ? 'body1' : 'body2'} fontWeight={600} sx={{
    '& span': { display: 'inline-block', maxWidth: '100%', textWrap: 'balance', verticalAlign: 'baseline' },
  }}>
    <span>{patient}</span>{' '}
    <Box component="span" sx={preview ? { typography: 'body2', fontWeight: 400 } : undefined}>· {title}</Box>
  </Typography>;
}

export default function ClinicalReviewQueue({kind, basePath, queue, source, preview, emptyMessage, heading = 'h3'}: {
  source: Source;
  heading?: 'h2' | 'h3';
  preview?: boolean;
  emptyMessage?: string;
  kind:Queue; basePath:string; queue:ReturnType<typeof useClinicalReviewQueue>;
}) {
  const {text} = useInterface();
  const {data:result, error, page, setPage, reload} = queue;
  const failed = Boolean(error);
  const [selected, setSelected] = useState<MonitoringAlert | null>(null);
  const [history, setHistory] = useState(false);
  const [receipt, setReceipt] = useState('');
  if (kind === 'training' && result && !result.rows.length && !result.total) return null;
  const caption = kind === 'training' ? text('待核验训练', 'Training awaiting review') : text('待处置监测预警', 'Active monitoring alerts');
  const noAlerts = kind === 'alerts' && !failed && page === 0 && result?.rows.length === 0;
  const historyButton = kind === 'alerts' && (
    <Button variant="text" size="small" onClick={() => setHistory(true)}>{text('处置历史', 'Disposition history')}</Button>
  );
  return <Box component="section" aria-label={caption}>
    {preview && !noAlerts ? (
      <TaskGroupHeader kind={kind} title={caption} count={result?.total}>{historyButton}</TaskGroupHeader>
    ) : <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1} flexWrap="wrap">
      {noAlerts
        ? <Typography variant="body2" color="text.secondary" sx={preview ? { flex: '1 1 8rem' } : undefined}>{emptyMessage ?? text('暂无待处置预警。', 'No active alerts.')}</Typography>
        : <Typography variant="subtitle1" component={heading} fontWeight={600}>{caption}{result?.total != null ? ' · ' + result.total : ''}</Typography>}
      {historyButton}
    </Stack>}
    {receipt && <Alert severity="success" onClose={() => setReceipt('')}>{receipt}</Alert>}
    {kind === 'alerts' && page > 0 && !failed && result?.rows.length === 0 &&
      <Typography variant="body2" color="text.secondary">{text('本页暂无预警。', 'No alerts on this page.')}</Typography>}
    {!result && !failed && <CircularProgress size={20} aria-label={caption} />}
    {failed && <Alert severity="warning" action={<Button size="small" onClick={reload}>{text('重试','Retry')}</Button>}>{text('列表读取失败。','Could not load this list.')}</Alert>}
    {result?.rows.map((row, index) => <Stack key={row.id} direction="row" alignItems="center" justifyContent="space-between" gap={1}
      sx={{ flexWrap:'wrap', '& > .MuiBox-root':{flex:'1 1 9rem'}, '& > button':{minHeight:44}, py:1, borderTop:preview && index === 0 ? 0 : 1, borderColor:'divider' }}>
      <Box sx={{minWidth:0,overflowWrap:'anywhere'}}>{row.alert ? <Typography variant={preview ? 'body1' : 'body2'} fontWeight={600}>
        {row.title} · <Box component="span" sx={{display:'inline-block', maxWidth:'100%', fontVariantNumeric:'tabular-nums'}}>
          {alertReading(row.alert)}
        </Box>
      </Typography> : <TaskTitle preview={preview} patient={row.patientName} title={row.title} />}
        {row.alert && <Typography variant="body2">
          <Box component="span" sx={preview ? { fontWeight: 600, color: row.alert.alert_level === 'critical'
            ? 'var(--rehab-danger)' : row.alert.alert_level === 'warning' ? 'var(--rehab-butter)' : 'inherit' } : undefined}>
            {row.alert.alert_level === 'critical' ? text('严重','Critical') : row.alert.alert_level === 'warning' ? text('警告','Warning') : row.alert.alert_level}
          </Box>
          {' · '}{text('患者编号','Patient ID')} <Box component="span" sx={{display:'inline-block', maxWidth:'100%'}}>{row.patientId}</Box>
        </Typography>}
        <Typography variant="caption" color="text.secondary"
          sx={preview ? { display:'flex', flexWrap:'wrap', columnGap:'1em' } : undefined}>
          {row.planId && (preview ? <span>{text('核对训练视频', 'Review video')}</span> : text('核对训练视频 · ', 'Review video · '))}
          <span>{row.description}</span>
        </Typography>
      </Box>
      {row.to ? <Button variant="contained" component={Link} state={source(row.patientId, row.planId)} to={row.to} size="small" sx={{ minHeight: preview ? 44 : undefined }}>{text('核验','Review')}</Button>
        : <Button variant="contained" size="small" onClick={() => { setReceipt(''); setSelected(row.alert || null); }}>{text('查看预警','View alert')}</Button>}
    </Stack>)}
    {(page > 0 || result?.more) && <Stack direction="row" justifyContent="flex-end" spacing={1}>
      <Button size="small" disabled={!result || page === 0} onClick={() => setPage(page-1)}>{text('上一页','Previous')}</Button>
      <Button size="small" disabled={!result?.more} onClick={() => setPage(page+1)}>{text('下一页','Next')}</Button></Stack>}
    {selected && <AlertDetails source={source} alert={selected} basePath={basePath} close={() => setSelected(null)}
      refresh={() => { setSelected(null); reload(); }} onSaved={status => {
        setReceipt(status === 'resolved' ? text('已标记解决。', 'Alert resolved.') : text('已忽略预警。', 'Alert ignored.'));
        setSelected(null);
        reload();
      }} />}
    {history && <AlertHistory close={() => setHistory(false)} basePath={basePath} />}
  </Box>;
}

function AlertFacts({alert}: {alert: MonitoringAlert}) {
  const {text} = useInterface();
  return <Stack spacing={1}>
    <Typography>{text('测量值', 'Reading')} · <Box component="span" sx={{display:'inline-block', fontVariantNumeric:'tabular-nums'}}>{alertReading(alert)}</Box></Typography>
    <Typography>{text('记录时间', 'Recorded at')} · {formatAppDate(alert.recorded_at, 'minute', {assumeUtc:true})}</Typography>
    <Typography>{text('预警级别', 'Alert level')} · {alert.alert_level === 'critical' ? text('严重', 'Critical') : alert.alert_level === 'warning' ? text('警告', 'Warning') : alert.alert_level}</Typography>
    <Typography variant="body2" color="text.secondary">{text('患者编号', 'Patient ID')} · {alert.patient_id}</Typography>
  </Stack>;
}

function AlertFollowUpLink({alert, basePath, disabled, source}: {source?: Source; alert: MonitoringAlert; basePath: string; disabled?: boolean}) {
  const {text} = useInterface();
  if (!alert.patient_id || alert.patient_id === 'all' || !/^[a-f0-9]{24}$/i.test(alert.id)) return null;
  const query = new URLSearchParams({ patientId:alert.patient_id, sourceAlertId:alert.id });
  return <Button component={Link} size="small" disabled={disabled} state={source?.(alert.patient_id)} to={basePath + '/follow-ups?' + query}>
    {text('查看关联随访', 'View linked follow-ups')}
  </Button>;
}

function AlertDetails({alert, basePath, close, refresh, onSaved, source}: {
  source: Source;
  alert: MonitoringAlert; basePath: string; close: () => void; refresh: () => void; onSaved: (status: Disposition) => void;
}) {
  const {text} = useInterface();
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const attempt = useRef<{status: Disposition; notes: string; id: string} | null>(null);
  const save = async (status: Disposition) => {
    const trimmed = notes.trim();
    if (saving || conflict || !trimmed) return;
    if (attempt.current?.status !== status || attempt.current.notes !== trimmed) {
      attempt.current = {status, notes:trimmed, id:operationId()};
    }
    setSaving(true);
    setError('');
    try {
      const {data} = await http.put<MonitoringAlert>('/health/alerts/alerts/' + encodeURIComponent(alert.id), {
        status, resolution_notes:trimmed, expected_version:alert.version ?? 0, request_id:attempt.current.id,
      });
      if (data.id !== alert.id || data.patient_id !== alert.patient_id || data.status !== status || data.version !== (alert.version ?? 0) + 1) {
        setConflict(true);
        setError(text('预警状态已变化，请刷新列表核对。', 'The alert changed. Refresh the list to verify its status.'));
        return;
      }
      onSaved(status);
    } catch (failure) {
      const statusCode = (failure as {response?:{status?:number}}).response?.status;
      const stale = statusCode === 409 || statusCode === 403 || statusCode === 404;
      setConflict(stale);
      setError(patientDomainErrorCopy(failure) || (stale
        ? text('预警已变化或权限已更新，请刷新列表。', 'The alert or your access changed. Refresh the list.')
        : text('处置结果未确认，请重试同一操作。', 'Disposition is unconfirmed. Retry the same action.')));
    } finally {
      setSaving(false);
    }
  };
  return <Dialog open onClose={() => { if (!saving) close(); }} fullWidth maxWidth="xs">
    <DialogTitle>{alertTitle(alert)}</DialogTitle>
    <DialogContent>
      <Stack spacing={2}>
        <AlertFacts alert={alert} />
        <TextField label={text('处置意见', 'Disposition note')} value={notes} multiline minRows={2} required
          disabled={saving || conflict} inputProps={{maxLength:1000}} onChange={event => setNotes(event.target.value)} />
        {error && <Alert severity="warning">{error}</Alert>}
      </Stack>
    </DialogContent>
    <DialogActions sx={{flexWrap:'wrap'}}>
      <Button disabled={saving} onClick={close}>{text('关闭', 'Close')}</Button>
      <Button disabled={saving} component={Link} state={source(alert.patient_id)} to={basePath + '/monitoring/' + encodeURIComponent(alert.patient_id)}>
        {text('打开患者监测', 'Open patient monitoring')}
      </Button>
      <AlertFollowUpLink source={source} alert={alert} basePath={basePath} disabled={saving || conflict} />
      {conflict ? <Button onClick={refresh}>{text('刷新预警列表', 'Refresh alerts')}</Button> : <>
        <Button color="warning" disabled={saving || !notes.trim()} onClick={() => void save('ignored')}>{text('忽略预警', 'Ignore alert')}</Button>
        <Button variant="contained" disabled={saving || !notes.trim()} onClick={() => void save('resolved')}>{text('标记解决', 'Mark resolved')}</Button>
      </>}
    </DialogActions>
  </Dialog>;
}

function AlertHistory({close, basePath}: {close: () => void; basePath: string}) {
  const {text} = useInterface();
  const [status, setStatus] = useState<Disposition>('resolved');
  return <Dialog open onClose={close} fullWidth maxWidth="sm">
    <DialogTitle>{text('预警处置历史', 'Alert disposition history')}</DialogTitle>
    <DialogContent dividers>
      <Tabs value={status} onChange={(_, next: Disposition) => setStatus(next)}>
        <Tab label={text('已解决', 'Resolved')} value="resolved" />
        <Tab label={text('已忽略', 'Ignored')} value="ignored" />
      </Tabs>
      <AlertHistoryRows key={status} status={status} basePath={basePath} />
    </DialogContent>
    <DialogActions><Button onClick={close}>{text('关闭', 'Close')}</Button></DialogActions>
  </Dialog>;
}

function AlertHistoryRows({status, basePath}: {status: Disposition; basePath: string}) {
  const {text} = useInterface();
  const {data, loading, error, reload, page, setPage} = useClinicalReviewQueue('alerts', status);
  return <Stack spacing={2} sx={{mt:2}}>
    {loading && <CircularProgress size={20} aria-label={text('正在读取处置历史', 'Loading disposition history')} />}
    {Boolean(error) && <Alert severity="warning" action={<Button size="small" onClick={reload}>{text('重试', 'Retry')}</Button>}>
      {text('处置历史读取失败。', 'Could not load alert history.')}
    </Alert>}
    {data?.rows.length === 0 && <Typography color="text.secondary">{text('此状态下暂无预警。', 'No alerts in this status.')}</Typography>}
    {data?.rows.map(({alert}) => alert && <Stack key={alert.id} spacing={1} sx={{pb:2, borderBottom:'1px solid', borderColor:'divider'}}>
      <Typography component="h3" fontWeight={600}>{alertTitle(alert)}</Typography>
      <AlertFacts alert={alert} />
      {alert.resolved_at && <Typography variant="body2">{text('处置时间', 'Processed at')} · {formatAppDate(alert.resolved_at, 'minute', {assumeUtc:true})}</Typography>}
      {alert.resolved_by && <Typography variant="body2">{text('处置人编号', 'Handled by')} · {alert.resolved_by}</Typography>}
      {alert.resolution_notes && <Typography sx={{whiteSpace:'pre-wrap', overflowWrap:'anywhere'}}>{alert.resolution_notes}</Typography>}
      <Stack direction="row" spacing={1} flexWrap="wrap">
        <Button size="small" component={Link} to={basePath + '/monitoring/' + encodeURIComponent(alert.patient_id)}>
          {text('打开患者监测', 'Open patient monitoring')}
        </Button>
        <AlertFollowUpLink alert={alert} basePath={basePath} />
      </Stack>
    </Stack>)}
    {(page > 0 || data?.more) && <Stack direction="row" spacing={1}>
      <Button disabled={!data || page === 0} onClick={() => setPage(page - 1)}>{text('上一页', 'Previous')}</Button>
      <Button disabled={!data?.more} onClick={() => setPage(page + 1)}>{text('下一页', 'Next')}</Button>
    </Stack>}
  </Stack>;
}
