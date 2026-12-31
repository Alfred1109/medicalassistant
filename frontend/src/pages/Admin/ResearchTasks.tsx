import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import React from 'react';
import { Alert, Box, Button, Checkbox, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import httpClient from '../../services/httpClient';
import { apiErrorMessage } from '../../services/patientErrors';
import { useAsyncResource } from '../../hooks/useAsyncResource';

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

function FederatedGuide({ defaultOpen = true }: { defaultOpen?: boolean }) {
  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Box component="details" open={defaultOpen}>
        <Typography component="summary" variant="subtitle1" fontWeight={700} sx={{ cursor: 'pointer' }}>
          使用说明：什么时候用、怎么用、需要谁来处理
        </Typography>
        <Stack spacing={1.5} sx={{ mt: 1.5 }}>
          <Box>
            <Typography variant="subtitle2" fontWeight={700}>一、什么时候用</Typography>
            <Typography variant="body2" color="text.secondary">
              仅用于<strong>多家医院各自私有化部署</strong>，或合作方要求<strong>“原始病例绝不出院内网”</strong>的跨中心联合科研建模（当前支持二分类逻辑回归）。如果所有数据都已经集中在本系统里，日常诊疗、随访和单中心统计分析<strong>不需要使用本页面</strong>。
            </Typography>
          </Box>
          <Box>
            <Typography variant="subtitle2" fontWeight={700}>二、怎么用</Typography>
            <Typography variant="body2" color="text.secondary" component="ol" sx={{ m: 0, pl: 2.5 }}>
              <li>授权方使用命令行签发任务清单（<code>task.json</code>）与任务指纹，定义特征列、标签列（0/1）、轮次、参与中心和有效期。</li>
              <li>获授权的研究人员在本页点击「导入已签名任务」上传 <code>task.json</code>。</li>
              <li>各中心在自己内网的本地 CSV 主机上运行 <code>python -m scripts.research_node center ...</code> 提交密文梯度；本系统只在密文上求和，不接收明文病例。</li>
              <li>独立保管方运行 <code>python -m scripts.research_node custodian ...</code> 拉取密文总和、解密聚合并签发下一轮权重。</li>
              <li>全部轮次完成后，由<strong>另一位获授权研究人员</strong>在本页复核并批准发布，随后下载获准的模型权重与联合评价结果。</li>
            </Typography>
          </Box>
          <Box>
            <Typography variant="subtitle2" fontWeight={700}>三、需要谁来处理</Typography>
            <Typography variant="body2" color="text.secondary" component="ul" sx={{ m: 0, pl: 2.5 }}>
              <li><strong>系统运维 / 管理员</strong>：安装研究依赖（<code>requirements-federated.txt</code>），在后端配置 <code>FEDERATED_AUTHORITY_PUBLIC</code> 和 <code>FEDERATED_RESEARCH_USERS</code> 白名单（至少 2 个账号，用于双人复核）。</li>
              <li><strong>研究授权方 &amp; 密钥保管方</strong>：分别生成并保管私钥与保管库（<code>vault.sqlite</code>），负责签发任务、密钥验签及必要时撤销发布。</li>
              <li><strong>各参与中心数据负责人</strong>：在本地准备经授权、去标识化的 CSV（特征统一缩放到 <code>[-1, 1]</code>，无缺失值）并运行中心节点程序。</li>
              <li><strong>独立复核研究员</strong>：对训练完成的结果进行双人审核，决定允许导出的字段（联合评价 / 模型权重 / 分中心结果与局限）。</li>
            </Typography>
          </Box>
          <Typography variant="caption" color="text.secondary">
            说明：临床病历、随访和患者自报不会自动进入联邦训练；审核通过的研究结果也不会自动成为可执行临床处方。详细命令见仓库文档 <code>docs/federated-training.md</code>。
          </Typography>
        </Stack>
      </Box>
    </Paper>
  );
}

export default function ResearchTasks() {
  const user = useSelector((state: RootState) => state.auth.user);
  return user ? <ResearchAccess key={`${user.role}:${user.id}`} /> : null;
}

function ResearchAccess() {
  const [revoked, setRevoked] = React.useState(false);
  const load = React.useCallback(async (signal: AbortSignal) => {
    const { data } = await httpClient.get<{ allowed: boolean }>('/research/access', { signal });
    if (typeof data?.allowed !== 'boolean') throw new Error('无法确认研究工作台权限');
    return data.allowed;
  }, []);
  const { data: allowed, loading, error, reload } = useAsyncResource(load);
  const onForbidden = React.useCallback((failure: unknown) => {
    if ((failure as { response?: { status?: number } })?.response?.status !== 403) return false;
    setRevoked(true);
    return true;
  }, []);

  if (loading) return <CircularProgress size={22} aria-label="正在核对研究权限" />;
  if (error) return <Alert severity="error" action={<Button onClick={reload}>重试</Button>}>
    {apiErrorMessage(error, '无法确认研究工作台权限')}
  </Alert>;
  if (revoked || !allowed) return <Stack spacing={2}>
    <WorkspaceHeading mb={0} title="联邦研究任务" />
    <Alert severity="info">本账号未获研究工作台授权。如需参与多中心联邦科研，请联系系统管理员将账号 ID 加入 <code>FEDERATED_RESEARCH_USERS</code> 白名单。</Alert>
    <FederatedGuide defaultOpen />
  </Stack>;
  return <AuthorizedResearchTasks onForbidden={onForbidden} />;
}

