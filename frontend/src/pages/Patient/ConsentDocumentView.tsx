import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useCallback, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Container, Stack, TextField, Typography } from '@mui/material';
import { useSelector } from 'react-redux';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import httpClient from '../../services/httpClient';
import type { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';

interface ConsentDocument {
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [submitted, setSubmitted] = useState<ConsentDocument | null>(null);
  const path = `/consent/documents/${encodeURIComponent(id)}`;
  const load = useCallback(async (signal: AbortSignal) => {
    const { data } = await httpClient.get<ConsentDocument>(path, { signal });
    if (data?.id !== id || typeof data.body !== 'string') throw new Error('invalid document payload');
    return data;
  }, [id, path]);
  const document = useAsyncResource(load, Boolean(id));
  const row = submitted ?? document.data;

  const respond = async (accepted: boolean) => {
    if (busy || role !== 'patient' || row?.status !== 'pending' || (accepted && !name.trim())) return;
    setBusy(true);
    setError('');
    try {
      const { data } = await httpClient.post<ConsentDocument>(`${path}/signature`, { signed_name: name.trim(), accepted });
      if (data?.id !== id || data.status !== (accepted ? 'signed' : 'declined')) {
        throw new Error('unconfirmed consent response');
      }
      setSubmitted(data);
    } catch {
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
    {error && <Alert severity="error">{error}</Alert>}
    {row && <>
      <Box component="section" aria-label={text('文档正文', 'Document text')}>
        <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{row.body}</Typography>
        <Button onClick={() => void downloadText()}>{text('下载文本', 'Download text')}</Button>
      </Box>
      <Typography>{text('状态：', 'Status: ')}{row.status === 'signed' ? text('已签署', 'Signed') : row.status === 'declined' ? text('已拒绝', 'Declined') : row.status === 'pending' ? text('待签署', 'Pending signature') : row.status}{row.signed_name ? ` · ${row.signed_name}` : ''}</Typography>
      {role === 'patient' && row.status === 'pending' && <Stack component="section" aria-label={text('签署决定', 'Signature decision')} spacing={2} alignItems="flex-start">
        <TextField size="small" label={text('签署姓名', 'Name for signature')} value={name} disabled={busy}
          onChange={event => setName(event.target.value)} sx={{ maxWidth: 360 }} />
        <Stack direction="row" spacing={2} useFlexGap sx={{ width: '100%', flexWrap: 'wrap',
          '@container workspace (max-width: 28rem)': { flexDirection: 'column', alignItems: 'stretch' },
        }}>
          <Button variant="outlined" disabled={busy || !name.trim()} onClick={() => void respond(true)}>{text('签署', 'Sign')}</Button>
          <Button variant="outlined" disabled={busy} onClick={() => void respond(false)}>{text('拒绝', 'Decline')}</Button>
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
