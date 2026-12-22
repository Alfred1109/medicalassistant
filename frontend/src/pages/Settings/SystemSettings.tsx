import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { formatAppDate } from '../../utils/dateTime';
import React, { useState, useEffect } from 'react';
import { useSelector } from 'react-redux';
import { RootState } from '../../store';
import {
  Box,
  Container,
  Typography,
  Card,
  Tabs,
  Tab,
  Switch,
  FormGroup,
  FormControlLabel,
  Divider,
  Button,
  TextField,
  Select,
  MenuItem,
  FormControl,
  InputLabel,
  Alert,
  Snackbar,
  CircularProgress,
  Grid,
  List,
  ListItem,
  ListItemText,
  ListItemSecondaryAction,
  Chip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  DialogContentText
} from '@mui/material';
import {
  Save as SaveIcon,
  Security as SecurityIcon,
  Notifications as NotificationsIcon,
  Palette as PaletteIcon,
  Storage as StorageIcon,
  AdminPanelSettings as AdminIcon,
  Backup as BackupIcon,
  Delete as DeleteIcon
} from '@mui/icons-material';

// 导入通知设置组件
import NotificationSettings from '../../components/common/NotificationSettings';
import httpClient from '../../services/httpClient';
import AppearancePanel, { useAppearanceGuard } from '../../interface/AppearancePanel';
import { useInterface } from '../../interface/InterfaceProvider';

interface TabPanelProps {
  children?: React.ReactNode;
  index: number;
  value: number;
}

function TabPanel(props: TabPanelProps) {
  const { children, value, index, ...other } = props;

  return (
    <div
      role="tabpanel"
      hidden={value !== index}
      id={`settings-tabpanel-${index}`}
      aria-labelledby={`settings-tab-${index}`}
      {...other}
    >
      {value === index && (
        <Box sx={{ p: { xs: 1.5, sm: 3 } }}>
          {children}
        </Box>
      )}
    </div>
  );
}

function a11yProps(index: number) {
  return {
    id: `settings-tab-${index}`,
    'aria-controls': `settings-tabpanel-${index}`,
  };
}