function AuthorizedResearchTasks({ onForbidden }: { onForbidden: (failure: unknown) => boolean }) {
  const [items, setItems] = React.useState<Item[]>([]);
  const [more, setMore] = React.useState(false);
  const [listState, setListState] = React.useState<'loading' | 'ready' | 'error'>('loading');
  const [detailLoading, setDetailLoading] = React.useState(false);
  const listGeneration = React.useRef(0);
  const [actor, setActor] = React.useState('');
  const [params, setParams] = useSearchParams();
  const id = params.get('task') || '';
  const status = params.get('status') || '';
  const select = (value: string) => setParams(previous => {
    const next = new URLSearchParams(previous);
    next.set('task', value);
    return next;
  });
  const [stopReason, setStopReason] = React.useState('');
  const [stopping, setStopping] = React.useState(false);
  const [task, setTask] = React.useState<Task | null>(null);
  const [note, setNote] = React.useState('');
  const [outputs, setOutputs] = React.useState<string[]>([]);
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [refresh, setRefresh] = React.useState(0);
  const reload = () => { setError(''); setRefresh(x => x + 1); };
  React.useEffect(() => {
    const controller = new AbortController();
    ++listGeneration.current;
    setItems([]); setMore(false); setListState('loading');
    httpClient.get('/research/tasks', { params: {status: status || undefined}, signal: controller.signal }).then(({data}) => {
      if (controller.signal.aborted) return;
      setItems(data.items); setActor(data.actor); setMore(data.more); setListState('ready');
    }).catch(err => { if (!controller.signal.aborted && !onForbidden(err)) {
      setListState('error'); setError(apiErrorMessage(err, '无法读取研究任务'));
    } });
    return () => controller.abort();
  }, [refresh, status, onForbidden]);
  React.useEffect(() => {
    setTask(null); setStopping(false); setStopReason(''); setDetailLoading(Boolean(id));
    if (!id) return;
    const controller = new AbortController();
    setNote(''); setOutputs([]);
    httpClient.get('/research/tasks/' + encodeURIComponent(id), { signal: controller.signal }).then(({data}) => {
      if (!controller.signal.aborted) setTask(data);
    }).catch(err => { if (!controller.signal.aborted && !onForbidden(err)) setError(apiErrorMessage(err, '任务读取失败')); })
      .finally(() => { if (!controller.signal.aborted) setDetailLoading(false); });
    return () => controller.abort();
  }, [id, refresh, onForbidden]);
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); }
    catch (err) { if (!onForbidden(err)) setError(apiErrorMessage(err, '操作失败，请刷新后重试')); }
    finally { setBusy(false); }
  }
  async function decide(action: string) {
    if (!task) return;
    await run(async () => {
      await httpClient.post('/research/tasks/' + task.id + '/review', {
        action, version: task.version, note: action === 'cancel' ? stopReason.trim() : note.trim(), outputs: action === 'approve' ? outputs : [],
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
    <WorkspaceHeading mb={0} title="联邦研究任务" />
    <FederatedGuide defaultOpen={listState === 'ready' && items.length === 0} />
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
    {id && <Button sx={{display:{xs:'inline-flex',md:'none'},alignSelf:'start'}} onClick={() => {
      const next = new URLSearchParams(params); next.delete('task'); setParams(next); setError('');
    }}>返回任务列表</Button>}
    <Stack direction={{xs:'column', md:'row'}} spacing={2} alignItems="flex-start">
      <Paper variant="outlined" sx={{ p:2, display:{xs:id ? 'none' : 'block',md:'block'}, width:{xs:'100%',md:270}, flexShrink:0 }}><Stack spacing={1}>
        <TextField select size="small" label="任务状态" value={status} disabled={busy} onChange={event => {
          const next = new URLSearchParams(params);
          if (event.target.value) next.set('status', event.target.value); else next.delete('status');
          next.delete('task'); setError(''); setParams(next);
        }}>
          <MenuItem value="">全部状态</MenuItem>
          {Object.entries(states).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}
        </TextField>
        {listState === 'loading' && <CircularProgress size={22} aria-label="正在读取研究任务" />}
        {listState === 'ready' && !items.length && <Typography color="text.secondary">暂无可查看的任务</Typography>}
        {items.map(item => <Button key={item.id} disabled={busy} aria-pressed={id === item.id}
          onClick={() => { select(item.id); setError(''); }}>{item.name} · {states[item.status]}</Button>)}
        {more && <Button disabled={busy} onClick={() => void run(async () => {
          const generation = listGeneration.current;
          const {data} = await httpClient.get('/research/tasks', {params:{offset:items.length,status:status || undefined}});
          if (generation !== listGeneration.current) return;
          setItems([...items,...data.items]); setMore(data.more);
        })}>加载更多</Button>}
      </Stack></Paper>
      {detailLoading && <CircularProgress size={24} aria-label="正在读取任务详情" />}
      {current && <Paper variant="outlined" sx={{ p:2, flex:1, minWidth:0, width:{xs:'100%',md:'auto'} }}><Stack spacing={1.5}>
        <Typography variant="h6">{current.name} · {states[current.status]}</Typography>
        <Typography color="text.secondary">{({
          running:'正在收集本轮中心更新', review:'等待独立审核研究结果', published:'可下载本次获准发布的结果',
          rejected:'审核已结束，本次结果未获准发布', cancelled:'本次任务已停止',
        } as Record<string,string>)[current.status]}</Typography>
        <Typography>第 {current.round} / {current.rounds} 轮&emsp;参与中心 {current.centers.join('、')}</Typography>
        <Typography>特征 {current.features.join('、')}&emsp;标签 {current.label}</Typography>
        {current.status === 'running' && <Typography>本轮已提交 {current.received.join('、') || '0 个中心'}</Typography>}
        {latest && <Typography>{latest.kind.includes('evaluation') ? '留出集' : '训练轮更新前'}正确分类 {latest.correct} / {latest.n}</Typography>}
        {current.receipts.some(r => r.weights) && <Box component="details"><summary>查看待核对的模型权重</summary>
          <Typography sx={{overflowWrap:'anywhere'}}>{[...current.receipts].reverse().find(r=>r.weights)?.weights?.join('，')}</Typography></Box>}
        {current.sites.map(s => <Typography key={s.center}>{s.center} · 正确 {s.correct} / {s.n} · {s.limitations}</Typography>)}
        {current.status === 'review' && current.allow_evaluation && current.sites.length < current.centers.length &&
          <Alert severity="info">等待中心提交留出集评价及局限（{current.sites.length}/{current.centers.length}）。</Alert>}
        {current.status === 'review' && current.created_by === actor && <Alert severity="info">待另一位获授权研究人员审核。</Alert>}
        {(current.status === 'review' || current.status === 'running') && <>
          {current.status === 'review' && current.created_by !== actor && <>
            <TextField label="审核意见" value={note} onChange={e=>setNote(e.target.value)} inputProps={{maxLength:600}} multiline />
            <Typography>允许导出的内容</Typography>
            <Box>{Object.entries(fields).filter(([key])=> key !== 'sites' || current.allow_evaluation).map(([k,v]) =>
              <FormControlLabel key={k} label={v} control={<Checkbox checked={outputs.includes(k)}
                onChange={e=>setOutputs(e.target.checked ? [...outputs,k] : outputs.filter(x=>x!==k))} />} />)}</Box>
            <Stack direction="row" spacing={1} flexWrap="wrap"><Button variant="contained" disabled={busy || !outputs.length || !note.trim()}
              onClick={()=>void decide('approve')}>批准所选内容</Button>
              <Button disabled={busy || !note.trim()} onClick={()=>void decide('reject')}>拒绝发布</Button></Stack></>}
          <Button color="error" sx={{alignSelf:"start"}} disabled={busy} onClick={() => {setStopping(true); setStopReason('');}}>停止任务</Button></>}
        {current.publication && <Button variant="contained" onClick={download}>下载已批准的研究结果</Button>}
        {current.decisions.map((d,i)=><Typography variant="body2" key={i}>{new Date(d.at).toLocaleString()} · {d.actor} · {({approve:'批准',reject:'拒绝发布',cancel:'停止'} as Record<string,string>)[d.action]} · {d.note}</Typography>)}
      </Stack></Paper>}
    </Stack>
    <Dialog open={stopping && !!current} onClose={() => { if (!busy) setStopping(false); }}>
      <DialogTitle>停止研究任务</DialogTitle>
      <DialogContent dividers><Stack spacing={2} sx={{pt:1}}>
        <Typography>停止「{current?.name}」后将结束本次研究任务。</Typography>
        <TextField autoFocus label="停止原因" value={stopReason} multiline inputProps={{maxLength:600}}
          onChange={event => setStopReason(event.target.value)} />
        {error && <Alert severity="error">{error}</Alert>}
      </Stack></DialogContent>
      <DialogActions><Button disabled={busy} onClick={() => setStopping(false)}>继续任务</Button>
        <Button variant="contained" color="error" disabled={busy || !stopReason.trim()} onClick={() => void decide('cancel')}>确认停止</Button></DialogActions>
    </Dialog>
  </Stack>;
}
