import { loadPendingApplications } from '../../services/dashboardService';
import WorkspaceLead from '../../components/common/WorkspaceLead';
import WorkBrief from '../../components/Agent/WorkBrief';
import { listReferences } from '../../services/contentRegister';
import { useCallback } from 'react';
import type { ReactNode } from 'react';
import { Alert, Box, Button, Card, CardActionArea, Chip, CircularProgress, Divider, Paper, Stack, Typography } from '@mui/material';
import { ArrowForward, AssignmentTurnedInOutlined, FolderSharedOutlined, Inventory2Outlined, Refresh } from '@mui/icons-material';
import { alpha } from '@mui/material/styles';
import { Link, Outlet } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import { analyticsService } from '../../services/analyticsService';
import httpClient from '../../services/httpClient';
import { menuPathFor } from '../../config/appRoutes';
import type { RootState } from '../../store';

export default function AdminDashboard() {
  return <Box data-role-outlet=""><Outlet /></Box>;
}

export function AdminHome() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <AdminHomeForAccount key={actor.id} /> : null;
}

const syncPath = '/integrations/forms/change-sync';

function SectionHeader({ id, title, action }: { id: string; title: string; action?: ReactNode }) {
  return <Stack direction="row" flexWrap="wrap" alignItems="center" justifyContent="space-between"
    gap={1} px={2} py={1} sx={{ minHeight: 60 }}>
    <Typography id={id} component="h2" variant="h6" fontWeight={700}>{title}</Typography>
    {action}
  </Stack>;
}

