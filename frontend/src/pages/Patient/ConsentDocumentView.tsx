import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useCallback, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, CircularProgress, Container, Stack, TextField, Typography } from '@mui/material';
import { useSelector } from 'react-redux';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import httpClient from '../../services/httpClient';
import type { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';

import { ProjectLabel, SignaturePad, validReceipt, type Lines, type ProjectFields } from './ProjectConsent';

interface ConsentDocument extends ProjectFields {
  id: string;
  title: string;
  body: string;
  status: string;
  signed_name: string;
}
function DocumentView({ id, role }: { id: string; role: 'doctor' | 'patient' }) {
  const { text } = useInterface();
  const location = useLocation();
  const returnTo = typeof (location.state as { returnTo?: unknown } | null)?.returnTo === 'string'
    ? (location.state as { returnTo: string }).returnTo
    : `/app/${role}/documents`;
  const [name, setName] = useState('');
  const [ink,setInk] = useState<Lines|null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [submitted, setSubmitted] = useState<ConsentDocument | null>(null);
  const path = `/consent/documents/${encodeURIComponent(id)}`;
  const expected = useRef<string>();
  const load = useCallback(async (signal: AbortSignal) => {
    const { data } = await httpClient.get<ConsentDocument>(path, { signal });
    if (data?.id !== id || typeof data.body !== 'string') throw new Error('invalid document payload');
    if (expected.current && expected.current !== data.version) throw new Error('invalid document version');
    expected.current = data.version;
    return data;
  }, [id, path]);
  const document = useAsyncResource(load, Boolean(id));
  const row = submitted ?? document.data;

  const retrySync = async () => {
    if (busy || role !== 'patient' || row?.sync_status !== 'pending') return;
    setUncertain(false);
    setBusy(true);
    setError('');
    try {
      const {data} = await httpClient.post<ConsentDocument>(path+'/sync');
      if (data?.id !== id || data.version !== row.version || !validReceipt(data)) throw Error();
      setSubmitted(data);
    } catch (failure) {
      const status = (failure as {response?:{status:number}})?.response?.status;
      if (status && [401,403,404,409].includes(status)) {
        setSubmitted(null); setName(''); setInk(null); document.reload();
        return;
      }
      setError(text('尚未确认回执，无需重签，请稍后刷新或重试。','Receipt not confirmed. Retry later without signing again.'));
    } finally { setBusy(false); }
  };

  const respond = async (accepted: boolean) => {
    if (busy || role !== 'patient' || row?.status !== 'pending' || (accepted && (!name.trim() || (row.version && !ink)))) return;
    setUncertain(false);
    setBusy(true);
    setError('');
    try {
      const { data } = await httpClient.post<ConsentDocument>(`${path}/signature`, { signed_name: accepted ? name.trim() : '', accepted,
        ...(row.version ? {version:row.version,strokes:accepted ? ink : undefined} : {}) });
      if (data?.id !== id || data.version !== row.version || data.status !== (accepted ? 'signed' : 'declined') ||
          (accepted && row.version && data.sync_status !== 'pending' && !validReceipt(data))) {
        throw new Error('unconfirmed consent response');
      }
      setSubmitted(data);
      setInk(null);
    } catch {
      setInk(null);
      setUncertain(true);
      setError(text('回应结果未能确认。已重新读取文档，请核对状态后再操作。', 'The response could not be confirmed. The document was reloaded; check its status before trying again.'));
      document.reload();
    } finally {
      setBusy(false);
    }
  };

  const downloadText = async () => {
    setError('');
    try {
      const { data } = await httpClient.get<Blob>(`${path}/text`, { responseType: 'blob' });
      const url = URL.createObjectURL(data);
      try {
        const anchor = window.document.createElement('a');
        anchor.href = url;
        anchor.download = `${row?.title || text('知情同意', 'Informed consent')}.txt`;
        anchor.click();
      } finally { setTimeout(() => URL.revokeObjectURL(url), 0); }
    } catch { setError(text('未能下载文本，请重试。', 'Could not download the text. Please retry.')); }
  };

  return <Container maxWidth="md" sx={{ py: 3 }}><Stack spacing={2}>
    <Box><Button component={Link} to={returnTo}>{returnTo === `/app/${role}/documents` ? text('返回文档列表', 'Back to documents') : text('返回', 'Back')}</Button></Box>
    <WorkspaceHeading mb={0} title={row?.title || text('知情同意', 'Informed consent')} />
    {document.loading && <CircularProgress size={24} aria-label={text('正在读取文档', 'Reading document')} />}
    {!!document.error && <Alert severity="error" action={<Button onClick={document.reload}>{text('重试', 'Retry')}</Button>}>{text('无法读取该文档。', 'Unable to load this document.')}</Alert>}
    {error && (!uncertain || row?.status === 'pending') && <Alert severity="error">{error}</Alert>}
    {row && <>
      <ProjectLabel row={row}/>
      {role === 'patient' && row.sync_status === 'pending' &&
        <Button disabled={busy} onClick={()=>void retrySync()}>{text('重试同步','Retry sync')}</Button>}
      <Box component="section" aria-label={text('文档正文', 'Document text')}
        sx={{ p: { xs: 2, sm: 3 }, borderRadius: 'var(--radius-panel)', bgcolor: 'var(--rehab-surface-lowest)', boxShadow: '0 1px 2px color-mix(in srgb, var(--rehab-ink) 4%, transparent), 0 4px 14px color-mix(in srgb, var(--rehab-ink) 3%, transparent)' }}>
        <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1} sx={{ mb: 1.5 }}>
          <Chip size="small"
            color={row.status === 'signed' ? 'success' : row.status === 'declined' ? 'error' : 'warning'}
            label={row.status === 'signed' ? text('已签署', 'Signed') : row.status === 'declined' ? text('已拒绝', 'Declined') : row.status === 'pending' ? text('待签署', 'Pending signature') : row.status} />
          <Button size="small" onClick={() => void downloadText()}>{text('下载文本', 'Download text')}</Button>
        </Stack>
        <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.75 }}>{row.body}</Typography>
        {row.signed_name && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
            {text('签署人：', 'Signed by: ')}{row.signed_name}
          </Typography>
        )}
      </Box>
      {role === 'patient' && row.status === 'pending' && <Stack component="section" aria-label={text('签署决定', 'Signature decision')} spacing={2}
        sx={{ p: { xs: 2, sm: 3 }, borderRadius: 'var(--radius-panel)', bgcolor: 'action.hover' }}>
        <TextField size="small" label={text('签署姓名', 'Name for signature')} value={name} disabled={busy} inputProps={{maxLength:120}}
          onChange={event => setName(event.target.value)} sx={{ maxWidth: 360 }} />
        {row.version && <SignaturePad key={row.version} disabled={busy} onChange={setInk} />}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} useFlexGap
          sx={{ position: { xs: 'sticky', sm: 'static' }, bottom: 0, zIndex: 2, pt: 1, pb: { xs: 'max(10px, env(safe-area-inset-bottom))', sm: 0 }, bgcolor: { xs: 'background.default', sm: 'transparent' } }}>
          <Button variant="contained" sx={{ minHeight: 44 }} disabled={busy || !name.trim() || (!!row.version && !ink)} onClick={() => void respond(true)}>{text('签署', 'Sign')}</Button>
          <Button variant="outlined" sx={{ minHeight: 44 }} disabled={busy} onClick={() => void respond(false)}>{text('拒绝', 'Decline')}</Button>
        </Stack>
      </Stack>}
    </>}
  </Stack></Container>;
}

export default function ConsentDocumentView() {
  const { text } = useInterface();
  const { documentId = '' } = useParams();
  const actor = useSelector((state: RootState) => state.auth.user);
  if (actor?.role === 'doctor' || actor?.role === 'patient') {
    return <DocumentView key={`${actor.role}:${actor.id}:${documentId}`} role={actor.role} id={documentId} />;
  }
  return <Alert severity="info">{text('当前角色没有知情同意文档的读取权限。', 'Your role cannot view consent documents.')}</Alert>;
}
