import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { formDialogSx, useFormExit } from '../../hooks/useFormExit';
import { useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Autocomplete, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress, List, ListItemButton, Paper, Stack, Tab, Tabs, TextField, Typography } from '@mui/material';
import { ChevronRight, Refresh } from '@mui/icons-material';
import { isAxiosError } from 'axios';
import httpClient from '../../services/httpClient';
import { useInterface } from '../../interface/InterfaceProvider';
import { useAsyncResource } from '../../hooks/useAsyncResource';

type Status = 'pending' | 'approved' | 'rejected';
type Candidate = { id: string; name: string };
interface Application { invitation?: { project_name:string; project_id:number; inviter_name:string }; id: string; requested_role: string; note: string; status: Status; created_at?: string; local_user_id?: string; reason?: string }
const roles: Record<string, [string, string]> = { patient: ['患者', 'Patient'], doctor: ['医生', 'Doctor'], health_manager: ['康复治疗师', 'Rehabilitation therapist'] };
const states: Record<Status, [string, string]> = { pending: ['待审核', 'Pending'], approved: ['已通过', 'Approved'], rejected: ['已拒绝', 'Rejected'] };

function Review({ row, close, completed, refresh }: { row: Application; close: () => void; completed: () => void; refresh: () => void }) {
  const { text } = useInterface();
  const [candidate, select] = useState<Candidate | null>(null);
  const [query, setQuery] = useState('');
  const [accountInput, setAccountInput] = useState('');
  const accountLabel = (item: Candidate) => (item.name || text('未命名', 'Unnamed')) + ' · ' + item.id;
  const [offset, setOffset] = useState(0);
  const [options, setOptions] = useState<Candidate[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lookupFailed, setLookupFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [evidenceByAccount, setEvidenceByAccount] = useState(() => new Map<string, string>());
  const evidence = candidate ? evidenceByAccount.get(candidate.id) || '' : '';
  const [reason, setReason] = useState('');
  const [decision, setDecision] = useState<'approve' | 'reject'>('approve');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const [resolvedElsewhere, setResolvedElsewhere] = useState(false);
  const exit = useFormExit(!resolvedElsewhere && Boolean(candidate || evidenceByAccount.size || reason), busy, resolvedElsewhere ? refresh : close);
  const endpoint = '/auth/access-applications/' + encodeURIComponent(row.id);
  useEffect(() => {
    if (row.status !== 'pending') return;
    const controller = new AbortController();
    setLoading(true);
    setLookupFailed(false);
    const timer = window.setTimeout(async () => {
      try {
        const { data } = await httpClient.get<{items: Candidate[]; more: boolean}>(endpoint + '/candidates', {
          params: {q:query, skip:offset, limit:20}, signal:controller.signal,
        });
        if (!controller.signal.aborted) {
          if (!Array.isArray(data?.items) || data.items.some(item => !item?.id)) throw new Error('Invalid candidates');
          setOptions(previous => offset ? [...previous, ...data.items] : data.items);
          setMore(data.more);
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
      const { data } = await httpClient.post<Application>(endpoint + '/decision', {
        approved, local_user_id: approved ? candidate!.id : '', evidence_reference: approved ? evidence.trim() : '',
        reason: approved ? '' : reason.trim(),
      });
      if (data?.id !== row.id || data.requested_role !== row.requested_role ||
          data.status !== (approved ? 'approved' : 'rejected') || (approved && data.local_user_id !== candidate?.id)) {
        throw new Error('Unconfirmed decision');
      }
      exit.markSaved();
      completed();
    } catch (error) {
      setBusy(false);
      if (isAxiosError(error) && error.response?.data?.detail?.code === 'APPLICATION_NOT_PENDING') {
        setResolvedElsewhere(true);
        setFailed(text('该申请已离开待审核队列。', 'This application has left the pending queue.'));
      } else if (isAxiosError(error) && ['IDENTITY_REVIEW_REQUIRED','INVITATION_INVALID'].includes(error.response?.data?.detail?.code)) {
        setFailed(text('信息待核验，请核对 MedVault 项目、邀请人和患者档案。', 'Verify the MedVault project, inviter and patient record.'));
      } else {
        setFailed(text('处理结果未确认，请核对人员和申请状态后再试。', 'Decision unconfirmed. Check the account and application status before retrying.'));
      }
    }
  };
  return <Dialog open fullWidth maxWidth="sm" aria-labelledby="application-review-title" sx={formDialogSx} onClose={exit.requestClose}>
    {exit.prompt}
    <DialogTitle id="application-review-title">{text('接入申请详情', 'Access application details')}</DialogTitle>
    <DialogContent dividers>
      <Stack spacing={2.5}>
        <Stack spacing={1} sx={{ bgcolor: 'action.hover', borderRadius: 'var(--radius-inset)', p: 2, overflowWrap: 'anywhere' }}>
          <Stack direction="row" gap={1} flexWrap="wrap" alignItems="center">
            <Typography variant="subtitle1" fontWeight={700}>{text(...(roles[row.requested_role] || [row.requested_role, row.requested_role]))}</Typography>
            <Chip size="small" label={text(...states[row.status])} />
          </Stack>
          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{row.invitation ? <>{row.invitation.project_name} · #{row.invitation.project_id} · {row.invitation.inviter_name}<br/>{text('申请编号 ', 'Request ID ')}{row.id}</> : row.note || text('未填写说明', 'No note')}</Typography>
        </Stack>
        {row.status === 'pending' && !resolvedElsewhere && <>
          <Tabs value={decision} onChange={(_, next) => { setDecision(next); setFailed(''); }} aria-label={text('处理方式', 'Decision type')}>
            <Tab disabled={busy} sx={{ minWidth: 0 }} value="approve" label={text('核实并通过', 'Verify and approve')} />
            <Tab disabled={busy} sx={{ minWidth: 0 }} value="reject" label={text('拒绝申请', 'Reject request')} />
          </Tabs>
          {decision === 'approve' ? <Stack spacing={1.5}>
            <Autocomplete options={options} loading={loading} disabled={busy} value={candidate} inputValue={accountInput} clearOnBlur={false}
              filterOptions={items => items} isOptionEqualToValue={(a, b) => a.id === b.id}
              getOptionLabel={accountLabel}
              onChange={(_, value) => {
                setFailed('');
                select(value);
                if (value) setAccountInput(accountLabel(value));
              }} onInputChange={(_, value, why) => {
                if (why !== 'input' && why !== 'clear') return;
                setAccountInput(value);
                setFailed('');
                select(null);
                if (value === query) return;
                setOffset(0);
                setQuery(value);
                setOptions([]);
                setMore(false);
              }} noOptionsText={text('没有匹配的可绑定账号', 'No matching available account')}
              renderOption={(props, item) => <Box component="li" {...props} sx={{ overflowWrap: 'anywhere' }}>
                {accountLabel(item)}
              </Box>}
              renderInput={params => <TextField {...params} inputProps={{ ...params.inputProps, maxLength: 100 }}
                label={text('按姓名或编号选择本地人员', 'Find a local account by name or ID')} />} />
            {lookupFailed && <Alert severity="warning" action={<Button disabled={busy} onClick={() => setRetry(x => x + 1)}>{text('重试', 'Retry')}</Button>}>{text('账号目录读取失败', 'Could not load accounts')}</Alert>}
            {more && !lookupFailed && <Button disabled={loading || busy} onClick={() => setOffset(offset + 20)} sx={{ alignSelf: 'flex-start' }}>{text('更多匹配人员', 'More matches')}</Button>}
            {candidate && <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
              {text('将绑定本地账号：', 'Local account to link: ')}{accountLabel(candidate)}
            </Typography>}
            <TextField required label={text('通过时的核实依据', 'Verification evidence for approval')} multiline minRows={2} value={evidence} disabled={busy || !candidate}
              onChange={event => {
                if (!candidate) return;
                const next = new Map(evidenceByAccount);
                if (event.target.value) next.set(candidate.id, event.target.value);
                else next.delete(candidate.id);
                setEvidenceByAccount(next);
              }} />
          </Stack> : <TextField required label={text('拒绝原因', 'Reason for rejection')} multiline minRows={2} value={reason} disabled={busy} onChange={e => setReason(e.target.value)} />}
        </>}
        {row.status === 'approved' && row.local_user_id && <Box sx={{ overflowWrap: 'anywhere' }}>
          <Typography color="text.secondary" variant="body2">{text('已绑定本地账号', 'Linked local account')}</Typography>
          <Typography>{row.local_user_id}</Typography>
        </Box>}
        {row.status === 'rejected' && row.reason && <Box sx={{ overflowWrap: 'anywhere' }}>
          <Typography color="text.secondary" variant="body2">{text('拒绝原因', 'Reason for rejection')}</Typography>
          <Typography sx={{ whiteSpace: 'pre-wrap' }}>{row.reason}</Typography>
        </Box>}
        {failed && <Alert severity={resolvedElsewhere ? 'info' : 'error'}>{failed}</Alert>}
      </Stack>
    </DialogContent>
    <DialogActions sx={{ flexWrap: 'wrap', gap: 0.5 }}>
      {resolvedElsewhere
        ? <Button onClick={refresh}>{text('返回并刷新列表', 'Return and refresh')}</Button>
        : <Button disabled={busy} onClick={exit.requestClose}>{text('关闭', 'Close')}</Button>}
      {row.status === 'pending' && !resolvedElsewhere && <Button variant="contained"
        color={decision === 'reject' ? 'error' : 'primary'}
        disabled={busy || (decision === 'approve' ? !candidate || !evidence.trim() : !reason.trim())}
        onClick={() => void decide(decision === 'approve')}>
        {busy ? text('提交中…', 'Submitting…') : decision === 'approve' ? text('通过', 'Approve') : text('拒绝', 'Reject')}
      </Button>}
    </DialogActions>
  </Dialog>;
}

export default function AccessApplications({ embedded = false }: { embedded?: boolean } = {}) {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor?.role === 'admin' ? <ApplicationQueue key={actor.id} embedded={embedded} /> : null;
}

function ApplicationQueue({ embedded = false }: { embedded?: boolean }) {
  const { text, preferences } = useInterface();
  const [params, setParams] = useSearchParams();
  const filter = params.get('status');
  const status: Status = filter === 'approved' || filter === 'rejected' ? filter : 'pending';
  const [selected, select] = useState<Application | null>(null);
  const load = useCallback(async (signal: AbortSignal) => {
    const { data } = await httpClient.get<{applications:Application[]}>('/auth/access-applications', {params:{status},signal});
    if (!Array.isArray(data?.applications) || data.applications.some(row => !row.id || row.status !== status)) throw new Error('Invalid access applications');
    return data.applications;
  }, [status]);
  const rows = useAsyncResource(load);
  const [notice, setNotice] = useState('');
  const dateFormat = new Intl.DateTimeFormat(preferences.language, { dateStyle: 'medium', timeStyle: 'short' });
  return <Stack spacing={2}>
    {!embedded ? (
      <WorkspaceHeading mb={0} title={text('接入申请', 'Access applications')}>
        <Button startIcon={<Refresh />} disabled={rows.loading} onClick={rows.reload}>{text('刷新列表', 'Refresh list')}</Button>
      </WorkspaceHeading>
    ) : (
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button size="small" startIcon={<Refresh />} disabled={rows.loading} onClick={rows.reload}>{text('刷新列表', 'Refresh list')}</Button>
      </Box>
    )}
    {notice && <Alert severity="success" onClose={() => setNotice('')}>{notice}</Alert>}
    <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
      <Tabs value={status} variant="fullWidth" aria-label={text('申请状态', 'Application status')}
        onChange={(_, next) => { setParams(next === 'pending' ? {} : { status: next }, { replace: true }); setNotice(''); }} sx={{ borderBottom: 1, borderColor: 'divider' }}>
        {Object.entries(states).map(([value, label]) => <Tab key={value} value={value} label={text(...label)} sx={{ minWidth: 0 }} />)}
      </Tabs>
      <Box aria-live="polite" aria-busy={rows.loading}>
        {rows.loading && <LinearProgress aria-label={text('正在读取申请', 'Loading applications')} />}
        {!!rows.error && <Alert severity="error" sx={{ m: 2 }} action={<Button onClick={rows.reload}>{text('重试', 'Retry')}</Button>}>{text('暂时无法读取接入申请。', 'Could not load applications.')}</Alert>}
        {rows.data?.length === 0 && <Typography color="text.secondary" sx={{ py: 5, px: 2, textAlign: 'center' }}>
          {status === 'pending' ? text('没有待审核的申请。', 'No applications need review.') : text('当前状态没有申请。', 'No applications with this status.')}
        </Typography>}
      </Box>
      <List disablePadding>{rows.data?.map((row, index) => {
        const createdAt = row.created_at && new Date(row.created_at);
        return <ListItemButton divider={index < rows.data!.length - 1} key={row.id} onClick={() => select(row)}
          sx={{ gap: 2, px: { xs: 2, sm: 3 }, py: 2 }}>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography fontWeight={700} sx={{ overflowWrap: 'anywhere' }}>{text(...(roles[row.requested_role] || [row.requested_role, row.requested_role]))}</Typography>
            <Typography variant="body2" color="text.secondary" noWrap={!row.invitation} sx={{overflowWrap:'anywhere'}}>{row.invitation ? <>{row.invitation.project_name} · #{row.invitation.project_id} · {row.invitation.inviter_name}<br/>{text('申请编号 ', 'Request ID ')}{row.id}</> : row.note || text('未填写说明', 'No note')}</Typography>
            {createdAt && Number.isFinite(createdAt.valueOf()) && <Typography variant="caption" color="text.secondary">{dateFormat.format(createdAt)}</Typography>}
          </Box>
          <Stack direction="row" alignItems="center" gap={0.25} color="primary.main" sx={{ flexShrink: 0 }}>
            <Typography variant="body2">{status === 'pending' ? text('审核', 'Review') : text('详情', 'Details')}</Typography><ChevronRight fontSize="small" />
          </Stack>
        </ListItemButton>;
      })}</List>
    </Paper>
    {selected && <Review key={selected.id} row={selected} close={() => select(null)}
      refresh={() => { select(null); rows.reload(); }}
      completed={() => { select(null); rows.reload(); setNotice(text('审批结果已保存。', 'Decision saved.')); }} />}
  </Stack>;
}
