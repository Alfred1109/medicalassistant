import { useCallback } from 'react';
import type { ReactNode } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardActionArea,
  Chip,
  CircularProgress,
  Divider,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import {
  AdminPanelSettingsOutlined,
  ArrowForward,
  AssignmentOutlined,
  BusinessOutlined,
  CheckCircleOutline,
  FolderSharedOutlined,
  HistoryOutlined,
  Refresh,
  SyncOutlined,
} from '@mui/icons-material';
import { alpha } from '@mui/material/styles';
import { Link, Outlet } from 'react-router-dom';
import { useSelector } from 'react-redux';
import WorkspaceLead from '../../components/common/WorkspaceLead';
import WorkBrief from '../../components/Agent/WorkBrief';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import { analyticsService } from '../../services/analyticsService';
import { listReferences } from '../../services/contentRegister';
import { loadPendingApplications } from '../../services/dashboardService';
import { formCatalog } from '../../services/formCatalog';
import httpClient from '../../services/httpClient';
import { menuPathFor } from '../../config/appRoutes';
import { formatAppDate } from '../../utils/dateTime';
import type { RootState } from '../../store';

export default function AdminDashboard() {
  return <Box data-role-outlet=""><Outlet /></Box>;
}

export function AdminHome() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <AdminHomeForAccount key={actor.id} /> : null;
}

const syncPath = '/integrations/forms/change-sync';

interface ChangeSyncSummary {
  initialized: boolean;
  status: string;
  attention: boolean;
}

interface ProjectSyncSummary {
  total: number;
  enabled: number;
  failed: number;
  lastSuccessAt: string | null;
}

function SectionHeader({ id, title, action }: { id: string; title: string; action?: ReactNode }) {
  return (
    <Stack
      direction="row"
      flexWrap="wrap"
      alignItems="center"
      justifyContent="space-between"
      gap={1}
      px={2}
      py={1.25}
      sx={{ minHeight: 56 }}
    >
      <Typography id={id} component="h2" variant="h6" fontWeight={700}>{title}</Typography>
      {action}
    </Stack>
  );
}

