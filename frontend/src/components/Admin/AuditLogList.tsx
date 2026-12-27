import { useInterface } from '../../interface/InterfaceProvider';
import { formatAppDate } from '../../utils/dateTime';
import React, { useState, useEffect, useRef } from 'react';
import { 
  Box, 
  Table, 
  TableBody, 
  TableCell, 
  TableContainer, 
  TableHead, 
  TableRow, 
  TablePagination,
  Paper, 
  Typography, 
  Chip,
  IconButton,
  Tooltip,
  Card,
  CardContent,
  Grid,
  TextField,
  MenuItem,
  Button,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  CircularProgress,
  Alert
} from '@mui/material';
import type { ChipProps } from '@mui/material';
import { DatePicker } from '@mui/x-date-pickers';
import { AppPickerProvider } from '../../interface/AppPickerProvider';
import {
  Visibility as VisibilityIcon,
  FilterList as FilterIcon,
  Refresh as RefreshIcon,
  Search as SearchIcon,
  Clear as ClearIcon
} from '@mui/icons-material';
import { endOfDay, isAfter, isValid, parseISO, startOfDay } from 'date-fns';

import { AuditService } from '../../services/audit-service';
import { AuditLog, AuditLogFilter, AuditAction, AuditResourceType } from '../../types/audit';
import { recordTable } from '../common/recordTable';

// 状态类型颜色映射
const statusColors: Record<AuditLog['status'], NonNullable<ChipProps['color']>> = {
  success: 'success',
  failure: 'error'
} as const;

// 操作类型颜色映射
const actionColors: Record<string, NonNullable<ChipProps['color']>> = {
  access: 'info',
  login: 'success',
  logout: 'default',
  create: 'primary',
  update: 'warning',
  delete: 'error',
  grant: 'success',
  revoke: 'error',
  query: 'info',
  view: 'info',
  modify: 'warning'
};

/**
 * 审计日志列表组件
 */
