import React from 'react';
import { Alert, Box, Button, Checkbox, FormControlLabel, Paper, Stack, TextField, Typography } from '@mui/material';
import httpClient from '../../services/httpClient';
import { apiErrorMessage } from '../../services/patientErrors';

type Item = { id: string; name: string; status: string; round: number };
type Site = { center: string; n: number; correct: number; limitations: string };
type Task = Item & {
  rounds: number; centers: string[]; received: string[]; features: string[]; label: string; version: number;
  created_by: string; sites: Site[]; allow_evaluation: boolean; publication: object | null;
  receipts: { n: number; correct: number; kind: string; weights?: number[] }[];
  decisions: { at: string; actor: string; action: string; note: string; outputs: string[] }[];
};
const states: Record<string, string> = { running: '训练中', review: '待审核', published: '已批准发布', rejected: '已拒绝发布', cancelled: '已停止' };
const fields: Record<string, string> = { metrics: '联合评价', model: '模型权重', sites: '分中心结果与局限' };

export default function ResearchTasks() {
  const [items, setItems] = React.useState<Item[]>([]);
  const [more, setMore] = React.useState(false);
  const [actor, setActor] = React.useState('');
  const [id, select] = React.useState('');
  const [task, setTask] = React.useState<Task | null>(null);
  const [note, setNote] = React.useState('');
  const [outputs, setOutputs] = React.useState<string[]>([]);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [refresh, setRefresh] = React.useState(0);
  const reload = () => setRefresh(x => x + 1);
  React.useEffect(() => {
    const controller = new AbortController();
    httpClient.get('/research/tasks', { signal: controller.signal }).then(({data}) => {
      setItems(data.items); setActor(data.actor); setMore(data.more);
    }).catch(err => { if (!controller.signal.aborted) setError(apiErrorMessage(err, '无法读取研究任务')); });
    return () => controller.abort();
  }, [refresh]);
  React.useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    setTask(null); setNote(''); setOutputs([]);
    httpClient.get('/research/tasks/' + id, { signal: controller.signal }).then(({data}) => {
      if (!controller.signal.aborted) setTask(data);
    }).catch(err => { if (!controller.signal.aborted) setError(apiErrorMessage(err, '任务读取失败')); });
    return () => controller.abort();
  }, [id, refresh]);
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); }
    catch (err) { setError(apiErrorMessage(err, '操作失败，请刷新后重试')); }
    finally { setBusy(false); }
  }
  async function decide(action: string) {
    if (!task) return;
    await run(async () => {
      await httpClient.post('/research/tasks/' + task.id + '/review', {
        action, version: task.version, note: note.trim(), outputs: action === 'approve' ? outputs : [],
      });
      reload();
    });
  }
  function download() {
    if (!task?.publication) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(task.publication, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = task.name + '-approved.json'; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const current = task?.id === id ? task : null;
  const latest = current?.receipts[current.receipts.length - 1];
  return <Stack spacing={2}>
    <Typography variant="h5" component="h1">联邦研究任务</Typography>
    <Stack direction="row" spacing={1}>
      <Button component="label" variant="contained" disabled={busy || !actor}>导入已签名任务
        <input hidden type="file" accept=".json,application/json" onChange={event => {
          const file = event.target.files?.[0]; event.target.value = '';
          if (file) void run(async () => {
            if (file.size > 131072) throw new Error('任务文件过大');
            const {data} = await httpClient.post('/research/tasks', await file.text(), {headers:{'Content-Type':'application/json'}});
            select(data.id); reload();
          });
        }} />
      </Button>
      <Button disabled={busy} onClick={reload}>刷新进度</Button>
    </Stack>
    {error && <Alert severity="error">{error}</Alert>}
    <Stack direction={{xs:'column', md:'row'}} spacing={2} alignItems="flex-start">
      <Paper variant="outlined" sx={{ p:2, minWidth:220 }}><Stack>
        {!items.length && <Typography color="text.secondary">暂无可查看的任务</Typography>}
        {items.map(item => <Button key={item.id} disabled={busy} aria-pressed={id === item.id}
          onClick={() => { select(item.id); setError(''); }}>{item.name} · {states[item.status]}</Button>)}
        {more && <Button disabled={busy} onClick={() => void run(async () => {
          const {data} = await httpClient.get('/research/tasks', {params:{offset:items.length}});
          setItems([...items,...data.items]); setMore(data.more);
        })}>加载更多</Button>}
      </Stack></Paper>
      {current && <Paper variant="outlined" sx={{ p:2, flex:1, minWidth:0 }}><Stack spacing={1.5}>
        <Typography variant="h6">{current.name} · {states[current.status]}</Typography>
        <Typography>第 {current.round} / {current.rounds} 轮　参与中心 {current.centers.join('、')}</Typography>
        <Typography>特征 {current.features.join('、')}　标签 {current.label}</Typography>
        {current.status === 'running' && <Typography>本轮已提交 {current.received.join('、') || '0 个中心'}</Typography>}
        {latest && <Typography>{latest.kind.includes('evaluation') ? '留出集' : '训练轮更新前'}正确分类 {latest.correct} / {latest.n}</Typography>}
        {current.receipts.some(r => r.weights) && <Box component="details"><summary>查看待核对的模型权重</summary>
          <Typography sx={{overflowWrap:'anywhere'}}>{[...current.receipts].reverse().find(r=>r.weights)?.weights?.join('，')}</Typography></Box>}
        {current.sites.map(s => <Typography key={s.center}>{s.center} · 正确 {s.correct} / {s.n} · {s.limitations}</Typography>)}
        {current.status === 'review' && current.allow_evaluation && current.sites.length < current.centers.length &&
          <Alert severity="info">等待中心提交留出集评价及局限（{current.sites.length}/{current.centers.length}）。</Alert>}
        {current.status === 'review' && current.created_by === actor && <Alert severity="info">待另一位获授权研究人员审核。</Alert>}
        {(current.status === 'review' || current.status === 'running') && <>
          <TextField label="审核或停止原因" value={note} onChange={e=>setNote(e.target.value)} inputProps={{maxLength:600}} multiline />
          {current.status === 'review' && current.created_by !== actor && <>
            <Typography>允许导出的内容</Typography>
            <Box>{Object.entries(fields).filter(([key])=> key !== 'sites' || current.allow_evaluation).map(([k,v]) =>
              <FormControlLabel key={k} label={v} control={<Checkbox checked={outputs.includes(k)}
                onChange={e=>setOutputs(e.target.checked ? [...outputs,k] : outputs.filter(x=>x!==k))} />} />)}</Box>
            <Stack direction="row"><Button variant="contained" disabled={busy || !outputs.length || !note.trim()}
              onClick={()=>void decide('approve')}>批准所选内容</Button>
              <Button disabled={busy || !note.trim()} onClick={()=>void decide('reject')}>拒绝发布</Button></Stack></>}
          <Button color="error" disabled={busy || !note.trim()} onClick={()=>void decide('cancel')}>停止任务</Button></>}
        {current.publication && <Button variant="contained" onClick={download}>下载已批准的研究结果</Button>}
        {current.decisions.map((d,i)=><Typography variant="body2" key={i}>{new Date(d.at).toLocaleString()} · {d.actor} · {({approve:'批准',reject:'拒绝发布',cancel:'停止'} as Record<string,string>)[d.action]} · {d.note}</Typography>)}
      </Stack></Paper>}
    </Stack>
  </Stack>;
}
