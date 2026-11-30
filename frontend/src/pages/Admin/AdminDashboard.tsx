import { useCallback } from 'react';
import { Alert, Box, Button, Card, CardActionArea, CardContent, CircularProgress, Stack, Typography } from '@mui/material';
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
  const groups = [
    {
      title: text('患者业务', 'Patient operations'),
      links: [
        { to: '/app/admin/patients', title: text('患者管理', 'Manage patients') },
        { to: '/app/admin/clinical', title: text('患者记录', 'Clinical records') },
        { to: '/app/admin/form-fill', title: text('问卷填报', 'Questionnaire tasks') },
        { to: '/app/admin/devices', title: text('设备与采集记录', 'Devices and captured data') },
      ],
    },
    {
      title: text('账号与机构', 'Accounts and organizations'),
      links: [
        { to: '/app/admin/account-bindings', title: text('账号绑定管理', 'Account links') },
        { to: '/app/admin/doctors', title: text('医生管理', 'Manage doctors') },
        { to: '/app/admin/health-managers', title: text('健管师管理', 'Manage health managers') },
        { to: '/app/admin/organizations', title: text('组织机构', 'Organizations') },
      ],
    },
    {
      title: text('数据与审计', 'Data and audit'),
      links: [
        { to: '/app/admin/patient-links', title: text('患者与问卷来源', 'Patient and questionnaire sources') },
        { to: '/app/admin/integration-runs', title: text('同步记录', 'Import history') },
        { to: '/app/admin/visualization', title: text('数据可视化', 'Data visualization') },
        { to: '/app/admin/audit-logs', title: text('审计日志', 'Audit logs') },
      ],
    },
  ];

  return <Stack spacing={{ xs: 2.5, md: 3.5 }} sx={{ maxWidth: 1180, mx: 'auto' }}>
    <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5 }}>
      <Box sx={{ display: 'grid', placeItems: 'center', flexShrink: 0, width: 44, height: 44,
        borderRadius: 2, bgcolor: 'action.selected', color: 'primary.main' }}>
        <AdminPanelSettingsOutlined />
      </Box>
      <Box>
        <Typography component="h1" variant="h4">{text('管理工作台', 'Administration workspace')}</Typography>
      </Box>
    </Box>

    <Card variant="outlined" sx={{ borderColor: 'primary.light', bgcolor: 'background.paper' }}>
      <CardContent sx={{ p: { xs: 2, md: 3 } }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ xs: 'flex-start', sm: 'center' }} gap={2}>
          <Box sx={{ minWidth: 0 }}>
            <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1}>
              <Typography component="h2" variant="h6">{text('待审核接入申请', 'Access requests awaiting review')}</Typography>
              {queue.loading && <CircularProgress size={18} aria-label={text('正在读取接入申请', 'Loading access requests')} />}
              {queue.data !== null && <Typography component="span" variant="subtitle1"
                sx={{ px: 1.25, borderRadius: 1.5, bgcolor: 'action.selected', color: 'primary.dark', fontWeight: 700 }}>
                {numbers.format(queue.data)}
              </Typography>}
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

    <Box component="nav" aria-label={text('常用管理入口', 'Common administration tasks')}>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: 'repeat(3, minmax(0, 1fr))' }, gap: 1.5 }}>
        {groups.map(({ title, links }) => <Card key={title} variant="outlined" component="section">
          <Typography component="h2" variant="subtitle1" fontWeight={700} sx={{ px: 2, pt: 2, pb: 1 }}>
            {title}
          </Typography>
          {links.map(({ to, title: linkTitle }) => <CardActionArea key={to} component={Link} to={to}
            sx={{ px: 2, py: 1, minHeight: 44 }}>
            <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1.5}>
              <Typography variant="body2" fontWeight={600}>{linkTitle}</Typography>
              <ArrowForward color="action" sx={{ fontSize: 16, flexShrink: 0 }} />
            </Stack>
          </CardActionArea>)}
        </Card>)}
      </Box>
    </Box>
  </Stack>;
}
