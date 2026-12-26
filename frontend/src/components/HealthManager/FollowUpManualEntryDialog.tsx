import { useInterface } from '../../interface/InterfaceProvider';
import { useEffect, useState } from 'react';
import { Alert, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from '@mui/material';
import { apiService } from '../../services/api';
import type { FollowUpRecord } from '../../types/followup';
import { followUpError } from '../../utils/followupReview';
import { getFollowUpStatusInfo } from '../../constants/followup';
import { formatAppDate } from '../../utils/dateTime';

function localDateTime() {
  return formatAppDate(new Date(), "yyyy-MM-dd'T'HH:mm");
}

export default function FollowUpManualEntryDialog({ followUpId, onClose, onSaved }: {
  followUpId: string | null; onClose: () => void; onSaved: () => void | Promise<void>;
}) {
  const { label: uiLabel } = useInterface();
  const [record, setRecord] = useState<FollowUpRecord | null>(null);
  const [actualDate, setActualDate] = useState('');
  const [result, setResult] = useState('');
  const [notes, setNotes] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => { setActualDate(localDateTime()); setResult(''); setNotes(''); }, [followUpId]);
  useEffect(() => {
    let cancelled = false;
    setRecord(null); setError(null); setStale(false);
    if (!followUpId) return;
    setLoading(true);
    apiService.getFollowUp(followUpId).then(({ data }) => {
      if (cancelled) return;
      if (!data || data.id !== followUpId) { setError('随访记录不匹配，请返回列表核对。'); return; }
      setRecord(data);
    })
      .catch(loadError => { if (!cancelled) setError(followUpError(loadError, '加载随访失败。')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [followUpId, reload]);
  const writable = record && ['scheduled', 'awaiting_fill', 'rescheduled'].includes(record.status) && Number.isInteger(record.mutation_version);
  const submit = async () => {
    if (!record || !writable || stale || loading || submitting) return;
    const date = new Date(actualDate);
    if (!actualDate || !Number.isFinite(date.getTime()) || !result.trim()) { setError('请填写有效的实际日期和随访结果。'); return; }
    setSubmitting(true); setError(null);
    let confirmed = false;
    try {
      const { data } = await apiService.completeFollowUp(record.id, { expected_version: record.mutation_version, actual_date: date.toISOString(), follow_up_result: result.trim(), notes: notes.trim() || undefined });
      if (!data || data.id !== record.id || data.patient_id !== record.patient_id || data.status !== 'in_review') {
        setStale(true);
        setError('提交回执未能核实，请重新加载节点确认状态，勿重复提交。');
        return;
      }
      confirmed = true;
    } catch (saveError) {
      if ((saveError as { response?: { status?: number } })?.response?.status === 409) setStale(true);
      setError(followUpError(saveError, '手工录入未保存，请核对后重试。'));
    } finally { setSubmitting(false); }
    if (confirmed) await onSaved();
  };
  return <Dialog open={!!followUpId} onClose={submitting ? undefined : onClose} fullWidth maxWidth="sm">
    <DialogTitle>{uiLabel("随访手工录入")}</DialogTitle>
    <DialogContent dividers><Stack spacing={2}>
      {loading && <CircularProgress size={24} />}
      {error && <Alert severity="error">{error}</Alert>}
      {record && <><Typography>{uiLabel("患者：")}{record.patient_name || record.patient_id}</Typography><Typography>{uiLabel("状态：")}{getFollowUpStatusInfo(record.status).label}</Typography><Typography>{uiLabel("随访说明：")}{record.description || uiLabel("未提供")}</Typography></>}
      {record && <Typography variant="body2" color="text.secondary">{uiLabel('填写并提交后进入待医护审阅，审阅通过后才算完成。')}</Typography>}
      {record && !writable && <Alert severity="warning">{uiLabel("当前节点状态或版本不允许录入，请核对后重新加载。")}</Alert>}
      {stale && <Alert severity="warning">{uiLabel("节点已变化，输入已保留。请重新加载并核对最新节点后再次提交。")}</Alert>}
      <TextField label={uiLabel("实际日期")} type="datetime-local" value={actualDate} onChange={event => setActualDate(event.target.value)} InputLabelProps={{ shrink: true }} required disabled={loading || submitting} />
      <TextField label={uiLabel("随访结果")} multiline minRows={3} value={result} onChange={event => setResult(event.target.value)} required disabled={loading || submitting} />
      <TextField label={uiLabel("备注")} multiline minRows={2} value={notes} onChange={event => setNotes(event.target.value)} disabled={loading || submitting} />
    </Stack></DialogContent>
    <DialogActions><Button onClick={() => setReload(value => value + 1)} disabled={loading || submitting}>{uiLabel("重新加载节点")}</Button><Button onClick={onClose} disabled={submitting}>{uiLabel("取消")}</Button><Button variant="contained" onClick={() => void submit()} disabled={!writable || stale || loading || submitting}>{uiLabel("提交手工录入")}</Button></DialogActions>
  </Dialog>;
}
