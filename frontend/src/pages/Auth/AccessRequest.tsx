import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert, Box, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useDispatch } from 'react-redux';
import { useInterface } from '../../interface/InterfaceProvider';
import httpClient from '../../services/httpClient';
import type { AppDispatch } from '../../store';
import { checkAuthStatus, signOut } from '../../store/slices/authSlice';

type Application = { receipt?: string; status: 'pending' | 'rejected' | 'approved'; reason?: string | null };
type View = 'loading' | 'ready' | 'pending' | 'approved' | 'unavailable';

function parseApplication(data: unknown): Application | null {
  if (data === null) return null;
  if (!data || typeof data !== 'object' || !('status' in data)) throw new Error('Invalid application');
  const row = data as { status: unknown; reason?: unknown };
  if (row.status !== 'pending' && row.status !== 'approved' && row.status !== 'rejected') {
    throw new Error('Invalid application status');
  }
  const { invitation, id } = data as { invitation?: { project_name?: unknown; inviter_name?: unknown }; id?: unknown };
  const receipt = typeof invitation?.project_name === 'string' && typeof invitation.inviter_name === 'string'
    && typeof id === 'string' && /^[a-f0-9]{24}$/.test(id) ? [invitation.project_name, invitation.inviter_name, id].join(' · ') : undefined;
  return { receipt, status: row.status, reason: typeof row.reason === 'string' ? row.reason : null };
}

/** A verified identity needs explicit review before it can access clinical records. */
export default function AccessRequest() {
  const { text } = useInterface();
  const dispatch = useDispatch<AppDispatch>();
  const [role, setRole] = useState('patient');
  const [note, setNote] = useState('');
  const [view, setView] = useState<View>('loading');
  const [receipt, setReceipt] = useState<string>();
  const [reason, setReason] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const messages = {
    missing: text('未查到待处理的申请，请核对后重试。', 'No pending request was found. Check the details and try again.'),
    unconfirmed: text('提交结果暂未确认，请先重新查看申请状态。', 'Check your request status before trying again.'),
    unavailable: text('申请状态暂时无法读取，请重新查看。', 'Request status could not be loaded. Please try again.'),
    logout: text('退出失败，请重试。当前会话尚未确认退出。', 'Sign-out failed. Your session may still be active. Try again.'),
  };
  const [error, setError] = useState<keyof typeof messages | null>(null);
  const controller = useRef<AbortController | null>(null);
  const inFlight = useRef(false);

  const loadApplication = useCallback(async (afterSubmission = false) => {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setView('loading');
    setError(null);
    setReason(null);
    try {
      const { data } = await httpClient.get('/auth/access-applications/mine', { signal: request.signal });
      const application = parseApplication(data);
      if (request.signal.aborted) return;
      setReceipt(application?.receipt);
      setReason(application?.status === 'rejected' ? application.reason || '' : null);
      setView(application?.status === 'pending' ? 'pending' : application?.status === 'approved' ? 'approved' : 'ready');
      if (afterSubmission && application?.status !== 'pending' && application?.status !== 'approved') {
        setError('missing');
      }
    } catch {
      if (request.signal.aborted) return;
      setView('unavailable');
      setError(afterSubmission ? 'unconfirmed' : 'unavailable');
    }
  }, []);

  useEffect(() => {
    void loadApplication();
    return () => controller.current?.abort();
  }, [loadApplication]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (inFlight.current || signingOut || view !== 'ready') return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    const request = new AbortController();
    controller.current = request;
    try {
      const { data } = await httpClient.post('/auth/access-applications', {
        requested_role: role, note,
      }, { signal: request.signal });
      const receipt = parseApplication(data);
      if (!receipt || (receipt.status !== 'pending' && receipt.status !== 'approved')) throw new Error('Unconfirmed receipt');
      if (request.signal.aborted) return;
      setReason(null);
      setReceipt(receipt.receipt);
      setView(receipt.status);
    } catch {
      if (!request.signal.aborted) await loadApplication(true);
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const logout = async () => {
    if (inFlight.current || signingOut) return;
    setSigningOut(true);
    setError(null);
    try { await dispatch(signOut()).unwrap(); }
    catch { setError('logout'); }
    finally { setSigningOut(false); }
  };

  return <Box sx={{ width: 'min(100%, 408px)', mx: 'auto', minWidth: 0 }}>
    <Typography component="h1" className="entry-title">
      {text('申请康复平台接入', 'Request access')}
    </Typography>
    <Typography component="p" className="entry-description">
      {text('身份已验证。管理员关联账号后，才能查看医疗资料。', 'Identity verified. An admin must link your account before you can view health records.')}
    </Typography>
    <Stack spacing={1.5} sx={{ mt: 2.5, textAlign: 'left' }}>
      {view === 'loading' && <Alert severity="info" role="status">{text('正在查看申请状态…', 'Checking request status…')}</Alert>}
      {view === 'pending' && receipt && <Typography sx={{ overflowWrap:'anywhere' }}>{text('邀请项目、邀请人和申请编号', 'Project, inviter and request ID')}<br/>{receipt}</Typography>}
      {view === 'pending' && <Alert severity="success" role="status">{text('申请已提交，等待管理员关联到已有人员。', 'Request submitted. An administrator will link it to an existing person.')}</Alert>}
      {view === 'approved' && <Alert severity="info" role="status">{text('申请已处理，请重新检查关联状态。', 'Your request has been processed. Check your access again.')}</Alert>}
      {reason !== null && <Alert severity="warning">{reason
        ? text(`上次申请未通过：${reason}`, `Your previous request was declined: ${reason}`)
        : text('上次申请未通过。', 'Your previous request was declined.')}</Alert>}
      {error && <Alert severity="error">{messages[error]}</Alert>}
      {view === 'unavailable' && <button className="entry-link" type="button" disabled={signingOut} onClick={() => void loadApplication()}>
        {text('重新查看申请状态', 'Retry request status')}
      </button>}
      {view === 'ready' && <Box component="form" onSubmit={submit}>
        <Stack spacing={1.5}>
          <TextField select fullWidth size="small" label={text('申请角色', 'Requested role')}
            SelectProps={{ MenuProps: { sx: { '& .MuiMenuItem-root': { whiteSpace: 'normal' } } } }}
            value={role} onChange={event => setRole(event.target.value)} disabled={submitting || signingOut}>
            <MenuItem value="patient">{text('患者', 'Patient')}</MenuItem>
            <MenuItem value="doctor">{text('医生', 'Doctor')}</MenuItem>
            <MenuItem value="health_manager">{text('康复治疗师', 'Rehabilitation therapist')}</MenuItem>
          </TextField>
          <TextField fullWidth size="small" label={text('补充说明（选填）', 'Note (optional)')}
            value={note} onChange={event => setNote(event.target.value)} disabled={submitting || signingOut}
            inputProps={{ maxLength: 500 }} />
          <button className="entry-primary" type="submit" disabled={submitting || signingOut}>
            {submitting ? text('提交中…', 'Submitting…') : text('提交接入申请', 'Submit access request')}
          </button>
        </Stack>
      </Box>}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 1 }}>
        <button className="entry-link" type="button" disabled={submitting || signingOut}
          onClick={() => dispatch(checkAuthStatus())}>{text('重新检查关联状态', 'Check linkage status')}</button>
        <button className="entry-link" type="button" disabled={submitting || signingOut}
          onClick={() => void logout()}>{signingOut ? text('退出中…', 'Signing out…') : text('退出当前身份', 'Sign out')}</button>
      </Box>
    </Stack>
  </Box>;
}
