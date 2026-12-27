import { useInterface } from '../../interface/InterfaceProvider';
import { formatAppDate } from '../../utils/dateTime';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Box,
  Paper,
  Typography,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TablePagination,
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
  Stack,
  Alert
} from '@mui/material';
import type { ChipProps } from '@mui/material';
import { DatePicker } from '@mui/x-date-pickers';
import { AppPickerProvider } from '../../interface/AppPickerProvider';
import {
  Visibility as VisibilityIcon,
  FilterList as FilterIcon,
  Refresh as RefreshIcon,
  Info as InfoIcon,
  Person as PersonIcon,
  Clear as ClearIcon,
  VerifiedUser as VerifiedUserIcon
} from '@mui/icons-material';
import { endOfDay, isAfter, isValid, parseISO, startOfDay } from 'date-fns';
import ReactJson from '@microlink/react-json-view';

import { AuditService } from '../../services/audit-service';
import { AuditLog, AuditLogFilter } from '../../types/audit';
import { recordTable } from '../common/recordTable';

// 权限操作类型映射颜色
const actionColors: Record<string, NonNullable<ChipProps['color']>> = {
  grant: 'success',
  revoke: 'error',
  access: 'info',
  query: 'secondary',
  view: 'primary',
  assign: 'warning',
  remove: 'default'
} as const;

const detailText = (details: unknown, field: string): string => {
  if (details === null || typeof details !== 'object') return '-';
  const entry = Object.entries(details).find(([key]) => key === field);
  return typeof entry?.[1] === 'string' ? entry[1] : '-';
};

const isDetailObject = (details: unknown): details is object =>
  details !== null && typeof details === 'object';

/**
 * 权限审计日志组件
 * 专注于显示与权限相关的审计日志记录
 */