function AdminHomeForAccount() {
  const { text, preferences } = useInterface();
  const overview = useAsyncResource(useCallback((signal: AbortSignal) => analyticsService.getStatsOverview(signal), []));
  const queue = useAsyncResource(loadPendingApplications);
  const returned = useAsyncResource(useCallback(async (signal: AbortSignal) =>
    (await listReferences('returned', 0, 1, signal)).total, []));
  const sync = useAsyncResource(useCallback(async (signal: AbortSignal): Promise<ChangeSyncSummary> => {
    const { data } = await httpClient.get(syncPath, { signal });
    if (typeof data?.initialized !== 'boolean') throw new Error('Invalid sync status');
    const status = String(data.automatic?.status || (data.initialized ? 'healthy' : 'uninitialized'));
    return {
      initialized: data.initialized,
      status,
      attention: status === 'attention_required' || status === 'retrying',
    };
  }, []));
  const reconciliation = useAsyncResource(useCallback(async (signal: AbortSignal) => {
    const { data } = await httpClient.get(syncPath + '/reconciliation', { signal });
    if (data === null) return false;
    if (typeof data?.status !== 'string') throw new Error('Invalid reconciliation status');
    return data.status === 'ready' || data.status === 'stale';
  }, []));
  const projectSync = useAsyncResource(useCallback(async (signal: AbortSignal): Promise<ProjectSyncSummary> => {
    const { data } = await formCatalog.projectSyncStates();
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const list = data.projects || [];
    const lastSuccessAt = list
      .map(item => item.last_success_at)
      .filter((value): value is string => Boolean(value))
      .sort()
      .at(-1) ?? null;
    return {
      total: list.length,
      enabled: list.filter(item => item.auto_sync_enabled).length,
      failed: list.filter(item => item.status === 'failed').length,
      lastSuccessAt,
    };
  }, []));

  const numbers = new Intl.NumberFormat(preferences.language);
  const projectSyncBase = menuPathFor('admin.project-sync');
  const accessBindingsBase = menuPathFor('admin.access-bindings');
  const mappingsPath = `${projectSyncBase}?view=mappings`;
  const historyPath = `${projectSyncBase}?view=history`;
  const reconciliationPath = `${historyPath}#answer-reconciliation`;

  const formatMetric = (value?: number | null) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? numbers.format(value) : '—';

  const totals = [
    { label: text('患者档案', 'Patient records'), value: overview.data?.patientCount, loading: overview.loading, to: menuPathFor('admin.patients') },
    { label: text('医生账号', 'Doctor accounts'), value: overview.data?.doctorCount, loading: overview.loading, to: menuPathFor('admin.doctors') },
    { label: text('已登记设备', 'Registered devices'), value: overview.data?.totalDevices, loading: overview.loading, to: menuPathFor('admin.devices') },
    { label: text('自动同步项目', 'Auto-sync projects'), value: projectSync.data?.enabled, loading: projectSync.loading, to: projectSyncBase },
  ];

  const shortcuts = [
    {
      title: text('同步配置', 'Sync settings'),
      hint: text('项目同步频率、映射与记录', 'Project sync, mappings & runs'),
      to: projectSyncBase,
      Icon: SyncOutlined,
    },
    {
      title: text('接入与绑定', 'Access & bindings'),
      hint: text('审核统一登录与患者绑定', 'SSO requests & account bindings'),
      to: accessBindingsBase,
      Icon: AdminPanelSettingsOutlined,
    },
    {
      title: text('组织机构', 'Organizations'),
      hint: text('机构、科室与成员管理', 'Centers, departments & staff'),
      to: menuPathFor('admin.organizations'),
      Icon: BusinessOutlined,
    },
    {
      title: text('患者记录', 'Patient records'),
      hint: text('查看临床档案与康复进展', 'Clinical files & rehab progress'),
      to: menuPathFor('admin.clinical'),
      Icon: FolderSharedOutlined,
    },
    {
      title: text('问卷填报', 'Form fill tasks'),
      hint: text('管理项目问卷与填报任务', 'Questionnaires & fill tasks'),
      to: menuPathFor('admin.form-fill'),
      Icon: AssignmentOutlined,
    },
    {
      title: text('审计日志', 'Audit logs'),
      hint: text('查看操作审计与安全记录', 'Operations & security logs'),
      to: menuPathFor('admin.audit-logs'),
      Icon: HistoryOutlined,
    },
  ];

  const tasks = [
    {
      label: text('审核接入申请', 'Review access requests'),
      value: queue.data,
      badge: text('待审核', 'Pending'),
      to: accessBindingsBase,
      resource: queue,
    },
    {
      label: text('补充退回的医学材料', 'Revise returned materials'),
      value: returned.data,
      badge: text('已退回', 'Returned'),
      to: `${menuPathFor('content-review')}?status=returned`,
      resource: returned,
    },
    {
      label: text('处理同步异常', 'Resolve sync exception'),
      value: sync.data?.attention ?? false,
      badge: sync.data?.status === 'retrying' ? text('自动重试中', 'Retrying') : text('需人工处理', 'Action needed'),
      to: historyPath,
      resource: sync,
    },
    {
      label: text('核对来源答卷', 'Review source reconciliation'),
      value: reconciliation.data,
      badge: text('待核对', 'Review'),
      to: reconciliationPath,
      resource: reconciliation,
    },
  ];

  const pending = tasks.filter(task => task.value);
  const unavailable = tasks.filter(task => task.resource.error).length;
  const checking = tasks.some(task => task.resource.loading);
  const allClear = !checking && !unavailable && pending.length === 0;
  const refreshing = checking || overview.loading || projectSync.loading;

  const reloadAll = () => {
    tasks.forEach(({ resource }) => resource.reload());
    overview.reload();
    projectSync.reload();
  };

  const statusRows = [
    {
      label: text('问卷变更同步', 'Change sync'),
      value: sync.loading
        ? text('检查中…', 'Checking…')
        : sync.error
          ? text('暂不可用', 'Unavailable')
          : sync.data?.attention
            ? (sync.data.status === 'retrying' ? text('自动重试中', 'Retrying') : text('需人工处理', 'Attention required'))
            : sync.data?.initialized
              ? text('运行正常', 'Healthy')
              : text('未初始化', 'Not initialized'),
      color: (sync.error || sync.data?.attention ? 'warning' : sync.data?.initialized ? 'success' : 'default') as 'warning' | 'success' | 'default',
      to: historyPath,
    },
    {
      label: text('项目自动同步', 'Project auto-sync'),
      value: projectSync.loading
        ? text('检查中…', 'Checking…')
        : projectSync.error
          ? text('暂不可用', 'Unavailable')
          : projectSync.data?.failed
            ? text(`${projectSync.data.failed} 个项目异常`, `${projectSync.data.failed} failed`)
            : text(`已开启 ${projectSync.data?.enabled ?? 0} 个`, `${projectSync.data?.enabled ?? 0} enabled`),
      note: projectSync.data?.lastSuccessAt
        ? text(`最近成功：${formatAppDate(projectSync.data.lastSuccessAt, 'minute')}`, `Last: ${formatAppDate(projectSync.data.lastSuccessAt, 'minute')}`)
        : text('尚无成功记录', 'No successful sync yet'),
      color: (projectSync.error || (projectSync.data?.failed ?? 0) > 0 ? 'warning' : (projectSync.data?.enabled ?? 0) > 0 ? 'success' : 'default') as 'warning' | 'success' | 'default',
      to: projectSyncBase,
    },
    {
      label: text('来源答卷对账', 'Source reconciliation'),
      value: reconciliation.loading
        ? text('检查中…', 'Checking…')
        : reconciliation.error
          ? text('暂不可用', 'Unavailable')
          : reconciliation.data
            ? text('待核对', 'Needs review')
            : text('正常', 'Clear'),
      color: (reconciliation.error || reconciliation.data ? 'warning' : 'success') as 'warning' | 'success' | 'default',
      to: reconciliationPath,
    },
    {
      label: text('接入申请队列', 'Access requests'),
      value: queue.loading
        ? text('检查中…', 'Checking…')
        : queue.error
          ? text('暂不可用', 'Unavailable')
          : (queue.data ?? 0) > 0
            ? text(`${numbers.format(queue.data ?? 0)} 条待审核`, `${numbers.format(queue.data ?? 0)} pending`)
            : text('无待审核', 'Clear'),
      color: (queue.error || (queue.data ?? 0) > 0 ? 'warning' : 'success') as 'warning' | 'success' | 'default',
      to: accessBindingsBase,
    },
  ];

  return (
    <Stack spacing={{ xs: 2, md: 2.5 }}>
      <WorkspaceLead role="admin">
        <Stack direction="row" spacing={1.5} alignItems="center" justifyContent="space-between" flexWrap="wrap" useFlexGap>
          <Box>
            <Typography component="h1" variant="h5" fontWeight={700}>{text('管理工作台', 'Administration workspace')}</Typography>
            <Typography variant="body2" color="text.secondary" role="status" mt={0.5}>
              {checking
                ? text('正在核对业务状态…', 'Checking operations…')
                : unavailable === tasks.length
                  ? text('待办状态暂不可用，请重试。', 'Queue status unavailable. Please retry.')
                  : allClear
                    ? text('一切正常，暂无待处理事项。', 'All clear. No pending items.')
                    : text(
                      `${pending.length} 类事项待处理${unavailable ? ` · ${unavailable} 类待核实` : ''}`,
                      `${pending.length} workstream(s) need attention${unavailable ? ` · ${unavailable} unavailable` : ''}`,
                    )}
            </Typography>
          </Box>
          <Button variant="outlined" startIcon={<Refresh />} disabled={refreshing} onClick={reloadAll}>
            {text('刷新状态', 'Refresh status')}
          </Button>
        </Stack>
      </WorkspaceLead>

      <Paper variant="outlined" component="section" aria-busy={overview.loading || projectSync.loading} aria-labelledby="admin-overview-heading" sx={{ overflow: 'hidden' }}>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(4, minmax(0, 1fr))' } }}>
          <Typography id="admin-overview-heading" sx={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
            {text('系统概览', 'System overview')}
          </Typography>
          {totals.map((metric, idx) => (
            <CardActionArea
              component={Link}
              key={metric.label}
              to={metric.to}
              sx={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                gap: 0.5,
                px: 2.25,
                py: 1.75,
                minHeight: 84,
                borderLeft: { xs: idx % 2 === 1 ? 1 : 0, md: idx > 0 ? 1 : 0 },
                borderTop: { xs: idx >= 2 ? 1 : 0, md: 0 },
                borderColor: 'divider',
                '&:hover': { bgcolor: 'action.hover' },
              }}
            >
              <Typography variant="caption" color="text.secondary">{metric.label}</Typography>
              <Typography variant="h5" color="primary" fontWeight={700} sx={{ fontVariantNumeric: 'tabular-nums' }}>
                {metric.loading ? '…' : formatMetric(metric.value)}
              </Typography>
            </CardActionArea>
          ))}
        </Box>
        {!!overview.error && (
          <Alert severity="warning" sx={{ borderTop: 1, borderColor: 'divider', borderRadius: 0 }}
            action={<Button color="inherit" size="small" onClick={overview.reload}>{text('重试', 'Retry')}</Button>}>
            {text('系统概览暂时无法加载。', 'System overview unavailable.')}
          </Alert>
        )}
      </Paper>

      <Box sx={{ display: 'grid', gap: 2, alignItems: 'stretch', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1.15fr) minmax(0, 1fr)' } }}>
        <Paper variant="outlined" component="section" aria-labelledby="admin-tasks-heading" sx={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <SectionHeader
            id="admin-tasks-heading"
            title={text('待处理事项', 'Needs attention')}
            action={!checking && unavailable < tasks.length && (
              <WorkBrief scope="admin" facts={{ applications: queue.data, returned: returned.data, sync: sync.data?.attention ?? false, answers: reconciliation.data }} />
            )}
          />
          <Divider />
          <Stack spacing={1} sx={{ p: 1.5, flex: 1 }}>
            {checking && (
              <Stack role="status" direction="row" spacing={1.25} alignItems="center" sx={{ px: 1, py: 2 }}>
                <CircularProgress size={18} />
                <Typography variant="body2" color="text.secondary">{text('正在核对 4 类核心待办…', 'Checking core workstreams…')}</Typography>
              </Stack>
            )}

            {allClear && (
              <Stack direction="row" spacing={1.25} alignItems="center" sx={{
                px: 1.5, py: 1.75, borderRadius: 'var(--radius-control)',
                bgcolor: theme => alpha(theme.palette.success.main, 0.08),
              }}>
                <CheckCircleOutline color="success" fontSize="small" />
                <Box>
                  <Typography variant="body2" fontWeight={600} color="success.dark">
                    {text('一切正常，暂无待处理事项', 'All clear. Nothing needs attention.')}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {text('已核对接入申请、退回材料、同步异常与来源答卷。', 'Checked access requests, returned materials, sync exceptions & reconciliation.')}
                  </Typography>
                </Box>
              </Stack>
            )}

            {!checking && tasks.map(({ label: taskLabel, badge, to, value, resource }) => (
              <Box key={to} sx={{ '&:empty': { display: 'none' } }}>
                {Boolean(value) && (
                  <CardActionArea component={Link} to={to} sx={{
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1,
                    p: 1.25, minHeight: 52, borderLeft: 3, borderColor: 'warning.main',
                    borderRadius: 'var(--radius-control)', bgcolor: theme => alpha(theme.palette.warning.main, 0.06),
                    '&:hover': { bgcolor: theme => alpha(theme.palette.warning.main, 0.12) },
                  }}>
                    <Typography variant="body2" fontWeight={600}>{taskLabel}</Typography>
                    <Stack direction="row" spacing={0.75} alignItems="center" flexShrink={0}>
                      <Chip
                        color="warning"
                        size="small"
                        variant={typeof value === 'number' ? 'filled' : 'outlined'}
                        label={typeof value === 'number' ? `${numbers.format(value)} · ${badge}` : badge}
                      />
                      <ArrowForward fontSize="small" color="primary" />
                    </Stack>
                  </CardActionArea>
                )}
                {!!resource.error && (
                  <Alert severity="warning" action={<Button color="inherit" size="small" onClick={resource.reload}>{text('重试', 'Retry')}</Button>}>
                    {taskLabel} · {text('状态暂不可用', 'Status unavailable')}
                  </Alert>
                )}
              </Box>
            ))}

            <Box sx={{ mt: 'auto', pt: 0.5 }}>
              <CardActionArea component={Link} to={mappingsPath} sx={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1,
                px: 1.25, py: 1.25, borderTop: 1, borderColor: 'divider',
                borderRadius: 'var(--radius-control)', '&:hover': { bgcolor: 'action.hover' },
              }}>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="body2" fontWeight={600}>{text('核对项目人员与问卷映射', 'Check project people & mappings')}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {text('进入同步配置查看待关联受试者与未分配负责人。', 'Open sync settings to review pending links and assignments.')}
                  </Typography>
                </Box>
                <ArrowForward fontSize="small" color="primary" aria-hidden />
              </CardActionArea>
            </Box>
          </Stack>
        </Paper>

        <Paper variant="outlined" component="section" aria-labelledby="admin-status-heading" sx={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <SectionHeader id="admin-status-heading" title={text('同步与接入状态', 'Sync & access status')} />
          <Divider />
          <Stack divider={<Divider flexItem />} sx={{ flex: 1 }}>
            {statusRows.map(row => (
              <CardActionArea key={row.label} component={Link} to={row.to} sx={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.5,
                px: 2, py: 1.5, flex: 1, '&:hover': { bgcolor: 'action.hover' },
              }}>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="body2" fontWeight={600}>{row.label}</Typography>
                  {'note' in row && row.note && (
                    <Typography variant="caption" color="text.secondary">{row.note}</Typography>
                  )}
                </Box>
                <Stack direction="row" spacing={0.75} alignItems="center" flexShrink={0}>
                  <Chip size="small" color={row.color} variant="outlined" label={row.value} />
                  <ArrowForward fontSize="small" color="action" aria-hidden />
                </Stack>
              </CardActionArea>
            ))}
          </Stack>
        </Paper>
      </Box>

      <Box component="section" aria-labelledby="admin-shortcuts-heading">
        <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1} mb={1.25}>
          <Typography id="admin-shortcuts-heading" component="h2" variant="h6" fontWeight={700}>
            {text('高频管理入口', 'Quick admin tools')}
          </Typography>
          <Button size="small" component={Link} to="/app/profile" endIcon={<ArrowForward />}>
            {text('全部功能', 'All tools')}
          </Button>
        </Stack>
        <Box sx={{ display: 'grid', gap: 1.25, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(3, minmax(0, 1fr))' } }}>
          {shortcuts.map(({ title, hint, to, Icon }) => (
            <Card variant="outlined" key={to} sx={{ borderRadius: 'var(--radius-panel)', boxShadow: 'none' }}>
              <CardActionArea component={Link} to={to} sx={{
                display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr) auto', gap: 1.25,
                alignItems: 'center', height: '100%', minHeight: 74, p: 1.5,
              }}>
                <Box sx={{
                  display: 'grid', placeItems: 'center', width: 38, height: 38,
                  borderRadius: 'var(--radius-control)', color: 'primary.main',
                  bgcolor: theme => alpha(theme.palette.primary.main, 0.09),
                }}>
                  <Icon fontSize="small" aria-hidden />
                </Box>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="body2" fontWeight={700}>{title}</Typography>
                  <Typography variant="caption" color="text.secondary" noWrap display="block">{hint}</Typography>
                </Box>
                <ArrowForward fontSize="small" color="action" aria-hidden />
              </CardActionArea>
            </Card>
          ))}
        </Box>
      </Box>
    </Stack>
  );
}
