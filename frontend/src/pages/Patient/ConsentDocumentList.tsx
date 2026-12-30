import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { DriveFileRenameOutline, ChevronRight } from '@mui/icons-material';
import InformedConsent from '../Doctor/InformedConsent';
import { useCallback } from 'react';
import { Alert, Box, Button, Chip, Paper, ButtonBase, CircularProgress, Container, Stack } from '@mui/material';
import { useSelector } from 'react-redux';
import { Link } from 'react-router-dom';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import httpClient from '../../services/httpClient';
import type { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';

import { ProjectLabel, type ProjectFields } from './ProjectConsent';

interface ConsentRow extends ProjectFields { id: string; title: string; status: string }
function DocumentList() {
  const { text } = useInterface();
  const load = useCallback(async (signal: AbortSignal) => {
    const { data } = await httpClient.get<{ documents: ConsentRow[] }>('/consent/documents', { signal });
    if (!Array.isArray(data?.documents)) throw new Error('invalid document list');
    return data.documents;
  }, []);
  const { data, loading, error, reload } = useAsyncResource(load);
  return <Container maxWidth="md" sx={{ py: 3 }}><Stack spacing={2}>
    <WorkspaceHeading mb={0} icon={<DriveFileRenameOutline color="primary" />} title={text('知情同意文档', 'Informed consent documents')} />
    {loading && <CircularProgress size={24} aria-label={text('正在加载文档', 'Loading documents')} />}
    {!!error && <Alert severity="error" action={<Button onClick={reload}>{text('重试', 'Retry')}</Button>}>{text('无法读取知情同意文档。', 'Unable to load consent documents.')}</Alert>}
    {data?.length === 0 && <Alert severity="info">{text('暂无知情同意文档。', 'No consent documents yet.')}</Alert>}
    {data?.map(row => <Paper key={row.id} variant="outlined">
      <ButtonBase component={Link} to={`/app/patient/documents/${encodeURIComponent(row.id)}`}
        sx={{width:'100%',textAlign:'left',p:2,gap:1,flexWrap:'wrap',borderRadius:'inherit',
          '&:hover':{bgcolor:'action.hover'},'&:active':{bgcolor:'action.selected'},
          '&:focus-visible':{outline:'2px solid',outlineColor:'primary.main'}}}>
        <Box component="span" sx={{flex:'1 1 9rem',overflowWrap:'anywhere',fontWeight:600}}>{row.title}<ProjectLabel row={row}/></Box>
        <Chip size="small" color={row.status === 'pending' ? 'primary' : row.status === 'signed' ? 'success' : 'default'}
          label={row.status === 'signed' ? text('已签署','Signed') : row.status === 'declined' ? text('已拒绝','Declined')
            : row.status === 'pending' ? text('待签署','Pending signature') : row.status} />
        <ChevronRight color="action" />
      </ButtonBase>
    </Paper>)}
  </Stack></Container>;
}

export default function ConsentDocumentList() {
  const { text } = useInterface();
  const actor = useSelector((state: RootState) => state.auth.user);
  if (actor?.role === 'doctor') return <InformedConsent key={actor.id} />;
  if (actor?.role === 'patient') {
    return <DocumentList key={`${actor.role}:${actor.id}`} />;
  }
  return <Alert severity="info">{text('当前角色没有知情同意文档的读取权限。', 'Your role cannot view consent documents.')}</Alert>;
}
