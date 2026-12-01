import { useCallback, useEffect, useState } from 'react';
import { Alert, Autocomplete, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, List, ListItemButton, ListItemText, Stack, Tab, Tabs, TextField, Typography } from '@mui/material';
import httpClient from '../../services/httpClient';
import { useInterface } from '../../interface/InterfaceProvider';
import { useAsyncResource } from '../../hooks/useAsyncResource';

type Status = 'pending' | 'approved' | 'rejected';
type Candidate = { id: string; name: string };
interface Application { id: string; requested_role: string; note: string; status: Status; local_user_id?: string; reason?: string }
const roles: Record<string, [string, string]> = { patient: ['患者','Patient'], doctor: ['医生','Doctor'], health_manager: ['健管师','Care manager'] };

function Review({ row, close, completed }: { row: Application; close: () => void; completed: () => void }) {
  const { text } = useInterface();
  const [candidate, select] = useState<Candidate | null>(null);
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [options, setOptions] = useState<Candidate[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lookupFailed, setLookupFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [evidence, setEvidence] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const endpoint = '/auth/access-applications/' + encodeURIComponent(row.id);
  useEffect(() => {
    if (row.status !== 'pending') return;
    const controller = new AbortController();
    setLoading(true); setLookupFailed(false); setMore(false);
    const timer = window.setTimeout(async () => {
      try {
        const { data } = await httpClient.get<{items: Candidate[]; more: boolean}>(endpoint + '/candidates', {
          params: {q:query, skip:offset, limit:20}, signal:controller.signal,
        });
        if (!controller.signal.aborted) {
          setOptions(previous => offset ? [...previous, ...data.items] : data.items); setMore(data.more);
        }
      } catch { if (!controller.signal.aborted) setLookupFailed(true); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [endpoint, row.status, query, offset, retry]);
  const decide = async (approved: boolean) => {
    if (busy || (approved ? !candidate || !evidence.trim() : !reason.trim())) return;
    setBusy(true); setFailed('');
    try {
      await httpClient.post(endpoint + '/decision', {
        approved, local_user_id: approved ? candidate!.id : '', evidence_reference: approved ? evidence.trim() : '',
        reason: approved ? '' : reason.trim(),
      });
      completed();
    } catch { setBusy(false); setFailed(text('处理结果未确认，请核对人员和申请状态后再试。','Decision unconfirmed. Check the account and application status before retrying.')); }
  };
  return <Dialog open fullWidth maxWidth="sm" onClose={() => { if (!busy) close(); }}>
    <DialogTitle>{text('接入申请详情','Access application details')}</DialogTitle>
    <DialogContent><Stack spacing={2} sx={{pt:1}}>
      <Typography>{text(...(roles[row.requested_role] || [row.requested_role,row.requested_role] as [string,string]))} · {row.note || text('未填写说明','No note')}</Typography>
      {row.status === 'pending' ? <>
        <Autocomplete options={options} loading={loading} disabled={busy} value={candidate}
          filterOptions={items => items} isOptionEqualToValue={(a,b) => a.id === b.id}
          getOptionLabel={item => (item.name || text('未命名','Unnamed')) + ' · ' + item.id}
          onChange={(_, value) => select(value)} onInputChange={(_, value, why) => {
            if (why === 'input' || why === 'clear') { select(null); setOffset(0); setQuery(value); setOptions([]); }
          }} noOptionsText={text('没有匹配的可绑定账号','No matching available account')}
          renderInput={params => <TextField {...params} inputProps={{...params.inputProps,maxLength:100}}
            label={text('按姓名或编号选择本地人员','Find a local account by name or ID')} />} />
        {lookupFailed && <Alert severity="warning" action={<Button onClick={() => setRetry(x => x+1)}>{text('重试','Retry')}</Button>}>{text('账号目录读取失败','Could not load accounts')}</Alert>}
        {more && <Button disabled={loading || busy} onClick={() => setOffset(options.length)}>{text('更多匹配人员','More matches')}</Button>}
        <TextField label={text('通过时的核实依据','Verification evidence for approval')} value={evidence} disabled={busy} onChange={e => setEvidence(e.target.value)} />
        <TextField label={text('拒绝原因','Reason for rejection')} value={reason} disabled={busy} onChange={e => setReason(e.target.value)} />
      </> : <Typography>{row.local_user_id || row.reason}</Typography>}
      {failed && <Alert severity="error">{failed}</Alert>}
    </Stack></DialogContent>
    <DialogActions><Button disabled={busy} onClick={close}>{text('关闭','Close')}</Button>
      {row.status === 'pending' && <><Button color="warning" disabled={busy || !reason.trim()} onClick={() => void decide(false)}>{text('拒绝','Reject')}</Button>
        <Button variant="contained" disabled={busy || !candidate || !evidence.trim()} onClick={() => void decide(true)}>{text('通过','Approve')}</Button></>}
    </DialogActions>
  </Dialog>;
}

export default function AccessApplications() {
  const { text } = useInterface();
  const [status, setStatus] = useState<Status>('pending');
  const [selected, select] = useState<Application | null>(null);
  const load = useCallback(async (signal: AbortSignal) => {
    const { data } = await httpClient.get<{applications:Application[]}>('/auth/access-applications', {params:{status},signal});
    if (!Array.isArray(data?.applications)) throw new Error('Invalid access applications');
    return data.applications;
  }, [status]);
  const rows = useAsyncResource(load);
  return <Stack spacing={2}>
    <Typography variant="h5" component="h1">{text('接入申请','Access applications')}</Typography>
    <Tabs value={status} onChange={(_, next) => setStatus(next)}>
      <Tab value="pending" label={text('待审核','Pending')} /><Tab value="approved" label={text('已通过','Approved')} /><Tab value="rejected" label={text('已拒绝','Rejected')} />
    </Tabs>
    {rows.loading && <CircularProgress size={22} />}
    {!!rows.error && <Alert severity="error" action={<Button onClick={rows.reload}>{text('重试','Retry')}</Button>}>{text('暂时无法读取接入申请。','Could not load applications.')}</Alert>}
    {rows.data?.length === 0 && <Typography>{text('当前状态没有申请。','No applications with this status.')}</Typography>}
    <Box><List disablePadding>{rows.data?.map(row => <ListItemButton divider key={row.id} onClick={() => select(row)}>
      <ListItemText primary={text(...(roles[row.requested_role] || [row.requested_role,row.requested_role] as [string,string]))} secondary={row.note} />
      {status === 'pending' ? text('审核','Review') : text('详情','Details')}
    </ListItemButton>)}</List></Box>
    {selected && <Review key={selected.id} row={selected} close={() => select(null)} completed={() => { select(null); rows.reload(); }} />}
  </Stack>;
}
