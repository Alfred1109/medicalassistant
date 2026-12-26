import React, { useEffect, useState } from 'react';
import {
  Box,
  Typography,
  Paper,
  Divider,
  Chip,
  Button,
  IconButton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TablePagination,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  TextField,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Stack,
  Grid,
  CircularProgress,
  Alert,
  Card,
  CardContent,
} from '@mui/material';
import { isValid, parseISO } from 'date-fns';
import { formatAppDate } from '../../utils/dateTime';
import { DatePicker } from '@mui/x-date-pickers';
import { AppPickerProvider } from '../../interface/AppPickerProvider';
import { useInterface } from '../../interface/InterfaceProvider';

// 图标
import AddIcon from '@mui/icons-material/Add';
import EditIcon from '@mui/icons-material/Edit';
import CancelIcon from '@mui/icons-material/Cancel';
import EventIcon from '@mui/icons-material/Event';
import RefreshIcon from '@mui/icons-material/Refresh';
import FilterListIcon from '@mui/icons-material/FilterList';
import SearchIcon from '@mui/icons-material/Search';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';

import type { FollowUpFilters, FollowUpRecord } from '../../types/followup';
import {
  followUpOwner, followUpTypes, followUpStatuses, getFollowUpStatusBadge, getFollowUpTypeLabel, manualEntryText,
} from '../../constants/followup';

// 组件属性
interface FollowUpListProps {
  actorId?: string;
  records: FollowUpRecord[];
  loading?: boolean;
  error?: string;
  totalCount?: number;
  page?: number;
  pageSize?: number;
  onPageChange?: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  onAdd?: () => void;
  onEdit?: (id: string) => void;
  onView?: (id: string) => void;
  onReEvaluate?: (id: string) => void;
  canReEvaluate?: (record: FollowUpRecord) => boolean;
  onComplete?: (id: string) => void;
  onReview?: (id: string) => void;
  canReview?: (record: FollowUpRecord) => boolean;
  onCancel?: (id: string) => void;
  onReschedule?: (id: string) => void;
  onMarkOverdue?: (id: string) => void;
  onMarkLost?: (id: string) => void;
  onRestoreLost?: (id: string) => void;
  onFilterChange?: (filters: FollowUpFilters) => void;
  onRefresh?: () => void;
  currentFilters?: FollowUpFilters;
}

const EMPTY_FILTERS: FollowUpFilters = {};
const FOLLOW_UP_EN: Record<string, string> = {
  '电话随访': 'Phone follow-up', '线上随访': 'Online follow-up', '门诊随访': 'Clinic visit', '家庭访视': 'Home visit',
  '远程监测': 'Remote monitoring', '小组随访': 'Group follow-up', '其他': 'Other', '待安排': 'Needs scheduling',
  '已计划': 'Scheduled', '待填写': 'Awaiting completion', '待医护审阅': 'Awaiting clinical review', '已完成': 'Completed',
  '已取消': 'Cancelled', '已错过': 'Missed', '已逾期': 'Overdue', '已失访': 'Lost to follow-up', '已重新安排': 'Rescheduled',
  '已逾期（系统自动）': 'Overdue (automatic)', '已逾期（手工标记）': 'Overdue (manual)',
  '已失访（系统自动认定）': 'Lost to follow-up (automatic)', '已失访（人工认定）': 'Lost to follow-up (manual)',
  '提交手工录入': 'Submit manual entry',
};

