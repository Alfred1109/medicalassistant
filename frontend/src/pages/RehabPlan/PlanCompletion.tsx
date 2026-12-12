import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Checkbox, CircularProgress, FormControlLabel, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { formatAppDate } from '../../utils/dateTime';
import { useInterface } from '../../interface/InterfaceProvider';
import { rehabClinicalWorkbench as api, type CompletionReassessment } from '../../services/rehabClinicalWorkbench';
import { nextOperationAttempt, workbenchError, type OperationAttempt } from '../../utils/rehabClinicalWorkbench';
import { RehabReportAction } from './RehabReports';

function completionError(failure: unknown, fallback: string) {
  const data = (failure as { response?: { data?: { error?: unknown; message?: unknown } } })?.response?.data;
  if (typeof data?.error === 'string' && /^(REHAB_COMPLETION_|REHAB_PLAN_ALREADY_COMPLETED$)/.test(data.error)
    && typeof data.message === 'string') return data.message;
  return workbenchError(failure, fallback);
}

export default function PlanCompletion({ planId, patientId, startDate, publicationId, disabled, active, note, onNote, onPending, onReviewCycles, onCompleted }: {
  planId: string; patientId: string; startDate?: string; publicationId: string; disabled: boolean; onCompleted: () => void;
  active: boolean; note: string; onNote: (value: string) => void;
  onPending: (pending: boolean) => void; onReviewCycles: () => void;
}) {
  const { label } = useInterface();
  const [open, setOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const [items, setItems] = useState<CompletionReassessment[]>([]);
  const [selection, setSelection] = useState('');
  const [cyclesPending, setCyclesPending] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef<OperationAttempt | null>(null);

  useEffect(() => {
    if (!active) setConfirmed(false);
  }, [active]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setItems([]);
    setSelection('');
    setConfirmed(false);
    setCyclesPending(false);
    setLoadError(false);
    setError('');
    api.completionReassessments(planId, controller.signal)
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(data.items)) throw new Error('invalid reassessments');
        setItems(data.items);
      })
      .catch(failure => {
        if (controller.signal.aborted) return;
        setLoadError(true);
        setError(completionError(failure, '暂时无法读取末次复评，请重试。'));
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [planId, open, revision]);

  const selected = items.find(item => item.id === selection);
  const locked = disabled || pending || completed;
  const submit = async () => {
    if (!selected || !confirmed || !note.trim() || locked) return;
    const body = { expected_publication_id: publicationId, reassessment_id: selected.id,
      expected_reassessment_version: selected.version, confirmed: true as const, note: note.trim() };
    attempt.current = nextOperationAttempt(attempt.current, 'plan:complete', body);
    setPending(true);
    onPending(true);
    setCyclesPending(false);
    setError('');
    try {
      await api.complete(planId, { request_id: attempt.current.id, ...body });
      setCompleted(true);
      onCompleted();
    } catch (failure) {
      const code = (failure as { response?: { data?: { error?: string } } }).response?.data?.error;
      setCyclesPending(code === 'REHAB_COMPLETION_CYCLES_PENDING');
      setError(completionError(failure, '暂未确认结案，请检查复评和周期验收后重试。'));
    } finally {
      setPending(false);
      onPending(false);
    }
  };

  return <Paper variant="outlined" sx={{ p: 2 }}><Stack spacing={1.5}>
    <Typography component="h3" variant="h6">{label('康复结案')}</Typography>
    <Box><RehabReportAction label="生成本期报告" context={{ patientId, planId, startDate, role: 'doctor' }} /></Box>
    {!open ? <Box><Button disabled={locked} onClick={() => setOpen(true)}>{label('核对末次复评并办理结案')}</Button></Box> : <>
      {loading && <CircularProgress size={20} aria-label={label('正在读取复评')} />}
      {error && <Alert severity="error">{error}
        {cyclesPending && <Box><Button disabled={locked} onClick={onReviewCycles}>{label("回到训练周期核验")}</Button></Box>}
      </Alert>}
      {!loading && !items.length && !loadError && <Alert severity="info">{label('当前没有符合条件的复评。请在此方案发布后完成同一患者的末次复评并审阅通过。')}</Alert>}
      {items.length > 0 && <>
        <TextField select label={label('已审阅的末次复评')} value={selection} disabled={locked || loading}
          onChange={event => { setSelection(event.target.value); setConfirmed(false); }}>
          {items.map(item => <MenuItem key={item.id} value={item.id}>{item.title} · {formatAppDate(item.reviewed_at, 'localeZh24')}</MenuItem>)}
        </TextField>
        <TextField label={label('结案结论与后续安排（患者可见）')} multiline minRows={3} value={note}
          disabled={locked} inputProps={{ maxLength: 2000 }} onChange={event => { onNote(event.target.value); setConfirmed(false); }} />
        <FormControlLabel label={label('我已核对末次复评和所需周期验收，确认本阶段康复结束')}
          control={<Checkbox checked={confirmed} disabled={locked || !selected || !note.trim()}
            onChange={event => setConfirmed(event.target.checked)} />} />
      </>}
      <Stack direction="row" spacing={1} flexWrap="wrap">
        <Button onClick={() => setRevision(value => value + 1)} disabled={locked || loading}>{label('刷新复评列表')}</Button>
        <Button variant="contained" disabled={locked || loading || !selected || !confirmed || !note.trim()}
          onClick={() => void submit()}>{label('签认并完成康复')}</Button>
      </Stack>
    </>}
  </Stack></Paper>;
}
