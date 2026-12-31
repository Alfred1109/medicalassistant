import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, CircularProgress, Paper, Stack, Table, TableBody, TableCell,
  TableContainer, TableHead, TablePagination, TableRow, Typography } from '@mui/material';
import { useNavigate } from 'react-router-dom';
import { qualityApi } from '../../services/quality';
import type { QualityFact, QualityFactPage, QualityFilters, QualityOverview, QualitySource } from '../../types/quality';
import { getFollowUpStatusInfo } from '../../constants/followup';
import { publicationLabels, qualityError, qualitySourcePath, qualityTime, specialStatusLabels, validQualityFactPage, validQualityOverview } from '../../utils/quality';
import { useInterface } from '../../interface/InterfaceProvider';

const knownPlanStatus: Record<string, string> = { draft: '草稿', active: '进行中', completed: '已完成', cancelled: '已取消', canceled: '已取消', archived: '已归档' };
const statusText = (source: QualitySource, status: string) => specialStatusLabels[status] ||
  (source === 'followup' ? getFollowUpStatusInfo(status).label : knownPlanStatus[status] || status);

export default function QualityMonitoringPanel({ filters, source, patientNames, canCreate, onCreate }: {
  filters: QualityFilters; source: QualitySource; patientNames: Map<string, string>;
  canCreate: boolean; onCreate: (fact: QualityFact) => void;
}) {
  const { text } = useInterface();
  const navigate = useNavigate();
  const [overview, setOverview] = useState<QualityOverview | null>(null);
  const [result, setResult] = useState<QualityFactPage | null>(null);
  const [page, setPage] = useState(0);
  const [limit, setLimit] = useState(20);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [exporting, setExporting] = useState<'csv' | 'xlsx' | null>(null);
  const [exportError, setExportError] = useState('');
  const activeExport = useRef<AbortController | null>(null);
  const exportScope = JSON.stringify(filters);
  useEffect(() => {
    setExporting(null);
    setExportError('');
    return () => {
      activeExport.current?.abort();
      activeExport.current = null;
    };
  }, [exportScope]);
  const queryKey = JSON.stringify([filters, source, page, limit]);
  const [responseKey, setResponseKey] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setOverview(null); setResult(null); setError(''); setLoading(true);
    void Promise.all([qualityApi.overview(filters, controller.signal), qualityApi.facts(source, filters, page * limit, limit, controller.signal)])
      .then(([summary, facts]) => {
        if (controller.signal.aborted) return;
        const data = facts.data;
        if (!validQualityOverview(summary.data) || !validQualityFactPage(data, source, filters, page * limit, limit)) {
          throw new Error('过程监测返回格式异常，请重新查询。');
        }
        const last = Math.max(0, Math.ceil(data.total / limit) - 1);
        if (page > last) { setPage(last); return; }
        setOverview(summary.data); setResult(data); setResponseKey(queryKey);
      }).catch(failure => { if (!controller.signal.aborted) setError(qualityError(failure, '过程数据加载失败，请重试。')); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  // queryKey contains the full immutable query scope.

  }, [queryKey, reload]);
  const visibleOverview = responseKey === queryKey ? overview : null;
  const visibleResult = responseKey === queryKey ? result : null;
  const exportReport = async (format: 'csv' | 'xlsx') => {
    if (activeExport.current) return;
    const controller = new AbortController();
    activeExport.current = controller;
    setExporting(format); setExportError('');
    try {
      const response = await qualityApi.report(filters, controller.signal);
      if (controller.signal.aborted) return;
      const contentType = String(response.headers['content-type'] || response.data.type || '');
      if (!contentType.includes('text/csv')) throw new Error('invalid report format');
      let file = response.data;
      if (format === 'xlsx') {
        const { processReportExcel, XLSX_MEDIA_TYPE } = await import('./processReportExcel');
        const csv = await response.data.text();
        if (controller.signal.aborted) return;
        file = new Blob([processReportExcel(csv)], { type: XLSX_MEDIA_TYPE });
      }
      const url = URL.createObjectURL(file);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `quality-process-report.${format}`;
      anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) {
      if (!controller.signal.aborted) {
        const status = (failure as {response?: {status?: number}})?.response?.status;
        if (status === 403 || status === 404) { setOverview(null); setResult(null); setResponseKey(''); }
        setExportError(qualityError(failure, '报告导出失败，请重试。'));
      }
    }
    finally {
      if (activeExport.current === controller) {
        activeExport.current = null;
        setExporting(null);
      }
    }
  };
  const summary = source === 'followup' ? visibleOverview?.followups : visibleOverview?.plans;
  const scopeLabel = visibleOverview?.scope_kind === 'all_source_records'
    ? text('全部来源记录', 'All source records')
    : visibleOverview?.scope_kind === 'selected_patient'
      ? text('指定患者', 'Selected patient')
      : text('负责的在管患者', 'Assigned active patients');
  return <Stack spacing={2}>
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems={{ xs: 'flex-start', sm: 'center' }} justifyContent="space-between">
      <Box>
        <Typography variant="h6" fontWeight={700}>{source === 'followup' ? text('随访过程事实', 'Follow-up process facts') : text('康复方案过程事实', 'Rehabilitation plan process facts')}</Typography>
        {visibleOverview && (
          <Typography variant="caption" color="text.secondary">
            {scopeLabel} · {text('生成于 ', 'Generated ')}{qualityTime(visibleOverview.generated_at)}
          </Typography>
        )}
      </Box>
      <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
        <Button size="small" variant="outlined" disabled={loading} onClick={() => setReload(value => value + 1)}>{text('刷新', 'Refresh')}</Button>
        <Button size="small" variant="outlined" disabled={exporting !== null} onClick={() => void exportReport('csv')}>{exporting === 'csv' ? text('导出中…', 'Exporting…') : text('导出 CSV', 'Export CSV')}</Button>
        <Button size="small" variant="outlined" disabled={exporting !== null} onClick={() => void exportReport('xlsx')}>{exporting === 'xlsx' ? text('导出中…', 'Exporting…') : text('导出 Excel', 'Export Excel')}</Button>
      </Stack>
    </Stack>
    {exportError && <Alert severity="error">{exportError}</Alert>}
    {loading && <Stack direction="row" spacing={1} alignItems="center"><CircularProgress size={18} aria-label={text('正在加载过程监测', 'Loading process monitoring')} /><Typography variant="body2" color="text.secondary">{text('正在加载过程数据…', 'Loading process data…')}</Typography></Stack>}
    {error && <Alert severity="error" action={<Button onClick={() => setReload(value => value + 1)}>{text('重试', 'Retry')}</Button>}>{error}</Alert>}
    {summary && visibleOverview && <>
      <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(5, minmax(0, 1fr))' } }}>
          {[
            [text('筛选记录', 'Filtered'), summary.selected_total],
            [text('范围总量', 'Scope total'), summary.scope_total],
            [text('缺失时间', 'Missing date'), summary.missing_date_count],
            [text('时间异常', 'Invalid date'), summary.invalid_date_count],
            [text('患者待核实', 'Unresolved patient'), summary.unresolved_patient_count],
          ].map(([label, count], idx) => (
            <Box
              key={String(label)}
              sx={{
                px: 2,
                py: 1.5,
                borderLeft: { xs: idx % 2 === 1 ? 1 : 0, md: idx > 0 ? 1 : 0 },
                borderTop: { xs: idx >= 2 ? 1 : 0, md: 0 },
                borderColor: 'divider',
              }}
            >
              <Typography variant="caption" color="text.secondary">{label}</Typography>
              <Typography variant="h5" fontWeight={700} sx={{ fontVariantNumeric: 'tabular-nums', mt: 0.25 }}>{count}</Typography>
            </Box>
          ))}
        </Box>
      </Paper>
      <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">{summary.by_status.map(item => <Chip key={item.status} size="small" variant="outlined" label={`${statusText(source, item.status)}：${item.count}`} />)}</Stack>
      {source === 'followup' && <Typography>{text('待医护审阅：', 'Awaiting care-team review: ')}{visibleOverview.followups.in_review_count}</Typography>}
      {source === 'followup' && visibleOverview.followups.completion && <Alert severity="info">
        {text('随访完成率：', 'Follow-up completion: ')}{visibleOverview.followups.completion.value === null ? text('无法计算', 'Unavailable') : `${(visibleOverview.followups.completion.value * 100).toFixed(1)}%`}
        {text('（已完成 ', ' (completed ')}{visibleOverview.followups.completion.completed} / {text('非作废 ', 'not voided ')}{visibleOverview.followups.completion.total}；
        {text('排除作废 ', 'voided excluded ')}{visibleOverview.followups.completion.excluded}）。{visibleOverview.followups.completion.note}
        {text('当前筛选范围的过程统计与 ICF 按计划时间升序前 500 条取样范围可能不同。', 'The filtered process counts may differ from the ICF sample of the first 500 items ordered by scheduled time.')}
      </Alert>}
      {source === 'rehab_plan' && <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">{visibleOverview.plans.publication_states.map(item => <Chip key={item.state} label={`${publicationLabels[item.state] || item.state}：${item.count}`} />)}</Stack>}
    </>}
    {visibleResult && <>
      {visibleResult.items.length === 0 ? <Alert severity="info">{text('当前筛选没有过程记录。此结果不代表患者没有风险。', 'No process records match these filters. This does not indicate that the patient has no risks.')}</Alert> : <>
        <Stack spacing={1.25} sx={{ display: { xs: 'flex', md: 'none' } }}>
          {visibleResult.items.map((row, index) => (
            <Paper key={`m-${row.source_type}:${row.source_reference_state}:${row.source_id}:${index}`} variant="outlined" sx={{ p: 1.5 }}>
              <Stack spacing={1}>
                <Stack direction="row" justifyContent="space-between" alignItems="flex-start" gap={1}>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="body2" fontWeight={700} sx={{ overflowWrap: 'anywhere' }}>
                      {row.patient_id ? patientNames.get(row.patient_id) || row.patient_id : text('患者引用缺失', 'Patient reference missing')}
                    </Typography>
                    <Typography variant="caption" color="text.secondary" display="block" sx={{ overflowWrap: 'anywhere' }}>
                      {text('来源编号：', 'Source ID: ')}{row.source_id}
                    </Typography>
                  </Box>
                  <Chip size="small" variant="outlined" label={statusText(source, row.status)} sx={{ flexShrink: 0 }} />
                </Stack>
                <Typography variant="caption" color="text.secondary">
                  {source === 'followup' ? text('计划时间：', 'Scheduled: ') : text('创建时间：', 'Created: ')}
                  {row.date_quality === 'valid' ? qualityTime(row.date) : row.date_quality === 'missing' ? text('缺失时间', 'Missing date') : text('时间格式异常', 'Invalid date')}
                  {row.publication_state ? ` · ${publicationLabels[row.publication_state] || row.publication_state}` : ''}
                </Typography>
                <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                  <Button size="small" variant="outlined" disabled={row.source_reference_state !== 'valid' || !qualitySourcePath(row.source_type, row.source_id)}
                    onClick={() => { const path = qualitySourcePath(row.source_type, row.source_id); if (row.source_reference_state === 'valid' && path) navigate(path); }}>
                    {text('查看来源', 'View source')}
                  </Button>
                  {canCreate && (
                    <Button size="small" variant="contained" disabled={!row.issue_eligible || row.source_reference_state !== 'valid' || !row.patient_id || !/^[a-f\d]{24}$/i.test(row.source_id)}
                      onClick={() => onCreate(row)}>
                      {text('登记问题', 'Register issue')}
                    </Button>
                  )}
                </Stack>
              </Stack>
            </Paper>
          ))}
        </Stack>
        <TableContainer component={Paper} variant="outlined" sx={{ display: { xs: 'none', md: 'block' } }}><Table size="small" sx={{ minWidth: 720 }} aria-label={text('质控过程事实明细', 'Quality process details')}>
        <TableHead><TableRow><TableCell>{text('患者', 'Patient')}</TableCell><TableCell>{text('当前状态', 'Current status')}</TableCell><TableCell>{source === 'followup' ? text('计划时间', 'Scheduled') : text('方案创建时间', 'Plan created')}</TableCell><TableCell>{text('操作', 'Actions')}</TableCell></TableRow></TableHead>
        <TableBody>{visibleResult.items.map((row, index) => <TableRow key={`${row.source_type}:${row.source_reference_state}:${row.source_id}:${index}`}>
          <TableCell sx={{ maxWidth: 260, overflowWrap: 'anywhere' }}>{row.patient_id ? patientNames.get(row.patient_id) || row.patient_id : text('患者引用缺失', 'Patient reference missing')}
            <Typography variant="caption" display="block" sx={{ overflowWrap: 'anywhere' }}>{text('来源编号：', 'Source ID: ')}{row.source_id}</Typography>
          </TableCell>
          <TableCell>{statusText(source, row.status)}{row.publication_state && <Typography variant="caption" display="block">{publicationLabels[row.publication_state] || row.publication_state}</Typography>}</TableCell>
          <TableCell>{row.date_quality === 'valid' ? qualityTime(row.date) : row.date_quality === 'missing' ? text('缺失时间', 'Missing date') : text('时间格式异常', 'Invalid date')}</TableCell>
          <TableCell><Stack direction="row" spacing={1}>
            <Stack spacing={0.5}><Button size="small" disabled={row.source_reference_state !== 'valid' || !qualitySourcePath(row.source_type, row.source_id)} onClick={() => { const path = qualitySourcePath(row.source_type, row.source_id); if (row.source_reference_state === 'valid' && path) navigate(path); }}>{text('查看来源', 'View source')}</Button>
              {row.source_reference_state !== 'valid' && <Typography variant="caption" color="text.secondary">{text('来源暂不能直接定位', 'Source cannot be opened directly')}</Typography>}</Stack>
            {canCreate && <Stack spacing={0.5}><Button size="small" disabled={!row.issue_eligible || row.source_reference_state !== 'valid' || !row.patient_id || !/^[a-f\d]{24}$/i.test(row.source_id)} onClick={() => onCreate(row)}>{text('登记问题', 'Register issue')}</Button>
              {!row.issue_eligible && <Typography variant="caption" color="text.secondary">{text('患者或来源暂不满足登记条件', 'Patient or source does not meet registration requirements')}</Typography>}</Stack>}
          </Stack></TableCell>
        </TableRow>)}</TableBody></Table></TableContainer>
      </>}
      <TablePagination component="div" count={visibleResult.total} page={page} rowsPerPage={limit} rowsPerPageOptions={[20, 50, 100]}
        onPageChange={(_, next) => setPage(next)} onRowsPerPageChange={event => { setLimit(Number(event.target.value)); setPage(0); }}
        labelRowsPerPage={text('每页行数', 'Rows per page')} labelDisplayedRows={({ from, to, count }) => text(`${from}-${to} 共 ${count}`, `${from}-${to} of ${count}`)} />
    </>}
  </Stack>;
}
