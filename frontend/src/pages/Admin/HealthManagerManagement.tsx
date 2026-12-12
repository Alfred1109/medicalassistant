import AccountStatusButton from "../../components/Admin/AccountStatusButton";
import { useInterface } from '../../interface/InterfaceProvider';
import React, { useState, useEffect, useMemo } from 'react';
import {
  Box,
  Typography,
  Button,
  Paper,
  TextField,
  InputAdornment,
  Chip,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  MenuItem,
  CircularProgress,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import AddIcon from '@mui/icons-material/Add';
import apiClient from '../../services/api';
import AccountCreateDialog from '../../components/Admin/AccountCreateDialog';

// 健康管理师账号来自 users 集合，由管理员接口维护。
interface HealthManagerRow {
  id?: string;
  name?: string;
  department?: string;
  title?: string;
  specialty?: string;
  email?: string;
  phone?: string;
  patients?: number;
  status?: string;
  join_date?: string;
}

const HealthManagerManagement: React.FC = () => {
  const { label: uiLabel } = useInterface();
  const [isLoading, setIsLoading] = useState(true);
  const [managers, setManagers] = useState<HealthManagerRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterDepartment, setFilterDepartment] = useState('全部');
  const [reloadKey, setReloadKey] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const fetchManagers = async () => {
      setIsLoading(true);
      setError(null);

      try {
        const response = await apiClient.get('/admin/health-managers');
        if (!cancelled) {
          setManagers(Array.isArray(response.data) ? response.data : []);
        }
      } catch (err: any) {
        if (!cancelled) {
          const errorMessage = err.response
            ? `获取健康管理师数据失败: ${err.response.status} ${err.response.statusText || ''}${err.response.data?.detail ? ` (${err.response.data.detail})` : ''}`
            : `获取健康管理师数据失败: ${err.message || '未知错误'}`;
          setError(errorMessage);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    fetchManagers();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  // 科室筛选选项从真实数据中提取
  const departmentOptions = useMemo(() => {
    const deps = Array.from(new Set(managers.map(m => m.department).filter(Boolean)));
    return ['全部', ...deps];
  }, [managers]);

  // 客户端筛选：科室 + 关键词搜索
  const filteredManagers = useMemo(() => {
    const keyword = searchTerm.trim().toLowerCase();
    return managers.filter(manager => {
      if (filterDepartment !== '全部' && manager.department !== filterDepartment) {
        return false;
      }
      if (keyword) {
        const haystack = [manager.name, manager.department, manager.specialty, manager.title]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(keyword)) {
          return false;
        }
      }
      return true;
    });
  }, [managers, filterDepartment, searchTerm]);

  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setSearchTerm(event.target.value);
  };

  const handleFilterDepartmentChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setFilterDepartment(event.target.value);
  };

  const renderText = (value: unknown) => {
    if (value === null || value === undefined || value === '') {
      return '—';
    }
    return String(value);
  };

  // 加载中
  if (isLoading && managers.length === 0) {
    return (
      <Box display="flex" justifyContent="center" alignItems="center" height="300px">
        <CircularProgress />
        <Typography variant="body1" sx={{ ml: 2 }}>
          {uiLabel("健康管理师数据加载中...")}
        </Typography>
      </Box>
    );
  }

  // 加载失败：真实错误状态 + 重试
  if (error && managers.length === 0) {
    return (
      <Box display="flex" flexDirection="column" justifyContent="center" alignItems="center" height="300px">
        <Typography color="error" variant="body1" gutterBottom>
          {error}
        </Typography>
        <Button variant="outlined" onClick={() => setReloadKey(key => key + 1)}>
          {uiLabel("重试")}{' '}</Button>
      </Box>
    );
  }

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1} mb={3}>
        <Typography variant="h5" component="h1">
          {uiLabel("健康管理师管理")}
        </Typography>
        <Box textAlign="right">
          <Button variant="contained" color="primary" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>
            {uiLabel("添加健康管理师")}{' '}</Button>
        </Box>
      </Box>

      {(error || isLoading) && (
        <Box mb={2} display="flex" alignItems="center" gap={1.5} flexWrap="wrap">
          {error && <Typography color="error" role="alert">{error}</Typography>}
          {isLoading && <CircularProgress size={20} />}
        </Box>
      )}
      <Box mb={3} display="flex" alignItems="center" flexWrap="wrap" gap={2}>
        <TextField
          fullWidth
          placeholder={uiLabel("搜索管理师姓名、科室或专长...")}
          variant="outlined"
          value={searchTerm}
          onChange={handleSearchChange}
          sx={{ flex: '1 1 240px' }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon />
              </InputAdornment>
            ),
          }}
        />
        <TextField
          select
          label={uiLabel("科室")}
          variant="outlined"
          value={filterDepartment}
          onChange={handleFilterDepartmentChange}
          sx={{ minWidth: 140 }}
        >
          {departmentOptions.map((dept) => (
            <MenuItem key={dept} value={dept}>{dept}</MenuItem>
          ))}
        </TextField>
      </Box>

      {filteredManagers.length > 0 && <Paper variant="outlined" sx={{ display: { xs: 'block', md: 'none' } }}>
        {filteredManagers.map((manager, index) => (
          <Box key={manager.id || index} sx={{ p: 2, overflowWrap: 'anywhere', '& + &': { borderTop: 1, borderColor: 'divider' } }}>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
              <Typography variant="subtitle1">{renderText(manager.name)}</Typography>
              {manager.status && <Chip size="small" label={manager.status} />}
            </Box>
            <Typography variant="body2" color="text.secondary">{manager.id}</Typography>
            <Typography variant="body2" sx={{ mt: 1 }}>{[manager.department, manager.title, manager.specialty].filter(Boolean).join(' · ')}</Typography>
            <Typography variant="body2">{[manager.phone, manager.email].filter(Boolean).join(' · ')}</Typography>
            <Typography variant="body2">{uiLabel('管理患者数')}：{manager.patients ?? uiLabel('暂无')}</Typography>
            <AccountStatusButton account={manager} role="health_manager" onUpdated={() => setReloadKey(key => key + 1)} />
          </Box>
        ))}
      </Paper>}
      <TableContainer component={Paper} sx={{ display: { xs: filteredManagers.length ? 'none' : 'block', md: 'block' } }}>
        <Table>
          <TableHead>
            <TableRow>
              <TableCell>{uiLabel("姓名")}</TableCell>
              <TableCell>{uiLabel("科室")}</TableCell>
              <TableCell>{uiLabel("职称")}</TableCell>
              <TableCell>{uiLabel("专长")}</TableCell>
              <TableCell>{uiLabel("联系方式")}</TableCell>
              <TableCell>{uiLabel("管理患者数")}</TableCell>
              <TableCell>{uiLabel("状态")}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {filteredManagers.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7}>
                  <Box sx={{ p: 4, textAlign: 'center' }}>
                    <Typography variant="body1" color="text.secondary">
                      {uiLabel("暂无健康管理师数据")}
                    </Typography>
                    <Typography variant="caption" color="text.disabled" display="block" sx={{ mt: 1 }}>
                      {searchTerm || filterDepartment !== '全部' ? '没有符合筛选条件的健康管理师' : '添加健康管理师账号后会显示在这里'}
                    </Typography>
                  </Box>
                </TableCell>
              </TableRow>
            ) : (
              filteredManagers.map((manager, index) => (
                <TableRow key={manager.id || `manager-${index}`}>
                  <TableCell>{renderText(manager.name)}</TableCell>
                  <TableCell>{renderText(manager.department)}</TableCell>
                  <TableCell>{renderText(manager.title)}</TableCell>
                  <TableCell>{renderText(manager.specialty)}</TableCell>
                  <TableCell>
                    <Typography variant="body2" color="text.secondary">
                      {renderText(manager.phone)}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {renderText(manager.email)}
                    </Typography>
                  </TableCell>
                  <TableCell>{manager.patients ?? uiLabel("暂无")}</TableCell>
                  <TableCell>
                    {manager.status ? (
                      <Chip label={manager.status} size="small" />
                    ) : (
                      '—'
                    )}
                    <AccountStatusButton account={manager} role="health_manager" onUpdated={() => setReloadKey(key => key + 1)} />
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </TableContainer>
      <AccountCreateDialog open={createOpen} title={uiLabel("添加健康管理师")} path="/admin/health-managers" role="health_manager" onClose={() => setCreateOpen(false)} onCreated={() => setReloadKey(key => key + 1)} />
    </Box>
  );
};

export default HealthManagerManagement;
