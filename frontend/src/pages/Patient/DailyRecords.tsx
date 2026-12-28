import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import VoiceInput from '../../components/common/VoiceInput';
import { formatAppDate } from '../../utils/dateTime';
import { useInterface } from '../../interface/InterfaceProvider';
import { useDraftExitGuard } from '../../components/Layout/DraftExitGuard';
import { formDialogSx, useFormExit } from '../../hooks/useFormExit';
import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, Card, CardContent, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Divider,
  List, ListItem, ListItemText, Paper, Stack, TextField, Typography } from '@mui/material';
import { AppPickerProvider } from '../../interface/AppPickerProvider';
import { DatePicker } from '@mui/x-date-pickers/DatePicker';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import { apiService } from '../../services/api';
import { useLocation, useSearchParams } from 'react-router-dom';
import { WorkspaceHistory } from '../../components/Layout/useWorkspaceHistory';

interface DailyRecord {
  id: string;
  date: string;
  pain_level?: number;
  mood?: string;
  sleep?: string;
  exercise_completed?: boolean;
  note?: string;
}
interface RecordForm {
  date: Date | null;
  painLevel: string;
  mood: string;
  sleep: string;
  exerciseCompleted: boolean | null;
  note: string;
}
const freshForm = (): RecordForm => ({ date: new Date(), painLevel: '', mood: '', sleep: '', exerciseCompleted: null, note: '' });
const validDate = (date: Date | null): date is Date => date !== null && Number.isFinite(date.getTime());
const dayKey = (date: Date) => formatAppDate(date, 'day');
// Calendar dates stay local; legacy timestamps retain their original local display behavior.
const recordDate = (value: string): Date | null => {
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00`) : new Date(value);
  return validDate(parsed) ? parsed : null;
};
const parseRecord = (value: unknown): DailyRecord => {
  if (typeof value !== 'object' || value === null) throw new Error('记录响应格式无效');
  const row = value as Record<string, unknown>;
  const id = row.id ?? row._id;
  if (typeof id !== 'string' || !id || typeof row.date !== 'string') throw new Error('记录缺少真实ID或日期');
  for (const field of ['mood', 'sleep', 'note']) {
    if (row[field] != null && typeof row[field] !== 'string') throw new Error('记录文本格式无效');
  }
  if (row.pain_level != null && (typeof row.pain_level !== 'number' || !Number.isFinite(row.pain_level))) throw new Error('疼痛数据格式无效');
  if (row.exercise_completed != null && typeof row.exercise_completed !== 'boolean') throw new Error('训练数据格式无效');
  return { id, date: row.date, pain_level: (row.pain_level ?? undefined) as number | undefined,
    mood: (row.mood ?? undefined) as string | undefined, sleep: (row.sleep ?? undefined) as string | undefined,
    exercise_completed: (row.exercise_completed ?? undefined) as boolean | undefined, note: (row.note ?? undefined) as string | undefined };
};

const DailyRecords: React.FC = () => {
  const { text } = useInterface();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const history = React.useContext(WorkspaceHistory);
  const source = React.useRef<string>();
  const savedTask = React.useRef(false);
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [records, setRecords] = useState<DailyRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<RecordForm>(freshForm);
  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const fetchRecords = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await apiService.patient.getDailyRecords();
      const data: unknown = response.data;
      if (!Array.isArray(data)) throw new Error('记录响应格式无效');
      setRecords(data.map(parseRecord));
      setLoaded(true);
    } catch {
      setLoaded(false);
      setError(text('获取日常记录失败，请重试；当前无法确认记录情况。', 'Could not load daily records. Retry to check your record status.'));
    } finally { setLoading(false); }
  };
  useEffect(() => { void fetchRecords(); }, []);

  const baseline = React.useRef('');
  const submission = React.useRef('');
  const failure = React.useRef<HTMLDivElement>(null);
  const dirty = isAdding && baseline.current !== JSON.stringify(form);
  const exit = useFormExit(dirty, isAdding && busy,
    () => { source.current = undefined; setIsAdding(false); setError(null); });
  useDraftExitGuard(dirty || (isAdding && busy), exit.requestChange);
  useEffect(() => {
    if (isAdding && error) failure.current?.focus();
  }, [isAdding, error]);

  useEffect(() => {
    if (savedTask.current && !busy && !isAdding && history && source.current === history.previous?.path && source.current) {
      savedTask.current = false;
      history.back(source.current);
    }
  }, [history, busy, isAdding]);
  const openForm = (record?: DailyRecord) => {
    setEditingId(record?.id ?? null);
    const draft = record ? { date: recordDate(record.date), painLevel: record.pain_level?.toString() ?? '',
      mood: record.mood ?? '', sleep: record.sleep ?? '', exerciseCompleted: record.exercise_completed ?? null,
      note: record.note ?? '' } : freshForm();
    baseline.current = JSON.stringify(draft);
    submission.current = '';
    setForm(draft);
    setIsAdding(true);
    setError(null);
  };
  const handledToday = React.useRef(false);
  useEffect(() => {
    if (searchParams.get('action') !== 'today') { handledToday.current = false; return; }
    if (handledToday.current || loading || !loaded || isAdding) return;
    handledToday.current = true;
    const today = dayKey(new Date());
    const existing = records.find(record => {
      const date = recordDate(record.date);
      return date !== null && dayKey(date) === today;
    });
    const next = new URLSearchParams(searchParams);
    next.delete('action');
    const caller = location.state?.returnTo;
    source.current = caller === '/app/patient/main-dashboard' || caller === '/app/patient/todos' ? caller : undefined;
    setSearchParams(next, { replace: true, state: location.state });
    openForm(existing);
  }, [searchParams, setSearchParams, location.state, loading, loaded, isAdding, records]);
  const pain = Number(form.painLevel);
  const formValid = validDate(form.date) && form.painLevel.trim() !== '' && Number.isInteger(pain) && pain >= 0 && pain <= 10
    && !!form.mood.trim() && !!form.sleep.trim() && form.exerciseCompleted !== null && !!form.note.trim();
  const handleSaveRecord = async () => {
    if (!formValid || !validDate(form.date) || busy) return;
    setBusy(true);
    setError(null);
    try {
      const data = { date: dayKey(form.date), pain_level: pain, mood: form.mood, sleep: form.sleep,
        exercise_completed: form.exerciseCompleted, note: form.note };
      if (!editingId && !submission.current) {
        submission.current = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
      }
      const response = editingId
        ? await apiService.patient.updateDailyRecord(editingId, data)
        : await apiService.patient.createDailyRecord({ ...data, request_id: submission.current });
      const saved = parseRecord(response.data);
      if (editingId && saved.id !== editingId) throw new Error('响应ID不匹配');
      setRecords(previous => [...previous.filter(record => record.id !== saved.id), saved]
        .sort((left, right) => right.date.localeCompare(left.date)));
      savedTask.current = Boolean(source.current);
      setIsAdding(false);
      setEditingId(null);
      setForm(freshForm());
    } catch (err: any) {
      if (err.response?.status === 409) setError(text('该次提交已有不同内容，请关闭后刷新核对。', 'This submission already exists. Refresh to check it.'));
      else setError(text('保存记录失败，尚未确认保存成功，请保留内容并重试。', 'The record was not confirmed as saved. Keep your entries and retry.')); }
    finally { setBusy(false); }
  };
  const handleDeleteRecord = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await apiService.patient.deleteDailyRecord(id);
      if (response.status !== 204) throw new Error('删除未确认');
      setRecords(previous => previous.filter(record => record.id !== id));
      if (editingId === id) { setIsAdding(false); setEditingId(null); }
    } catch { setError(text('删除记录失败，尚未确认删除成功，请重试。', 'The record was not confirmed as deleted. Please retry.')); }
    finally { setBusy(false); }
  };
  const filterValid = selectedDate === null || validDate(selectedDate);
  const filteredRecords = filterValid ? records.filter(record => {
    if (selectedDate === null) return true;
    const date = recordDate(record.date);
    return date !== null && dayKey(date) === dayKey(selectedDate);
  }) : [];
  const today = new Date();
  const monthDays = new Set(records.flatMap(record => {
    const date = recordDate(record.date);
    return date && date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() ? [dayKey(date)] : [];
  }));
  const recordedDays = new Set(records.flatMap(record => {
    const date = recordDate(record.date);
    return date ? [dayKey(date)] : [];
  }));
  const streakDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (!recordedDays.has(dayKey(streakDate))) streakDate.setDate(streakDate.getDate() - 1);
  let streak = 0;
  while (recordedDays.has(dayKey(streakDate))) {
    streak += 1;
    streakDate.setDate(streakDate.getDate() - 1);
  }
  const trainingDays = new Set(records.flatMap(record => {
    const date = recordDate(record.date);
    return date && record.exercise_completed === true ? [dayKey(date)] : [];
  }));

  return <AppPickerProvider>
    <Box>
      <WorkspaceHeading title={text('日常康复记录', 'Daily rehabilitation records')} />
      {error && !isAdding && <Alert severity="error" sx={{ mb: 3 }}>{error}</Alert>}
      <Box sx={{ display: "grid", gap: 2, alignItems: "start", gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "minmax(0, 2fr) minmax(18rem, 1fr)" } }}>
        <Paper sx={{ p: { xs: 2, sm: 3 } }}>
          <Box display="flex" justifyContent="space-between" alignItems="center" gap={1} mb={2} flexWrap="wrap">
            <Typography variant="h6">{text('我的记录', 'My records')}</Typography>
            <Button variant="contained" startIcon={<AddIcon />} onClick={() => openForm()} disabled={busy || !loaded}>{text('添加记录', 'Add record')}</Button>
          </Box>
          <Box display="flex" alignItems="center" gap={1} mb={2} flexWrap="wrap">
            <DatePicker<Date> label={text('选择日期', 'Select date')} value={selectedDate} onChange={setSelectedDate}
              slotProps={{ textField: { sx: { flex: '1 1 15rem', minWidth: 0 }, error: !filterValid, helperText: !filterValid ? text('日期无效', 'Invalid date') : undefined } }} />
            <Button onClick={() => setSelectedDate(null)}>{text('全部记录', 'All records')}</Button>
            <Button onClick={() => void fetchRecords()} disabled={busy || loading}>{text('刷新记录', 'Refresh records')}</Button>
          </Box>
          {loading ? <Box display="flex" alignItems="center" gap={2}><CircularProgress /><Typography>{text('加载日常记录...', 'Loading daily records...')}</Typography></Box>
            : !loaded ? <Typography>{text('记录未加载，请刷新重试。', 'Records have not loaded. Refresh to retry.')}</Typography>
            : !filterValid ? <Typography>{text('请选择有效日期。', 'Select a valid date.')}</Typography>
            : filteredRecords.length === 0 ? <Typography>{selectedDate ? text('该日期没有记录', 'No records for this date') : text('暂无日常记录', 'No daily records yet')}</Typography>
            : <List>{filteredRecords.map(record => <React.Fragment key={record.id}>
              <ListItem sx={{ alignItems: 'flex-start', flexDirection: { xs: 'column', sm: 'row' }, gap: 1.5, px: { xs: 0, sm: 1 } }}>
                <ListItemText secondaryTypographyProps={{ component: 'div' }}
                  primary={`${formatAppDate(recordDate(record.date), 'localeDay', { empty: text(`日期无效（${record.date}）`, `Invalid date (${record.date})`) })} ${text('记录', 'record')}`}
                  secondary={<Box>
                    <Typography component="span" variant="body2">{text('疼痛程度:', 'Pain:')} {record.pain_level === undefined ? text('未记录', 'Not recorded') : `${record.pain_level}/10`} | {text('心情:', 'Mood:')} {record.mood ?? text('未记录', 'Not recorded')} | {text('睡眠:', 'Sleep:')} {record.sleep ?? text('未记录', 'Not recorded')} | {text('完成训练:', 'Exercise completed:')} {record.exercise_completed === undefined ? text('未记录', 'Not recorded') : record.exercise_completed ? text('是', 'Yes') : text('否', 'No')}</Typography>
                    <Typography component="p" variant="body2" sx={{ mt: 1 }}>{record.note ?? text('未记录备注', 'No note recorded')}</Typography>
                  </Box>} />
                <Stack direction="row" spacing={1} sx={{ flexShrink: 0, alignSelf: { xs: 'flex-end', sm: 'center' } }}>
                  <Button size="small" variant="outlined" startIcon={<EditIcon />} onClick={() => openForm(record)} disabled={busy}>{text('编辑', 'Edit')}</Button>
                  <Button size="small" variant="outlined" color="error" startIcon={<DeleteIcon />} onClick={() => void handleDeleteRecord(record.id)} disabled={busy}>{text('删除', 'Delete')}</Button>
                </Stack>
              </ListItem><Divider />
            </React.Fragment>)}</List>}
        </Paper>
        <Card><CardContent sx={{ display: 'grid', gap: 1, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 17rem), 1fr))' }}>
          <Typography variant="h6" sx={{ gridColumn: '1 / -1' }}>{text('记录情况', 'Record summary')}</Typography>
          <Typography variant="body2">{text('本月已记录:', 'Days recorded this month:')} {loaded ? text(`${monthDays.size} 天`, `${monthDays.size} days`) : text('未加载', 'Not loaded')}</Typography>
          <Typography variant="body2">{text('连续记录（截至今天或昨天）:', 'Current streak (through today or yesterday):')} {loaded ? text(`${streak} 天`, `${streak} days`) : text('未加载', 'Not loaded')}</Typography>
          <Typography variant="body2">{text('记录总数:', 'Total records:')} {loaded ? text(`${records.length} 条`, `${records.length}`) : text('未加载', 'Not loaded')}</Typography>
          <Typography variant="body2">{text('完成训练天数:', 'Days with exercise completed:')} {loaded ? text(`${trainingDays.size} 天`, `${trainingDays.size} days`) : text('未加载', 'Not loaded')}</Typography>
        </CardContent></Card>
      </Box>
      <Dialog open={isAdding} onClose={exit.requestClose} sx={formDialogSx} maxWidth="sm" fullWidth>
        <DialogTitle>{editingId ? text('编辑记录', 'Edit record') : text('添加新记录', 'Add a record')}</DialogTitle>
        <DialogContent dividers>
          {error && <Alert severity="error" tabIndex={-1} ref={failure} sx={{ mb: 2 }}>{error}</Alert>}
          <Stack spacing={2} sx={{ pt: 0.5 }}>
            <DatePicker<Date> label={text('日期', 'Date')} value={form.date} format="yyyy-MM-dd"
              onChange={date => setForm(previous => ({ ...previous, date }))} disabled={busy}
              slotProps={{ textField: { fullWidth: true, required: true, error: !validDate(form.date) } }} />
            <Stack spacing={0.75}>
              <TextField label={text('备注', 'Notes')} multiline minRows={2} maxRows={5} fullWidth required value={form.note} disabled={busy}
                onChange={event => setForm({ ...form, note: event.target.value })} />
              <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1}>
                <VoiceInput value={form.note} disabled={busy} limit={2000} onChange={note => setForm(old => ({ ...old, note }))} />
                {!form.note.trim() && <Typography variant="body2" color="text.secondary">{text('说出或填写备注', 'Dictate or type your notes')}</Typography>}
              </Stack>
            </Stack>
            <Box>
              <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mb: 1 }}>
                {[
                  { label: text('无痛 (0)', 'None (0)'), value: '0' },
                  { label: text('轻度 (2)', 'Mild (2)'), value: '2' },
                  { label: text('中度 (5)', 'Moderate (5)'), value: '5' },
                  { label: text('较重 (8)', 'Severe (8)'), value: '8' },
                ].map(item => (
                  <Chip key={item.value} label={item.label} clickable disabled={busy}
                    color={form.painLevel === item.value ? 'primary' : 'default'}
                    variant={form.painLevel === item.value ? 'filled' : 'outlined'}
                    onClick={() => setForm(previous => ({ ...previous, painLevel: item.value }))} />
                ))}
              </Stack>
              <TextField label={text('疼痛程度 (0-10)', 'Pain level (0–10)')} type="number" fullWidth required
                inputProps={{ min: 0, max: 10, step: 1 }} value={form.painLevel} disabled={busy}
                onChange={event => setForm({ ...form, painLevel: event.target.value })} />
            </Box>
            <Box>
              <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mb: 1 }}>
                {[
                  { zh: '不错', en: 'Good' },
                  { zh: '平静', en: 'Calm' },
                  { zh: '疲惫', en: 'Tired' },
                  { zh: '烦躁', en: 'Irritable' },
                ].map(item => {
                  const val = text(item.zh, item.en);
                  return (
                    <Chip key={item.zh} label={val} clickable disabled={busy}
                      color={form.mood === val ? 'primary' : 'default'}
                      variant={form.mood === val ? 'filled' : 'outlined'}
                      onClick={() => setForm(previous => ({ ...previous, mood: val }))} />
                  );
                })}
              </Stack>
              <TextField label={text('心情', 'Mood')} fullWidth required value={form.mood} disabled={busy}
                onChange={event => setForm({ ...form, mood: event.target.value })} />
            </Box>
            <Box>
              <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mb: 1 }}>
                {[
                  { zh: '睡得香', en: 'Well' },
                  { zh: '一般', en: 'Fair' },
                  { zh: '容易醒', en: 'Light' },
                  { zh: '没睡好', en: 'Poor' },
                ].map(item => {
                  const val = text(item.zh, item.en);
                  return (
                    <Chip key={item.zh} label={val} clickable disabled={busy}
                      color={form.sleep === val ? 'primary' : 'default'}
                      variant={form.sleep === val ? 'filled' : 'outlined'}
                      onClick={() => setForm(previous => ({ ...previous, sleep: val }))} />
                  );
                })}
              </Stack>
              <TextField label={text('睡眠情况', 'Sleep quality')} fullWidth required value={form.sleep} disabled={busy}
                onChange={event => setForm({ ...form, sleep: event.target.value })} />
            </Box>
            <TextField label={text('是否完成训练', 'Did you complete your exercises?')} select fullWidth required InputLabelProps={{ shrink: true }}
              helperText={text('仅作日记自报，不代替动作记录', 'Self-report only, separate from exercise records')}
              value={form.exerciseCompleted === null ? '' : String(form.exerciseCompleted)}
              disabled={busy} SelectProps={{ native: true }} onChange={event => setForm({ ...form, exerciseCompleted: event.target.value === '' ? null : event.target.value === 'true' })}>
              <option value="">{text('请选择', 'Select')}</option>
              <option value="true">{text('是', 'Yes')}</option><option value="false">{text('否', 'No')}</option>
            </TextField>
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button variant="outlined" disabled={busy} onClick={exit.requestClose}>{text('取消', 'Cancel')}</Button>
          <Button variant="contained" disabled={!formValid || busy} onClick={() => void handleSaveRecord()}>{busy ? text('处理中...', 'Processing...') : text('保存记录', 'Save record')}</Button>
        </DialogActions>
      </Dialog>
      {exit.prompt}
    </Box>
  </AppPickerProvider>;
};
export default DailyRecords;
