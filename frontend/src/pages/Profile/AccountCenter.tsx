import { useDecision } from '../../hooks/useDecision';
import React, { useCallback, useState } from 'react';
import { Alert, Button, Divider, Paper, Stack, Typography } from '@mui/material';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { clearLegacyCredentials, loginPageUrl } from '../../services/authSession';
import api from '../../services/httpClient';

const kinds = { web: '原生账号 · Web', native: '原生账号 · 客户端', oneid: 'OneID · 浏览器', mini: 'OneID · 小程序' };
type Session = { id:string; kind:keyof typeof kinds; current:boolean; created:string|null; expires:string; parent?:string };
type Account = { bindings:{ active:boolean; verified:string; role:string }[]; patient_id?:string; sessions:Session[] };
const endpoint = '/users/me/account';

export default function AccountCenter({ oneid, patient }: { oneid:boolean; patient:boolean }) {
  const { ask, prompt } = useDecision();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const load = useCallback(async (signal:AbortSignal) => {
    const {data} = await api.get<Account>(endpoint,{signal});
    if (!Array.isArray(data.sessions) || !Array.isArray(data.bindings)) throw Error();
    return data;
  }, []);
  const {data, error, loading, reload} = useAsyncResource(load, open);
  async function end(id:string) {
    const all = id === 'all';
    const cascade = data?.sessions.some(s => s.parent === id);
    if (!await ask('revoke', all ? '退出全部康复端会话，包括当前设备？OneID 网站登录不受影响。'
      : cascade ? '退出该浏览器及其关联的小程序会话？' : '退出这次登录？')) return;
    setBusy(true); setMessage('');
    try {
      const result = await api.delete(endpoint + '/sessions/' + id);
      if (all && result.data.signed_out) {
        clearLegacyCredentials();
        window.location.replace(loginPageUrl());
        return;
      }
      if (!result.data.revoked) throw Error();
      reload();
    } catch { setMessage('未能确认退出结果，请刷新会话列表后核对。'); }
    finally { setBusy(false); }
  }
  return <Paper variant="outlined" sx={{mt:3,p:2,overflowWrap:'anywhere'}}>
    {prompt}
    <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap">
      <Typography component="h2" variant="h6">账号与登录设备</Typography>
      <Button aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '收起账号中心' : '管理登录'}</Button>
    </Stack>
    <Typography variant="body2">当前登录：{oneid ? 'OneID 统一身份' : '原生账号'}</Typography>
    {open && <Stack spacing={1.5} mt={2}>
      {loading && <Typography role="status">正在核对登录…</Typography>}
      {(message || !!error) && <Alert severity="error">{message || '暂时无法读取账号信息。'}</Alert>}
      {data && <>
        <Typography>OneID 绑定：{!data.bindings.length ? '未绑定' : data.bindings.map(b =>
          (b.active ? '已审核' : '未启用或需复核') + (b.verified ? ' · ' + new Date(b.verified).toLocaleDateString() : '')).join('；')}</Typography>
        {!data.bindings.length && <Typography variant="body2">从 OneID 登录入口提交接入申请，由管理员核对现有账号。不会按姓名或邮箱自动合并。</Typography>}
        {patient && <Typography>本人档案：{data.patient_id || '尚无可用的本人关联，请联系负责医护'}</Typography>}
        <Divider/>
        <Typography variant="body2">按登录会话列出，并非设备在线状态。到期时间为本地上限；退出浏览器也会退出其关联的小程序。</Typography>
        {!data.sessions.length && <Typography>暂无可单独管理的会话</Typography>}
        {data.sessions.map(s => <Stack key={s.id} direction="row" alignItems="center" flexWrap="wrap" gap={1}>
          <Stack flex={1} minWidth={160}>
            <Typography>{kinds[s.kind]} · {s.id.slice(0,6)}{s.current && '（当前）'}</Typography>
            <Typography variant="body2" color="text.secondary">
              {s.created && new Date(s.created).toLocaleString() + ' 登录 · '}{new Date(s.expires).toLocaleString()} 到期
              {s.parent && ' · 关联 ' + s.parent.slice(0,6)}
            </Typography>
          </Stack>
          {!s.current && <Button disabled={busy} onClick={() => end(s.id)}>退出此设备</Button>}
        </Stack>)}
      </>}
      <Stack direction="row" flexWrap="wrap" gap={1}>
        <Button disabled={busy || loading} onClick={() => {setMessage(''); reload();}}>刷新会话</Button>
        {data && <Button disabled={busy} color="error" onClick={() => end('all')}>退出全部设备</Button>}
      </Stack>
    </Stack>}
  </Paper>;
}