const FollowUpList: React.FC<FollowUpListProps> = ({
  actorId,
  records,
  loading = false,
  error,
  totalCount = 0,
  page = 0,
  pageSize = 10,
  onPageChange,
  onPageSizeChange,
  onAdd,
  onEdit,
  onView,
  onReEvaluate,
  canReEvaluate,
  onComplete,
  onReview,
  canReview,
  onCancel,
  onReschedule,
  onMarkOverdue,
  onMarkLost,
  onRestoreLost,
  onFilterChange,
  onRefresh,
  currentFilters = EMPTY_FILTERS
}) => {
  const { text, preferences } = useInterface();
  const localized = (zh: string) => text(zh, FOLLOW_UP_EN[zh] ?? zh);
  const overdueByDate = currentFilters.status === 'overdue' && !!(currentFilters.start_date || currentFilters.end_date);
  const filtered = Object.entries(currentFilters).some(([key, value]) => key !== 'source_alert_id' && Boolean(value));
  const responsibility = (record: FollowUpRecord) => actorId && ['overdue', 'scheduled', 'rescheduled', 'awaiting_fill'].includes(record.status)
    ? <Typography variant="body2" color="text.secondary" sx={{overflowWrap:'anywhere'}}>
        {followUpOwner(record, actorId, text)}
      </Typography> : null;
  // 状态
  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = useState(currentFilters);
  useEffect(() => { setFilters(currentFilters); }, [currentFilters]);
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [actionDialogOpen, setActionDialogOpen] = useState(false);
  const [actionType, setActionType] = useState<'cancel' | 'reschedule' | null>(null);
  
  // 过滤器变更处理
  const handleFilterChange = <K extends keyof FollowUpFilters>(field: K, value: FollowUpFilters[K]) => {
    const newFilters = { ...filters, [field]: value };
    setFilters(newFilters);
  };
  
  // 应用过滤器
  const applyFilters = () => {
    if (onFilterChange) {
      onFilterChange(filters);
    }
    setShowFilters(false);
  };
  
  // 重置过滤器
  const resetFilters = () => {
    setFilters({});
    if (onFilterChange) {
      onFilterChange({});
    }
    setShowFilters(false);
  };
  
  // 处理页面变更
  const handleChangePage = (_event: unknown, newPage: number) => {
    if (onPageChange) {
      onPageChange(newPage);
    }
  };
  
  // 处理每页数量变更
  const handleChangeRowsPerPage = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (onPageSizeChange) {
      onPageSizeChange(parseInt(event.target.value, 10));
    }
    if (onPageChange) {
      onPageChange(0);
    }
  };
  
  // 操作对话框处理
  const handleActionClick = (id: string, action: 'cancel' | 'reschedule') => {
    setSelectedRecordId(id);
    setActionType(action);
    setActionDialogOpen(true);
  };
  
  const handleActionConfirm = () => {
    if (selectedRecordId) {
      switch (actionType) {
        case 'cancel':
          if (onCancel) onCancel(selectedRecordId);
          break;
        case 'reschedule':
          if (onReschedule) onReschedule(selectedRecordId);
          break;
      }
    }
    setActionDialogOpen(false);
    setSelectedRecordId(null);
    setActionType(null);
  };
  
  // 格式化日期
  const formatDate = (dateString: string) => {
    if (preferences.language !== 'en-US') return formatAppDate(dateString, 'minuteZh', { invalid: dateString });
    const date = new Date(dateString);
    return Number.isNaN(date.getTime()) ? dateString : new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  };
  
  // 渲染操作按钮
  const renderActions = (record: FollowUpRecord) => {
    if (record.status === 'completed' && record.source_review_required && onReview)
      return <Button size="small" color="warning" disabled={canReview ? !canReview(record) : false} onClick={() => onReview(record.id)}>{text('来源答卷已变更 · 退回复核', 'Source changed · Reopen review')}</Button>;
    switch (record.status) {
      case 'in_review':
        return onReview ? (canReview && !canReview(record)
          ? <Typography variant="caption" color="text.secondary">{text('待责任医护审阅', 'Awaiting assigned clinician')}</Typography>
          : <Button size="small" onClick={() => onReview(record.id)}>{text('审阅随访', 'Review follow-up')}</Button>) : null;
      case 'scheduled':
      case 'awaiting_fill':
      case 'rescheduled':
        return (
          <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
            {onComplete && <Button size="small" title={manualEntryText.action} onClick={() => onComplete(record.id)}>{text('录入随访', 'Enter visit')}</Button>}
            <IconButton 
              size="small" 
              color="primary" 
              onClick={() => handleActionClick(record.id, 'reschedule')}
              title={text('重新安排', 'Reschedule')}
            >
              <EventIcon fontSize="small" />
            </IconButton>
            <IconButton 
              size="small" 
              color="error" 
              onClick={() => handleActionClick(record.id, 'cancel')}
              title={text('取消随访', 'Cancel follow-up')}
            >
              <CancelIcon fontSize="small" />
            </IconButton>
            {onMarkOverdue && <Button size="small" onClick={() => onMarkOverdue(record.id)}>{text('标记逾期', 'Mark overdue')}</Button>}
          </Stack>
        );
      case 'overdue':
        return onMarkLost ? <Button size="small" color="warning" onClick={() => onMarkLost(record.id)}>{text('认定失访', 'Mark lost to follow-up')}</Button> : null;
      case 'lost':
        // T73 失访人工恢复出口：恢复原因在确认对话框填写（原因入审计）
        return onRestoreLost ? <Button size="small" onClick={() => onRestoreLost(record.id)}>{text('恢复随访', 'Restore follow-up')}</Button> : null;
      case 'completed':
      case 'canceled':
      case 'missed':
        if (onView) return null;
        return (
          <Stack direction="row" spacing={1}>
            <IconButton 
              size="small" 
              color="primary" 
              onClick={() => onEdit && onEdit(record.id)}
              title={text('查看详情', 'View details')}
            >
              <MoreHorizIcon fontSize="small" />
            </IconButton>
          </Stack>
        );
      default:
        return (
          <Stack direction="row" spacing={1}>
            <IconButton 
              size="small" 
              color="primary" 
              onClick={() => onEdit && onEdit(record.id)}
              title={text('编辑', 'Edit')}
            >
              <EditIcon fontSize="small" />
            </IconButton>
          </Stack>
        );
    }
  };
  
  return (
    <Paper elevation={2}>
      <Box sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
        <Box display="flex" justifyContent="space-between" mb={2} sx={{ flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'flex-start', sm: 'center' }, gap: 1 }}>
          <Typography component="h2" variant="h6">{text('随访记录','Visits')}
            {!loading && !error && ' · ' + totalCount}
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            <Button 
              startIcon={<RefreshIcon />} 
              onClick={onRefresh} 
              sx={{ mr: 1 }}
            >
              {text('刷新', 'Refresh')}
            </Button>
            <Button 
              startIcon={<FilterListIcon />} 
              onClick={() => setShowFilters(!showFilters)}
              sx={{ mr: 1 }}
              color={Object.values(filters).some(Boolean) ? 'primary' : 'inherit'}
              variant={Object.values(filters).some(Boolean) ? 'contained' : 'outlined'}
            >
              {text('筛选', 'Filter')}
            </Button>
            <Button 
              startIcon={<AddIcon />} 
              variant="contained" 
              color="primary"
              onClick={onAdd}
              disabled={!onAdd}
            >
              {text('新建随访', 'New follow-up')}
            </Button>
          </Box>
        </Box>
        
        <Divider sx={{ mb: 2 }} />
        
        {/* 过滤器面板 */}
        {showFilters && (
          <Paper variant="outlined" sx={{ p: 2, mb: 3 }}>
            <Grid container spacing={2} alignItems="center">
              <Grid item xs={12} sm={6} md={3}>
                <FormControl fullWidth size="small">
                  <InputLabel>{text('随访类型', 'Follow-up type')}</InputLabel>
                  <Select
                    value={filters.follow_up_type || ''}
                    label={text('随访类型', 'Follow-up type')}
                    onChange={(e) => handleFilterChange('follow_up_type', e.target.value)}
                  >
                    <MenuItem value="">{text('全部', 'All')}</MenuItem>
                    {followUpTypes.map(type => (
                    <MenuItem key={type.value} value={type.value}>{localized(type.label)}</MenuItem>
                    ))}
                  </Select>
                </FormControl>
              </Grid>
              <Grid item xs={12} sm={6} md={3}>
                <FormControl fullWidth size="small">
                  <InputLabel>{text('状态', 'Status')}</InputLabel>
                  <Select
                    value={filters.status || ''}
                    label={text('状态', 'Status')}
                    onChange={(e) => handleFilterChange('status', e.target.value)}
                  >
                    <MenuItem value="">{text('全部', 'All')}</MenuItem>
                    {followUpStatuses.map(status => (
                    <MenuItem key={status.value} value={status.value}>{localized(status.label)}</MenuItem>
                    ))}
                  </Select>
                </FormControl>
              </Grid>
              <Grid item xs={12} sm={6} md={3}>
                <AppPickerProvider>
                  <DatePicker<Date>
                    label={text('开始日期', 'Start date')}
                    format="yyyy-MM-dd"
                    value={filters.start_date ? parseISO(filters.start_date) : null}
                    onChange={(date) => {
                      if (date === null || isValid(date)) {
                        handleFilterChange('start_date', date ? formatAppDate(date, 'yyyy-MM-dd') : null);
                      }
                    }}
                    slotProps={{ textField: { size: 'small', fullWidth: true } }}
                  />
                </AppPickerProvider>
              </Grid>
              <Grid item xs={12} sm={6} md={3}>
                <AppPickerProvider>
                  <DatePicker<Date>
                    label={text('结束日期', 'End date')}
                    format="yyyy-MM-dd"
                    value={filters.end_date ? parseISO(filters.end_date) : null}
                    onChange={(date) => {
                      if (date === null || isValid(date)) {
                        handleFilterChange('end_date', date ? formatAppDate(date, 'yyyy-MM-dd') : null);
                      }
                    }}
                    slotProps={{ textField: { size: 'small', fullWidth: true } }}
                  />
                </AppPickerProvider>
              </Grid>
              <Grid item xs={12} sm={6} md={3}>
                <TextField
                  fullWidth
                  size="small"
                  label={text('搜索患者', 'Search patients')}
                  value={filters.patient_name || ''}
                  onChange={(e) => handleFilterChange('patient_name', e.target.value)}
                  InputProps={{
                    startAdornment: <SearchIcon color="action" fontSize="small" sx={{ mr: 1 }} />,
                  }}
                />
              </Grid>
              <Grid item xs={12} sm={6} md={3}>
                <Box display="flex">
                  <Button 
                    variant="contained" 
                    color="primary" 
                    onClick={applyFilters}
                    sx={{ mr: 1 }}
                  >
                    {text('应用筛选', 'Apply filters')}
                  </Button>
                  <Button 
                    variant="outlined" 
                    onClick={resetFilters}
                  >
                    {text('重置', 'Reset')}
                  </Button>
                </Box>
              </Grid>
            </Grid>
          </Paper>
        )}
        
        {/* 错误提示 */}
        {error && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {error}
          </Alert>
        )}
        
        {/* 数据表格 */}
        {loading ? (
          <Box display="flex" justifyContent="center" alignItems="center" height={300}>
            <CircularProgress />
          </Box>
        ) : records.length === 0 ? (
          <Box display="flex" flexDirection="column" gap={1} justifyContent="center" alignItems="center" minHeight={200}>
            <Typography color="text.secondary">
              {error ? text('随访记录未能加载，请点击刷新重试。', 'Follow-up records could not be loaded. Refresh to retry.')
                : overdueByDate ? text('所选计划日期内没有匹配的逾期随访。', 'No overdue visits match the selected dates.')
                : filtered ? text('当前筛选条件下没有随访记录，请调整或清除筛选。', 'No follow-ups match these filters. Adjust or clear them.') : text('暂无随访记录', 'No follow-up records yet')}
            </Typography>
            {!error && onFilterChange && overdueByDate && <Button variant="contained"
              onClick={() => onFilterChange({...currentFilters, start_date:undefined, end_date:undefined})}>
              {text('不限日期查看逾期随访', 'View overdue visits across dates')}
            </Button>}
            {!error && onFilterChange && filtered && !overdueByDate &&
              <Button onClick={() => onFilterChange({})}>{text('清除筛选', 'Clear filters')}</Button>}
          </Box>
        ) : (
          <>
            <Box sx={{ display: { xs: 'block', md: 'none' } }}>
              <Stack spacing={1.5}>
                {records.map((record) => {
                  const statusInfo = getFollowUpStatusBadge(record);
                  return (
                    <Card key={record.id} variant="outlined">
                      <CardContent sx={{ '&:last-child': { pb: 2 } }}>
                        <Stack spacing={1}>
                          <Stack direction="row" justifyContent="space-between" alignItems="flex-start" gap={1}>
                            <Typography variant="subtitle1" fontWeight={600} sx={{ overflowWrap: 'anywhere' }}>
                              {record.patient_name || record.patient_id}
                            </Typography>
                            <Chip label={localized(statusInfo.label)} size="small" color={statusInfo.color} />
                          </Stack>
                          <Typography variant="body2" color="text.secondary">
                            {localized(getFollowUpTypeLabel(record.follow_up_type))} · {formatDate(record.scheduled_date)}
                          </Typography>
                          {responsibility(record)}
                          {record.actual_date && (
                            <Typography variant="body2" color="text.secondary">{text('实际日期：', 'Actual date: ')}{formatDate(record.actual_date)}</Typography>
                          )}
                          {record.notes && (
                            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{record.notes}</Typography>
                          )}
                          {(record.next_visit_id || record.next_follow_up_id) && (
                            <Typography variant="caption" color="text.secondary">{text('已有后继节点', 'A follow-up is already linked')}</Typography>
                          )}
                          <Stack direction="row" flexWrap="wrap" gap={0.5} alignItems="center">
                            {onView && <Button size="small" onClick={() => onView(record.id)}>{text('查看详情', 'View details')}</Button>}
                            {renderActions(record)}
                            {onReEvaluate && canReEvaluate?.(record) && <Button size="small" onClick={() => onReEvaluate(record.id)}>{text('发起复评', 'Start reassessment')}</Button>}
                          </Stack>
                        </Stack>
                      </CardContent>
                    </Card>
                  );
                })}
              </Stack>
            </Box>
            <TableContainer sx={{ display: { xs: 'none', md: 'block' } }}>
              <Table aria-label={text('随访记录表格', 'Follow-up records table')} sx={{ minWidth: 880 }}>
                <TableHead>
                  <TableRow>
                    <TableCell>{text('患者', 'Patient')}</TableCell>
                    <TableCell>{text('随访类型', 'Follow-up type')}</TableCell>
                    <TableCell>{text('计划日期', 'Scheduled date')}</TableCell>
                    <TableCell>{text('实际日期', 'Actual date')}</TableCell>
                    <TableCell>{text('状态', 'Status')}</TableCell>
                    <TableCell>{text('备注', 'Notes')}</TableCell>
                    <TableCell>{text('操作', 'Actions')}</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {records.map((record) => {
                    const statusInfo = getFollowUpStatusBadge(record);

                    return (
                      <TableRow key={record.id}>
                        <TableCell>{record.patient_name || record.patient_id}{responsibility(record)}</TableCell>
                        <TableCell>{localized(getFollowUpTypeLabel(record.follow_up_type))}</TableCell>
                        <TableCell>
                          {formatDate(record.scheduled_date)}
                        </TableCell>
                        <TableCell>
                          {record.actual_date ? formatDate(record.actual_date) : '-'}
                        </TableCell>
                        <TableCell>
                          <Chip 
                            label={localized(statusInfo.label)}
                            size="small" 
                            color={statusInfo.color}
                          />
                        </TableCell>
                        <TableCell>
                          <Typography 
                            variant="body2" 
                            sx={{ 
                              maxWidth: 200, 
                              whiteSpace: 'nowrap', 
                              overflow: 'hidden', 
                              textOverflow: 'ellipsis' 
                            }}
                          >
                            {record.notes || '-'}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Stack spacing={0.5}>
                            {onView && <Button size="small" onClick={() => onView(record.id)}>{text('查看详情', 'View details')}</Button>}
                            {renderActions(record)}
                            {onReEvaluate && canReEvaluate?.(record) && <Button size="small" onClick={() => onReEvaluate(record.id)}>{text('发起复评', 'Start reassessment')}</Button>}
                            {(record.next_visit_id || record.next_follow_up_id) && <Typography variant="caption" color="text.secondary">{text('已有后继节点', 'A follow-up is already linked')}</Typography>}
                          </Stack>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
            
            <TablePagination
              rowsPerPageOptions={[5, 10, 25, 50]}
              component="div"
              count={totalCount}
              rowsPerPage={pageSize}
              page={page}
              onPageChange={handleChangePage}
              onRowsPerPageChange={handleChangeRowsPerPage}
              labelRowsPerPage={text('每页行数:', 'Rows per page:')}
              labelDisplayedRows={({ from, to, count }) => text(`${from}-${to} 共 ${count}`, `${from}-${to} of ${count}`)}
            />
          </>
        )}
      </Box>
      
      {/* 操作确认对话框 */}
      <Dialog
        open={actionDialogOpen}
        onClose={() => setActionDialogOpen(false)}
      >
        <DialogTitle>
          {actionType === 'cancel' ? text('取消随访', 'Cancel follow-up') :
           actionType === 'reschedule' ? text('重新安排随访', 'Reschedule follow-up') : ''}
        </DialogTitle>
        <DialogContent>
          <Typography>
            {actionType === 'cancel' ? text('您确定要取消此随访吗？', 'Are you sure you want to cancel this follow-up?') :
             actionType === 'reschedule' ? text('您确定要重新安排此随访吗？', 'Are you sure you want to reschedule this follow-up?') : ''}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setActionDialogOpen(false)}>{text('取消', 'Cancel')}</Button>
          <Button variant="contained"
            onClick={handleActionConfirm} 
            color={
              actionType === 'cancel' ? 'error' :
              'primary'
            } 
            autoFocus
          >
            {text('确认', 'Confirm')}
          </Button>
        </DialogActions>
      </Dialog>
    </Paper>
  );
};

export default FollowUpList;
