import { useCallback, useState } from 'react';
import { Alert, Button, Paper, Stack, TextField, Typography } from '@mui/material';
import http from '../../services/httpClient';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { formatAppDate } from '../../utils/dateTime';

type Form = { id: string; title: string; question: string; answer: string | null; issued_at: string };
const path = '/demo/questionnaires';
export default function DemoForms({ patientId }: {patientId?: string}) {
  const { data, error, loading, reload } = useAsyncResource(useCallback(async (signal: AbortSignal) => {
    const url = patientId ? path + '/patients/' + encodeURIComponent(patientId) : path;
    return (await http.get<Form[]>(url, { signal })).data;
  }, [patientId]));
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState('');
  const [failed, setFailed] = useState(false);
  async function submit(id: string) {
    setSaving(id);
    setFailed(false);
    try {
      await http.post(path + '/' + id, { answer: drafts[id].trim() });
      reload();
    } catch { setFailed(true); }
    finally { setSaving(''); }
  }
  return <Stack spacing={2}>
    <Alert severity="info">本地演练 · 答卷不提交至 MedVault，不计入已核验问卷。</Alert>
    {!!data?.length && <Typography>已提交 {data.filter(f => f.answer).length} / {data.length} 份</Typography>}
    {loading && <Typography role="status">正在读取问卷…</Typography>}
    {(failed || !!error) && <Alert severity="error" action={<Button onClick={reload}>刷新</Button>}>请刷新核对后重试</Alert>}
    {data?.length === 0 && <Typography>暂无模拟问卷</Typography>}
    {data?.map(form => <Paper key={form.id} variant="outlined" sx={{ p: 2 }}>
      <Stack spacing={1.5}>
        <Typography variant="subtitle1" fontWeight={700}>{form.title} · {formatAppDate(form.issued_at,'minute')}</Typography>
        <Typography>{form.question}</Typography>
        {form.answer ? <Typography sx={{overflowWrap:'anywhere'}}>已提交 · {form.answer}</Typography> : patientId ? <Typography>待患者填写</Typography> : <>
          <TextField multiline label="我的回答" inputProps={{ maxLength: 300 }} disabled={!!saving}
            value={drafts[form.id] ?? ''} onChange={e => setDrafts({...drafts, [form.id]:e.target.value})} />
          <Button variant="contained" disabled={!!saving || loading || !drafts[form.id]?.trim()} onClick={() => submit(form.id)}>提交模拟答卷</Button>
        </>}
      </Stack>
    </Paper>)}
  </Stack>;
}
