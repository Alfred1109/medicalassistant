import { useInterface } from '../../interface/InterfaceProvider';
import { API_COLLECTION_PATHS } from '../../config/apiPaths';
import { formatAppDate } from '../../utils/dateTime';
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
  CircularProgress,
  Tab,
  Tabs,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import apiClient from '../../services/api';
import DeviceIngestionPanel from './DeviceIngestionPanel';
import DeviceRepairRecords from '../../components/Devices/DeviceRepairRecords';

// 设备管理：数据来自真实接口 GET /api/devices（admin 在设备读取角色白名单内）
// 设备生命周期由绑定/解绑流程管理，后端不存在管理员侧设备增删接口，故不提供添加/删除入口
// 字段对齐后端 DeviceResponse（device_router.py）
interface DeviceRow {
  id: string;
  device_type: string;
  name: string;
  manufacturer?: string | null;
  model?: string | null;
  connection_type?: string | null;
  patient_id?: string | null;
  status: string;
  last_connected?: string | null;
  battery_level?: number | null;
}

const DeviceManagement: React.FC = () => {
  const { label: uiLabel, text } = useInterface();
  const [isLoading, setIsLoading] = useState(true);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  // T74：自动采集详情面板（时序/质量/会话/协议假设）
  const [panelDevice, setPanelDevice] = useState<DeviceRow | null>(null);
  // T77：维修记录 Tab（后端只读端点 /device-repairs）
  const [tabValue, setTabValue] = useState(0);

  useEffect(() => {
    let cancelled = false;

    const fetchDevices = async () => {
      setIsLoading(true);
      setError(null);

      try {
        const response = await apiClient.get(API_COLLECTION_PATHS.DEVICES);
        if (!cancelled) {
          setDevices(Array.isArray(response.data) ? response.data : []);
        }
      } catch (err: any) {
        if (!cancelled) {
          const errorMessage = err.response
            ? `获取设备数据失败: ${err.response.status} ${err.response.statusText || ''}${err.response.data?.detail ? ` (${err.response.data.detail})` : ''}`
            : `获取设备数据失败: ${err.message || '未知错误'}`;
          setError(errorMessage);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    fetchDevices();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  // 客户端关键词搜索（名称/类型/型号）
  const filteredDevices = useMemo(() => {
    const keyword = searchTerm.trim().toLowerCase();
    if (!keyword) {
      return devices;
    }
    return devices.filter(device =>
      [device.name, device.device_type, device.model]
        .filter(Boolean)
        .some(field => String(field).toLowerCase().includes(keyword))
    );
  }, [devices, searchTerm]);

  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setSearchTerm(event.target.value);
  };

  const renderText = (value: unknown) => {
    if (value === null || value === undefined || value === '') {
      return '—';
    }
    return String(value);
  };

  const formatDateTime = (value?: string | null) =>
    formatAppDate(value, 'locale', { empty: '—', invalid: value ? String(value) : '—' });

  const getStatusColor = (status: string): any => {
    switch (status) {
      case 'online':
      case 'active':
      case '正常':
        return 'success';
      case 'offline':
      case 'inactive':
      case '离线':
        return 'default';
      case 'error':
      case 'fault':
      case '故障':
        return 'error';
      case 'maintenance':
      case '维修中':
        return 'warning';
      default:
        return 'default';
    }
  };

  // 加载中
  if (isLoading) {
    return (
      <Box display="flex" justifyContent="center" alignItems="center" height="300px">
        <CircularProgress />
        <Typography variant="body1" sx={{ ml: 2 }}>
          {uiLabel("设备数据加载中...")}
        </Typography>
      </Box>
    );
  }

  // 加载失败：真实错误状态 + 重试
  if (error) {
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
      <Box display="flex" justifyContent="space-between" alignItems="baseline" flexWrap="wrap" gap={1} mb={3}>
        <Typography variant="h5" component="h1">
          {uiLabel("设备管理")}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {uiLabel("设备通过患者端绑定/解绑流程管理，后端无管理员侧设备增删接口")}
        </Typography>
      </Box>

      {/* T77：设备列表 / 维修记录两个视图（维修记录为后端只读端点消费） */}
      <Tabs value={tabValue} onChange={(_, next: number) => setTabValue(next)} sx={{ mb: 2 }}>
        <Tab label={uiLabel("设备列表")} />
        <Tab label={uiLabel("维修记录")} />
      </Tabs>

      {tabValue === 1 && <DeviceRepairRecords devices={devices.map(d => ({ id: d.id, name: d.name }))} />}

      {tabValue === 0 && <>
      <Box mb={3}>
        <TextField
          placeholder={uiLabel("搜索设备名称、类型或型号...")}
          variant="outlined"
          size="small"
          value={searchTerm}
          onChange={handleSearchChange}
          sx={{ width: '100%', maxWidth: 320 }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon />
              </InputAdornment>
            ),
          }}
        />
      </Box>

      <TableContainer component={Paper}>
        <Table>
          <TableHead>
            <TableRow>
              <TableCell>{uiLabel("设备名称")}</TableCell>
              <TableCell>{uiLabel("类型")}</TableCell>
              <TableCell>{uiLabel("型号")}</TableCell>
              <TableCell>{uiLabel("制造商")}</TableCell>
              <TableCell>{uiLabel("绑定患者")}</TableCell>
              <TableCell>{uiLabel("电量")}</TableCell>
              <TableCell>{uiLabel("最后连接时间")}</TableCell>
              <TableCell>{uiLabel("状态")}</TableCell>
              <TableCell>{text('采集记录', 'Captured data')}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {filteredDevices.length === 0 ? (
              <TableRow>
                <TableCell colSpan={9}>
                  <Box sx={{ p: 4, textAlign: 'center' }}>
                    <Typography variant="body1" color="text.secondary">
                      {uiLabel("暂无设备数据")}
                    </Typography>
                  </Box>
                </TableCell>
              </TableRow>
            ) : (
              filteredDevices.map(device => (
                <TableRow key={device.id}>
                  <TableCell>{renderText(device.name)}</TableCell>
                  <TableCell>{renderText(device.device_type)}</TableCell>
                  <TableCell>{renderText(device.model)}</TableCell>
                  <TableCell>{renderText(device.manufacturer)}</TableCell>
                  <TableCell>{device.patient_id ? device.patient_id : '未绑定'}</TableCell>
                  <TableCell>
                    {device.battery_level !== null && device.battery_level !== undefined
                      ? `${device.battery_level}%`
                      : '—'}
                  </TableCell>
                  <TableCell>{formatDateTime(device.last_connected)}</TableCell>
                  <TableCell>
                    <Chip
                      label={device.status || uiLabel("未知")}
                      color={getStatusColor(device.status)}
                      size="small"
                    />
                  </TableCell>
                  <TableCell>
                    <Button
                      size="small"
                      onClick={() => setPanelDevice(device)}
                    >
                      {text('查看采集记录', 'View captured data')}</Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </TableContainer>

      {/* T74：自动采集详情（时序列表/简图、质量标记、会话管理、协议假设） */}
      {panelDevice && (
        <DeviceIngestionPanel
          deviceId={panelDevice.id}
          deviceName={panelDevice.name}
          open={!!panelDevice}
          onClose={() => setPanelDevice(null)}
        />
      )}
      </>}
    </Box>
  );
};

export default DeviceManagement;
