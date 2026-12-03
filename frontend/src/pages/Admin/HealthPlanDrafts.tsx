import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Divider, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { Add, ArrowDownward, ArrowUpward, DeleteOutline } from '@mui/icons-material';
import { useBlocker } from 'react-router-dom';
import { useSelector } from 'react-redux';
import axios from 'axios';
import { useInterface } from '../../interface/InterfaceProvider';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useDraftExitGuard } from '../../components/Layout/DraftExitGuard';
import http from '../../services/httpClient';
import type { RootState } from '../../store';

const endpoint = '/admin/health-plan-drafts';
const library = {
  start: ['开始节点', 'Start'], measurement: ['指标打卡', 'Measurement'],
  assessment: ['问卷评估', 'Assessment'], education: ['健康宣教', 'Education'],
  exercise: ['运动训练', 'Exercise'], nutrition: ['饮食记录', 'Diet record'],
  followup: ['随访任务', 'Follow-up'], end: ['结束节点', 'End'],
} as const;
type Kind = keyof typeof library;
type PlanNode = { id: string; kind: Kind; name: string; timing: string; description: string };
type Draft = { id: string; name: string; revision: number; nodes: PlanNode[] };
type DraftEntry = Pick<Draft, 'id' | 'name' | 'revision'>;
const newDraft = (): Draft => ({ id: crypto.randomUUID(), name: '', revision: 0, nodes: [] });