const AuditLogList: React.FC = () => {
  const { label: uiLabel, text, preferences } = useInterface();
  const formatAuditDate = (value: Date | string, dayOnly = false) => {
    if (preferences.language === 'zh-CN') return formatAppDate(value, dayOnly ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm:ss');
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: dayOnly ? undefined : 'short' }).format(date);
  };
  // 状态管理
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [resultKey, setResultKey] = useState('');
  const [errorKey, setErrorKey] = useState('');
  const requestSequence = useRef(0);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const [filter, setFilter] = useState<AuditLogFilter>({});
  const queryKey = JSON.stringify([filter, page, rowsPerPage]);
  const showError = loadError && errorKey === queryKey;
  const showLoading = loading || (resultKey !== queryKey && !showError);
  const hasFilters = Object.values(filter).some(Boolean);
  const emptyMessage = hasFilters
    ? text('没有符合当前筛选条件的审计记录。', 'No audit records match the current filters.')
    : text('暂无审计记录。', 'No audit records yet.');
  const removeFilter = (key: keyof AuditLogFilter) => {
    setFilter(current => ({ ...current, [key]: undefined }));
    setPage(0);
  };
  const [filterDialogOpen, setFilterDialogOpen] = useState(false);
  const [selectedLog, setSelectedLog] = useState<AuditLog | null>(null);
  const [detailsDialogOpen, setDetailsDialogOpen] = useState(false);
  
  // 临时过滤器状态（用于对话框）
  const [tempFilter, setTempFilter] = useState<AuditLogFilter>({});
  
  // DatePicker uses Date values; the API receives an inclusive ISO time range.
  const [startDate, setStartDate] = useState<Date | null>(null);
  const [endDate, setEndDate] = useState<Date | null>(null);
  const invalidDate = (startDate !== null && !isValid(startDate)) ||
    (endDate !== null && !isValid(endDate));
  const reversedRange = !invalidDate && startDate !== null && endDate !== null &&
    isAfter(startOfDay(startDate), endOfDay(endDate));

  // 加载审计日志
  const loadAuditLogs = async () => {
    const sequence = ++requestSequence.current;
    setLoading(true);
    setLoadError(false);
    try {
      const result = await AuditService.getAuditLogs(
        filter, 
        page,
        rowsPerPage
      );
      if (sequence === requestSequence.current) { setLogs(result.items); setTotal(result.total); setResultKey(queryKey); }
    } catch (error) {
      console.error('加载审计日志失败:', error);
      if (sequence === requestSequence.current) { setLoadError(true); setErrorKey(queryKey); }
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  };
  
  // 初始加载
  useEffect(() => {
    loadAuditLogs();
    return () => { requestSequence.current += 1; };
  }, [page, rowsPerPage, filter]);
  
  // 查看日志详情
  const handleViewDetails = async (logId: string) => {
    try {
      const log = await AuditService.getAuditLogById(logId);
      setSelectedLog(log);
      setDetailsDialogOpen(true);
    } catch (error) {
      console.error('获取日志详情失败:', error);
    }
  };
  
  // 页面变化处理
  const handleChangePage = (_event: unknown, newPage: number) => {
    setPage(newPage);
  };
  
  // 每页行数变化处理
  const handleChangeRowsPerPage = (event: React.ChangeEvent<HTMLInputElement>) => {
    setRowsPerPage(parseInt(event.target.value, 10));
    setPage(0);
  };
  
  // 打开过滤器对话框
  const handleOpenFilterDialog = () => {
    setTempFilter({ ...filter });
    setStartDate(filter.start_date ? parseISO(filter.start_date) : null);
    setEndDate(filter.end_date ? parseISO(filter.end_date) : null);
    setFilterDialogOpen(true);
  };
  
  // 应用过滤器
  const handleApplyFilter = () => {
    if (invalidDate || reversedRange) return;
    setFilter({
      ...tempFilter,
      start_date: startDate ? startOfDay(startDate).toISOString() : undefined,
      end_date: endDate ? endOfDay(endDate).toISOString() : undefined
    });
    setPage(0);
    setFilterDialogOpen(false);
  };
  
  // 清除过滤器
  const handleClearFilter = () => {
    setTempFilter({});
    setStartDate(null);
    setEndDate(null);
  };
  
  // 刷新数据
  const handleRefresh = () => {
    loadAuditLogs();
  };
  
  // 渲染日志表格
  const renderLogsTable = () => (
    <>
    <Box sx={{ display: { xs: 'block', md: 'none' }, mt: 2 }}>
      {showLoading || logs.length === 0 ? <Paper variant="outlined" sx={{ p: 2, textAlign: 'center' }}>{showLoading ? uiLabel('加载中...') : emptyMessage}</Paper> : logs.map(log => (
        <Card key={log.id} variant="outlined" sx={{ mb: 1.5 }}>
          <CardContent sx={{ '&:last-child': { pb: 2 } }}>
            <Box display="flex" justifyContent="space-between" alignItems="flex-start" gap={1}>
              <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{log.action} · {log.resource_type}</Typography>
              <Chip size="small" label={log.status} color={statusColors[log.status] || 'default'} />
            </Box>
            <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 0.5 }}>
              {formatAuditDate(parseISO(log.created_at))}
            </Typography>
            <Typography variant="body2" sx={{ mt: 1, overflowWrap: 'anywhere' }}>{uiLabel('用户ID')}: {log.user_id}</Typography>
            <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{uiLabel('资源ID')}: {log.resource_id || '-'}</Typography>
            <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{uiLabel('IP地址')}: {log.ip_address || '-'}</Typography>
            <Button size="small" startIcon={<VisibilityIcon />} onClick={() => handleViewDetails(log.id)} sx={{ mt: 1 }}>
              {text('查看详情', 'View details')}
            </Button>
          </CardContent>
        </Card>
      ))}
    </Box>
    <TableContainer component={Paper} sx={{ mt: 2, display: { xs: 'none', md: 'block' } }}>
      <Table size="small" sx={recordTable}>
        <TableHead>
          <TableRow>
            <TableCell>{uiLabel("时间")}</TableCell>
            <TableCell>{uiLabel("用户ID")}</TableCell>
            <TableCell>{uiLabel("操作")}</TableCell>
            <TableCell>{uiLabel("资源类型")}</TableCell>
            <TableCell>{uiLabel("资源ID")}</TableCell>
            <TableCell>{uiLabel("状态")}</TableCell>
            <TableCell>{uiLabel("IP地址")}</TableCell>
            <TableCell>{uiLabel("操作")}</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {showLoading || logs.length === 0 ? (
            <TableRow>
              <TableCell colSpan={8} align="center">
                {showLoading ? uiLabel("加载中...") : emptyMessage}
              </TableCell>
            </TableRow>
          ) : (
            logs.map((log) => (
              <TableRow key={log.id}>
                <TableCell>
                  {formatAuditDate(parseISO(log.created_at))}
                </TableCell>
                <TableCell>{log.user_id}</TableCell>
                <TableCell>
                  <Chip 
                    size="small" 
                    label={log.action} 
                    color={actionColors[log.action] || 'default'} 
                    variant="outlined"
                  />
                </TableCell>
                <TableCell>{log.resource_type}</TableCell>
                <TableCell>{log.resource_id || '-'}</TableCell>
                <TableCell>
                  <Chip 
                    size="small" 
                    label={log.status} 
                    color={statusColors[log.status] || 'default'}
                  />
                </TableCell>
                <TableCell>{log.ip_address || '-'}</TableCell>
                <TableCell>
                  <Tooltip title={uiLabel("查看详情")}>
                    <IconButton size="small" onClick={() => handleViewDetails(log.id)}>
                      <VisibilityIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      {!showLoading && total > 0 && <TablePagination
        rowsPerPageOptions={[5, 10, 25, 50]}
        component="div"
        count={total}
        rowsPerPage={rowsPerPage}
        page={page}
        onPageChange={handleChangePage}
        onRowsPerPageChange={handleChangeRowsPerPage}
        labelRowsPerPage={text('每页行数:', 'Rows per page:')}
        labelDisplayedRows={({ from, to, count }) => `${from}-${to} / ${count !== -1 ? count : '?'}`}
      />}
    </TableContainer>
    {!showLoading && total > 0 && <TablePagination
      sx={{ display: { xs: 'flex', md: 'none' } }}
      rowsPerPageOptions={[5, 10, 25, 50]}
      component="div" count={total} rowsPerPage={rowsPerPage} page={page}
      onPageChange={handleChangePage} onRowsPerPageChange={handleChangeRowsPerPage}
      labelRowsPerPage={text('每页行数:', 'Rows per page:')}
      labelDisplayedRows={({ from, to, count }) => `${from}-${to} / ${count !== -1 ? count : '?'}`}
    />}
    </>
  );
  
  // 渲染过滤器对话框
  const renderFilterDialog = () => (
    <Dialog open={filterDialogOpen} onClose={() => setFilterDialogOpen(false)} maxWidth="md">
      <DialogTitle>
        <Box display="flex" alignItems="center">
          <FilterIcon sx={{ mr: 1 }} />
          {uiLabel("过滤审计日志")}
        </Box>
      </DialogTitle>
      <DialogContent dividers>
        <Grid container spacing={2}>
          <Grid item xs={12} md={6}>
            <TextField
              fullWidth
              label={uiLabel("用户ID")}
              value={tempFilter.user_id || ''}
              onChange={(e) => setTempFilter({ ...tempFilter, user_id: e.target.value })}
              variant="outlined"
              size="small"
              margin="normal"
            />
          </Grid>
          <Grid item xs={12} md={6}>
            <TextField
              fullWidth
              label={uiLabel("操作类型")}
              select
              value={tempFilter.action || ''}
              onChange={(e) => setTempFilter({ ...tempFilter, action: e.target.value })}
              variant="outlined"
              size="small"
              margin="normal"
            >
              <MenuItem value="">{uiLabel("全部")}</MenuItem>
              {Object.values(AuditAction).map((action) => (
                <MenuItem key={action} value={action}>{action}</MenuItem>
              ))}
            </TextField>
          </Grid>
          <Grid item xs={12} md={6}>
            <TextField
              fullWidth
              label={uiLabel("资源类型")}
              select
              value={tempFilter.resource_type || ''}
              onChange={(e) => setTempFilter({ ...tempFilter, resource_type: e.target.value })}
              variant="outlined"
              size="small"
              margin="normal"
            >
              <MenuItem value="">{uiLabel("全部")}</MenuItem>
              {Object.values(AuditResourceType).map((type) => (
                <MenuItem key={type} value={type}>{type}</MenuItem>
              ))}
            </TextField>
          </Grid>
          <Grid item xs={12} md={6}>
            <TextField
              fullWidth
              label={uiLabel("资源ID")}
              value={tempFilter.resource_id || ''}
              onChange={(e) => setTempFilter({ ...tempFilter, resource_id: e.target.value })}
              variant="outlined"
              size="small"
              margin="normal"
            />
          </Grid>
          <Grid item xs={12} md={6}>
            <TextField
              fullWidth
              label={uiLabel("状态")}
              select
              value={tempFilter.status || ''}
              onChange={(e) => setTempFilter({ ...tempFilter, status: e.target.value })}
              variant="outlined"
              size="small"
              margin="normal"
            >
              <MenuItem value="">{uiLabel("全部")}</MenuItem>
              <MenuItem value="success">{uiLabel("成功")}</MenuItem>
              <MenuItem value="failure">{uiLabel("失败")}</MenuItem>
            </TextField>
          </Grid>
          <Grid item xs={12} md={6}>
            <AppPickerProvider>
              <DatePicker<Date>
                label={uiLabel("开始日期")}
                format="yyyy-MM-dd"
                value={startDate}
                onChange={setStartDate}
                slotProps={{ textField: { fullWidth: true, size: 'small', margin: 'normal' } }}
              />
            </AppPickerProvider>
          </Grid>
          <Grid item xs={12} md={6}>
            <AppPickerProvider>
              <DatePicker<Date>
                label={uiLabel("结束日期")}
                format="yyyy-MM-dd"
                value={endDate}
                onChange={setEndDate}
                slotProps={{ textField: { fullWidth: true, size: 'small', margin: 'normal' } }}
              />
            </AppPickerProvider>
          </Grid>
        </Grid>
        {(invalidDate || reversedRange) && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {invalidDate ? text('请输入有效日期', 'Enter a valid date.') : text('结束日期不能早于开始日期', 'End date must be on or after the start date.')}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button startIcon={<ClearIcon />} onClick={handleClearFilter} color="inherit">
          {uiLabel("清除")}{' '}</Button>
        <Button startIcon={<SearchIcon />} onClick={handleApplyFilter} disabled={invalidDate || reversedRange} color="primary" variant="contained">
          {uiLabel("应用")}{' '}</Button>
      </DialogActions>
    </Dialog>
  );
  
  // 渲染日志详情对话框
  const renderDetailsDialog = () => (
    <Dialog open={detailsDialogOpen} onClose={() => setDetailsDialogOpen(false)} maxWidth="md" fullWidth>
      <DialogTitle>
        {uiLabel("审计日志详情")}{' '}</DialogTitle>
      <DialogContent dividers>
        {selectedLog && (
          <Grid container spacing={2}>
            <Grid item xs={12} md={6}>
              <Typography variant="subtitle2" color="text.secondary">ID</Typography>
              <Typography variant="body2">{selectedLog.id}</Typography>
            </Grid>
            <Grid item xs={12} md={6}>
              <Typography variant="subtitle2" color="text.secondary">{uiLabel("时间")}</Typography>
              <Typography variant="body2">
                {formatAuditDate(parseISO(selectedLog.created_at))}
              </Typography>
            </Grid>
            <Grid item xs={12} md={6}>
              <Typography variant="subtitle2" color="text.secondary">{uiLabel("用户ID")}</Typography>
              <Typography variant="body2">{selectedLog.user_id}</Typography>
            </Grid>
            <Grid item xs={12} md={6}>
              <Typography variant="subtitle2" color="text.secondary">{uiLabel("操作")}</Typography>
              <Chip 
                size="small" 
                label={selectedLog.action} 
                color={actionColors[selectedLog.action] || 'default'} 
                variant="outlined"
              />
            </Grid>
            <Grid item xs={12} md={6}>
              <Typography variant="subtitle2" color="text.secondary">{uiLabel("资源类型")}</Typography>
              <Typography variant="body2">{selectedLog.resource_type}</Typography>
            </Grid>
            <Grid item xs={12} md={6}>
              <Typography variant="subtitle2" color="text.secondary">{uiLabel("资源ID")}</Typography>
              <Typography variant="body2">{selectedLog.resource_id || '-'}</Typography>
            </Grid>
            <Grid item xs={12} md={6}>
              <Typography variant="subtitle2" color="text.secondary">{uiLabel("状态")}</Typography>
              <Chip 
                size="small" 
                label={selectedLog.status} 
                color={statusColors[selectedLog.status] || 'default'}
              />
            </Grid>
            <Grid item xs={12} md={6}>
              <Typography variant="subtitle2" color="text.secondary">{uiLabel("IP地址")}</Typography>
              <Typography variant="body2">{selectedLog.ip_address || '-'}</Typography>
            </Grid>
            <Grid item xs={12}>
              <Typography variant="subtitle2" color="text.secondary">{uiLabel("详细信息")}</Typography>
              {selectedLog.details ? (
                <Box 
                  sx={{ 
                    backgroundColor: 'action.hover',
                    p: 2,
                    borderRadius: 1,
                    overflowX: 'auto'
                  }}
                >
                  <pre style={{ margin: 0 }}>
                    {JSON.stringify(selectedLog.details, null, 2)}
                  </pre>
                </Box>
              ) : (
                <Typography variant="body2">{text('无', 'None')}</Typography>
              )}
            </Grid>
          </Grid>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={() => setDetailsDialogOpen(false)}>{uiLabel("关闭")}</Button>
      </DialogActions>
    </Dialog>
  );

  return (
    <div>
      <Card>
        <CardContent>
          <Box display="flex" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1} mb={2}>
            <Typography variant="h6" component="h1">
              {text('系统审计日志', 'System audit logs')}</Typography>
            <Box>
              <Button onClick={handleRefresh} disabled={loading} startIcon={loading ? <CircularProgress size={16} /> : <RefreshIcon />}>
                {text('刷新', 'Refresh')}
              </Button>
              <Button onClick={handleOpenFilterDialog} startIcon={<FilterIcon />}>
                {text('筛选', 'Filter')}
              </Button>
            </Box>
          </Box>
          
          {/* 已应用的过滤器提示 */}
          {hasFilters && (
            <Box component="section" aria-label={text('已应用筛选', 'Applied filters')} display="flex" flexWrap="wrap" gap={1} mb={2}
              sx={{ '& .MuiChip-root': { maxWidth: '100%', height: 'auto' }, '& .MuiChip-label': { display: 'block', whiteSpace: 'normal', overflowWrap: 'anywhere', py: 0.5 } }}>
              {filter.user_id && (
                <Chip size="small" label={`${text('用户ID', 'User ID')}: ${filter.user_id}`} onDelete={() => removeFilter('user_id')} />
              )}
              {filter.action && (
                <Chip size="small" label={`${text('操作', 'Action')}: ${filter.action}`} onDelete={() => removeFilter('action')} />
              )}
              {filter.resource_type && (
                <Chip size="small" label={`${text('资源类型', 'Resource type')}: ${filter.resource_type}`} onDelete={() => removeFilter('resource_type')} />
              )}
              {filter.resource_id && (
                <Chip size="small" label={`${text('资源ID', 'Resource ID')}: ${filter.resource_id}`} onDelete={() => removeFilter('resource_id')} />
              )}
              {filter.status && (
                <Chip size="small" label={`${text('状态', 'Status')}: ${filter.status}`} onDelete={() => removeFilter('status')} />
              )}
              {filter.start_date && (
                <Chip 
                  size="small" 
                  label={`${text('开始日期', 'Start date')}: ${formatAuditDate(parseISO(filter.start_date), true)}`}
                  onDelete={() => removeFilter('start_date')}
                />
              )}
              {filter.end_date && (
                <Chip 
                  size="small" 
                  label={`${text('结束日期', 'End date')}: ${formatAuditDate(parseISO(filter.end_date), true)}`}
                  onDelete={() => removeFilter('end_date')}
                />
              )}
              <Button size="small" onClick={() => { setFilter({}); setPage(0); }}>{text('清除筛选', 'Clear filters')}</Button>
            </Box>
          )}
          
          {showError ? <Alert severity="error" action={<Button color="inherit" onClick={handleRefresh}>{text('重试', 'Retry')}</Button>}>
            {text('审计记录暂时无法读取。', 'Audit records could not be loaded.')}
          </Alert> : renderLogsTable()}
        </CardContent>
      </Card>
      
      {renderFilterDialog()}
      {renderDetailsDialog()}
    </div>
  );
};

export default AuditLogList;
