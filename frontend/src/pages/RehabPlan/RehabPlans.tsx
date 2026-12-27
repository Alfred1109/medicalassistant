import React from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import {
  Alert, Button, Card, CardActions, CardContent, Checkbox, Chip, Container,
  Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, FormControl,
  Grid, InputLabel, LinearProgress, MenuItem, Paper, Select, Stack, TextField, Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import httpClient from '../../services/httpClient';
import { formatAppDate } from '../../utils/dateTime';
import type { RehabPlan } from '../../types/rehab';
import { planStatusLabel } from './planStatus';

const PAGE_SIZE = 20;
type PlanRow = Pick<RehabPlan, 'id' | '_id' | 'patient_id' | 'status' | 'name' | 'title' | 'description' | 'start_date' | 'startDate'> & {
  exercise_count: number | null;
  exercise_source: 'published' | 'draft' | 'inactive' | 'base';
};
function exerciseSummary(plan: PlanRow) {
  if (plan.exercise_source === 'published') return plan.exercise_count == null
    ? '已发布处方暂不可用' : `已发布运动：${plan.exercise_count} 项`;
  if (plan.exercise_source === 'draft') return '处方草稿 · 未发布';
  if (plan.exercise_source === 'inactive') return '当前无已发布处方';
  return plan.exercise_count ? `基础方案练习数量：${plan.exercise_count}` : '尚未发布处方';
}
type Page = { items: PlanRow[]; total: number; skip: number; limit: number };
const idOf = (plan: PlanRow) => plan.id || plan._id || '';
function errorText(error: unknown, fallback: string): string {
  const data = (error as { response?: { data?: { message?: unknown; detail?: unknown } } })?.response?.data;
  if (typeof data?.message === 'string' && data.message) return data.message;
  if (typeof data?.detail === 'string' && data.detail) return data.detail;
  if (data?.detail && typeof data.detail === 'object' && 'message' in data.detail &&
      typeof data.detail.message === 'string') return data.detail.message;
  return fallback;
}

/** Administrative list: the server owns filtering, sorting, scope and pagination. */
export default function RehabPlans() {
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const search = params.get('q') || '';
  const status = params.get('status') || 'all';
  const sort = ['startDate', 'name', 'exercises'].includes(params.get('sort') || '') ? params.get('sort')! : 'startDate';
  const view = params.get('view') === 'list' ? 'list' : 'grid';
  const parsedPage = Number(params.get('page') || 1);
  const page = Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const [result, setResult] = React.useState<Page | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [failure, setFailure] = React.useState('');
  const [revision, refresh] = React.useReducer((value: number) => value + 1, 0);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [deleteIds, setDeleteIds] = React.useState<string[] | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const [receipt, setReceipt] = React.useState<{success: number; errors: string[]} | null>(null);
  const sequence = React.useRef(0);
  const listState = { returnTo: location.pathname + location.search };

  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value && value !== 'all') next.set(key, value); else next.delete(key);
    if (key !== 'page' && key !== 'view') next.delete('page');
    setParams(next, { replace: true });
  }

  React.useEffect(() => {
    const current = ++sequence.current;
    const controller = new AbortController();
    setLoading(true); setFailure(''); setResult(null); setSelected([]);
    const timer = window.setTimeout(() => {
      void httpClient.get<Page>('/rehabilitation/plans/page', {
        params: { skip: (page - 1) * PAGE_SIZE, limit: PAGE_SIZE, q: search.trim(),
          status: status === 'all' ? undefined : status, sort }, signal: controller.signal,
      }).then(({ data }) => {
        if (current !== sequence.current) return;
        if (!Array.isArray(data?.items) || !Number.isSafeInteger(data.total) || data.total < 0 ||
            data.items.length > PAGE_SIZE || data.items.some((row: PlanRow) => !row || !idOf(row)) || data.skip !== (page - 1) * PAGE_SIZE || data.limit !== PAGE_SIZE) {
          throw new Error('invalid plan page');
        }
        const lastPage = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
        if (page > lastPage) {
          setParams(previous => { const next = new URLSearchParams(previous); next.set('page', String(lastPage)); return next; }, { replace: true });
          return;
        }
        setResult(data); setLoading(false);
      }).catch(error => {
        if (controller.signal.aborted || current !== sequence.current) return;
        setFailure(errorText(error, '康复方案加载失败，请重试。')); setLoading(false);
      });
    }, search ? 200 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [page, search, status, sort, revision, setParams]);

  const plans = result?.items || [];
  async function remove() {
    if (!deleteIds?.length || deleting) return;
    setDeleting(true);
    const targets = deleteIds.map(id => ({ id, name: plans.find(plan => idOf(plan) === id)?.name || id }));
    const outcomes = await Promise.allSettled(targets.map(({ id }) => httpClient.delete('/rehabilitation/plans/' + encodeURIComponent(id))));
    const errors: string[] = [];
    let success = 0;
    outcomes.forEach((outcome, index) => {
      if (outcome.status === 'fulfilled') success += 1;
      else errors.push(`${targets[index].name}（${errorText(outcome.reason, '删除失败，请重试')}）`);
    });
    setReceipt({ success, errors }); setDeleting(false); setDeleteIds(null); setSelected([]); refresh();
  }

  return <Container maxWidth="lg" sx={{ mt: 3, mb: 4 }}>
    <Stack direction="row" flexWrap="wrap" alignItems="center" justifyContent="space-between" gap={1} mb={2}>
      <Typography component="h1" variant="h4">康复方案管理</Typography>
      <Button component={Link} to="/app/rehab-plans/new" state={listState} variant="contained" startIcon={<AddIcon />}>新建方案</Button>
    </Stack>
    <Paper sx={{ p: 2, mb: 2 }}><Grid container spacing={2}>
      <Grid item xs={12} md={6}><TextField fullWidth size="small" label="搜索康复方案" placeholder="名称或描述" value={search}
        onChange={event => setFilter('q', event.target.value)} inputProps={{ maxLength: 200 }} /></Grid>
      <Grid item xs={12} sm={6} md={3}><FormControl fullWidth size="small"><InputLabel id="plan-status-label">状态</InputLabel>
        <Select labelId="plan-status-label" label="状态" value={status} onChange={event => setFilter('status', event.target.value)}>
          <MenuItem value="all">所有状态</MenuItem>{['active','completed','paused','cancelled','archived','draft'].map(value =>
            <MenuItem key={value} value={value}>{planStatusLabel(value)}</MenuItem>)}
        </Select></FormControl></Grid>
      <Grid item xs={12} sm={6} md={3}><FormControl fullWidth size="small"><InputLabel id="plan-sort-label">排序方式</InputLabel>
        <Select labelId="plan-sort-label" label="排序方式" value={sort} onChange={event => setFilter('sort', event.target.value)}>
          <MenuItem value="startDate">按开始日期</MenuItem><MenuItem value="name">按名称</MenuItem><MenuItem value="exercises">按练习数量</MenuItem>
        </Select></FormControl></Grid>
    </Grid></Paper>
    {receipt && <Alert severity={receipt.errors.length ? 'warning' : 'success'} sx={{ mb: 2 }} onClose={() => setReceipt(null)}>
      成功删除 {receipt.success} 个{receipt.errors.length ? `，失败 ${receipt.errors.length} 个：${receipt.errors.join('；')}` : '。'}
    </Alert>}
    {failure && <Alert severity="error" sx={{ mb: 2 }} action={<Button onClick={refresh}>重试</Button>}>{failure}</Alert>}
    {loading && <LinearProgress aria-label="正在加载康复方案" sx={{ mb: 2 }} />}
    {result && <>
      <Stack direction="row" flexWrap="wrap" alignItems="center" gap={1} mb={1}>
        <Typography role="status" sx={{ mr: 'auto' }}>共 {result.total} 个康复方案</Typography>
        <Button aria-pressed={view === 'grid'} onClick={() => setFilter('view', 'grid')}>网格视图</Button>
        <Button aria-pressed={view === 'list'} onClick={() => setFilter('view', 'list')}>列表视图</Button>
      </Stack>
      {plans.length > 0 && <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1} mb={1}>
        <Checkbox checked={selected.length === plans.length && plans.length > 0} indeterminate={selected.length > 0 && selected.length < plans.length}
          onChange={event => setSelected(event.target.checked ? plans.map(idOf).filter(Boolean) : [])} inputProps={{ 'aria-label': '选择本页全部方案' }} />
        <Typography>选择本页 · 已选 {selected.length} 个</Typography>
        {selected.length > 0 && <>
          <Button color="error" onClick={() => { setReceipt(null); setDeleteIds(selected); }}>批量删除</Button>
          <Button onClick={() => setSelected([])}>取消选择</Button>
        </>}
      </Stack>}
      {plans.length === 0 ? <Paper sx={{ p: 3 }}><Typography>{search || status !== 'all' ? '没有找到匹配的康复方案。' : '暂无康复方案。'}</Typography></Paper> :
        <Grid container spacing={2}>{plans.map(plan => {
          const id = idOf(plan);
          return <Grid item xs={12} sm={view === 'grid' ? 6 : 12} md={view === 'grid' ? 4 : 12} key={id}>
            <Card variant="outlined" sx={{ height: '100%', display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <CardContent sx={{ flex: 1, minWidth: 0 }}>
                <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
                  <Checkbox checked={selected.includes(id)} disabled={!id} inputProps={{ 'aria-label': `选择 ${plan.name || plan.title || '计划'}` }}
                    onChange={event => setSelected(current => event.target.checked ? [...current, id] : current.filter(item => item !== id))} />
                  <Typography variant="h6" sx={{ overflowWrap: 'anywhere' }}>{plan.name || plan.title || '未命名方案'}</Typography>
                  <Chip size="small" label={planStatusLabel(plan.status)} />
                </Stack>
                <Typography color="text.secondary" sx={{ overflowWrap: 'anywhere', mt: 1 }}>{plan.description || '暂无描述'}</Typography>
                <Typography variant="body2" sx={{ mt: 1 }}>开始日期：{formatAppDate(plan.start_date || plan.startDate, 'dayZh', { assumeUtc:true, empty:'未记录', invalid:'日期无效' })}</Typography>
                <Typography variant="body2">{exerciseSummary(plan)}</Typography>
                {plan.patient_id && <Typography variant="body2" color="text.secondary">档案尾号 {plan.patient_id.slice(-6)}</Typography>}
              </CardContent>
              <CardActions sx={{ flexWrap: 'wrap' }}>
                <Button component={Link} to={`/app/rehab-plans/${id}`} state={listState}>查看详情</Button>
                <Button component={Link} to={`/app/rehab-plans/edit/${id}`} state={listState}>编辑</Button>
                <Button color="error" disabled={!id} onClick={() => { setReceipt(null); setDeleteIds([id]); }}>删除</Button>
              </CardActions>
            </Card>
          </Grid>;
        })}</Grid>}
      <Stack direction="row" alignItems="center" justifyContent="center" flexWrap="wrap" gap={1} mt={2}>
        <Button disabled={page <= 1} onClick={() => setFilter('page', String(page - 1))}>上一页</Button>
        <Typography>第 {page} / {Math.max(1, Math.ceil(result.total / PAGE_SIZE))} 页</Typography>
        <Button disabled={page * PAGE_SIZE >= result.total} onClick={() => setFilter('page', String(page + 1))}>下一页</Button>
      </Stack>
    </>}
    <Dialog open={!!deleteIds} onClose={() => !deleting && setDeleteIds(null)}>
      <DialogTitle>确认删除</DialogTitle><DialogContent><DialogContentText>确定删除所选 {deleteIds?.length || 0} 个康复方案吗？此操作无法撤销；已有发布历史的方案不能删除。</DialogContentText></DialogContent>
      <DialogActions><Button disabled={deleting} onClick={() => setDeleteIds(null)}>取消</Button>
        <Button color="error" disabled={deleting} onClick={() => void remove()}>{deleting ? '删除中…' : '确认删除'}</Button></DialogActions>
    </Dialog>
  </Container>;
}
