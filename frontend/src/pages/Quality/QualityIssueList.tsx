import { recordTable } from '../../components/common/recordTable';
import { useEffect, useState } from 'react';
import { Alert, Box, Button, Checkbox, CircularProgress, FormControlLabel, Paper, Stack, Table,
  TableBody, TableCell, TableContainer, TableHead, TablePagination, TableRow } from '@mui/material';
import { qualityApi } from '../../services/quality';
import type { QualityIssue, QualityPage } from '../../types/quality';
import { issueStatusLabels, qualityError, qualityTime } from '../../utils/quality';
import { useInterface } from '../../interface/InterfaceProvider';

export default function QualityIssueList({ patientId, actor, patientNames, onOpen, refresh }: {
  patientId?: string; actor: {id: string; role: string}; patientNames: Map<string, string>;
  onOpen: (id: string) => void; refresh: number;
}) {
  const { text } = useInterface();
  const statusName = (key: QualityIssue['status']) => text(issueStatusLabels[key], {
    open:'Open', in_progress:'In progress', pending_review:'Awaiting review', closed:'Closed',
  }[key]);
  const [status, setStatus] = useState('');
  const [mine, setMine] = useState(false);
  const [page, setPage] = useState(0);
  const [limit, setLimit] = useState(20);
  const [response, setResponse] = useState<QualityPage<QualityIssue> | null>(null);
  const [responseKey, setResponseKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const key = JSON.stringify([patientId, status, mine, page, limit]);
  useEffect(() => {
    const controller = new AbortController();
    setResponse(null); setLoading(true); setError('');
    qualityApi.issues({patient_id: patientId, status: status || undefined,
      assignee_id: mine ? actor.id : undefined, skip: page * limit, limit}, controller.signal).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!data || !Array.isArray(data.items) || !Number.isSafeInteger(data.total) || data.total < data.items.length
          || data.skip !== page * limit || data.limit !== limit || data.items.length > limit
          || data.items.some(row => !row.id || !(row.status in issueStatusLabels) || (patientId && row.patient_id !== patientId))) throw new Error('invalid issue list');
      const last = Math.max(0, Math.ceil(data.total / limit) - 1);
      if (page > last) { setPage(last); return; }
      setResponse(data); setResponseKey(key);
    }).catch(failure => { if (!controller.signal.aborted) setError(qualityError(failure, '问题列表加载失败，请重试。')); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  // key contains all applied filters and paging.

  }, [key, refresh, reload, actor.id]);
  const visible = responseKey === key ? response : null;
  return <Stack spacing={2}>
    <Box component="details" sx={{ '& summary': { cursor: 'pointer', minHeight: 44, py: 1, color: 'primary.main', overflowWrap: 'anywhere' } }}>
      <summary>{text('筛选问题', 'Filter issues')} · {status ? statusName(status as QualityIssue['status']) : text('全部状态', 'All statuses')}{mine ? ` · ${text('只看分派给我', 'Assigned to me')}` : ''}</summary>
    <Stack direction="row" spacing={0.5} useFlexGap flexWrap="wrap" role="group" aria-label={text('问题状态','Issue status')}
      sx={{ display:{xs:'grid',sm:'flex'}, gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,5.5rem),1fr))',
        '& button':{overflowWrap:'anywhere'} }}>
      {['', ...Object.keys(issueStatusLabels)].map(key =>
        <Button key={key} variant={status === key ? 'contained' : 'outlined'} aria-pressed={status === key}
          sx={{minHeight:44,minWidth:0,px:1}} onClick={() => {setStatus(key);setPage(0);}}>
          {key ? statusName(key as QualityIssue['status']) : text('全部','All')}
        </Button>)}
    </Stack>
      {actor.role !== 'admin' && <FormControlLabel control={<Checkbox checked={mine} onChange={event => { setMine(event.target.checked); setPage(0); }} />} label={text('只看分派给我', 'Assigned to me')} />}
    </Box>
    <Button sx={{ alignSelf: 'flex-start' }} disabled={loading} onClick={() => setReload(value => value + 1)}>{text('刷新问题列表', 'Refresh issues')}</Button>
    {loading && <CircularProgress size={24} aria-label={text('正在加载过程问题', 'Loading issues')} />}{error && <Alert severity="error" action={<Button onClick={() => setReload(value => value + 1)}>{text('重试', 'Retry')}</Button>}>{error}</Alert>}
    {visible && <>
      {visible.items.length === 0 ? <Alert severity="info">{text('当前范围暂无可查看问题，不能据此判定没有历史问题或过程已达标。', 'No issues are available in this scope. This does not establish that there is no history or that the process met its target.')}</Alert> : <TableContainer component={Paper} variant="outlined"><Table sx={[{minWidth:650}, recordTable]} size="small" aria-label={text('人工问题处置列表', 'Issue handling list')}>
        <TableHead><TableRow><TableCell>{text('问题', 'Issue')}</TableCell><TableCell>{text('患者', 'Patient')}</TableCell><TableCell>{text('状态', 'Status')}</TableCell><TableCell>{text('更新时间', 'Updated')}</TableCell><TableCell>{text('操作', 'Actions')}</TableCell></TableRow></TableHead>
        <TableBody>{visible.items.map(issue => <TableRow key={issue.id}>
          <TableCell data-field={text('问题', 'Issue')} sx={{ maxWidth: 280, overflowWrap: 'anywhere' }}>{issue.title}</TableCell><TableCell data-field={text('患者', 'Patient')} sx={{ maxWidth: 220, overflowWrap: 'anywhere' }}>{patientNames.get(issue.patient_id) || issue.patient_id}</TableCell>
          <TableCell data-field={text('状态', 'Status')}>{statusName(issue.status)}</TableCell><TableCell data-field={text('更新时间', 'Updated')}>{qualityTime(issue.updated_at)}</TableCell>
          <TableCell data-field={text('操作', 'Actions')}><Button size="small" onClick={() => onOpen(issue.id)}>{text('查看处置', 'View handling')}</Button></TableCell>
        </TableRow>)}</TableBody>
      </Table></TableContainer>}
      {visible.total > 0 && <TablePagination sx={{'& .MuiTablePagination-toolbar':{px:0,flexWrap:'wrap'},'& .MuiTablePagination-actions':{ml:0}}} component="div" count={visible.total} page={page} rowsPerPage={limit} rowsPerPageOptions={[20, 50, 100]}
        onPageChange={(_, next) => setPage(next)} onRowsPerPageChange={event => { setLimit(Number(event.target.value)); setPage(0); }}
        labelRowsPerPage={text('每页行数', 'Rows per page')} labelDisplayedRows={({ from, to, count }) => text(`${from}-${to} 共 ${count}`, `${from}-${to} of ${count}`)} />}
    </>}
  </Stack>;
}
