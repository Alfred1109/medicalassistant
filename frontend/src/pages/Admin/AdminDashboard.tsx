import { useCallback } from 'react';
import { Alert, Box, Button, Card, CardContent, Chip, CircularProgress, Stack, Typography } from '@mui/material';
import { AdminPanelSettingsOutlined, ArrowForward, AssignmentIndOutlined, DevicesOutlined, GroupsOutlined } from '@mui/icons-material';
import { Link, Outlet } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import { analyticsService } from '../../services/analyticsService';
import httpClient from '../../services/httpClient';
import type { RootState } from '../../store';

export default function AdminDashboard() {
  return <Box sx={{ width: '100%', px: { xs: 0, md: 2 } }}><Outlet /></Box>;
}

export function AdminHome() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <AdminHomeForAccount key={actor.id} /> : null;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function AdminHomeForAccount() {
  const { text, preferences } = useInterface();
  const loadOverview = useCallback((signal: AbortSignal) => analyticsService.getStatsOverview(signal), []);
  const loadQueue = useCallback(async (signal: AbortSignal) => {
    const { data } = await httpClient.get<{ pending_count: number }>('/auth/access-applications/summary', { signal });
    if (!isCount(data?.pending_count)) throw new Error('Invalid application summary');
    return data.pending_count;
  }, []);
  const overview = useAsyncResource(loadOverview);
  const queue = useAsyncResource(loadQueue);
  const numbers = new Intl.NumberFormat(preferences.language);

  const totals = [
    { id: 'patients', label: text('患者档案', 'Patient records'), value: overview.data?.patientCount, to: '/app/admin/patients', icon: <GroupsOutlined /> },
    { id: 'doctors', label: text('医生账号', 'Doctor accounts'), value: overview.data?.doctorCount, to: '/app/admin/doctors', icon: <AssignmentIndOutlined /> },
    { id: 'devices', label: text('已登记设备', 'Registered devices'), value: overview.data?.totalDevices, to: '/app/admin/devices', icon: <DevicesOutlined /> },
  ];
  const links = [
    { to: '/app/admin/patient-links', title: text('患者与问卷来源', 'Patient and questionnaire sources'), detail: text('导入项目人员，核对档案和问卷的来源。', 'Import project members and verify patient and questionnaire sources.') },
    { to: '/app/admin/account-bindings', title: text('账号绑定管理', 'Account links'), detail: text('核对登录账号与患者档案的对应关系。', 'Review the links between sign-in accounts and patient records.') },
    { to: '/app/admin/integration-runs', title: text('同步记录', 'Import history'), detail: text('查看跨系统人员导入结果和失败原因。', 'Review import results and investigate failed runs.') },
    { to: '/app/admin/audit-logs', title: text('审计日志', 'Audit logs'), detail: text('按操作者、时间或操作类型核对记录。', 'Review activity by operator, time range, or action.') },
  ];

  return <Stack spacing={{ xs: 2.5, md: 3.5 }} sx={{ maxWidth: 1180, mx: 'auto' }}>
    <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5 }}>
      <Box sx={{ display: 'grid', placeItems: 'center', flexShrink: 0, width: 44, height: 44,
        borderRadius: 2, bgcolor: 'action.selected', color: 'primary.main' }}>
        <AdminPanelSettingsOutlined />
      </Box>
      <Box>
        <Typography component="h1" variant="h4">{text('管理工作台', 'Administration workspace')}</Typography>
        <Typography color="text.secondary" sx={{ mt: 0.5 }}>
          {text('处理接入申请，查看档案和设备登记，跟进跨系统同步。', 'Review access requests, check registered records, and follow up on imports.')}
        </Typography>
      </Box>
    </Box>

    <Card variant="outlined" sx={{ borderColor: 'primary.main' }}>
      <CardContent sx={{ p: { xs: 2, md: 3 } }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ xs: 'flex-start', sm: 'center' }} gap={2}>
          <Box sx={{ minWidth: 0 }}>
            <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1}>
              <Typography component="h2" variant="h6">{text('待审核接入申请', 'Access requests awaiting review')}</Typography>
              {queue.loading && <CircularProgress size={18} aria-label={text('正在读取接入申请', 'Loading access requests')} />}
              {queue.data !== null && <Chip label={numbers.format(queue.data)} size="small" color={queue.data ? 'warning' : 'default'} />}
            </Stack>
            {queue.data !== null && <Typography color="text.secondary" variant="body2" sx={{ mt: 0.5 }}>
              {queue.data === 0
                ? text('当前没有待审核的接入申请。', 'There are no pending access requests.')
                : text('核对申请角色和本地人员资料后再审批。', 'Verify the requested role and local person record before deciding.')}
            </Typography>}
          </Box>
          <Button component={Link} to="/app/admin/access-applications" variant="contained" endIcon={<ArrowForward />}>
            {text('查看接入申请', 'Review access requests')}
          </Button>
        </Stack>
        {!!queue.error && <Alert severity="warning" sx={{ mt: 2 }} action={<Button color="inherit" onClick={queue.reload}>{text('重试', 'Retry')}</Button>}>
          {text('接入申请数量暂时无法读取。', 'The request count is temporarily unavailable.')}
        </Alert>}
      </CardContent>
    </Card>

    <Box component="section" aria-labelledby="admin-overview-heading" aria-busy={overview.loading}>
      <Typography id="admin-overview-heading" component="h2" variant="h6" sx={{ mb: 1.25 }}>{text('系统概览', 'System overview')}</Typography>
      {!!overview.error && <Alert severity="warning" sx={{ mb: 1.5 }} action={<Button color="inherit" onClick={overview.reload}>{text('重试', 'Retry')}</Button>}>
        {text('系统概览暂时无法加载。', 'The system overview could not be loaded.')}
      </Alert>}
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' }, gap: 1.5 }}>
        {totals.map(({ id, label, value, to, icon }) => <Card key={id} variant="outlined">
          <CardContent>
            <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
              <Typography color="text.secondary">{label}</Typography>
              <Box sx={{ color: 'primary.main', lineHeight: 0 }}>{icon}</Box>
            </Stack>
            <Typography variant="h4" sx={{ mt: 1, mb: 0.25 }}>{overview.loading ? '…' : isCount(value) ? numbers.format(value) : '—'}</Typography>
            {!overview.loading && overview.data && !isCount(value) && <Typography variant="caption" color="text.secondary">
              {text('当前数据不可用', 'Currently unavailable')}
            </Typography>}
            <Box><Button component={Link} to={to} size="small" sx={{ px: 0 }} aria-label={text(`查看${label}`, `View ${label.toLowerCase()}`)}>
              {text('查看', 'View')}
            </Button></Box>
          </CardContent>
        </Card>)}
      </Box>
    </Box>

    <Box component="section" aria-labelledby="admin-operations-heading">
      <Typography id="admin-operations-heading" component="h2" variant="h6" sx={{ mb: 1.25 }}>{text('常用管理入口', 'Common administration tasks')}</Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' }, gap: 1.5 }}>
        {links.map(({ to, title, detail }) => <Card key={to} variant="outlined" component={Link} to={to}
          sx={{ display: 'block', color: 'text.primary', '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 } }}>
          <CardContent>
            <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1.5}>
              <Box>
                <Typography component="h3" variant="subtitle1" fontWeight={700}>{title}</Typography>
                <Typography color="text.secondary" variant="body2">{detail}</Typography>
              </Box>
              <ArrowForward color="action" fontSize="small" />
            </Stack>
          </CardContent>
        </Card>)}
      </Box>
    </Box>
  </Stack>;
}
