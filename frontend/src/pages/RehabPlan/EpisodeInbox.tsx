import React, { useCallback, useState } from 'react';
import { Alert, Box, Button, Divider, Stack, Typography } from '@mui/material';
import { Link } from 'react-router-dom';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import api from '../../services/httpClient';

type Item = { digest?:string; revision:number; owner?:{mine:boolean; name:string; until:string}; patient_name?:string; patient_id:string; plan_id:string; name:string; due:string; checked_at:string; tasks:string[] };

export default function EpisodeInbox() {
  const [open, setOpen] = useState(false);
  const [after, setAfter] = useState<string>();
  const load = useCallback(async (signal: AbortSignal) => {
    const {data} = await api.get<{items: Item[]; after: string | null}>(
      '/rehabilitation/publications/episode-inbox', {signal, params:{after}});
    if (!Array.isArray(data?.items)) throw Error();
    return data;
  }, [after]);
  const {data, loading, reload, error} = useAsyncResource(load, open);
  const [saving,setSaving] = useState(false);
  const [failure,setFailure] = useState('');
  async function take(item:Item) {
    if (saving) return;
    setSaving(true); setFailure('');
    try {
      await api.post('/rehabilitation/publications/plans/' + item.plan_id + '/episode/task',
        {action:item.owner ? 'release' : 'claim', digest:item.digest, revision:item.revision});
    } catch { setFailure('领取状态或依据可能已变化，已重新读取，请核对。'); }
    finally { setSaving(false); reload(); }
  }
  return <Box>
    <Button variant="outlined" aria-expanded={open} onClick={() => { setOpen(!open); setAfter(undefined); }}>
      {open ? '收起随访待办' : '查看跨患者随访待办'}
    </Button>
    {open && <Stack spacing={1.5} sx={{mt:2, overflowWrap:'anywhere'}}>
      <Typography variant="body2">仅显示已开启跟踪且未核对的清单。约每 5 分钟检查一次，进入方案后以最新资料为准。</Typography>
      {failure && <Alert severity="warning">{failure}</Alert>}
      {loading && <Typography role="status">正在读取待办…</Typography>}
      {!!error && <Alert severity="error">待办加载失败，请刷新重试。</Alert>}
      {data && !data.items.length && <Typography>本页没有可查看的待办。</Typography>}
      {data?.items.map(item => <Box key={item.plan_id}>
        <Divider sx={{mb:1}}/>
        <Typography>{item.patient_name || "姓名未记录"} · {item.name}<br/>患者编号 {item.patient_id}</Typography>
        <Typography variant="body2" color="text.secondary">复核日期 {item.due} · 检查于 {new Date(item.checked_at).toLocaleString('zh-CN')}</Typography>
        {item.tasks.map(task => <Typography key={task} variant="body2">{task}</Typography>)}
        {item.owner && <Typography variant="body2">领取人：{item.owner.mine ? '我' : item.owner.name} · 至 {new Date(item.owner.until).toLocaleTimeString()}</Typography>}
        {item.digest && (!item.owner || item.owner.mine) && <Button disabled={saving} onClick={() => take(item)}>
          {item.owner ? '释放待办' : '领取 30 分钟'}</Button>}
        <Button component={Link} to={{search:new URLSearchParams({patientId:item.patient_id,planId:item.plan_id}).toString()}}>打开方案</Button>
      </Box>)}
      <Box><Button disabled={loading} onClick={() => after ? setAfter(undefined) : reload()}>{after ? '返回首页' : '刷新待办'}</Button>
        {data?.after && <Button onClick={() => setAfter(data.after!)}>下一批</Button>}</Box>
    </Stack>}
  </Box>;
}
