import { useDecision } from '../../hooks/useDecision';
/**
 * 集成填报任务列表页（医护侧，EMB02 雏形）。
 *
 * 职责：
 * - 展示当前用户发起的嵌入填报任务（admin 可见全部），支持状态过滤与刷新；
 * - 打开嵌入页（仅 session_created / waiting_fill 可打开）；
 * - 手动确认（向远端核实提交状态）与取消任务；
 * - 从已核实的患者来源和问卷用途创建任务。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AdminQuestionnaireFlow from '../../components/Admin/AdminQuestionnaireFlow';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  MenuItem,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';

import { RootState } from '../../store';
import FillTaskCreateDialog from './FillTaskCreateDialog';
import {
  formIntegrationService,
  FillTask,
  FillTaskListPage,
} from '../../services/formIntegrationService';

const STATUS_LABELS: Record<string, string> = {
  session_created: '会话已创建',
  waiting_fill: '等待填写',
  submitted: '已提交',
  confirmed: '待审阅（已核实）',
  cancelled: '已取消',
  failed: '失败',
};
const STATUS_LABELS_EN: Record<string, string> = {
  session_created: 'Session created', waiting_fill: 'Waiting for completion', submitted: 'Submitted',
  confirmed: 'Awaiting review (verified)', cancelled: 'Cancelled', failed: 'Failed',
};

const STATUS_COLORS: Record<string, 'default' | 'primary' | 'info' | 'warning' | 'success' | 'error'> = {
  session_created: 'default',
  waiting_fill: 'info',
  submitted: 'warning',
  confirmed: 'success',
  cancelled: 'default',
  failed: 'error',
};

const STATUS_OPTIONS = Object.keys(STATUS_LABELS);

const FormFillTasksPage: React.FC = () => {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <TaskList key={actor.role + ':' + actor.id} /> : null;
};

function TaskList() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { text } = useInterface();
  const statusLabel = (status: string) => text(STATUS_LABELS[status] ?? status, STATUS_LABELS_EN[status] ?? status);
  const user = useSelector((state: RootState) => state.auth.user);
  const { ask, prompt } = useDecision();
  const [tasks, setTasks] = useState<FillTask[]>([]);
  const [total, setTotal] = useState(0);
  const requestedPage = Number(searchParams.get('page'));
  const requestedPageSize = Number(searchParams.get('pageSize'));
  const pageSize = [10, 20, 50, 100].includes(requestedPageSize) ? requestedPageSize : 20;
  const query = useMemo<FillTaskListPage>(() => ({
    status: STATUS_OPTIONS.includes(searchParams.get('status') || '') ? searchParams.get('status') || '' : '',
    page: Number.isSafeInteger(requestedPage) && requestedPage >= 0 && Number.isSafeInteger(requestedPage * pageSize) ? requestedPage : 0,
    pageSize,
  }), [pageSize, requestedPage, searchParams]);
  const queryRef = useRef(query);
  const requestId = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const rolePrefix = user?.role === 'admin' ? 'admin' : user?.role === 'health_manager' ? 'health-manager' : 'doctor';

  const setListLocation = useCallback((next: FillTaskListPage, replace = false) => {
    queryRef.current = next;
    const params = new URLSearchParams();
    if (next.status) params.set('status', next.status);
    if (next.page > 0) params.set('page', String(next.page));
    if (next.pageSize !== 20) params.set('pageSize', String(next.pageSize));
    setSearchParams(params, { replace });
  }, [setSearchParams]);
  const returnTo = () => {
    const params = new URLSearchParams();
    if (query.status) params.set('status', query.status);
    if (query.page > 0) params.set('page', String(query.page));
    if (query.pageSize !== 20) params.set('pageSize', String(query.pageSize));
    const search = params.toString();
    return `/app/${rolePrefix}/form-fill${search ? `?${search}` : ''}`;
  };

  const load = useCallback(async (nextQuery: FillTaskListPage) => {
    const currentRequest = ++requestId.current;
    queryRef.current = nextQuery;
    setLoading(true);
    setError(null);
    setTasks([]);
    try {
      const result = await formIntegrationService.listFillTaskPage(nextQuery);
      if (currentRequest !== requestId.current) return;
      setTasks(result.items);
      setTotal(result.total);
      const currentQuery = { ...nextQuery, page: result.page };
      queryRef.current = currentQuery;
      if (currentQuery.page !== nextQuery.page) setListLocation(currentQuery, true);
    } catch (err) {
      if (currentRequest !== requestId.current) return;
      setError(err instanceof Error && err.message ? err.message : text('加载填报任务列表失败', 'Could not load form tasks.'));
    } finally {
      if (currentRequest === requestId.current) setLoading(false);
    }
  }, [text, setListLocation]);

  useEffect(() => {
    void load(query);
    return () => { requestId.current += 1; };
  }, [load, query]);

  const handleOpen = (task: FillTask) => {
    navigate(`/app/${rolePrefix}/form-fill/${task.id}`, { state: { returnTo: returnTo() } });
  };

  const handleConfirm = async (task: FillTask) => {
    setBusyTaskId(task.id);
    setError(null);
    try {
      await formIntegrationService.confirmFillTask(task.id);
      await load(queryRef.current);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : text('确认失败：远端状态核验未通过', 'Confirmation failed: remote status verification did not pass.'));
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleCancel = async (task: FillTask) => {
    if (!await ask('cancelTask', text('确认取消该填报任务？远端会话将一并作废。', 'Cancel this task? Its remote session will also be invalidated.'))) return;
    setBusyTaskId(task.id);
    setError(null);
    try {
      await formIntegrationService.cancelFillTask(task.id);
      await load(queryRef.current);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : text('取消失败', 'Cancellation failed.'));
    } finally {
      setBusyTaskId(null);
    }
  };

  const canConfirm = (task: FillTask) => task.status === 'submitted' || task.status === 'waiting_fill'
    || (task.status === 'confirmed' && Boolean(task.sourceAttention));
  const confirmLabel = (task: FillTask) => {
    if (!task.sourceAttention || task.status !== 'confirmed') return text('确认提交', 'Confirm submission');
    if (task.sourceAttention.eventType === 'response.restored') return text('核验恢复答卷', 'Verify restored response');
    return text('重新核验来源', 'Recheck source');
  };

  const taskStatus = (task: FillTask) => {
    const attention = task.sourceAttention;
    if (!attention) return <Chip size="small" label={statusLabel(task.status)} color={STATUS_COLORS[task.status] ?? 'default'} />;
    let message = text('来源答卷已变更，请重新核验。', 'The source response changed. Recheck it before proceeding.');
    if (attention.eventType === 'response.restored') {
      message = text('来源已恢复。已完成的随访请先退回复核，再核验恢复版本。', 'The source restored this response. Reopen a completed follow-up before verifying the restored revision.');
    } else if (attention.eventType === 'response.returned') {
      message = text('来源已退回，原提交已保留。请为同一随访重新分配填报。', 'The source returned this response. Previous evidence is retained. Assign a new fill task for the follow-up.');
    } else if (attention.checkedAt) {
      message = text('已核对来源，请在随访中退回并重新提交。', 'Source checked. Return the follow-up for resubmission.');
    }
    return <Box>
      <Chip size="small" color="warning" label={text('答卷变更待处理', 'Response change pending')} />
      <Typography variant="caption" color="text.secondary" display="block">{message}</Typography>
    </Box>;
  };

  const canOpen = (task: FillTask) =>
    task.status === 'session_created' || task.status === 'waiting_fill';

  return (
    <Box sx={{ p: { xs: 1.5, sm: 3 }, minWidth: 0 }}>
    {prompt}
      <AdminQuestionnaireFlow />
      <Box display="flex" justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'center' }} mb={2} gap={1} flexDirection={{ xs: 'column', sm: 'row' }}>
        <Typography component="h1" variant="h5">{text('问卷填报任务', 'Form filling tasks')}</Typography>
        <Box display="flex" gap={1} flexWrap="wrap">
          <Button variant="outlined" onClick={() => void load(queryRef.current)} disabled={loading || busyTaskId !== null}>{text('刷新', 'Refresh')}</Button>
          <Button variant="contained" onClick={() => setCreating(true)}>{text('新建任务', 'New task')}</Button>
        </Box>
      </Box>
      {creating && <FillTaskCreateDialog open onClose={() => setCreating(false)} onCreated={id => {
        setCreating(false);
        navigate(`/app/${rolePrefix}/form-fill/${id}`, { state: { returnTo: returnTo() } });
      }} />}

      <Box display="flex" gap={2} mb={2} alignItems={{ xs: 'stretch', sm: 'center' }} flexDirection={{ xs: 'column', sm: 'row' }}>
        <TextField
          select
          label={text('状态过滤', 'Filter by status')}
          size="small"
          sx={{ width: { xs: '100%', sm: 200 }, maxWidth: '100%' }}
          value={query.status}
          disabled={busyTaskId !== null}
          onChange={(e) => setListLocation({ ...query, status: e.target.value, page: 0 })}
        >
          <MenuItem value="">{text('全部', 'All')}</MenuItem>
          {STATUS_OPTIONS.map((status) => (
            <MenuItem key={status} value={status}>
              {statusLabel(status)}
            </MenuItem>
          ))}
        </TextField>
        <Typography variant="body2" color="text.secondary">
          {text(`共 ${total} 条任务`, `${total} tasks`)}
        </Typography>
      </Box>

      {error && (
        <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {loading ? (
        <Box display="flex" justifyContent="center" py={6}>
          <CircularProgress />
        </Box>
      ) : (
        <>
        <Box sx={{ display: { xs: 'block', md: 'none' } }}>
          {tasks.length === 0 ? (
            <Paper variant="outlined" sx={{ p: 3, textAlign: 'center' }}>
              <Typography variant="body2" color="text.secondary">
                {text(error ? '任务加载失败，请重试。' : '暂无填报任务，可选择“新建任务”开始填报。', error ? 'Tasks failed to load. Please retry.' : 'No tasks yet. Create a task to begin.')}
              </Typography>
            </Paper>
          ) : (
            <Box display="flex" flexDirection="column" gap={1.5}>
              {tasks.map((task) => (
                <Card key={task.id} variant="outlined">
                  <CardContent sx={{ '&:last-child': { pb: 2 } }}>
                    <Box display="flex" justifyContent="space-between" gap={1} alignItems="flex-start">
                      <Typography variant="subtitle1" fontWeight={600}>{text('任务', 'Task')} · {task.visitCode ?? '—'}</Typography>
                      {taskStatus(task)}
                    </Box>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', fontFamily: 'monospace', overflowWrap: 'anywhere', mt: 0.5 }}>{task.id}</Typography>
                    <Box mt={1} display="grid" gridTemplateColumns="auto minmax(0,1fr)" columnGap={1} rowGap={0.5}>
                      <Typography variant="body2" color="text.secondary">{text('患者', 'Patient')}</Typography>
                      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{task.patientId}</Typography>
                      <Typography variant="body2" color="text.secondary">{text('远端引用', 'Remote refs')}</Typography>
                      <Typography variant="body2" sx={{ fontFamily: 'monospace', fontSize: 'var(--rehab-caption)', overflowWrap: 'anywhere' }}>
                        {task.remoteRefs.project_id} / {task.remoteRefs.center_id} / {task.remoteRefs.subject_id} / {task.remoteRefs.questionnaire_id}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">{text('创建时间', 'Created')}</Typography>
                      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{task.createdAt ?? '—'}</Typography>
                    </Box>
                    <Box display="flex" gap={0.5} flexWrap="wrap" mt={1.5}>
                      {canOpen(task) && <Button size="small" variant="contained" onClick={() => handleOpen(task)}>{text('打开填报', 'Open form')}</Button>}
                      {canConfirm(task) && <Button size="small" onClick={() => void handleConfirm(task)} disabled={busyTaskId === task.id}>{confirmLabel(task)}</Button>}
                      {(task.status === 'session_created' || task.status === 'waiting_fill') && <Button size="small" color="error" onClick={() => void handleCancel(task)} disabled={busyTaskId === task.id}>{text('取消', 'Cancel')}</Button>}
                    </Box>
                  </CardContent>
                </Card>
              ))}
            </Box>
          )}
        </Box>
        <TableContainer component={Paper} aria-busy={loading} sx={{ display: { xs: 'none', md: 'block' } }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>{text('任务标识', 'Task ID')}</TableCell>
                <TableCell>{text('患者', 'Patient')}</TableCell>
                <TableCell>{text('访视', 'Visit')}</TableCell>
                <TableCell>{text('远端引用（项目/中心/受试者/表单）', 'Remote refs (project/center/subject/form)')}</TableCell>
                <TableCell>{text('状态', 'Status')}</TableCell>
                <TableCell>{text('创建时间', 'Created at')}</TableCell>
                <TableCell align="right">{text('操作', 'Actions')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {tasks.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} align="center">
                    <Typography variant="body2" color="text.secondary" py={2}>
                      {text(error ? '任务加载失败，请重试。' : '暂无填报任务，可选择“新建任务”开始填报。', error ? 'Tasks failed to load. Please retry.' : 'No tasks yet. Select “New task” to begin.')}
                    </Typography>
                  </TableCell>
                </TableRow>
              )}
              {tasks.map((task) => (
                <TableRow key={task.id} hover>
                  <TableCell sx={{ fontFamily: 'monospace', fontSize: 'var(--rehab-caption)' }}>
                    {task.id}
                  </TableCell>
                  <TableCell sx={{ fontFamily: 'monospace', fontSize: 'var(--rehab-caption)' }}>
                    {task.patientId}
                  </TableCell>
                  <TableCell>{task.visitCode ?? '—'}</TableCell>
                  <TableCell sx={{ fontFamily: 'monospace', fontSize: 'var(--rehab-caption)' }}>
                    {task.remoteRefs.project_id} / {task.remoteRefs.center_id} /{' '}
                    {task.remoteRefs.subject_id} / {task.remoteRefs.questionnaire_id}
                  </TableCell>
                  <TableCell>
                    {taskStatus(task)}
                  </TableCell>
                  <TableCell>{task.createdAt ?? '—'}</TableCell>
                  <TableCell align="right">
                    <Box display="flex" gap={1} justifyContent="flex-end">
                      {canOpen(task) && (
                        <Button
                          size="small"
                          variant="contained"
                          onClick={() => handleOpen(task)}
                        >
                          {text('打开填报', 'Open form')}
                        </Button>
                      )}
                      {canConfirm(task) && (
                        <Button
                          size="small"
                          onClick={() => void handleConfirm(task)}
                          disabled={busyTaskId === task.id}
                        >
                          {confirmLabel(task)}
                        </Button>
                      )}
                      {(task.status === 'session_created' ||
                        task.status === 'waiting_fill') && (
                        <Button
                          size="small"
                          color="error"
                          onClick={() => void handleCancel(task)}
                          disabled={busyTaskId === task.id}
                        >
                          {text('取消', 'Cancel')}
                        </Button>
                      )}
                    </Box>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        </>
      )}

      <TablePagination
        component="div"
        count={total}
        page={loading ? Math.min(query.page, Math.max(0, Math.ceil(total / query.pageSize) - 1)) : query.page}
        rowsPerPage={query.pageSize}
        rowsPerPageOptions={[10, 20, 50, 100]}
        labelRowsPerPage={text('每页任务数', 'Tasks per page')}
        labelDisplayedRows={({ from, to, count }) => text(`${from}–${to}，共 ${count} 条`, `${from}–${to} of ${count}`)}
        getItemAriaLabel={(type) => type === 'next' ? text('下一页', 'Next page') : type === 'previous' ? text('上一页', 'Previous page') : type === 'first' ? text('第一页', 'First page') : text('最后一页', 'Last page')}
        backIconButtonProps={{ disabled: loading || busyTaskId !== null || query.page === 0 }}
        nextIconButtonProps={{ disabled: loading || busyTaskId !== null || (query.page + 1) * query.pageSize >= total }}
        SelectProps={{ disabled: loading || busyTaskId !== null }}
        onPageChange={(_, page) => setListLocation({ ...query, page })}
        onRowsPerPageChange={(event) => setListLocation({ ...query, pageSize: Number(event.target.value), page: 0 })}
      />

      <Typography sx={{ mt: 2 }} variant="caption" color="text.secondary">
        {text('返回填报页面可继续同一任务的草稿；“待审阅（已核实）”表示后端已向问卷系统核实答卷真实提交。', 'Reopen a task to continue its draft. “Awaiting review (verified)” means the backend confirmed that the response was submitted to the questionnaire system.')}
      </Typography>
    </Box>
  );
}

export default FormFillTasksPage;
