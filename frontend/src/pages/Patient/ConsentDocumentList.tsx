import { useCallback } from 'react';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { useSelector } from 'react-redux';
import { Link } from 'react-router-dom';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import httpClient from '../../services/httpClient';
import type { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';

interface ConsentRow { id: string; title: string; status: string }
function DocumentList({ role }: { role: 'doctor' | 'patient' }) {
  const { text } = useInterface();
  const load = useCallback(async (signal: AbortSignal) => {
    const { data } = await httpClient.get<{ documents: ConsentRow[] }>('/consent/documents', { signal });
    if (!Array.isArray(data?.documents)) throw new Error('invalid document list');
    return data.documents;
  }, []);
  const { data, loading, error, reload } = useAsyncResource(load);
  return <Stack spacing={2}>
    <Typography variant="h5" component="h1">{text('知情同意文档', 'Informed consent documents')}</Typography>
    {role === 'doctor' && <Box><Button component={Link} to="/app/doctor/informed-consent">{text('发起知情同意', 'Create consent request')}</Button></Box>}
    {loading && <CircularProgress size={24} aria-label={text('正在加载文档', 'Loading documents')} />}
    {!!error && <Alert severity="error" action={<Button onClick={reload}>{text('重试', 'Retry')}</Button>}>{text('无法读取知情同意文档。', 'Unable to load consent documents.')}</Alert>}
    {data?.length === 0 && <Typography color="text.secondary">{text('暂无知情同意文档。', 'No consent documents yet.')}</Typography>}
    {data?.map(row => <Box key={row.id}>
      <Button component={Link} to={`/app/${role}/documents/${encodeURIComponent(row.id)}`}>
        {row.title}（{row.status === 'signed' ? text('已签署', 'Signed') : row.status === 'declined' ? text('已拒绝', 'Declined') : row.status === 'pending' ? text('待签署', 'Pending signature') : row.status}）
      </Button>
    </Box>)}
  </Stack>;
}

export default function ConsentDocumentList() {
  const { text } = useInterface();
  const actor = useSelector((state: RootState) => state.auth.user);
  if (actor?.role === 'doctor' || actor?.role === 'patient') {
    return <DocumentList key={`${actor.role}:${actor.id}`} role={actor.role} />;
  }
  return <Alert severity="info">{text('当前角色没有知情同意文档的读取权限。', 'Your role cannot view consent documents.')}</Alert>;
}
