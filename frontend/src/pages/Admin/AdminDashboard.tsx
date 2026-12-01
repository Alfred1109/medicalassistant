import { useCallback } from 'react';
import { Alert, Box, Button, Card, CardActionArea, CircularProgress, Paper, Stack, Typography } from '@mui/material';
import { ArrowForward } from '@mui/icons-material';
import { Link, Outlet } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import { analyticsService } from '../../services/analyticsService';
import httpClient from '../../services/httpClient';
import { menuPathFor, NAV_BASE, NAV_SECTIONS, resolveNavEntry } from '../../config/appRoutes';
import type { RootState } from '../../store';

export default function AdminDashboard() {
  return <Box sx={{ width: '100%', px: { xs: 0, md: 2 } }}><Outlet /></Box>;
}

export function AdminHome() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <AdminHomeForAccount key={actor.id} /> : null;
}

const groups = [
  ...NAV_SECTIONS.filter(group => group.roles?.includes('admin')).map(resolveNavEntry),
  ...NAV_BASE.map(resolveNavEntry).filter(group => group.children && (!group.roles || group.roles.includes('admin')))
    .map(group => ({
      ...group,
      children: group.children?.filter(child => !child.roles || child.roles.includes('admin')),
    })),
];
const syncPath = '/integrations/forms/change-sync';

function AdminHomeForAccount() {
  const { text, label, preferences } = useInterface();
  const settings = [
    { name: text('权限审计', 'Permission audit'), path: menuPathFor('admin.permission-audit') },
    { name: text('系统设置', 'System settings'), path: menuPathFor('admin.settings') },
  ];
  const overview = useAsyncResource(useCallback((signal: AbortSignal) => analyticsService.getStatsOverview(signal), []));
  const queue = useAsyncResource(useCallback(async (signal: AbortSignal) => {
    const { data } = await httpClient.get('/auth/access-applications/summary', { signal });
    if (!Number.isSafeInteger(data?.pending_count) || data.pending_count < 0) throw new Error('Invalid application summary');
    return data.pending_count as number;
  }, []));
  const sync = useAsyncResource(useCallback(async (signal: AbortSignal) => {
    const { data } = await httpClient.get(syncPath, { signal });
    if (typeof data?.initialized !== 'boolean') throw new Error('Invalid sync status');
    return data.automatic?.status === 'attention_required' || data.automatic?.status === 'retrying';
  }, []));
  const reconciliation = useAsyncResource(useCallback(async (signal: AbortSignal) => {
    const { data } = await httpClient.get(syncPath + '/reconciliation', { signal });
    if (data === null) return false;
    if (typeof data?.status !== 'string') throw new Error('Invalid reconciliation status');
    return data.status === 'ready' || data.status === 'stale';
  }, []));
  const totals = [
    { label: text('患者档案', 'Patient records'), value: overview.data?.patientCount, to: '/app/admin/patients' },
    { label: text('医生账号', 'Doctor accounts'), value: overview.data?.doctorCount, to: '/app/admin/doctors' },
    { label: text('已登记设备', 'Registered devices'), value: overview.data?.totalDevices, to: '/app/admin/devices' },
  ];
  const tasks = [
    { label: text('审核接入申请', 'Review access requests'), value: queue.data, to: '/app/admin/access-applications', resource: queue },
    { label: text('处理同步异常', 'Resolve sync exception'), value: sync.data, to: '/app/admin/integration-runs', resource: sync },
    { label: text('核对来源答卷', 'Review source reconciliation'), value: reconciliation.data,
      to: '/app/admin/integration-runs#answer-reconciliation', resource: reconciliation },
  ];
  const empty = tasks.every(({ value, resource }) => value != null && !value && !resource.error && !resource.loading);
  const numbers = new Intl.NumberFormat(preferences.language);
  return <Stack spacing={{ xs: 2, md: 3 }} sx={{ maxWidth: 1180, mx: 'auto' }}>
    <Typography component="h1" variant="h4">{text('管理工作台', 'Administration workspace')}</Typography>
    <Paper variant="outlined" component="section" sx={{ p: 2 }}>
      <Typography component="h2" variant="h6">{text('待处理事项', 'Needs attention')}</Typography>
      {empty && <Typography color="text.secondary">{text('目前没有待处理事项。', 'You are all caught up.')}</Typography>}
      {tasks.map(({ label: taskLabel, to, value, resource }) => <Box key={to}>
        {Boolean(value) && <Button component={Link} to={to} endIcon={<ArrowForward />} size="large">
          {taskLabel}{typeof value === 'number' && ' · ' + numbers.format(value)}
        </Button>}
        {resource.loading && <Stack direction="row" spacing={1} alignItems="center"><CircularProgress size={16} /><Typography variant="body2">{taskLabel}</Typography></Stack>}
        {!!resource.error && <Alert severity="warning" action={<Button color="inherit" onClick={resource.reload}>{text('重试', 'Retry')}</Button>}>
          {taskLabel} · {text('状态暂不可用', 'Status unavailable')}
        </Alert>}
      </Box>)}
    </Paper>
    <Box component="nav" aria-label={text('全部管理业务', 'Administration services')}>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: 'repeat(3, minmax(0, 1fr))' }, gap: 1.5, alignItems: 'start' }}>
        {groups.map(group => <Card key={group.path} variant="outlined" component="section">
          <Typography component="h2" variant="subtitle1" fontWeight={700} sx={{ px: 2, pt: 1.5, pb: 0.5 }}>{label(group.name)}</Typography>
          {group.children?.map(link => <CardActionArea component={Link} to={link.path} key={link.path}
            sx={{ display: 'flex', justifyContent: 'space-between', px: 2, py: 1, minHeight: 44 }}>
            {label(link.name)}<ArrowForward sx={{ fontSize: 16 }} />
          </CardActionArea>)}
        </Card>)}
        <Card variant="outlined" component="section">
          <Typography component="h2" variant="subtitle1" fontWeight={700} sx={{ px: 2, pt: 1.5, pb: 0.5 }}>
            {text('系统设置与权限', 'Settings and permissions')}
          </Typography>
          {settings.map(link => <CardActionArea component={Link} to={link.path} key={link.path}
            sx={{ display: 'flex', justifyContent: 'space-between', px: 2, py: 1, minHeight: 44 }}>
            {link.name}<ArrowForward sx={{ fontSize: 16 }} />
          </CardActionArea>)}
        </Card>
      </Box>
    </Box>
    <Box component="section" aria-busy={overview.loading}>
      <Typography component="h2" variant="h6" sx={{ mb: 1 }}>{text('系统概览', 'System overview')}</Typography>
      {!!overview.error && <Alert severity="warning" action={<Button onClick={overview.reload}>{text('重试', 'Retry')}</Button>}>{text('系统概览暂时无法加载。', 'System overview unavailable.')}</Alert>}
      <Paper variant="outlined" sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
        {totals.map(metric => <CardActionArea component={Link} key={metric.to} to={metric.to} sx={{ p: 1.5 }}>
          <Typography variant="body2">{metric.label}</Typography>
          <Typography variant="h6">{overview.loading ? '…' : typeof metric.value === 'number' && Number.isSafeInteger(metric.value) && metric.value >= 0 ? numbers.format(metric.value) : '—'}</Typography>
        </CardActionArea>)}
      </Paper>
    </Box>
  </Stack>;
}