function AdminHomeForAccount() {
  const { text, preferences } = useInterface();
  const overview = useAsyncResource(useCallback((signal: AbortSignal) => analyticsService.getStatsOverview(signal), []));
  const queue = useAsyncResource(loadPendingApplications);
  const returned = useAsyncResource(useCallback(async (signal: AbortSignal) =>
    (await listReferences('returned', 0, 1, signal)).total, []));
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
      to: menuPathFor('admin.clinical'), Icon: FolderSharedOutlined },
    { title: text('分配机构服务包', 'Assign institutional packages'),
      to: menuPathFor('admin.service-packages'), Icon: Inventory2Outlined },
    { title: text('提交医学内容审核', 'Submit clinical content for review'),
      to: menuPathFor('content-review'), Icon: AssignmentTurnedInOutlined },
  ];
  const tasks = [
    { label: text('审核接入申请', 'Review access requests'), value: queue.data, to: menuPathFor('admin.access-applications'), resource: queue },
    { label: text('补充退回的医学材料', 'Revise returned materials'), value: returned.data,
      to: menuPathFor('content-review') + '?status=returned', resource: returned },
    { label: text('处理同步异常', 'Resolve sync exception'), value: sync.data, to: menuPathFor('admin.integration-runs'), resource: sync },
    { label: text('核对来源答卷', 'Review source reconciliation'), value: reconciliation.data,
      to: menuPathFor('admin.integration-runs') + '#answer-reconciliation', resource: reconciliation },
  ];
  // Counts and boolean exceptions are different units: summarize by workstream.
  const pending = tasks.filter(task => task.value);
  const unavailable = tasks.filter(task => task.resource.error).length;
  const checking = tasks.some(task => task.resource.loading);
  const empty = !checking && !unavailable && pending.length === 0;
  const numbers = new Intl.NumberFormat(preferences.language);
  const refreshing = checking || overview.loading;
  return <Stack spacing={{ xs: 2, md: 2.5 }}>
    <WorkspaceLead role="admin">
      <Stack direction="row" spacing={1} alignItems="center" justifyContent="space-between" flexWrap="wrap" useFlexGap>
        <Box>
          <Typography component="h1" variant="h5" fontWeight={700}>{text('管理工作台', 'Administration workspace')}</Typography>
          <Typography variant="body2" color="text.secondary" role="status" mt={0.5}>
            {checking ? text('正在核对业务状态…', 'Checking operations…') :
              unavailable === tasks.length ? text('待办状态暂不可用，请重试。', 'Queue status unavailable. Please retry.') :
              text(`已覆盖事项中 ${pending.length} 类待处理 · ${unavailable ? unavailable + ' 类待核实' : '已核对 ' + tasks.length + ' 类'}`,
                `${pending.length} covered workstreams need attention · ${unavailable ? unavailable + ' unavailable' : tasks.length + ' checked'}`)}
          </Typography>
        </Box>
        <Button variant="outlined" startIcon={<Refresh />} disabled={refreshing} onClick={() => {
          tasks.forEach(({ resource }) => resource.reload());
          overview.reload();
        }}>
          {text('刷新状态', 'Refresh status')}
        </Button>
      </Stack>
    </WorkspaceLead>

    <Box sx={{
      display: 'grid', alignItems: 'start', gap: { xs: 2, md: 2 },
      gridTemplateAreas: { xs: '"tasks" "clinical" "services" "overview"', lg: '"tasks overview" "clinical clinical" "services services"' },
      gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1.15fr) minmax(0, 1fr)' },
    }}>
      <Paper variant="outlined" component="section" aria-labelledby="admin-tasks-heading" sx={{ gridArea: 'tasks', overflow: 'hidden' }}>
        <SectionHeader id="admin-tasks-heading" title={text('待处理事项', 'Needs attention')}
          action={!checking && unavailable < tasks.length && <WorkBrief scope="admin" facts={{
            applications:queue.data, returned:returned.data, sync:sync.data, answers:reconciliation.data,
          }} />} />
        <Divider />
        <Stack spacing={0.5} sx={{ p: 1.25 }}>
          {empty && <Typography color="text.secondary" role="status" sx={{ px: 1, py: 0.5 }}>
            {text('已核对的四类事项目前没有待处理项。', 'No pending items in the four checked workstreams.')}
          </Typography>}
          {tasks.map(({ label: taskLabel, to, value, resource }) => (
            <Box key={to} sx={{ '&:empty': { display: 'none' } }}>
              {Boolean(value) && <CardActionArea component={Link} to={to} sx={{
                display: 'flex', justifyContent: 'space-between', gap: 1, p: 1.25, minHeight: 52,
                borderLeft: 3, borderColor: 'warning.main', borderRadius: 'var(--radius-control)', bgcolor: 'action.hover',
                '&:hover': { bgcolor: 'action.hover' },
              }}>
                <Typography variant="body2" fontWeight={600}>{taskLabel}</Typography>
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
          <Typography variant="body2" color="text.secondary" sx={{ px: 1, py: 0.5 }}>
            {text('此处仅核对接入申请、退回材料、同步异常和来源答卷；项目人员关联与负责人分配需另行核对。',
              'This summary covers access requests, returned materials, sync exceptions and source reconciliation only. Check project links and care-team assignments separately.')}
          </Typography>
          <CardActionArea component={Link} to={menuPathFor('admin.patient-links')} sx={{
            display: 'flex', justifyContent: 'space-between', gap: 1, p: 1.25, minHeight: 52,
            borderTop: 1, borderColor: 'divider', '&:hover': { bgcolor: 'action.hover' },
          }}>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2" fontWeight={600}>{text('核对来源项目人员', 'Check source project people')}</Typography>
              <Typography variant="body2" color="text.secondary">{text('选择项目，在项目人员中查看待关联和未分配负责人。',
                'Choose a project, then check pending links and unassigned care-team members.')}</Typography>
            </Box>
            <ArrowForward fontSize="small" color="primary" aria-hidden />
          </CardActionArea>
        </Stack>
      </Paper>

      <Box component="section" aria-labelledby="admin-clinical-heading" sx={{ gridArea: 'clinical', minWidth: 0 }}>
        <Typography id="admin-clinical-heading" component="h2" variant="h6" fontWeight={700} mb={1.25}>
          {text('康复业务入口', 'Rehabilitation workflows')}
        </Typography>
        <Box sx={{ display: 'grid', gap: { xs: 0.75, md: 1.25 }, gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' } }}>
          {clinicalShortcuts.map(({ title, to, Icon }) => <Card variant="outlined" key={to} sx={{ borderRadius: 'var(--radius-panel)', boxShadow: 'none' }}>
            <CardActionArea component={Link} to={to} sx={{
              display: 'grid', gridTemplateColumns: { xs: 'auto minmax(0,1fr) auto', sm:'minmax(0,1fr)', md:'auto minmax(0,1fr) auto' },
              gap: 1, alignItems: 'center', justifyItems: { xs: 'start', sm:'center', md: 'start' },
              alignContent: 'center', height: '100%', minHeight: {xs:52, md:76}, p: { xs: 1, md: 1.5 },
              textAlign: { xs: 'left', sm:'center', md: 'left' },
            }}>
              <Box sx={{ display: 'grid', placeItems: 'center', width: { xs: 30, md: 38 }, height: { xs: 30, md: 38 }, borderRadius: 'var(--radius-control)',
                color: 'primary.main', bgcolor: theme => alpha(theme.palette.primary.main, 0.09) }}>
                <Icon fontSize="small" aria-hidden />
              </Box>
              <Box sx={{ overflowWrap: 'anywhere' }}>
                <Typography fontWeight={700} variant="body2">{title}</Typography>
              </Box>
              <ArrowForward fontSize="small" color="action" aria-hidden sx={{ display: { xs:'block', sm: 'none', md: 'block' } }} />
            </CardActionArea>
          </Card>)}
        </Box>
      </Box>

      <Box sx={{ gridArea: 'services' }}>
        <Button variant="outlined" component={Link} to="/app/profile" endIcon={<ArrowForward />}>
          {text('我的 · 全部功能', 'All tools')}
        </Button>
      </Box>

      <Paper variant="outlined" component="section" aria-busy={overview.loading} aria-labelledby="admin-overview-heading" sx={{ gridArea: 'overview', overflow: 'hidden' }}>
        <SectionHeader id="admin-overview-heading" title={text('系统概览', 'System overview')} />
        <Divider />
        {!!overview.error && <Alert severity="warning" action={<Button onClick={overview.reload}>{text('重试', 'Retry')}</Button>}>
          {text('系统概览暂时无法加载。', 'System overview unavailable.')}
        </Alert>}
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3,minmax(0,1fr))', py: 2 }}>
          {totals.map(metric => <CardActionArea component={Link} key={metric.to} to={metric.to} sx={{
            display: 'flex', alignItems: 'flex-start', flexDirection: 'column', gap: 0.5, px: 1.25, py: 1,
            minHeight: 72, '& + &': { borderLeft: 1, borderColor: 'divider' }, '&:hover': { bgcolor:'action.hover' },
          }}>
            <Typography variant="caption" color="text.secondary">{metric.label}</Typography>
            <Typography variant="h5" color="primary" fontWeight={700} sx={{ overflowWrap:"anywhere", fontVariantNumeric: 'tabular-nums' }}>
              {overview.loading ? '…' : typeof metric.value === 'number' && Number.isSafeInteger(metric.value) && metric.value >= 0 ? numbers.format(metric.value) : '—'}
            </Typography>
          </CardActionArea>)}
        </Box>
      </Paper>
    </Box>
  </Stack>;
}