function DraftWorkspace() {
  const { text } = useInterface();
  const [draft, setDraft] = useState<Draft>(newDraft);
  const [selected, select] = useState('');
  const [query, setQuery] = useState('');
  const [skip, setSkip] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const busy = useRef(false);
  const copyId = useRef('');
  const index = draft.nodes.findIndex(node => node.id === selected);
  const node = draft.nodes[index];
  const drafts = useAsyncResource(useCallback(async (signal: AbortSignal) => {
    const result = await http.get<{ items: DraftEntry[]; has_more: boolean }>(endpoint, { params: { skip }, signal });
    return result.data;
  }, [skip]));
  const discardMessage = text('离开将放弃未保存的草稿修改，继续吗？', 'Leave and discard unsaved changes?');
  const allowExit = () => !busy.current && (!dirty || window.confirm(discardMessage));
  useBlocker(() => !allowExit());
  const requestExit = useCallback((proceed: () => void) => {
    if (!busy.current && (!dirty || window.confirm(discardMessage))) proceed();
  }, [dirty, discardMessage]);
  useDraftExitGuard(dirty || pending, requestExit);
  useEffect(() => {
    if (!dirty && !pending) return;
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty, pending]);

  const update = (change: Partial<Draft>) => {
    setDraft(current => ({ ...current, ...change }));
    setDirty(true);
    setNotice('');
  };
  const changeNode = (change: Partial<PlanNode>) =>
    update({ nodes: draft.nodes.map(item => item.id === selected ? { ...item, ...change } : item) });
  const reset = (value: Draft) => {
    setDraft(value);
    select(value.nodes[0]?.id || '');
    setDirty(false);
    setNotice('');
    setError('');
    setConflict(false);
    copyId.current = '';
  };
  const open = async (id: string) => {
    if (!allowExit()) return;
    if (!id) { reset(newDraft()); return; }
    busy.current = true;
    setPending(true);
    try { reset((await http.get<Draft>(endpoint + '/' + id)).data); }
    catch { setError(text('草稿读取失败，请重试。', 'Could not open this draft. Please retry.')); }
    finally { busy.current = false; setPending(false); }
  };
  const save = async (copy = false) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    setNotice('');
    const id = copy ? (copyId.current ||= crypto.randomUUID()) : draft.id;
    const payload = { name: draft.name.trim(), revision: copy ? 0 : draft.revision,
      nodes: draft.nodes.map(item => ({ ...item, name: item.name.trim(), timing: item.timing.trim(), description: item.description.trim() })) };
    try {
      const { data } = await http.put<{ revision: number }>(endpoint + '/' + id, payload);
      setDraft({ ...payload, id, revision: data.revision });
      setDirty(false);
      setConflict(false);
      copyId.current = '';
      setNotice(text('草稿已保存。', 'Draft saved.'));
      if (skip) setSkip(0); else drafts.reload();
    } catch (failure) {
      const stale = axios.isAxiosError(failure) && failure.response?.status === 409;
      if (stale) setConflict(true);
      setError(stale ? text('其他窗口已保存新版本。可重新打开，或将当前修改另存为新草稿。', 'A newer version exists. Reopen it or save your changes as a new draft.')
        : text('未能确认保存，当前修改已保留，可以重试。', 'Save not confirmed. Your changes are available to retry.'));
    } finally { busy.current = false; setPending(false); }
  };
  const add = (kind: Kind) => {
    const [zh, en] = library[kind];
    const item = { id: crypto.randomUUID(), kind, name: text(zh, en), timing: '', description: '' };
    update({ nodes: [...draft.nodes, item] });
    select(item.id);
  };
  const move = (id: string, to: number) => {
    const from = draft.nodes.findIndex(item => item.id === id);
    if (from < 0 || to < 0 || to >= draft.nodes.length || to === from) return;
    const nodes = draft.nodes.slice();
    nodes.splice(to, 0, nodes.splice(from, 1)[0]);
    update({ nodes });
    select(id);
  };
  const remove = () => {
    const nodes = draft.nodes.filter(item => item.id !== selected);
    select((nodes[index] || nodes[index - 1])?.id || '');
    update({ nodes });
  };
  const valid = Boolean(draft.name.trim()) && draft.nodes.every(item => item.name.trim());
  const list = drafts.data?.items ?? [];
  const options = (Object.keys(library) as Kind[]).filter(kind =>
    library[kind].some(label => label.toLowerCase().includes(query.trim().toLowerCase())));
  const panel = { p: 2, minWidth: 0, borderRadius: 1.5 };
  return <Stack spacing={2}>
    <Stack direction={{ xs: 'column', md: 'row' }} alignItems={{ md: 'center' }} justifyContent="space-between" gap={1}>
      <Box><Typography component="h1" variant="h5" fontWeight={700}>{text('健康方案 · 节点配置', 'Health plan editor')}</Typography>
        <Typography variant="body2" color="text.secondary">{text('我的编排草稿，仅管理员本人可见。', 'Personal planning drafts, visible only to you.')}</Typography></Box>
      <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
        <Typography variant="caption" color="text.secondary">{dirty ? text('未保存', 'Unsaved') : draft.revision ? 'v' + draft.revision : ''}</Typography>
        <Button disabled={pending} onClick={() => void open('')}>{text('新建草稿', 'New draft')}</Button>
        <Button variant="contained" disabled={pending || !dirty || !valid || conflict} onClick={() => void save()}>{text('保存草稿', 'Save draft')}</Button>
      </Stack>
    </Stack>
    {error && <Alert severity="error">{error}{conflict && <Stack direction="row" gap={1}>
      <Button disabled={pending} onClick={() => void open(draft.id)}>{text('重新打开', 'Reopen')}</Button>
      <Button disabled={pending || !valid} onClick={() => void save(true)}>{text('另存为新草稿', 'Save as new draft')}</Button></Stack>}</Alert>}
    {notice && <Alert severity="success">{notice}</Alert>}
    {drafts.error != null && <Alert severity="warning" action={<Button onClick={drafts.reload}>{text('重试', 'Retry')}</Button>}>{text('草稿目录读取失败。', 'Could not load your drafts.')}</Alert>}
    <Stack direction={{ xs: 'column', sm: 'row' }} gap={1.5} alignItems={{ sm: 'center' }}>
      <TextField select size="small" label={text('打开草稿', 'Open draft')} value={draft.revision ? draft.id : ''} disabled={pending}
        SelectProps={{ displayEmpty: true }} InputLabelProps={{ shrink: true }} sx={{ minWidth: { sm: 220 } }} onChange={e => void open(e.target.value)}>
        <MenuItem value="">{text('新草稿', 'New draft')}</MenuItem>
        {draft.revision > 0 && !list.some(d => d.id === draft.id) && <MenuItem value={draft.id}>{draft.name}</MenuItem>}
        {list.map(d => <MenuItem key={d.id} value={d.id}>{d.name} · v{d.revision}</MenuItem>)}
      </TextField>
      {(skip > 0 || drafts.data?.has_more) && <Stack direction="row"><Button disabled={!skip || drafts.loading} onClick={() => setSkip(skip - 50)}>{text('上一页', 'Previous')}</Button>
        <Button disabled={!drafts.data?.has_more} onClick={() => setSkip(skip + 50)}>{text('下一页', 'Next')}</Button></Stack>}
      <TextField size="small" label={text('方案名称', 'Plan name')} value={draft.name} disabled={pending} required
        inputProps={{ maxLength: 100 }} sx={{ flex: 1 }} onChange={e => update({ name: e.target.value })} />
    </Stack>
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr)', lg: 'minmax(160px,0.8fr) minmax(220px,1.75fr) minmax(220px,1.05fr)' }, gap: 1.5, alignItems: 'start' }}>
      <Paper component="section" variant="outlined" sx={panel}><Stack spacing={1.25}>
        <Typography component="h2" variant="h6">{text('节点库', 'Node library')}</Typography>
        <TextField size="small" type="search" label={text('查找节点', 'Find a node')} value={query} onChange={e => setQuery(e.target.value)} />
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2,minmax(0,1fr))', lg: '1fr' }, gap: 0.75 }}>
          {options.map(kind => <Button key={kind} variant="outlined" disabled={pending || draft.nodes.length >= 100}
            onClick={() => add(kind)} startIcon={<Add />} sx={{ justifyContent: 'flex-start' }}>{text(library[kind][0], library[kind][1])}</Button>)}
        </Box>
        {!options.length && <Typography color="text.secondary">{text('没有匹配的节点', 'No matching nodes')}</Typography>}
      </Stack></Paper>
      <Paper component="section" variant="outlined" sx={{ ...panel, minHeight: { lg: 420 }, backgroundColor: 'action.hover' }}>
        <Typography component="h2" variant="h6">{text('方案编排', 'Plan sequence')}</Typography>
        {!draft.nodes.length && <Typography sx={{ py: 5, textAlign: 'center' }} color="text.secondary">{text('从节点库选择第一项', 'Choose the first step from the library')}</Typography>}
        <Stack component="ol" sx={{ listStyle: 'none', m: 0, mt: 1, p: 0 }} spacing={1}>
          {draft.nodes.map((item, i) => <Box component="li" key={item.id} onDragOver={e => e.preventDefault()}
            onDrop={e => { e.preventDefault(); if (!pending) move(e.dataTransfer.getData('application/x-health-plan-node'), i); }}>
            <Button fullWidth variant="outlined" aria-pressed={selected === item.id} disabled={pending} draggable={!pending}
              onDragStart={e => e.dataTransfer.setData('application/x-health-plan-node', item.id)} onClick={() => select(item.id)}
              sx={{ justifyContent: 'flex-start', textAlign: 'left', gap: 1.25, bgcolor: selected === item.id ? 'action.selected' : 'background.paper',
                borderColor: selected === item.id ? 'primary.main' : 'divider', px: 1.25, py: 1 }}>
              <Box component="span" sx={{ fontVariantNumeric: 'tabular-nums' }}>{i + 1}</Box>
              <Box component="span" sx={{ overflowWrap: 'anywhere' }}>{item.name || text('未命名节点', 'Unnamed node')}</Box>
            </Button>
          </Box>)}
        </Stack>
      </Paper>
      <Paper component="section" variant="outlined" sx={panel}><Stack spacing={1.5}>
        <Typography component="h2" variant="h6">{text('节点配置', 'Node settings')}</Typography>
        {node ? <>
          <Typography variant="caption" color="text.secondary">{text(library[node.kind][0], library[node.kind][1])} · {index + 1}/{draft.nodes.length}</Typography>
          <TextField size="small" label={text('节点名称', 'Node name')} required disabled={pending} value={node.name} inputProps={{ maxLength: 100 }}
            onChange={e => changeNode({ name: e.target.value })} />
          <TextField size="small" label={text('计划时点', 'Planned timing')} disabled={pending} value={node.timing} inputProps={{ maxLength: 120 }}
            onChange={e => changeNode({ timing: e.target.value })} />
          <TextField size="small" multiline minRows={3} label={text('节点说明', 'Node instructions')} disabled={pending} value={node.description}
            inputProps={{ maxLength: 1000 }} onChange={e => changeNode({ description: e.target.value })} />
          <Divider />
          <Stack direction="row" flexWrap="wrap" gap={0.5}>
            <Button size="small" startIcon={<ArrowUpward />} disabled={pending || index === 0} onClick={() => move(node.id, index - 1)}>{text('上移', 'Move up')}</Button>
            <Button size="small" startIcon={<ArrowDownward />} disabled={pending || index === draft.nodes.length - 1} onClick={() => move(node.id, index + 1)}>{text('下移', 'Move down')}</Button>
            <Button size="small" color="error" startIcon={<DeleteOutline />} disabled={pending} onClick={remove}>{text('移除', 'Remove')}</Button>
          </Stack>
        </> : <Typography color="text.secondary">{text('选择一个节点查看配置', 'Select a node to configure it')}</Typography>}
      </Stack></Paper>
    </Box>
  </Stack>;
}

export default function HealthPlanDrafts() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor?.role === 'admin' ? <DraftWorkspace key={actor.id} /> : null;
}
