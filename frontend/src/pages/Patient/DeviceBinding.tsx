import React from 'react';
import { formatAppDate } from '../../utils/dateTime';
import {
  Box,
  Typography,
  Paper,
  Grid,
  Button,
  TextField,
  MenuItem,
  Card,
  CardContent,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  Divider,
  Alert,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Tabs,
  Tab,
  LinearProgress,
  IconButton,
  Snackbar,
  Chip,
  CircularProgress,
  Stack,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DevicesIcon from '@mui/icons-material/Devices';
import WatchIcon from '@mui/icons-material/Watch';
import SmartphoneIcon from '@mui/icons-material/Smartphone';
import SettingsRemoteIcon from '@mui/icons-material/SettingsRemote';
import SyncIcon from '@mui/icons-material/Sync';
import BatteryFullIcon from '@mui/icons-material/BatteryFull';
import CloseIcon from '@mui/icons-material/Close';
import InfoIcon from '@mui/icons-material/Info';
import DeleteIcon from '@mui/icons-material/Delete';
import TimelineIcon from '@mui/icons-material/Timeline';
import { Link } from 'react-router-dom';

import DeviceCaptureArchive from '../../components/Devices/DeviceCaptureArchive';

// 导入设备数据展示组件与设备服务
import DeviceDataDisplay from '../../components/Device/DeviceDataDisplay';
import DeviceConnectionTest from '../../components/Device/DeviceConnectionTest';
import { deviceService, Device, DeviceCreatePayload, DeviceStatus } from '../../services/deviceService';
import { apiErrorMessage } from '../../services/patientErrors';
import { useInterface } from '../../interface/InterfaceProvider';

function isVeepooWatch(device?: { manufacturer?: string | null; model?: string | null } | null) {
  const manufacturer = device?.manufacturer?.trim() || '';
  const model = device?.model?.trim() || '';
  return /veepoo/i.test(manufacturer) || /veepoo|f300/i.test(model);
}

// 绑定表单状态接口
interface BindFormState {
  open: boolean;
  deviceType: string;
  name: string;
  model: string;
  manufacturer: string;
  connectionType: string;
  firmwareVersion: string;
}

// 可选的设备类型（device_type 为自由字符串，后端仅要求必填）
const DEVICE_TYPE_OPTIONS = ['手环', '血压计', '血糖仪', '体重秤', '体温计', '其他'];

// 选项卡面板属性接口
interface TabPanelProps {
  children?: React.ReactNode;
  index: number;
  value: number;
}

// 选项卡面板组件
function TabPanel(props: TabPanelProps) {
  const { children, value, index, ...other } = props;

  return (
    <div
      role="tabpanel"
      hidden={value !== index}
      id={`device-tabpanel-${index}`}
      aria-labelledby={`device-tab-${index}`}
      {...other}
    >
      {value === index && (
        <Box sx={{ p: 2 }}>
          {children}
        </Box>
      )}
    </div>
  );
}

// 时间格式化
const formatDateTime = (value?: string | null, text: (zh: string, en: string) => string = zh => zh): string =>
  formatAppDate(value, 'locale', { empty: text('未知', 'Unknown'), invalid: value ? String(value) : text('未知', 'Unknown') });

// 设备状态映射为展示文案与颜色
const getStatusLabel = (status?: string | null, text: (zh: string, en: string) => string = zh => zh): string => {
  switch ((status || '').toLowerCase()) {
    case 'active': return text('已登记', 'Registered');
    case 'online': return text('在线', 'Online');
    case 'offline': return text('离线', 'Offline');
    case 'error': return text('异常', 'Error');
    case 'syncing': return text('同步中', 'Syncing');
    default: return status || text('未知', 'Unknown');
  }
};

const getStatusChipColor = (status?: string | null): 'success' | 'default' | 'error' | 'warning' => {
  switch ((status || '').toLowerCase()) {
    case 'online': return 'success';
    case 'offline': return 'default';
    case 'error': return 'error';
    default: return 'warning';
  }
};

interface DeviceBindingProps {
  patientId?: string;
  patientName?: string;
  onManagingChange?: (busy: boolean) => void;
}

const DeviceBinding: React.FC<DeviceBindingProps> = ({ patientId, patientName, onManagingChange }) => {
  const { text } = useInterface();
  // 设备列表（真实数据：GET /api/devices）
  const [devices, setDevices] = React.useState<Device[]>([]);
  const [dataDeviceId, setDataDeviceId] = React.useState('');
  const dataDevice = devices.find(device => device.id === dataDeviceId) || devices[0];
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  // 设备详情对话框
  const [selectedDevice, setSelectedDevice] = React.useState<Device | null>(null);
  const [openDeviceDialog, setOpenDeviceDialog] = React.useState(false);
  const [dialogTabValue, setDialogTabValue] = React.useState(0);
  const [syncing, setSyncing] = React.useState(false);
  const [readingType, setReadingType] = React.useState('');
  const [readingValue, setReadingValue] = React.useState('');
  const [readingUnit, setReadingUnit] = React.useState('');
  const [readingVersion, setReadingVersion] = React.useState(0);
  // 详情打开时实时查询的状态（GET /api/devices/{id}/status）
  const [dialogStatus, setDialogStatus] = React.useState<DeviceStatus | null>(null);
  const [dialogStatusLoading, setDialogStatusLoading] = React.useState(false);

  // 解绑确认
  const [confirmUnbind, setConfirmUnbind] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);

  const [snackbar, setSnackbar] = React.useState({
    open: false,
    message: '',
    severity: 'success' as 'success' | 'error' | 'info' | 'warning'
  });

  // 绑定表单状态（POST /api/devices/bind）
  const [bindForm, setBindForm] = React.useState<BindFormState>({
    open: false,
    deviceType: '',
    name: '',
    model: '',
    manufacturer: '',
    connectionType: '',
    firmwareVersion: ''
  });
  const [binding, setBinding] = React.useState(false);
  const listRequest = React.useRef(0);

  React.useEffect(() => { onManagingChange?.(binding || deleting); }, [binding, deleting, onManagingChange]);
  React.useEffect(() => () => onManagingChange?.(false), [onManagingChange]);

  // 主标签页状态
  const [mainTabValue, setMainTabValue] = React.useState(0);

  // 加载设备列表
  const loadDevices = React.useCallback(async () => {
    const generation = ++listRequest.current;
    setLoading(true);
    setLoadError(null);
    try {
      const list = await (patientId ? deviceService.getPatientDevices(patientId) : deviceService.getUserDevices());
      if (generation !== listRequest.current) return;
      setDevices(list);
    } catch (err: any) {
      if (generation !== listRequest.current) return;
      setLoadError(apiErrorMessage(err, text('获取设备列表失败，请稍后再试', 'Could not load devices. Please retry.')));
    } finally {
      if (generation === listRequest.current) setLoading(false);
    }
  }, [patientId]);

  // 页面挂载时获取真实设备列表
  React.useEffect(() => {
    loadDevices();
    return () => { listRequest.current += 1; };
  }, [loadDevices]);

  const handleOpenBindForm = () => {
    setBindForm({ open: true, deviceType: '', name: '', model: '', manufacturer: '', connectionType: '', firmwareVersion: '' });
  };

  const handleCloseBindForm = () => {
    if (binding) return;
    setBindForm(prev => ({ ...prev, open: false }));
  };

  const handleBindFieldChange = (field: keyof BindFormState, value: string) => {
    setBindForm(prev => ({ ...prev, [field]: value }));
  };

  // 提交绑定：调用真实的 POST /api/devices/bind，成功后重新拉取列表
  const handleBindSubmit = async () => {
    const name = bindForm.name.trim();
    if (!bindForm.deviceType || !name) return;

    setBinding(true);
    try {
      const payload: DeviceCreatePayload = {
        device_type: bindForm.deviceType,
        name,
        ...(patientId ? { patient_id: patientId } : {}),
      };
      if (bindForm.model.trim()) payload.model = bindForm.model.trim();
      if (bindForm.manufacturer.trim()) payload.manufacturer = bindForm.manufacturer.trim();
      if (bindForm.connectionType.trim()) payload.connection_type = bindForm.connectionType.trim();
      if (bindForm.firmwareVersion.trim()) payload.firmware_version = bindForm.firmwareVersion.trim();

      const created = await deviceService.bindDevice(payload);
      setBindForm(prev => ({ ...prev, open: false }));
      setSnackbar({
        open: true,
        message: text(`设备「${created?.name || name}」绑定成功`, `Device “${created?.name || name}” was bound`),
        severity: 'success'
      });
      await loadDevices();
    } catch (err: any) {
      setSnackbar({
        open: true,
        message: `${text('绑定失败:', 'Binding failed:')} ${apiErrorMessage(err, text('请检查设备信息后重试', 'Check the device details and try again'))}`,
        severity: 'error'
      });
    } finally {
      setBinding(false);
    }
  };

  // 打开设备详情，并实时查询设备状态
  const handleOpenDeviceDetail = async (device: Device) => {
    setSelectedDevice(device);
    setOpenDeviceDialog(true);
    setDialogTabValue(0);
    setDialogStatus(null);
    setDialogStatusLoading(true);
    try {
      setDialogStatus(await deviceService.getDeviceStatus(device.id));
    } catch {
      // 状态查询失败时回退展示列表中的已知信息，不伪造数据
    } finally {
      setDialogStatusLoading(false);
    }
  };

  const handleCloseDeviceDetail = () => {
    setOpenDeviceDialog(false);
    setConfirmUnbind(false);
  };

  const handleTabChange = (event: React.SyntheticEvent, newValue: number) => {
    setDialogTabValue(newValue);
  };

  // 同步设备数据：调用真实的 POST /api/devices/{id}/sync
  const handleSyncDevice = async () => {
    if (!selectedDevice) return;

    setSyncing(true);
    try {
      const result = await deviceService.syncDeviceData(selectedDevice.id);
      const ok = result?.success !== false;
      setSnackbar({
        open: true,
        message: result?.message || text(`设备 ${selectedDevice.name} 数据同步完成`, `Data sync completed for ${selectedDevice.name}`),
        severity: ok ? 'success' : 'error'
      });
      // 同步后刷新列表与实时状态
      await loadDevices();
      try {
        setDialogStatus(await deviceService.getDeviceStatus(selectedDevice.id));
      } catch {
        // 状态刷新失败不影响同步结果展示
      }
    } catch (err: any) {
      setSnackbar({
        open: true,
        message: `${text('数据同步失败:', 'Data sync failed:')} ${apiErrorMessage(err, text('请稍后再试', 'Please try again'))}`,
        severity: 'error'
      });
    } finally {
      setSyncing(false);
    }
  };

  // 解绑设备：调用真实的 DELETE /api/devices/{id}/unbind
  const handleUnbindDevice = async () => {
    if (!selectedDevice) return;

    setDeleting(true);
    try {
      await deviceService.unbindDevice(selectedDevice.id);
      setOpenDeviceDialog(false);
      setConfirmUnbind(false);
      setSnackbar({
        open: true,
        message: text(`设备「${selectedDevice.name}」已解绑`, `Device “${selectedDevice.name}” was unbound`),
        severity: 'info'
      });
      await loadDevices();
    } catch (err: any) {
      setSnackbar({
        open: true,
        message: `${text('解绑失败:', 'Unbind failed:')} ${apiErrorMessage(err, text('请稍后再试', 'Please try again'))}`,
        severity: 'error'
      });
    } finally {
      setDeleting(false);
    }
  };

  const handleCloseSnackbar = () => {
    setSnackbar(prev => ({ ...prev, open: false }));
  };

  const getDeviceIcon = (type: string) => {
    if (type.includes('手环') || type.includes('wristband')) return <WatchIcon />;
    if (type.includes('监测') || type.includes('monitor')) return <SettingsRemoteIcon />;
    if (type.includes('手机') || type.includes('phone')) return <SmartphoneIcon />;
    return <DevicesIcon />;
  };

  const getBatteryColor = (level: number | null | undefined) => {
    if (!level) return 'grey.500';
    if (level > 60) return 'success.main';
    if (level > 20) return 'warning.main';
    return 'error.main';
  };

  // 详情内展示的电量与状态：优先使用实时查询结果，回退到列表数据
  const displayBattery = dialogStatus
    ? (dialogStatus.battery_level ?? selectedDevice?.battery_level ?? null)
    : (selectedDevice?.battery_level ?? null);
  const displayStatus = dialogStatus?.status || selectedDevice?.status;
  const displayLastSync = dialogStatus?.last_sync_time || null;

  // 处理主标签页切换
  const handleMainTabChange = (event: React.SyntheticEvent, newValue: number) => {
    setMainTabValue(newValue);
  };

  return (
    <Box>
      <Typography variant="h5" component="h1" gutterBottom>
        {patientId ? text(`${patientName || '当前患者'}的设备`, `Devices for ${patientName || 'current patient'}`) : text('设备绑定与管理', 'Device binding and management')}
      </Typography>
      <Alert severity="info" sx={{ mb: 2 }}>{text('设备登记不代表已经连接。Veepoo 手表读数可由已配置的采集小程序上传；其他设备请以实际接入情况为准。', 'Registering a device does not mean it is connected. Veepoo watch readings can be uploaded by a configured collection mini program; other devices depend on their actual integrations.')}</Alert>

      {/* 主标签页切换 */}
      <Paper sx={{ mb: 3 }}>
        <Tabs
          value={mainTabValue}
          onChange={handleMainTabChange}
          indicatorColor="primary"
          textColor="primary"
          variant="scrollable"
          scrollButtons="auto"
          allowScrollButtonsMobile
          aria-label={text('设备功能', 'Device sections')}
        >
          <Tab icon={<DevicesIcon />} iconPosition="start" label={text('设备管理', 'Manage devices')} />
          <Tab icon={<TimelineIcon />} iconPosition="start" label={text('设备数据', 'Device data')} />
        </Tabs>
      </Paper>

      {/* 设备管理标签页内容 */}
      {mainTabValue === 0 && (
        <Grid container spacing={3}>
          <Grid item xs={12} md={7}>
            <Paper sx={{ p: 3, mb: 3 }}>
              <Box display="flex" justifyContent="space-between" alignItems="center" mb={2}>
                <Typography variant="h6">{text('已绑定设备', 'Bound devices')}</Typography>
                <Button
                  variant="contained"
                  color="primary"
                  startIcon={<AddIcon />}
                  onClick={handleOpenBindForm}
                >
                  {text('添加设备', 'Add device')}
                </Button>
              </Box>

              {loading ? (
                <Box textAlign="center" my={4}>
                  <CircularProgress size={28} />
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                    {text('正在加载设备列表...', 'Loading devices...')}
                  </Typography>
                </Box>
              ) : loadError ? (
                <Alert
                  severity="error"
                  action={
                    <Button color="inherit" size="small" onClick={loadDevices}>
                      {text('重试', 'Retry')}
                    </Button>
                  }
                >
                  {loadError}
                </Alert>
              ) : devices.length > 0 ? (
                <List>
                  {devices.map((device) => (
                    <React.Fragment key={device.id}>
                      <ListItem>
                        <ListItemIcon>
                          {getDeviceIcon(device.device_type)}
                        </ListItemIcon>
                        <ListItemText
                          primary={
                            <Box display="flex" alignItems="center" gap={1}>
                              {device.name}
                              <Chip
                                size="small"
                                label={getStatusLabel(device.status, text)}
                                color={getStatusChipColor(device.status)}
                                variant="outlined"
                              />
                            </Box>
                          }
                          secondary={text(`类型: ${device.device_type || '未知'} | 最后连接: ${formatDateTime(device.last_connected, text)}${device.battery_level != null ? ` | 电量: ${device.battery_level}%` : ''}`, `Type: ${device.device_type || 'Unknown'} | Last connection: ${formatDateTime(device.last_connected, text)}${device.battery_level != null ? ` | Battery: ${device.battery_level}%` : ''}`)}
                        />
                        <Button
                          variant="outlined"
                          size="small"
                          onClick={() => handleOpenDeviceDetail(device)}
                        >
                          {text('管理', 'Manage')}
                        </Button>
                      </ListItem>
                      <Divider />
                    </React.Fragment>
                  ))}
                </List>
              ) : (
                <Alert severity="info">
                  {text('暂无已绑定的设备。点击"添加设备"填写设备信息完成绑定。', 'No devices are bound. Select “Add device” and enter its details to bind one.')}
                </Alert>
              )}
            </Paper>
          </Grid>

          <Grid item xs={12} md={5}>
            <Card>
              <CardContent>
                <Typography gutterBottom variant="h6" component="div">
                  {text('康复监测设备说明', 'About rehabilitation monitoring devices')}
                </Typography>
                <Typography variant="body2" color="text.secondary" paragraph>
                  {patientId ? text('设备绑定到当前选择的患者；医护可以查看记录并管理绑定。', 'Devices are bound to the selected patient. Care team members can view records and manage bindings.') : text('设备绑定到您的患者档案；已有真实数据会在这里展示。', 'Devices are bound to your patient record. Available readings appear here.')}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {text('设备类型:', 'Device types:')}
                </Typography>
                <List dense>
                  <ListItem>
                    <ListItemIcon>
                      <WatchIcon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText
                      primary={text('康复手环', 'Rehabilitation wristband')}
                      secondary={text('记录日常活动和训练数据', 'Records daily activity and exercise data')}
                    />
                  </ListItem>
                  <ListItem>
                    <ListItemIcon>
                      <SettingsRemoteIcon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText
                      primary={text('康复监测器', 'Rehabilitation monitor')}
                      secondary={text('提供专业的康复训练监测与指导', 'Provides rehabilitation exercise monitoring and guidance')}
                    />
                  </ListItem>
                  <ListItem>
                    <ListItemIcon>
                      <SmartphoneIcon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText
                      primary={text('手机应用', 'Mobile app')}
                      secondary={text('与其他设备配合使用，随时查看康复数据', 'Works with other devices to view rehabilitation data')}
                    />
                  </ListItem>
                </List>
              </CardContent>
            </Card>
          </Grid>
        </Grid>
      )}

      {/* 设备数据标签页内容 */}
      {mainTabValue === 1 && (
        <Paper sx={{ p: { xs: 2, sm: 3 } }}>
          <Typography variant="h6" gutterBottom>{text('设备健康数据', 'Device health data')}</Typography>
          <Divider sx={{ mb: 3 }} />

          {dataDevice ? (
            <>
              <TextField select label={text('选择设备', 'Select device')} value={dataDevice.id} onChange={event => setDataDeviceId(event.target.value)} size="small" sx={{ mb: 3, width: { xs: '100%', sm: 240 } }}>
                {devices.map(device => <MenuItem key={device.id} value={device.id}>{device.name}</MenuItem>)}
              </TextField>
              {isVeepooWatch(dataDevice) && <DeviceCaptureArchive key={dataDevice.id} deviceId={dataDevice.id} />}
              <DeviceDataDisplay
                key={dataDevice.id}
                deviceId={dataDevice.id}
                excludeArchives={isVeepooWatch(dataDevice)}
                showChart={true}
                timeRange="day"
                onError={(error) => {
                  setSnackbar({
                    open: true,
                    message: `${text('数据加载错误:', 'Data loading error:')} ${error}`,
                    severity: 'error'
                  });
                }}
              />

              <Box mt={4}>
                <DeviceConnectionTest
                  key={dataDevice.id}
                  deviceId={dataDevice.id}
                  deviceType={dataDevice.device_type}
                  onComplete={(success) => {
                    setSnackbar({
                      open: true,
                      message: success
                        ? text('设备检查完成：状态与数据链路正常', 'Device check complete: status and data connection are working')
                        : text('设备检查完成：发现问题，可尝试修复', 'Device check complete: an issue was found; try repairing it'),
                      severity: success ? 'success' : 'warning'
                    });
                  }}
                />
              </Box>
            </>
          ) : (
            <Alert severity="info" sx={{ mb: 2 }}>
              {loading
                ? text('正在加载设备列表...', 'Loading devices...')
                : text('您还没有绑定任何设备。请先在设备管理标签页中绑定设备，然后查看设备数据。', 'No devices are bound yet. Bind a device in the Manage devices tab to view its data.')}
            </Alert>
          )}
        </Paper>
      )}

      {/* 设备详情对话框 */}
      <Dialog
        open={openDeviceDialog}
        onClose={handleCloseDeviceDetail}
        maxWidth="md"
        fullWidth
      >
        {selectedDevice && (
          <>
            <DialogTitle>
              <Box display="flex" justifyContent="space-between" alignItems="center">
                <Box display="flex" alignItems="center">
                  {getDeviceIcon(selectedDevice.device_type)}
                  <Typography variant="h6" sx={{ ml: 1 }}>
                    {selectedDevice.name}
                  </Typography>
                </Box>
                <IconButton onClick={handleCloseDeviceDetail}>
                  <CloseIcon />
                </IconButton>
              </Box>
            </DialogTitle>
            <DialogContent dividers>
              <Tabs
                value={dialogTabValue}
                onChange={handleTabChange}
                variant="scrollable"
                scrollButtons="auto"
                allowScrollButtonsMobile
                aria-label={text('设备详情', 'Device details')}
              >
                <Tab id="device-tab-0" aria-controls="device-tabpanel-0" label={text('设备信息', 'Device information')} icon={<InfoIcon />} iconPosition="start" />
                <Tab id="device-tab-1" aria-controls="device-tabpanel-1" label={text('数据同步', 'Data sync')} icon={<SyncIcon />} iconPosition="start" />
              </Tabs>

              <TabPanel value={dialogTabValue} index={0}>
                <Grid container spacing={3}>
                  <Grid item xs={12} md={6}>
                    <Card variant="outlined">
                      <CardContent>
                        <Typography variant="subtitle1" gutterBottom>
                          {text('基本信息', 'Basic information')}
                        </Typography>
                        <Divider sx={{ mb: 2 }} />

                        <Box sx={{ mb: 1 }}>
                          <Typography variant="body2" color="text.secondary">{text('设备类型', 'Device type')}</Typography>
                          <Typography variant="body1">
                            {selectedDevice.device_type || text('未知', 'Unknown')}
                          </Typography>
                        </Box>

                        <Box sx={{ mb: 1 }}>
                          <Typography variant="body2" color="text.secondary">{text('设备型号', 'Model')}</Typography>
                          <Typography variant="body1">
                            {selectedDevice.model || text('未知', 'Unknown')}
                          </Typography>
                        </Box>

                        <Box sx={{ mb: 1 }}>
                          <Typography variant="body2" color="text.secondary">{text('制造商', 'Manufacturer')}</Typography>
                          <Typography variant="body1">
                            {selectedDevice.manufacturer || text('未知', 'Unknown')}
                          </Typography>
                        </Box>

                        <Box sx={{ mb: 1 }}>
                          <Typography variant="body2" color="text.secondary">{text('连接类型', 'Connection type')}</Typography>
                          <Typography variant="body1">
                            {selectedDevice.connection_type || text('未知', 'Unknown')}
                          </Typography>
                        </Box>

                        <Box>
                          <Typography variant="body2" color="text.secondary">{text('固件版本', 'Firmware version')}</Typography>
                          <Typography variant="body1">
                            {selectedDevice.firmware_version || text('未知', 'Unknown')}
                          </Typography>
                        </Box>
                      </CardContent>
                    </Card>
                  </Grid>

                  <Grid item xs={12} md={6}>
                    <Card variant="outlined">
                      <CardContent>
                        <Typography variant="subtitle1" gutterBottom>
                          {text('状态信息', 'Status information')}
                          {dialogStatusLoading && (
                            <CircularProgress size={14} sx={{ ml: 1, verticalAlign: 'middle' }} />
                          )}
                        </Typography>
                        <Divider sx={{ mb: 2 }} />

                        <Box sx={{ mb: 1, display: 'flex', alignItems: 'center' }}>
                          <BatteryFullIcon sx={{ mr: 1, color: getBatteryColor(displayBattery) }} />
                          <Box sx={{ flex: 1 }}>
                            <Typography variant="body2" color="text.secondary">
                              {text('电池电量', 'Battery level')}
                            </Typography>
                            {displayBattery != null ? (
                              <>
                                <LinearProgress
                                  variant="determinate"
                                  value={Math.min(100, displayBattery)}
                                  sx={{
                                    height: 8,
                                    borderRadius: 4,
                                    mb: 1,
                                    '& .MuiLinearProgress-bar': {
                                      backgroundColor: getBatteryColor(displayBattery)
                                    }
                                  }}
                                />
                                <Typography variant="body2">
                                  {displayBattery}%
                                </Typography>
                              </>
                            ) : (
                          <Typography variant="body1">{text('未知', 'Unknown')}</Typography>
                            )}
                          </Box>
                        </Box>

                        <Box sx={{ mb: 1 }}>
                          <Typography variant="body2" color="text.secondary">{text('连接状态', 'Connection status')}</Typography>
                          <Box display="flex" alignItems="center">
                            <Chip
                              size="small"
                              label={getStatusLabel(displayStatus, text)}
                              color={getStatusChipColor(displayStatus)}
                            />
                            {dialogStatus?.signal_strength != null && (
                              <Typography variant="body2" color="text.secondary" sx={{ ml: 1 }}>
                                {text('信号强度:', 'Signal strength:')} {dialogStatus.signal_strength}/5
                              </Typography>
                            )}
                          </Box>
                        </Box>

                        <Box sx={{ mb: 1 }}>
                          <Typography variant="body2" color="text.secondary">{text('最后连接时间', 'Last connection')}</Typography>
                          <Typography variant="body1">
                            {formatDateTime(selectedDevice.last_connected, text)}
                          </Typography>
                        </Box>

                        <Box>
                          <Typography variant="body2" color="text.secondary">{text('最后同步时间', 'Last sync')}</Typography>
                          <Typography variant="body1">
                            {displayLastSync ? formatDateTime(displayLastSync, text) : text('从未同步', 'Never synced')}
                          </Typography>
                        </Box>
                      </CardContent>
                    </Card>
                  </Grid>
                </Grid>
              </TabPanel>

              <TabPanel value={dialogTabValue} index={1}>
                <Box textAlign="center" my={2}>
                  <Typography variant="h6" gutterBottom>
                    {text('设备数据', 'Device data')}
                  </Typography>
                  <Alert severity="info" sx={{ textAlign: 'left', mb: 2 }}>
                    {isVeepooWatch(selectedDevice)
                      ? text('请在小程序中连接这块 Veepoo 手表并上传读数，然后在这里查看。也可以手工登记实际看到的读数。', 'Connect this Veepoo watch in the mini program and upload readings to view them here. You can also enter a reading you observed manually.')
                      : text('设备采集需先完成对应厂商接入。下面可以登记实际看到的读数，记录会标明“手工登记”。', 'Device collection requires an integration with its manufacturer. You can enter an observed reading below; it will be marked as manually recorded.')}
                  </Alert>
                  <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} justifyContent="center" flexWrap="wrap" sx={{ mb: 2 }}>
                    <TextField size="small" label={text('类型', 'Type')} value={readingType} onChange={event => setReadingType(event.target.value)} />
                    <TextField size="small" label={text('数值', 'Value')} value={readingValue} onChange={event => setReadingValue(event.target.value)} />
                    <TextField size="small" label={text('单位', 'Unit')} value={readingUnit} onChange={event => setReadingUnit(event.target.value)} />
                    <Button variant="outlined" disabled={!selectedDevice || !readingType.trim() || !readingValue.trim()} onClick={async () => {
                      if (!selectedDevice) return;
                      try {
                        await deviceService.recordReading(selectedDevice.id, {
                          data_type: readingType.trim(), value: readingValue.trim(), unit: readingUnit.trim(),
                          measured_at: new Date().toISOString(),
                        });
                        setReadingValue('');
                        setReadingVersion(value => value + 1);
                        setSnackbar({ open: true, message: text('已保存手工登记的读数', 'Manual reading saved'), severity: 'success' });
                      } catch (err: any) {
                        setSnackbar({ open: true, message: apiErrorMessage(err, text('读数没有保存', 'Reading was not saved')), severity: 'error' });
                      }
                    }}>{text('登记读数', 'Record reading')}</Button>
                  </Stack>

                  {isVeepooWatch(selectedDevice) ? null : syncing ? (
                    <Box sx={{ width: '100%', mt: 3 }}>
                      <LinearProgress />
                      <Typography variant="body2" sx={{ mt: 2 }}>
                        {text('正在同步数据，请稍候...', 'Syncing data…')}
                      </Typography>
                    </Box>
                  ) : (
                    <Button
                      variant="contained"
                      color="primary"
                      startIcon={<SyncIcon />}
                      onClick={handleSyncDevice}
                      sx={{ mt: 2 }}
                    >
                      {text('开始同步', 'Start sync')}
                    </Button>
                  )}

                  <Box sx={{ mt: 4 }}>
                    <Typography variant="subtitle2" gutterBottom>
                      {text('最后同步:', 'Last sync:')} {displayLastSync ? formatDateTime(displayLastSync, text) : text('从未同步', 'Never synced')}
                    </Typography>
                  </Box>

                  {/* 真实设备数据展示（无数据时显示诚实空状态） */}
                  <Box sx={{ mt: 5, textAlign: 'left' }}>
                    {isVeepooWatch(selectedDevice) && <DeviceCaptureArchive key={selectedDevice.id} deviceId={selectedDevice.id} />}
                    <DeviceDataDisplay
                      excludeArchives={isVeepooWatch(selectedDevice)}
                      key={readingVersion}
                      deviceId={selectedDevice.id}
                      showChart={true}
                      timeRange="day"
                      onError={(error) => {
                        setSnackbar({
                          open: true,
                          message: `${text('数据加载错误:', 'Data loading error:')} ${error}`,
                          severity: 'error'
                        });
                      }}
                    />
                  </Box>
                </Box>
              </TabPanel>
            </DialogContent>
            <DialogActions>
              <Button
                color="error"
                startIcon={<DeleteIcon />}
                onClick={() => setConfirmUnbind(true)}
                disabled={deleting}
              >
                {text('解除绑定', 'Unbind')}
              </Button>
              <Button onClick={handleCloseDeviceDetail} color="primary">
                {text('关闭', 'Close')}
              </Button>
            </DialogActions>
          </>
        )}
      </Dialog>

      {/* 解绑确认对话框 */}
      <Dialog open={confirmUnbind} onClose={() => !deleting && setConfirmUnbind(false)} maxWidth="xs" fullWidth>
        <DialogTitle>{text('确认解除绑定？', 'Unbind this device?')}</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary">
            {text(`解除设备「${selectedDevice?.name}」与${patientName || '您的患者档案'}的绑定后，已有记录仍保留。`, `Unbinding “${selectedDevice?.name}” from ${patientName || 'your patient record'} will keep existing records.`)}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmUnbind(false)} disabled={deleting}>{text('取消', 'Cancel')}</Button>
          <Button
            onClick={handleUnbindDevice}
            color="error"
            variant="contained"
            disabled={deleting}
            startIcon={deleting ? <CircularProgress size={16} /> : <DeleteIcon />}
          >
            {deleting ? text('解绑中...', 'Unbinding...') : text('确认解绑', 'Confirm unbind')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 绑定新设备对话框（真实绑定：POST /api/devices/bind） */}
      <Dialog
        open={bindForm.open}
        onClose={handleCloseBindForm}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>
          <Box display="flex" justifyContent="space-between" alignItems="center">
            <Typography variant="h6">{text('绑定新设备', 'Bind a new device')}</Typography>
            {!binding && (
              <IconButton onClick={handleCloseBindForm}>
                <CloseIcon />
              </IconButton>
            )}
          </Box>
        </DialogTitle>

        <DialogContent dividers>
          <Typography variant="body2" color="text.secondary" paragraph>
            {text(`请填写设备的真实信息，设备将绑定到${patientName || '您的患者档案'}。`, `Enter the device’s actual details. It will be bound to ${patientName || 'your patient record'}.`)}
          </Typography>

          <Grid container spacing={3} sx={{ mt: 0 }}>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                required
                select
                label={text('设备类型', 'Device type')}
                variant="outlined"
                value={bindForm.deviceType}
                onChange={(e) => handleBindFieldChange('deviceType', e.target.value)}
              >
                {DEVICE_TYPE_OPTIONS.map((option) => (
                  <MenuItem key={option} value={option}>{text(option, ({ '手环': 'Wristband', '血压计': 'Blood pressure monitor', '血糖仪': 'Blood glucose meter', '体重秤': 'Scale', '体温计': 'Thermometer', '其他': 'Other' } as Record<string, string>)[option])}</MenuItem>
                ))}
              </TextField>
            </Grid>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                required
                label={text('设备名称', 'Device name')}
                variant="outlined"
                value={bindForm.name}
                onChange={(e) => handleBindFieldChange('name', e.target.value)}
                helperText={text('给设备起个名字，方便识别', 'Choose a name that helps you identify this device')}
              />
            </Grid>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                label={text('设备型号（选填）', 'Model (optional)')}
                variant="outlined"
                value={bindForm.model}
                onChange={(e) => handleBindFieldChange('model', e.target.value)}
              />
            </Grid>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                label={text('制造商（选填）', 'Manufacturer (optional)')}
                variant="outlined"
                value={bindForm.manufacturer}
                onChange={(e) => handleBindFieldChange('manufacturer', e.target.value)}
              />
            </Grid>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                label={text('连接类型（选填）', 'Connection type (optional)')}
                variant="outlined"
                value={bindForm.connectionType}
                onChange={(e) => handleBindFieldChange('connectionType', e.target.value)}
                helperText={text('如 bluetooth / wifi', 'For example, Bluetooth or Wi-Fi')}
              />
            </Grid>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                label={text('固件版本（选填）', 'Firmware version (optional)')}
                variant="outlined"
                value={bindForm.firmwareVersion}
                onChange={(e) => handleBindFieldChange('firmwareVersion', e.target.value)}
              />
            </Grid>
          </Grid>
        </DialogContent>

        <DialogActions>
          <Button onClick={handleCloseBindForm} disabled={binding}>
            {text('取消', 'Cancel')}
          </Button>
          <Button
            onClick={handleBindSubmit}
            variant="contained"
            color="primary"
            disabled={!bindForm.deviceType || !bindForm.name.trim() || binding}
            startIcon={binding ? <CircularProgress size={16} /> : <AddIcon />}
          >
            {binding ? text('绑定中...', 'Binding...') : text('确认绑定', 'Confirm binding')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 通知消息 */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={6000}
        onClose={handleCloseSnackbar}
        message={snackbar.message}
      />
    </Box>
  );
};

export default DeviceBinding;
