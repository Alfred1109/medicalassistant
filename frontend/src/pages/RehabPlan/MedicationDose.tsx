import { useRef, useState } from 'react';
import { Alert, Button, Chip, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import { rehabPublications, type MedicationDoseEntry, type PublishedRehabPlan } from '../../services/rehabPublications';

const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const chinaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });

export function doseTimes(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(time => typeof time === 'string' && clockTime.test(time)) : [];
}

export function MedicationDoseTimesEditor({ times, disabled, onChange }: {
  times: string[]; disabled: boolean; onChange: (times: string[]) => void;
}) {
  const { text } = useInterface();
  const [time, setTime] = useState('');
  return <Stack spacing={1}>
    <Typography variant="body2">{text('逐次用药时点（每天，北京时间）', 'Daily dose times (China Standard Time)')}</Typography>
    <Stack direction="row" gap={1} flexWrap="wrap">
      {times.map(slot => <Chip key={slot} label={slot} disabled={disabled} onDelete={() => onChange(times.filter(value => value !== slot))} />)}
    </Stack>
    <Stack direction="row" gap={1}>
      <TextField type="time" size="small" label={text('计划用药时点', 'Scheduled dose time')}
        InputLabelProps={{ shrink: true }} value={time} disabled={disabled} onChange={event => setTime(event.target.value)} />
      <Button disabled={disabled || !clockTime.test(time) || times.includes(time) || times.length >= 24} onClick={() => {
        onChange([...times, time].sort());
        setTime('');
      }}>{text('添加时点', 'Add time')}</Button>
    </Stack>
  </Stack>;
}

export function MedicationDoseDetails({ dose }: { dose?: MedicationDoseEntry | null }) {
  const { text } = useInterface();
  if (!dose) return null;
  return <Typography variant="body2">
    {text('计划用药', 'Scheduled dose')}{' '}{dose.scheduled_date} {dose.scheduled_time}{' · '}
    {dose.status === 'taken' ? text('患者自报已服', 'Patient-reported taken') : text('患者自报未服', 'Patient-reported skipped')}
  </Typography>;
}

export function MedicationDoseForm({ plan, itemId, times, newRequestId, onSaved, onUnavailable }: {
  plan: PublishedRehabPlan; itemId: string; times: string[]; newRequestId: () => string;
  onSaved: (saved: boolean) => void; onUnavailable: () => void;
}) {
  const { text } = useInterface();
  const now = Date.now();
  const starts = Math.max(new Date(plan.published_at).getTime(), new Date(plan.content.start_date || '').getTime());
  const ends = plan.content.end_date ? new Date(plan.content.end_date).getTime() : Infinity;
  const available = Number.isFinite(starts) && starts <= Math.min(ends, now);
  const firstDay = available ? chinaDay.format(starts) : '';
  const lastDay = available ? chinaDay.format(Math.min(ends, now)) : '';
  const [day, setDay] = useState(lastDay);
  const [time, setTime] = useState('');
  const [status, setStatus] = useState<MedicationDoseEntry['status'] | ''>('');
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const [pending, setPending] = useState(false);
  const attempt = useRef<{ key: string; requestId: string } | null>(null);
  const slotStamp = (value: string) => Date.parse(`${day}T${value}:00+08:00`);
  const allowed = times.filter(value => slotStamp(value) >= starts && slotStamp(value) <= Math.min(ends, now));
  const submit = async () => {
    if (!status || !allowed.includes(time)) return;
    setPending(true); setNotice(null);
    try {
      const key = [day, time, status].join('/');
      if (attempt.current?.key !== key) attempt.current = { key, requestId: newRequestId() };
      await rehabPublications.submitFeedback(plan.id, {
        event_id: attempt.current.requestId, version_id: plan.version_id, prescription_item_id: itemId,
        performed_at: new Date(slotStamp(time)).toISOString(), feelings: '',
        execution_status: status === 'taken' ? 'completed' : 'not_done',
        medication_log: { scheduled_date: day, scheduled_time: time, status },
      });
      setTime(''); setStatus('');
      setNotice({ error: false, text: text('该次用药记录已保存。', 'Dose report saved.') });
      onSaved(true);
    } catch (failure) {
      const response = (failure as { response?: { status?: number; data?: { error?: string; detail?: { error?: string } } } })?.response;
      if (response?.status === 403 || response?.status === 404) { onUnavailable(); return; }
      const alreadyRecorded = (response?.data?.error || response?.data?.detail?.error) === 'REHAB_MEDICATION_SLOT_RECORDED';
      if (alreadyRecorded) onSaved(false);
      setNotice({ error: true, text: alreadyRecorded
        ? text('该次用药已有记录，请在下方查看。', 'A report is already saved for this dose. Check your history below.')
        : text('用药记录未保存，请核对已发布的方案和时点后重试。', 'Could not save. Check the published plan and dose time, then retry.') });
    } finally { setPending(false); }
  };
  return <Stack spacing={1} sx={{ mt: 2 }}>
    <Typography variant="subtitle2">{text('记录本次用药', 'Report a dose')}</Typography>
    {available ? <>
      <TextField type="date" size="small" label={text('计划日期（北京时间）', 'Scheduled date (China time)')}
        InputLabelProps={{ shrink: true }} inputProps={{ min: firstDay, max: lastDay }} disabled={pending} value={day}
        onChange={event => { setDay(event.target.value); setTime(''); setStatus(''); setNotice(null); }} />
      {allowed.length > 0 ? <TextField select size="small" label={text('医生已设定的计划时点', 'Clinician-scheduled time')}
        value={time} disabled={pending} onChange={event => { setTime(event.target.value); setStatus(''); setNotice(null); }}>
        {allowed.map(slot => <MenuItem key={slot} value={slot}>{slot}</MenuItem>)}
      </TextField> : <Typography variant="body2" color="text.secondary">{text('该日期没有已到的用药时点。', 'No scheduled dose has come due on this date.')}</Typography>}
      <TextField select size="small" label={text('本次用药情况', 'Dose status')} value={status} disabled={pending || !time}
        onChange={event => { setStatus(event.target.value as MedicationDoseEntry['status']); setNotice(null); }}>
        <MenuItem value="taken">{text('已服', 'Taken')}</MenuItem><MenuItem value="skipped">{text('未服', 'Skipped')}</MenuItem>
      </TextField>
      {notice && <Alert severity={notice.error ? 'error' : 'success'}>{notice.text}</Alert>}
      <Button sx={{ alignSelf: 'flex-start' }} variant="contained" disabled={pending || !status || !allowed.includes(time)} onClick={submit}>
        {text('保存用药记录', 'Save dose report')}
      </Button>
    </> : <Typography variant="body2" color="text.secondary">{text('当前没有可记录的已签发用药时点。', 'No published dose is available to report yet.')}</Typography>}
  </Stack>;
}