const SystemSettings: React.FC<{ platformEntry?: boolean }> = ({ platformEntry = false }) => {
  const [tabValue, setTabValue] = useState(platformEntry ? 1 : 0);
  const [loading, setLoading] = useState(false);
  const [notification, setNotification] = useState({
    open: false,
    message: '',
    severity: 'success' as 'success' | 'error' | 'info' | 'warning'
  });

  // 获取用户角色
  const account = useSelector((state: RootState) => state.auth.user?.id);
  const userRole = useSelector((state: RootState) => state.auth.user?.role);

  const { text, label: uiLabel } = useInterface();
  const guard = useAppearanceGuard();
  // 安全设置状态
  const [securitySettings, setSecuritySettings] = useState({
    twoFactorAuth: false,
    sessionTimeout: '480',
    autoLogout: true,
    loginNotifications: true,
    deviceTrust: false
  });

  // 系统设置状态（仅管理员可见）
  const [systemSettings, setSystemSettings] = useState({
    maintenanceMode: false,
    dataRetentionDays: '365',
    backupFrequency: 'daily',
    logLevel: 'info'
  });

  // 数据清理对话框状态
  const [clearDataDialog, setClearDataDialog] = useState(false);

  const [syncSummary, setSyncSummary] = useState('人员同步记录在管理端的「同步记录」里。');
  const [lastBackup, setLastBackup] = useState('');

  useEffect(() => {
    if (userRole !== 'admin') return;
    httpClient.get('/admin/settings/operations').then(({ data }) => {
      setSystemSettings({
        maintenanceMode: Boolean(data.maintenance_mode),
        dataRetentionDays: String(data.data_retention_days ?? 365),
        backupFrequency: data.backup_frequency || 'daily',
        logLevel: data.log_level || 'info',
      });
      setSecuritySettings(current => ({ ...current, loginNotifications: data.login_notifications !== false, sessionTimeout: String(data.session_timeout_minutes ?? 480) }));
      setLastBackup(data.last_scheduled_export_at ? formatAppDate(data.last_scheduled_export_at, 'locale', { invalid: 'Invalid Date' }) : data.last_backup_at ? `旧记录（未区分手动与定时）：${formatAppDate(data.last_backup_at, 'locale', { invalid: 'Invalid Date' })}` : '');
    }).catch(() => undefined);
    httpClient.get('/integrations/forms/catalog/runs/summary').then(({ data }) => {
      const projects = Array.isArray(data?.projects) ? data.projects : [];
      setSyncSummary(projects.length ? `已有 ${projects.length} 个项目的人员导入记录。` : '还没有人员导入记录。');
    }).catch(() => setSyncSummary('人员同步记录在管理端的「同步记录」里。'));
  }, [userRole]);

  const handleTabChange = (_event: React.SyntheticEvent, newValue: number) => {
    if (tabValue !== newValue) guard.requestChange(() => { guard.setDirty(false); setTabValue(newValue); });
  };

  // 处理安全设置变更
  const handleSecuritySettingChange = (setting: string, value: any) => {
    setSecuritySettings(prev => ({
      ...prev,
      [setting]: value
    }));
  };

  // 处理系统设置变更
  const handleSystemSettingChange = (setting: string, value: any) => {
    setSystemSettings(prev => ({
      ...prev,
      [setting]: value
    }));
  };

  const saveOperations = async () => {
    try {
      await httpClient.put('/admin/settings/operations', {
        maintenance_mode: systemSettings.maintenanceMode,
        session_timeout_minutes: Number(securitySettings.sessionTimeout),
        data_retention_days: Number(systemSettings.dataRetentionDays),
        backup_frequency: systemSettings.backupFrequency,
        log_level: systemSettings.logLevel,
        login_notifications: securitySettings.loginNotifications,
      });
      setNotification({ open: true, message: '系统设置已保存。超过保留天数的日志和通知已清理。', severity: 'success' });
    } catch {
      setNotification({ open: true, message: '系统设置没有保存。', severity: 'error' });
    }
  };

  const downloadBackup = async () => {
    try {
      const response = await httpClient.get('/admin/settings/backup', { responseType: 'blob' });
      const url = URL.createObjectURL(response.data);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'rehab-backup.json';
      anchor.click();
      URL.revokeObjectURL(url);
    } catch {
      setNotification({ open: true, message: uiLabel('业务数据导出没有下载。'), severity: 'error' });
    }
  };

  // 清理缓存数据
  const handleClearData = async () => {
    setLoading(true);
    try {
      // OneID shares this origin in the test deployment. Clear only Rehabman navigation cache.
      localStorage.removeItem('recentPages');
      localStorage.removeItem('openMenus');

      setNotification({
        open: true,
        message: uiLabel('缓存数据已清理'),
        severity: 'success'
      });
    } catch (error) {
      setNotification({
        open: true,
        message: uiLabel('清理缓存数据失败'),
        severity: 'error'
      });
    } finally {
      setLoading(false);
      setClearDataDialog(false);
    }
  };

  // 关闭通知
  const handleCloseNotification = () => {
    setNotification(prev => ({ ...prev, open: false }));
  };

  return (
    <Container maxWidth="lg" sx={{ mt: 4, mb: 4 }}>
      <WorkspaceHeading title={uiLabel(platformEntry ? "平台设置" : "个人设置")} />
      
      <Card>
        <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
          <Tabs
            value={tabValue}
            onChange={handleTabChange}
            aria-label={uiLabel("系统设置选项卡")}
            variant="scrollable"
            scrollButtons="auto"
            allowScrollButtonsMobile
            sx={{
              '& .MuiTabs-scrollButtons': { width: { xs: 32, sm: 40 } },
              '& .MuiTab-root': { width: { xs: '50%', sm: 'auto' }, minWidth: { xs: 80, sm: 90 },
                px: { xs: 0.5, sm: 2 }, fontSize: { xs:'var(--rehab-caption)', sm:'0.875rem' }, overflowWrap:'anywhere', lineHeight: 1.35 },
            }}
          >
            <Tab icon={<NotificationsIcon />} label={uiLabel("通知设置")} {...a11yProps(0)} />
            <Tab icon={<PaletteIcon />} label={uiLabel("界面设置")} {...a11yProps(1)} />
            <Tab icon={<SecurityIcon />} label={uiLabel("安全设置")} {...a11yProps(2)} />
            <Tab icon={<StorageIcon />} label={uiLabel("数据管理")} {...a11yProps(3)} />
            {userRole === 'admin' && (
              <Tab icon={<AdminIcon />} label={uiLabel("系统管理")} {...a11yProps(4)} />
            )}
          </Tabs>
        </Box>

        {/* 通知设置 */}
        <TabPanel value={tabValue} index={0}>
          <NotificationSettings />
        </TabPanel>

        {/* 界面设置 */}
        <TabPanel value={tabValue} index={1}>
          <AppearancePanel key={JSON.stringify([account, userRole, platformEntry])}
            admin={userRole === 'admin'} platformEntry={platformEntry} guard={guard} />
        </TabPanel>
        {guard.prompt}

        {/* 安全设置 */}
        <TabPanel value={tabValue} index={2}>
          <Box>
            <Typography variant="h6" gutterBottom>
              {uiLabel("账户安全")}{' '}</Typography>
            <Alert severity="info" sx={{ mb: 2 }}>
              {uiLabel("双重验证和信任设备由问卷系统账号负责，本系统不另发一套验证码。本地密码在个人资料里修改。")}
            </Alert>
            <FormGroup>
              <FormControlLabel
                control={
                  <Switch
                    checked={securitySettings.loginNotifications}
                    onChange={(e) => handleSecuritySettingChange('loginNotifications', e.target.checked)}
                    disabled={userRole !== 'admin'}
                  />
                }
                label={uiLabel("登录后写入一条站内通知")}
              />
            </FormGroup>

            <Divider sx={{ my: 3 }} />

            <Typography variant="h6" gutterBottom>
              {uiLabel("会话管理")}
            </Typography>
            <FormControl margin="normal" sx={{ minWidth: 200 }} disabled={userRole !== 'admin'}>
              <InputLabel>{uiLabel("会话超时时间")}</InputLabel>
              <Select
                value={securitySettings.sessionTimeout}
                label={uiLabel("会话超时时间")}
                onChange={(e) => handleSecuritySettingChange('sessionTimeout', e.target.value)}
              >
                <MenuItem value="15">{uiLabel("15分钟")}</MenuItem>
                <MenuItem value="30">{uiLabel("30分钟")}</MenuItem>
                <MenuItem value="60">{uiLabel("1小时")}</MenuItem>
                <MenuItem value="120">{uiLabel("2小时")}</MenuItem>
                <MenuItem value="480">{uiLabel("8小时")}</MenuItem>
              </Select>
            </FormControl>

            <Alert severity="info" sx={{ mt: 3, mb: 2 }}>
              {uiLabel("会话时长作用于新的登录。统一登录会按这里的上限缩短本系统会话；问卷系统自己的会话不在这里改。")}
            </Alert>
            <Box sx={{ display: 'flex', gap: 2 }}>
              <Button variant="contained" startIcon={<SaveIcon />} disabled={userRole !== 'admin'} onClick={saveOperations}>
                {uiLabel("保存安全设置")}{' '}</Button>
            </Box>
          </Box>
        </TabPanel>

        {/* 数据管理 */}
        <TabPanel value={tabValue} index={3}>
          <Box>
            <Typography variant="h6" gutterBottom>
              {uiLabel("数据存储设置")}
            </Typography>
            
            <List>
              <ListItem>
                <ListItemText
                  primary={uiLabel("缓存数据")}
                  secondary={uiLabel("清理本地缓存数据可以释放存储空间，但可能需要重新加载某些内容")}
                />
                <ListItemSecondaryAction>
                  <Button
                    variant="outlined"
                    color="warning"
                    startIcon={<DeleteIcon />}
                    onClick={() => setClearDataDialog(true)}
                  >
                    {uiLabel("清理缓存")}
                  </Button>
                </ListItemSecondaryAction>
              </ListItem>
              
              <Divider />
              
              <ListItem>
                <ListItemText
                  primary={uiLabel("人员同步")}
                  secondary={syncSummary}
                />
                <ListItemSecondaryAction>
                  <Chip label={uiLabel("导入记录")} size="small" />
                </ListItemSecondaryAction>
              </ListItem>

              <Divider />

              <ListItem>
                <ListItemText
                  primary={uiLabel("离线数据")}
                  secondary={uiLabel("临床记录不保存离线副本，避免把过期内容当成当前记录。")}
                />
                <ListItemSecondaryAction>
                  <Chip label={uiLabel("不离线")} size="small" />
                </ListItemSecondaryAction>
              </ListItem>
            </List>
          </Box>
        </TabPanel>

        {/* 系统管理（仅管理员可见） */}
        {userRole === 'admin' && (
          <TabPanel value={tabValue} index={4}>
            <Box>
              <Typography variant="h6" gutterBottom>
                {uiLabel("系统管理设置")}
              </Typography>
              
              <Alert severity="warning" sx={{ mb: 3 }}>
                <strong>{uiLabel("警告：")}</strong> {uiLabel("以下设置将影响整个系统的运行，请谨慎操作。")}
              </Alert>

              <FormGroup>
                <FormControlLabel
                  control={
                    <Switch
                      checked={systemSettings.maintenanceMode}
                      onChange={(e) => handleSystemSettingChange('maintenanceMode', e.target.checked)}
                    />
                  }
                  label={uiLabel("维护模式（启用后其他用户将无法访问系统）")}
                />
              </FormGroup>

              <Divider sx={{ my: 3 }} />

              <Grid container spacing={3}>
                <Grid item xs={12} md={6}>
                  <TextField
                    fullWidth
                    label={uiLabel("数据保留天数")}
                    type="number"
                    value={systemSettings.dataRetentionDays}
                    onChange={(e) => handleSystemSettingChange('dataRetentionDays', e.target.value)}
                    helperText={uiLabel("保存时清理早于这个天数的审计日志和通知，不删除临床记录。")}
                  />
                </Grid>
                
                <Grid item xs={12} md={6}>
                  <FormControl fullWidth>
                    <InputLabel>{uiLabel("业务导出频率")}</InputLabel>
                    <Select
                      value={systemSettings.backupFrequency}
                      label={uiLabel("业务导出频率")}
                      onChange={(e) => handleSystemSettingChange('backupFrequency', e.target.value)}
                    >
                      <MenuItem value="hourly">{uiLabel("每小时")}</MenuItem>
                      <MenuItem value="daily">{uiLabel("每天")}</MenuItem>
                      <MenuItem value="weekly">{uiLabel("每周")}</MenuItem>
                      <MenuItem value="monthly">{uiLabel("每月")}</MenuItem>
                    </Select>
                  </FormControl>
                </Grid>
                
                <Grid item xs={12} md={6}>
                  <FormControl fullWidth>
                    <InputLabel>{uiLabel("日志级别")}</InputLabel>
                    <Select
                      value={systemSettings.logLevel}
                      label={uiLabel("日志级别")}
                      onChange={(e) => handleSystemSettingChange('logLevel', e.target.value)}
                    >
                      <MenuItem value="debug">Debug</MenuItem>
                      <MenuItem value="info">Info</MenuItem>
                      <MenuItem value="warning">Warning</MenuItem>
                      <MenuItem value="error">Error</MenuItem>
                    </Select>
                  </FormControl>
                </Grid>
              </Grid>

              <Alert severity="info" sx={{ mt: 3, mb: 2 }}>
                {text('业务导出仍含患者可识别信息，请按患者资料保管。每个指定集合最多 2000 条。导出仅供查看，数据库恢复需使用完整备份。', 'Business exports contain identifiable patient information. Store them as patient records. Each selected collection has up to 2,000 entries. Use a full backup for database recovery.')}
              {' '}{text('上次定时导出', 'Last scheduled export')}{' · '}{lastBackup || text('还没有', 'None yet')}
              </Alert>
              <Box sx={{ display: 'flex', gap: 2 }}>
                <Button variant="contained" startIcon={<SaveIcon />} onClick={saveOperations}>{uiLabel("保存系统设置")}</Button>
                <Button variant="outlined" startIcon={<BackupIcon />} color="info" onClick={downloadBackup}>{uiLabel("导出业务数据")}</Button>
              </Box>
            </Box>
          </TabPanel>
        )}
      </Card>

      {/* 清理数据确认对话框 */}
      <Dialog
        open={clearDataDialog}
        onClose={() => setClearDataDialog(false)}
      >
        <DialogTitle>{uiLabel("确认清理缓存数据")}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            此操作将清理本地缓存的数据，包括临时文件和缓存内容。
            您的登录状态和个人设置不会受到影响。
            <br /><br />
            {uiLabel("是否确定要继续？")}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setClearDataDialog(false)}>
            {uiLabel("取消")}{' '}</Button>
          <Button
            onClick={handleClearData}
            color="warning"
            variant="contained"
            disabled={loading}
            startIcon={loading ? <CircularProgress size={20} /> : <DeleteIcon />}
          >
            {loading ? uiLabel("清理中...") : uiLabel("确认清理")}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 通知消息 */}
      <Snackbar
        open={notification.open}
        autoHideDuration={6000}
        onClose={handleCloseNotification}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert onClose={handleCloseNotification} severity={notification.severity}>
          {notification.message}
        </Alert>
      </Snackbar>
    </Container>
  );
};

export default SystemSettings;
