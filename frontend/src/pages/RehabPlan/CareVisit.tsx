import { useRef, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from '@mui/material';
import { Link } from 'react-router-dom';
import { getFollowUpStatusInfo } from '../../constants/followup';
import { useDecision } from '../../hooks/useDecision';
import api from '../../services/httpClient';
import type { Advice } from './CoordinationReview';

export function CareVisit({ advice, url, patientId, label, disabled, onCreated, doctor }: {
  advice: Advice; url: string; patientId: string; label: string; disabled: boolean; doctor: boolean;
  onCreated: (when: string, id: string, reassessment: boolean) => void;
}) {
  const [mode, setMode] = useState<"随访" | "复评">();
  const [date, setDate] = useState('');
  const [note, setNote] = useState(advice.visit_draft || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const {ask, prompt} = useDecision(advice.run);
  const visit = advice.linked_visit;
  const source = advice.reassessment && visit?.status === "completed" ? visit.id : undefined;
  const reassess = mode === "复评";
  const title = reassess ? "电话复评" : "电话随访";
  const draft = advice.visit_draft;
  const close = async () => {
    if (sending.current || ((date || note !== draft) && !await ask('discard','放弃本次草稿？'))) return;
    setDate(''); setNote(draft || ''); setError(''); setMode(undefined);
  };
  const submit = async () => {
    if (!mode || (reassess && !source) || sending.current || disabled || !doctor || !draft || !note.trim()) return;
    const when = new Date(date + ':00+08:00');
    if (!(when.getTime() > Date.now())) return setError('请选择未来的随访时间。');
    sending.current = true;
    setBusy(true); setError('');
    try {
      const {data} = await api.post(url + '/agent/followup', {
        run: advice.run, scheduled_date: when.toISOString(), description: note.trim(),
        ...(reassess ? {reassess_from: source} : {}),
      });
      if (data?.run !== advice.run || data.patient_id !== patientId || !/^[a-f0-9]{24}$/.test(data.id)) throw Error();
      setMode(undefined);
      onCreated(when.toISOString(), data.id, reassess);
    } catch (e) {
      const status = (e as {response?:{status?:number}}).response?.status;
      setError(status === 409 ? '依据已变化或本次已处理，请返回重新分析。'
        : status === 403 ? '当前无权安排该随访，请返回并刷新。'
        : status === 422 ? '请核对时间与随访说明。'
        : '未确认创建结果。请核对随访记录，或保持原内容重试。');
    } finally { sending.current = false; setBusy(false); }
  };
  return <>
    {visit && <Alert severity="info">最近关联随访 · {visit.status === 'unconfirmed' ? '记录待核实' : getFollowUpStatusInfo(visit.status).label}
      {visit.date && <> · 计划 {new Date(visit.date).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}（北京时间）</>}
      {doctor && !disabled && visit.id && <VisitLink patientId={patientId} id={visit.id} />}
    </Alert>}
    {doctor && draft && source && <Button variant="contained" disabled={disabled} onClick={() => setMode("复评")}>基于上次随访起草复评</Button>}
    {doctor && draft && <Button variant="outlined" disabled={disabled} onClick={() => setMode("随访")}>起草电话随访</Button>}
    {prompt}
    <Dialog open={!!mode} onClose={close} fullWidth maxWidth="xs" aria-label={title + "草稿"}>
      <DialogTitle>{title}草稿</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2} sx={{overflowWrap:'anywhere'}}>
          <Typography fontWeight={600}>{label}</Typography>
          {reassess && <Alert severity="info">关联上次已完成的电话随访{visit?.date && "（原定 " + new Date(visit.date).toLocaleDateString("zh-CN",{timeZone:"Asia/Shanghai"}) + "）"}，沿用原问题和表单配置。创建不代表已完成复评。</Alert>}
          <Typography variant="body2">依据：{advice.items.find(i => i.code === 'execution')?.evidence}。{advice.items.find(i => i.code === 'followup')?.evidence}。</Typography>
          <TextField type="datetime-local" label="计划时间（北京时间）" InputLabelProps={{shrink:true}}
            value={date} disabled={busy} onChange={e=>setDate(e.target.value)} />
          <TextField multiline minRows={3} label="随访说明" inputProps={{maxLength:300}} value={note}
            disabled={busy} onChange={e=>setNote(e.target.value)} />
          <Typography variant="body2">确认后将采纳本次建议，由你负责随访。请先核对患者和时间，避免与同事同时排程。创建任务不代表患者已确认预约。</Typography>
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions sx={{flexWrap:'wrap'}}>
        <Button disabled={busy} onClick={close}>返回</Button>
        <Button variant="contained" disabled={!date || !note.trim() || busy || disabled} onClick={submit}>
          {busy ? '创建中…' : '确认创建' + title}
        </Button>
      </DialogActions>
    </Dialog>
  </>;
}

export function VisitLink({patientId,id}:{patientId:string;id:string}) {
  const params = new URLSearchParams({patientId,followUp:id,action:'details'});
  return <Button component={Link} to={'/app/doctor/follow-ups?' + params}>查看随访记录</Button>;
}