const PermissionAuditLog: React.FC = () => {
  const { label: uiLabel, text } = useInterface();
  // 状态管理
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [resultKey, setResultKey] = useState('');
  const [errorKey, setErrorKey] = useState('');
  const requestSequence = useRef(0);
  const [detailError, setDetailError] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const [selectedLog, setSelectedLog] = useState<AuditLog | null>(null);
  const [detailsDialogOpen, setDetailsDialogOpen] = useState(false);
  const [filterDialogOpen, setFilterDialogOpen] = useState(false);
  
  // 过滤器设置 - 默认只显示权限相关记录
  const [filter, setFilter] = useState<AuditLogFilter>({
    resource_type: 'permission'
  });
  
  // 临时过滤器状态
  const [tempFilter, setTempFilter] = useState<AuditLogFilter>({
    resource_type: 'permission'
  });
  
  // DatePicker uses Date values; the API receives an inclusive ISO time range.
  const [startDate, setStartDate] = useState<Date | null>(null);
  const [endDate, setEndDate] = useState<Date | null>(null);
  const invalidDate = (startDate !== null && !isValid(startDate)) ||
    (endDate !== null && !isValid(endDate));
  const reversedRange = !invalidDate && startDate !== null && endDate !== null &&
    isAfter(startOfDay(startDate), endOfDay(endDate));
  const queryKey = JSON.stringify([filter, page, rowsPerPage]);
  const hasFilters = Boolean(filter.user_id || filter.action || filter.resource_id || filter.start_date || filter.end_date);
  const showError = loadError && errorKey === queryKey;
  const showLoading = loading || (resultKey !== queryKey && !showError);
  const actionLabels: Record<string, string> = {
    grant: text('授予权限', 'Grant permission'), revoke: text('撤销权限', 'Revoke permission'),
    access: text('权限检查', 'Permission check'), assign: text('分配角色', 'Assign role'), remove: text('移除角色', 'Remove role'),
  };
  const appliedFilters = [
    filter.user_id && `${text('操作者ID', 'Operator ID')}: ${filter.user_id}`,
    filter.action && `${text('操作类型', 'Action')}: ${actionLabels[filter.action] || filter.action}`,
    filter.resource_id && `${text('目标用户ID', 'Target user ID')}: ${filter.resource_id}`,
    filter.start_date && `${text('开始日期', 'Start date')}: ${formatAppDate(parseISO(filter.start_date), 'yyyy-MM-dd')}`,
    filter.end_date && `${text('结束日期', 'End date')}: ${formatAppDate(parseISO(filter.end_date), 'yyyy-MM-dd')}`,
  ].filter((value): value is string => Boolean(value));
  const emptyMessage = hasFilters
    ? text('没有符合当前筛选条件的权限操作记录。', 'No permission audit records match the current filters.')
    : text('暂无权限操作记录。', 'No permission audit records yet.');

  // 加载审计日志
  const loadLogs = useCallback(async () => {
    const sequence = ++requestSequence.current;
    setLoading(true);
    setLoadError(false);
    try {
      const result = await AuditService.getAuditLogs(
        filter,
        page,
        rowsPerPage,
        'created_at',
        -1
      );
      if (requestSequence.current === sequence) {
        setLogs(result.items);
        setTotal(result.total);
        setResultKey(queryKey);
      }
    } catch (error) {
      console.error('加载权限审计日志失败:', error);
      if (requestSequence.current === sequence) { setLoadError(true); setErrorKey(queryKey); }
    } finally {
      if (requestSequence.current === sequence) setLoading(false);
    }
  }, [filter, page, rowsPerPage, queryKey]);
  
  // 初始加载
  useEffect(() => {
    loadLogs();
    return () => { requestSequence.current += 1; };
  }, [loadLogs]);
  
  // 查看日志详情
  const handleViewDetails = async (logId: string) => {
    setDetailError(false);
    try {
      const log = await AuditService.getAuditLogById(logId);
      setSelectedLog(log);
      setDetailsDialogOpen(true);
    } catch (error) {
      console.error('获取日志详情失败:', error);
      setDetailError(true);
    }
  };
  
  // 处理分页变化
  const handleChangePage = (_event: unknown, newPage: number) => {
    setPage(newPage);
  };
  
  // 处理每页记录数变化
  const handleChangeRowsPerPage = (event: React.ChangeEvent<HTMLInputElement>) => {
    setRowsPerPage(parseInt(event.target.value, 10));
    setPage(0);
  };
  
  // 刷新数据
  const handleRefresh = () => {
    loadLogs();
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
  
  // 清除过滤器（除了resource_type保持为permission）
  const handleClearFilter = () => {
    setTempFilter({ resource_type: 'permission' });
    setStartDate(null);
    setEndDate(null);
  };
  const clearAppliedFilters = () => {
    setFilter({ resource_type: 'permission' });
    setPage(0);
  };
  
  // 获取用户名称的辅助函数（实际应用中可能需要从API获取）
  const getUserName = (userId: string) => {
    return userId; // 简化示例，实际应用中应查询用户名
  };
  
  // 格式化权限名称显示
  const formatPermissionName = (permission: string) => {
    if (!permission) return '-';
    
    // 将permission:action格式的权限名称转换为更友好的显示
    const parts = permission.split(':');
    if (parts.length === 2) {
      return `${parts[0]} (${parts[1]})`;
    }
    return permission;
  };
  
  // 渲染表格
  const renderTable = () => (
    <Box sx={{ mt: 2 }}>
      {showError && <Alert severity="error" action={<Button color="inherit" onClick={handleRefresh}>{text('重试', 'Retry')}</Button>}>
        {text('权限审计记录暂时无法读取。', 'Permission audit records could not be loaded.')}
      </Alert>}
      {detailError && <Alert severity="error" sx={{ mb: 1 }}>{text('详情读取失败，请重新选择查看详情。', 'Could not load details. Select View details to retry.')}</Alert>}
      <Box sx={{ display: { xs: 'block', md: 'none' } }}>
        {!showError && (showLoading ? <Paper variant="outlined" sx={{ p: 2 }}>{uiLabel('加载中...')}</Paper> : logs.length === 0 ?
          <Paper variant="outlined" sx={{ p: 2 }}>{emptyMessage}</Paper> : logs.map(log =>
          <Paper key={log.id} variant="outlined" sx={{ p: 2, mb: 1.5, overflowWrap: 'anywhere' }}>
            <Typography variant="body2" color="text.secondary">{formatAppDate(parseISO(log.created_at), 'yyyy-MM-dd HH:mm:ss')}</Typography>
            <Typography variant="subtitle2" sx={{ mt: 1 }}>{uiLabel('操作者')}: {getUserName(log.user_id)}</Typography>
            <Stack direction="row" alignItems="center" spacing={1} sx={{ mt: 1 }}>
              <Typography variant="body2">{uiLabel('操作')}</Typography><Chip size="small" label={log.action} color={actionColors[log.action] || 'default'} />
            </Stack>
            <Box component="details" sx={{ mt: 1 }}>
              <Typography component="summary" variant="body2" sx={{ cursor: 'pointer' }}>{text('权限与目标', 'Permission and target')}</Typography>
              <Typography variant="body2" sx={{ mt: 1 }}>{uiLabel('权限')}: {formatPermissionName(detailText(log.details, 'permission'))}</Typography>
              <Typography variant="body2">{uiLabel('目标用户')}: {getUserName(detailText(log.details, 'target_user_id'))}</Typography>
              <Typography variant="body2">{uiLabel('角色')}: {detailText(log.details, 'role')}</Typography>
            </Box>
            <Button size="small" startIcon={<VisibilityIcon />} onClick={() => handleViewDetails(log.id)} sx={{ mt: 1 }}>
              {text('查看详情', 'View details')}
            </Button>
          </Paper>))}
      </Box>
    {!showError && <TableContainer component={Paper} sx={{ display: { xs: 'none', md: 'block' } }}>
      <Table size="small" sx={recordTable}>
        <TableHead>
          <TableRow>
            <TableCell>{uiLabel("时间")}</TableCell>
            <TableCell>{uiLabel("操作者")}</TableCell>
            <TableCell>{uiLabel("操作")}</TableCell>
            <TableCell>{uiLabel("权限")}</TableCell>
            <TableCell>{uiLabel("目标用户")}</TableCell>
            <TableCell>{uiLabel("角色")}</TableCell>
            <TableCell>{uiLabel("操作")}</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {showLoading ? (
            <TableRow>
              <TableCell colSpan={7} align="center">
                <CircularProgress size={24} />
                <Typography variant="body2" sx={{ ml: 2 }}>
                  {uiLabel("加载中...")}{' '}</Typography>
              </TableCell>
            </TableRow>
          ) : logs.length === 0 ? (
            <TableRow>
              <TableCell colSpan={7} align="center">
                <Typography variant="body2">
                  {emptyMessage}
                </Typography>
              </TableCell>
            </TableRow>
          ) : (
            logs.map((log) => (
              <TableRow key={log.id} hover>
                <TableCell>
                  {formatAppDate(parseISO(log.created_at), 'yyyy-MM-dd HH:mm:ss')}
                </TableCell>
                <TableCell>{getUserName(log.user_id)}</TableCell>
                <TableCell sx={{ minWidth: 88, whiteSpace: 'nowrap' }}>
                  <Chip
                    size="small"
                    label={log.action}
                    color={actionColors[log.action] || 'default'}
                    sx={{ '& .MuiChip-label': { whiteSpace: 'nowrap', overflowWrap: 'normal' } }}
                  />
                </TableCell>
                <TableCell>
                  {formatPermissionName(detailText(log.details, 'permission'))}
                </TableCell>
                <TableCell>{getUserName(detailText(log.details, 'target_user_id'))}</TableCell>
                <TableCell>{detailText(log.details, 'role')}</TableCell>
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
    </TableContainer>}
      {!showError && !showLoading && total > 0 && <TablePagination
        rowsPerPageOptions={[10, 25, 50, 100]}
        component="div"
        count={total}
        rowsPerPage={rowsPerPage}
        page={page}
        onPageChange={handleChangePage}
        onRowsPerPageChange={handleChangeRowsPerPage}
        labelRowsPerPage={text('每页行数:', 'Rows per page:')}
        labelDisplayedRows={({ from, to, count }) => `${from}-${to} / ${count !== -1 ? count : '?'}`}
      />}
    </Box>
  );
  
  // 渲染工具栏
  const renderToolbar = () => (
    <Box sx={{ mb: 2 }}>
      <Card>
        <CardContent>
          <Grid container spacing={2} alignItems="center">
            <Grid item xs={12} md={6}>
              <Typography variant="h6" component="h1">
                <VerifiedUserIcon sx={{ mr: 1, verticalAlign: 'middle' }} />
                {uiLabel("权限操作审计日志")}
              </Typography>
            </Grid>
            <Grid item xs={12} md={6}>
              <Stack direction="row" spacing={1} justifyContent={{ xs: 'flex-start', md: 'flex-end' }}>
                <Button
                  variant="outlined"
                  size="small"
                  startIcon={<FilterIcon />}
                  onClick={handleOpenFilterDialog}
                >
                  {uiLabel("过滤")}{' '}</Button>
                <Button
                  variant="outlined"
                  size="small"
                  startIcon={<RefreshIcon />}
                  onClick={handleRefresh}
                >
                  {uiLabel("刷新")}{' '}</Button>
              </Stack>
            </Grid>
          </Grid>
        </CardContent>
      </Card>
    </Box>
  );
  
  // 渲染过滤器对话框
  const renderFilterDialog = () => (
    <Dialog open={filterDialogOpen} onClose={() => setFilterDialogOpen(false)} maxWidth="md">
      <DialogTitle>
        <Box display="flex" alignItems="center">
          <FilterIcon sx={{ mr: 1 }} />
          {uiLabel("过滤权限审计日志")}
        </Box>
      </DialogTitle>
      <DialogContent dividers>
        <Grid container spacing={2}>
          <Grid item xs={12} md={6}>
            <TextField
              fullWidth
              label={uiLabel("操作者ID")}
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
              <MenuItem value="">{uiLabel("全部操作")}</MenuItem>
              <MenuItem value="grant">{uiLabel("授予权限")}</MenuItem>
              <MenuItem value="revoke">{uiLabel("撤销权限")}</MenuItem>
              <MenuItem value="access">{uiLabel("权限检查")}</MenuItem>
              <MenuItem value="assign">{uiLabel("分配角色")}</MenuItem>
              <MenuItem value="remove">{uiLabel("移除角色")}</MenuItem>
            </TextField>
          </Grid>
          <Grid item xs={12} md={12}>
            <TextField
              fullWidth
              label={uiLabel("目标用户ID")}
              value={tempFilter.resource_id || ''}
              onChange={(e) => setTempFilter({ ...tempFilter, resource_id: e.target.value })}
              variant="outlined"
              size="small"
              margin="normal"
              helperText={uiLabel("权限变更影响的用户ID")}
            />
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
        <Button onClick={handleClearFilter} startIcon={<ClearIcon />}>
          {uiLabel("清除")}{' '}</Button>
        <Button onClick={() => setFilterDialogOpen(false)}>
          {uiLabel("取消")}{' '}</Button>
        <Button onClick={handleApplyFilter} disabled={invalidDate || reversedRange} variant="contained" color="primary">
          {uiLabel("应用")}{' '}</Button>
      </DialogActions>
    </Dialog>
  );
  
  // 渲染详情对话框
  const renderDetailsDialog = () => (
    <Dialog
      open={detailsDialogOpen}
      onClose={() => setDetailsDialogOpen(false)}
      maxWidth="md"
      fullWidth
    >
      <DialogTitle>
        <Box display="flex" alignItems="center">
          <InfoIcon sx={{ mr: 1 }} />
          {uiLabel("审计日志详情")}{' '}</Box>
      </DialogTitle>
      <DialogContent dividers sx={{ '& .MuiTypography-root': { overflowWrap: 'anywhere' } }}>
        {selectedLog && (
          <Grid container spacing={2}>
            <Grid item xs={12} md={6}>
              <Typography variant="subtitle2">{uiLabel("操作时间")}</Typography>
              <Typography variant="body2">
                {formatAppDate(parseISO(selectedLog.created_at), 'yyyy-MM-dd HH:mm:ss')}
              </Typography>
            </Grid>
            <Grid item xs={12} md={6}>
              <Typography variant="subtitle2">{uiLabel("操作者")}</Typography>
              <Typography variant="body2" component="div">
                <Stack direction="row" alignItems="center" spacing={1}>
                  <PersonIcon fontSize="small" />
                  {getUserName(selectedLog.user_id)}
                </Stack>
              </Typography>
            </Grid>
            <Grid item xs={12} md={6}>
              <Typography variant="subtitle2">{uiLabel("操作类型")}</Typography>
              <Typography variant="body2" component="div">
                <Chip
                  size="small"
                  label={selectedLog.action}
                  color={actionColors[selectedLog.action] || 'default'}
                />
              </Typography>
            </Grid>
            <Grid item xs={12} md={6}>
              <Typography variant="subtitle2">{uiLabel("资源类型")}</Typography>
              <Typography variant="body2">{selectedLog.resource_type}</Typography>
            </Grid>
            <Grid item xs={12} md={6}>
              <Typography variant="subtitle2">{uiLabel("资源ID")}</Typography>
              <Typography variant="body2">{selectedLog.resource_id || '-'}</Typography>
            </Grid>
            <Grid item xs={12} md={6}>
              <Typography variant="subtitle2">{uiLabel("IP地址")}</Typography>
              <Typography variant="body2">{selectedLog.ip_address || '-'}</Typography>
            </Grid>
            <Grid item xs={12}>
              <Typography variant="subtitle2">{uiLabel("详细信息")}</Typography>
              <Paper sx={{ p: 2, mt: 1, maxHeight: '300px', overflow: 'auto' }}>
                {isDetailObject(selectedLog.details) ? (
                  <ReactJson
                    src={selectedLog.details}
                    name={false}
                    displayDataTypes={false}
                    displayObjectSize={false}
                    enableClipboard={false}
                    style={{ backgroundColor: 'transparent' }}
                  />
                ) : (
                  <Typography variant="body2">{uiLabel("无详细信息")}</Typography>
                )}
              </Paper>
            </Grid>
          </Grid>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={() => setDetailsDialogOpen(false)}>
          {uiLabel("关闭")}{' '}</Button>
      </DialogActions>
    </Dialog>
  );
  
  return (
    <Box>
      {renderToolbar()}
      {hasFilters && <Box component="section" aria-label={text('已应用筛选', 'Applied filters')} sx={{ borderBottom: 1, borderColor: 'divider', pb: 1.5 }}>
        <Typography variant="subtitle2">{text('已应用筛选', 'Applied filters')}</Typography>
        <Stack direction="row" flexWrap="wrap" useFlexGap gap={1} alignItems="center" sx={{ mt: 1 }}>
          {appliedFilters.map(value => <Typography key={value} variant="body2" sx={{ px: 1, py: 0.5, bgcolor: 'action.hover', borderRadius: 1, overflowWrap: 'anywhere', maxWidth: '100%' }}>{value}</Typography>)}
          <Button size="small" onClick={clearAppliedFilters}>{text('清除筛选', 'Clear filters')}</Button>
        </Stack>
      </Box>}
      {renderTable()}
      {renderFilterDialog()}
      {renderDetailsDialog()}
    </Box>
  );
};

export default PermissionAuditLog;
