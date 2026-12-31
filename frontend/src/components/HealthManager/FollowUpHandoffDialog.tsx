import { useEffect, useState } from 'react';
import { Alert, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, TextField } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import httpClient from '../../services/httpClient';
import type { FollowUpHandoffCandidate, FollowUpRecord } from '../../types/followup';
import { followUpError } from '../../utils/followupReview';

export function canHandoffFollowUp(record: FollowUpRecord, actor: { id: string; role: string } | null) {
  return !!actor && (actor.role === 'doctor' || actor.role === 'health_manager') && record.provider_id === actor.id
    && ['scheduled', 'awaiting_fill', 'rescheduled', 'overdue', 'in_review'].includes(record.status);
}

export default function FollowUpHandoffDialog({ record, onSaved, onRefresh }: {
  record: FollowUpRecord;
  onSaved: (updated: FollowUpRecord, name: string) => void;
  onRefresh: () => void;
}) {
  const { text } = useInterface();
  const [open, setOpen] = useState(false);
  const [candidates, setCandidates] = useState<FollowUpHandoffCandidate[]>([]);
  const [selected, setSelected] = useState('');
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const path = `/health-records/followups/${encodeURIComponent(record.id)}`;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true); setError(''); setCandidates([]); setSelected('');
    httpClient.get<FollowUpHandoffCandidate[]>(`${path}/handoff-candidates`, { signal: controller.signal }).then(({ data }) => {
      if (!Array.isArray(data)) throw new Error('invalid handoff candidates');
      if (!controller.signal.aborted) setCandidates(data);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(followUpError(failure, text('暂时无法读取可接手的医护。', 'Could not load eligible clinicians.')));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [open, path, reload, text]);

  const close = () => { if (!saving) setOpen(false); };
  async function submit() {
    const candidate = candidates.find(entry => entry.id === selected);
    if (!candidate || !reason.trim() || stale || saving) return;
    setSaving(true); setError('');
    try {
      const { data } = await httpClient.post<FollowUpRecord>(`${path}/handoff`, {
        provider_id: candidate.id, reason: reason.trim(), expected_version: record.mutation_version,
      });
      if (data.id !== record.id || data.provider_id !== candidate.id || data.mutation_version !== record.mutation_version + 1) {
        setStale(true);
        throw new Error('handoff response changed');
      }
      setOpen(false);
      onSaved(data, candidate.name);
    } catch (failure) {
      const status = (failure as { response?: { status?: number } })?.response?.status;
      if (status === 409 || status === 403) setStale(true);
      setError(followUpError(failure, text('未能确认移交结果，请重新读取后核对。', 'Could not confirm the handoff. Check the current assignment.')));
    } finally { setSaving(false); }
  }

  return <>
    <Button size="small" onClick={() => { setOpen(true); setReason(''); setStale(false); }}>{text('移交随访', 'Hand off follow-up')}</Button>
    <Dialog open={open} onClose={close} fullWidth maxWidth="sm">
      <DialogTitle>{text('移交随访', 'Hand off follow-up')}</DialogTitle>
      <DialogContent dividers><Stack spacing={2} sx={{ mt: 1 }}>
        <Alert severity="info">{text('接手人须已获该患者的管理权限。移交原因会进入审计记录。', 'The recipient must already be assigned to this patient. The reason is recorded in the audit log.')}</Alert>
        {loading && <CircularProgress size={20} />}
        {!loading && !error && candidates.length === 0 && <Alert severity="info">{text('暂无可接手的医护。', 'No eligible clinician is available.')}</Alert>}
        {candidates.length > 0 && <TextField size="small" select label={text('接手医护', 'Recipient')} value={selected}
          disabled={saving || stale} onChange={event => setSelected(event.target.value)}>
          {candidates.map(entry => <MenuItem key={entry.id} value={entry.id}>{entry.name} · {entry.role === 'doctor' ? text('医生', 'Doctor') : text('康复治疗师', 'Rehabilitation therapist')}</MenuItem>)}
        </TextField>}
        {candidates.length > 0 && <TextField multiline minRows={2} label={text('移交原因', 'Reason')} value={reason}
          disabled={saving || stale} inputProps={{ maxLength: 500 }} onChange={event => setReason(event.target.value)} />}
        {error && <Alert severity="error" action={stale ? <Button onClick={onRefresh}>{text('重新读取随访', 'Reload follow-up')}</Button>
          : candidates.length === 0 ? <Button onClick={() => setReload(value => value + 1)}>{text('重试', 'Retry')}</Button> : undefined}>{error}</Alert>}
      </Stack></DialogContent>
      <DialogActions>
        <Button disabled={saving} onClick={close}>{text('取消', 'Cancel')}</Button>
        <Button disabled={saving || loading || stale || !selected || !reason.trim()} variant="contained" onClick={() => void submit()}>{text('确认移交', 'Confirm handoff')}</Button>
      </DialogActions>
    </Dialog>
  </>;
}
