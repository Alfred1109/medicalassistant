import { useOutletContext } from 'react-router-dom';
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
import { useDecision } from '../../hooks/useDecision';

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
  const { ask, prompt } = useDecision('system-settings');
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
  const navigation = useOutletContext<{ clearRecentPaths: () => void }>();
  const [securitySettings, setSecuritySettings] = useState({ sessionTimeout: '480', loginNotifications: true });
  const [systemSettings, setSystemSettings] = useState({
    maintenanceMode: false, dataRetentionDays: '365', backupFrequency: 'daily', logLevel: 'info',
  });
  const security = {
    session_timeout_minutes: Number(securitySettings.sessionTimeout),
    login_notifications: securitySettings.loginNotifications,
  };
  const system = {
    maintenance_mode: systemSettings.maintenanceMode,
    data_retention_days: Number(systemSettings.dataRetentionDays),
    backup_frequency: systemSettings.backupFrequency, log_level: systemSettings.logLevel,
  };
  const [saved, setSaved] = useState<{ security: typeof security; system: typeof system }>();
  const [retry, setRetry] = useState(0);
  const [readFailed, setReadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const locked = userRole !== 'admin' || !saved || saving;
  const loadStatus = userRole === 'admin' && !saved && (readFailed
    ? <Alert severity="error" action={<Button onClick={() => setRetry(value => value + 1)}>{text('重试', 'Retry')}</Button>}>
        {text('设置读取失败，暂不能保存。', 'Cannot load settings. Saving is unavailable.')}
      </Alert>
    : <Alert severity="info">{text('正在读取设置…', 'Loading settings…')}</Alert>);

  // 数据清理对话框状态
  const [clearDataDialog, setClearDataDialog] = useState(false);

  const [syncSummary, setSyncSummary] = useState('人员同步记录在管理端的「同步记录」里。');
  const [lastBackup, setLastBackup] = useState('');

  useEffect(() => {
    if (userRole !== 'admin') return;
    let active = true;
    setSaved(undefined);
    setReadFailed(false);
    httpClient.get('/admin/settings/operations').then(({ data }) => {
      if (!active) return;
      const { maintenance_mode, data_retention_days, backup_frequency, log_level,
        session_timeout_minutes, login_notifications } = data;
      if (typeof maintenance_mode !== 'boolean' || typeof login_notifications !== 'boolean' ||
          !Number.isInteger(session_timeout_minutes) || session_timeout_minutes < 15 || session_timeout_minutes > 480 ||
          !Number.isInteger(data_retention_days) || data_retention_days < 7 || data_retention_days > 3650 ||
          !['hourly', 'daily', 'weekly', 'monthly'].includes(backup_frequency) ||
          !['debug', 'info', 'warning', 'error'].includes(log_level)) throw new Error('Invalid settings');
      setSaved({ security: { session_timeout_minutes, login_notifications },
        system: { maintenance_mode, data_retention_days, backup_frequency, log_level } });
      setSystemSettings({ maintenanceMode: maintenance_mode, dataRetentionDays: String(data_retention_days),
        backupFrequency: backup_frequency, logLevel: log_level });
      setSecuritySettings({ loginNotifications: login_notifications, sessionTimeout: String(session_timeout_minutes) });
      setLastBackup(data.last_scheduled_export_at ? formatAppDate(data.last_scheduled_export_at, 'locale', { invalid: 'Invalid Date' }) : data.last_backup_at ? `旧记录（未区分手动与定时）：${formatAppDate(data.last_backup_at, 'locale', { invalid: 'Invalid Date' })}` : '');
    }).catch(() => { if (active) setReadFailed(true); });
    return () => { active = false; };
  }, [userRole, account, retry]);

  useEffect(() => {
    if (userRole !== 'admin') return;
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

  const canSave = (scope: 'security' | 'system') => !locked && saved &&
    JSON.stringify(saved[scope]) !== JSON.stringify(scope === 'system' ? system : security) &&
    (scope === 'security' || (Number.isInteger(system.data_retention_days) &&
      system.data_retention_days >= 7 && system.data_retention_days <= 3650));

  const saveOperations = async (scope: 'security' | 'system') => {
    if (!saved || !canSave(scope)) return;
    if (scope === 'system') {
      if (system.maintenance_mode !== saved.system.maintenance_mode && !await ask('replace', system.maintenance_mode
        ? text('开启维护模式？其他用户将无法访问系统。', 'Enable maintenance and block other users?')
        : text('关闭维护模式，恢复访问？', 'End maintenance and restore access?'))) return;
      if (system.data_retention_days < saved.system.data_retention_days && !await ask('remove', text(
        `将永久删除早于 ${system.data_retention_days} 天的审计日志和通知。确认缩短保留期限？`,
        `Permanently delete audit logs and notifications older than ${system.data_retention_days} days?`))) return;
    }
    setSaving(true);
    try {
      const values = scope === 'system' ? system : security;
      await httpClient.patch('/admin/settings/operations', { expected: saved[scope], values });
      setSaved(scope === 'system' ? { ...saved, system } : { ...saved, security });
      setNotification({ open: true, message: text('设置已保存。', 'Settings saved.'), severity: 'success' });
    } catch (error: any) {
      setNotification({ open: true, message: error.response?.status === 409
        ? text('设置已被修改，请刷新后核对。', 'Settings changed. Refresh and review.')
        : text('保存未确认，请刷新核对。', 'Save not confirmed. Refresh to check.'), severity: 'error' });
    } finally {
      setSaving(false);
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
      navigation.clearRecentPaths();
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
    <Container maxWidth="md" sx={{ mt: { xs: 2, sm: 3 }, mb: 4 }}>
      <WorkspaceHeading title={uiLabel(platformEntry ? "平台设置" : "个人设置")} />
      
      <Card sx={{ width: '100%' }}>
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
          {loadStatus}
          <Box>
            <Typography variant="h6" gutterBottom>
              {uiLabel("账户安全")}{' '}</Typography>
            <FormGroup>
              <FormControlLabel
                control={
                  <Switch
                    checked={securitySettings.loginNotifications}
                    onChange={(e) => handleSecuritySettingChange('loginNotifications', e.target.checked)}
                    disabled={locked}
                  />
                }
                label={uiLabel("登录后写入一条站内通知")}
              />
            </FormGroup>

            <Divider sx={{ my: 3 }} />

            <Typography variant="h6" gutterBottom>
              {uiLabel("会话管理")}
            </Typography>
            <FormControl margin="normal" sx={{ minWidth: 200 }} disabled={locked}>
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

            <Box sx={{ display: 'flex', gap: 2 }}>
              <Button variant="contained" startIcon={<SaveIcon />} disabled={!canSave('security')} onClick={() => saveOperations('security')}>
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
            {loadStatus}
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
                      disabled={locked} checked={systemSettings.maintenanceMode}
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
                    disabled={locked} inputProps={{ min: 7, max: 3650 }}
                    error={!locked && (!Number.isInteger(system.data_retention_days) || system.data_retention_days < 7 || system.data_retention_days > 3650)}
                    value={systemSettings.dataRetentionDays}
                    onChange={(e) => handleSystemSettingChange('dataRetentionDays', e.target.value)}
                    helperText={uiLabel("7–3650 天。变更期限时清理过期审计日志和通知，不删除临床记录。")}
                  />
                </Grid>
                
                <Grid item xs={12} md={6}>
                  <FormControl fullWidth disabled={locked}>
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
                  <FormControl fullWidth disabled={locked}>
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
                <Button variant="contained" startIcon={<SaveIcon />} disabled={!canSave('system')} onClick={() => saveOperations('system')}>{uiLabel("保存系统设置")}</Button>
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
        <DialogContent dividers>
          <DialogContentText>
            此操作仅清理本机的最近访问和菜单记录。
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

      {prompt}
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
