import { useCallback, useState } from 'react';
import { Alert, Box, Button, Card, CardActionArea, Chip, CircularProgress, Divider, InputAdornment, Paper, Stack, TextField, Typography } from '@mui/material';
import { ArrowForward, AssignmentTurnedInOutlined, FolderSharedOutlined, Inventory2Outlined, Refresh, Search } from '@mui/icons-material';
import { alpha } from '@mui/material/styles';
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
  const [serviceQuery, setServiceQuery] = useState('');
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
    { label: text('患者档案', 'Patient records'), value: overview.data?.patientCount, to: menuPathFor('admin.patients') },
    { label: text('医生账号', 'Doctor accounts'), value: overview.data?.doctorCount, to: menuPathFor('admin.doctors') },
    { label: text('已登记设备', 'Registered devices'), value: overview.data?.totalDevices, to: menuPathFor('admin.devices') },
  ];
  const clinicalShortcuts = [
    { title: text('查看患者康复进度', 'Review patient rehabilitation'),
      description: text('按患者查看记录、阶段和随访', 'Patient records, care status and follow-ups'),
      to: menuPathFor('admin.clinical'), Icon: FolderSharedOutlined },
    { title: text('分配机构服务包', 'Assign institutional packages'),
      description: text('核对有效期、分配记录和当前权益', 'Eligibility, assignment history and current entitlements'),
      to: menuPathFor('admin.service-packages'), Icon: Inventory2Outlined },
    { title: text('提交医学内容审核', 'Submit clinical content for review'),
      description: text('登记来源与版本，查看医生审核意见', 'Register sources and versions and review clinician decisions'),
      to: menuPathFor('content-review'), Icon: AssignmentTurnedInOutlined },
  ];
  const tasks = [
    { label: text('审核接入申请', 'Review access requests'), value: queue.data, to: menuPathFor('admin.access-applications'), resource: queue },
    { label: text('处理同步异常', 'Resolve sync exception'), value: sync.data, to: menuPathFor('admin.integration-runs'), resource: sync },
    { label: text('核对来源答卷', 'Review source reconciliation'), value: reconciliation.data,
      to: menuPathFor('admin.integration-runs') + '#answer-reconciliation', resource: reconciliation },
  ];
  const empty = tasks.every(({ value, resource }) => value != null && !value && !resource.error && !resource.loading);
  const numbers = new Intl.NumberFormat(preferences.language);
  const refreshing = tasks.some(({ resource }) => resource.loading) || overview.loading;
  const query = serviceQuery.trim().toLocaleLowerCase(preferences.language);
  const serviceGroups = [
    ...groups.map(group => ({
      title: label(group.name), id: group.path,
      links: (group.children ?? []).map(link => ({ name: label(link.name), path: link.path })),
    })),
    { title: text('系统设置与权限', 'Settings and permissions'), id: 'settings', links: settings },
  ].map(group => ({
    ...group,
    links: group.title.toLocaleLowerCase(preferences.language).includes(query) ? group.links :
      group.links.filter(link => link.name.toLocaleLowerCase(preferences.language).includes(query)),
  })).filter(group => group.links.length);

  return <Stack spacing={{ xs: 2, md: 3 }} sx={{ maxWidth: 1180, mx: 'auto' }}>
    <Stack direction="row" spacing={1} alignItems="center" justifyContent="space-between" flexWrap="wrap" useFlexGap>
      <Typography component="h1" variant="h4" fontWeight={750}>{text('管理工作台', 'Administration workspace')}</Typography>
      <Button variant="outlined" startIcon={<Refresh />} disabled={refreshing} onClick={() => {
        tasks.forEach(({ resource }) => resource.reload());
        overview.reload();
      }}>
        {text('刷新状态', 'Refresh status')}
      </Button>
    </Stack>

    <Box sx={{
      display: 'grid', alignItems: 'start', gap: { xs: 2, md: 3 },
      gridTemplateAreas: { xs: '"tasks" "clinical" "services" "overview"', lg: '"tasks overview" "clinical clinical" "services services"' },
      gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 2fr) minmax(0, 1fr)' },
    }}>
      <Paper variant="outlined" component="section" aria-labelledby="admin-tasks-heading" sx={{ gridArea: 'tasks', overflow: 'hidden' }}>
        <Typography id="admin-tasks-heading" component="h2" variant="h6" fontWeight={700} sx={{ px: 2.5, pt: 2, pb: 1.25 }}>
          {text('待处理事项', 'Needs attention')}
        </Typography>
        <Divider />
        <Stack spacing={0.75} sx={{ p: 1.5 }}>
          {empty && <Typography color="text.secondary" role="status" sx={{ px: 1, py: 0.5 }}>
            {text('目前没有待处理事项。', 'You are all caught up.')}
          </Typography>}
          {tasks.map(({ label: taskLabel, to, value, resource }) => (
            <Box key={to} sx={{ '&:empty': { display: 'none' } }}>
              {Boolean(value) && <CardActionArea component={Link} to={to} sx={{
                display: 'flex', justifyContent: 'space-between', gap: 1, p: 1.25, minHeight: 52,
                borderRadius: 1, bgcolor: 'action.hover', '&:hover': { bgcolor: 'action.selected' },
              }}>
                <Typography variant="body2" fontWeight={650}>{taskLabel}</Typography>
                <Stack direction="row" spacing={1} alignItems="center">
                  {typeof value === 'number' && <Chip color="warning" size="small" label={numbers.format(value)} />}
                  <ArrowForward fontSize="small" color="primary" />
                </Stack>
              </CardActionArea>}
              {resource.loading && <Stack role="status" direction="row" spacing={1} alignItems="center" sx={{ px: 1, minHeight: 44 }}>
                <CircularProgress size={16} /><Typography variant="body2">{taskLabel}</Typography>
              </Stack>}
              {!!resource.error && <Alert severity="warning" action={<Button color="inherit" onClick={resource.reload}>{text('重试', 'Retry')}</Button>}>
                {taskLabel} · {text('状态暂不可用', 'Status unavailable')}
              </Alert>}
            </Box>
          ))}
        </Stack>
      </Paper>

      <Box component="section" aria-labelledby="admin-clinical-heading" sx={{ gridArea: 'clinical', minWidth: 0 }}>
        <Typography id="admin-clinical-heading" component="h2" variant="h6" fontWeight={700} mb={1.25}>
          {text('康复业务入口', 'Rehabilitation workflows')}
        </Typography>
        <Box sx={{ display: 'grid', gap: { xs: 0.75, md: 1.25 }, gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
          {clinicalShortcuts.map(({ title, description, to, Icon }) => <Card variant="outlined" key={to}>
            <CardActionArea component={Link} to={to} sx={{
              display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'auto minmax(0, 1fr) auto' },
              gap: { xs: 0.5, md: 1 }, alignItems: 'center', justifyItems: { xs: 'center', md: 'initial' },
              alignContent: 'center', height: '100%', minHeight: 76, p: { xs: 0.75, md: 1.5 },
              textAlign: { xs: 'center', md: 'left' },
            }}>
              <Box sx={{ display: 'grid', placeItems: 'center', width: { xs: 30, md: 38 }, height: { xs: 30, md: 38 }, borderRadius: 1,
                color: 'primary.main', bgcolor: theme => alpha(theme.palette.primary.main, 0.09) }}>
                <Icon fontSize="small" aria-hidden />
              </Box>
              <Box sx={{ overflowWrap: 'anywhere' }}>
                <Typography fontWeight={700} variant="body2">{title}</Typography>
                <Typography color="text.secondary" variant="caption" sx={{ display: { xs: 'none', md: 'block' } }}>{description}</Typography>
              </Box>
              <ArrowForward fontSize="small" color="action" aria-hidden sx={{ display: { xs: 'none', md: 'block' } }} />
            </CardActionArea>
          </Card>)}
        </Box>
      </Box>

      <Box component="nav" aria-label={text('全部管理业务', 'Administration services')} sx={{ gridArea: 'services', minWidth: 0 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25} alignItems={{ sm: 'center' }} justifyContent="space-between" sx={{ mb: 1.5 }}>
          <Typography component="h2" variant="h6" fontWeight={700}>{text('全部管理业务', 'Administration services')}</Typography>
          <TextField
            size="small"
            type="search"
            label={text('查找管理业务', 'Find a service')}
            value={serviceQuery}
            onChange={event => setServiceQuery(event.target.value)}
            onKeyDown={event => { if (event.key === 'Escape') setServiceQuery(''); }}
            InputProps={{ startAdornment: <InputAdornment position="start"><Search fontSize="small" /></InputAdornment> }}
            sx={{ bgcolor: 'background.paper', minWidth: { sm: 260 } }}
          />
        </Stack>
        {!serviceGroups.length && <Paper variant="outlined" sx={{ p: 2 }}>
          <Typography role="status" color="text.secondary">{text('未找到匹配的业务。', 'No matching services.')}</Typography>
          <Button onClick={() => setServiceQuery('')}>{text('清除搜索', 'Clear search')}</Button>
        </Paper>}
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(3, minmax(0, 1fr))' }, gap: 1.5, alignItems: 'start' }}>
          {serviceGroups.map(group => <Card key={group.id} variant="outlined" component="section">
            <Typography component="h3" variant="subtitle1" fontWeight={700} sx={{ px: 2, py: 1.25, bgcolor: 'action.hover' }}>
              {group.title}
            </Typography>
            <Divider />
            {group.links.map(link => <CardActionArea component={Link} to={link.path} key={link.path}
              sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, px: 2, py: 1, minHeight: 44 }}>
              <Typography variant="body2">{link.name}</Typography>
              <ArrowForward sx={{ fontSize: 16 }} color="action" />
            </CardActionArea>)}
          </Card>)}
        </Box>
      </Box>

      <Paper variant="outlined" component="section" aria-busy={overview.loading} aria-labelledby="admin-overview-heading" sx={{ gridArea: 'overview', overflow: 'hidden' }}>
        <Typography id="admin-overview-heading" component="h2" variant="h6" fontWeight={700} sx={{ px: 2.5, pt: 2, pb: 1.25 }}>
          {text('系统概览', 'System overview')}
        </Typography>
        <Divider />
        {!!overview.error && <Alert severity="warning" action={<Button onClick={overview.reload}>{text('重试', 'Retry')}</Button>}>
          {text('系统概览暂时无法加载。', 'System overview unavailable.')}
        </Alert>}
        <Stack divider={<Divider />} sx={{ py: 0.5 }}>
          {totals.map(metric => <CardActionArea component={Link} key={metric.to} to={metric.to} sx={{
            display: 'flex', justifyContent: 'space-between', gap: 1, px: 2.5, py: 1, minHeight: 48,
          }}>
            <Typography variant="body2">{metric.label}</Typography>
            <Typography variant="subtitle1" fontWeight={750} sx={{ fontVariantNumeric: 'tabular-nums' }}>
              {overview.loading ? '…' : typeof metric.value === 'number' && Number.isSafeInteger(metric.value) && metric.value >= 0 ? numbers.format(metric.value) : '—'}
            </Typography>
          </CardActionArea>)}
        </Stack>
      </Paper>
    </Box>
  </Stack>;
}
