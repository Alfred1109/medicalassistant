import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Alert, Box, Button, Chip, CircularProgress, MenuItem, Paper, Stack, Switch, Tab, Tabs, TextField, Typography,
} from '@mui/material';
import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useInterface } from '../../interface/InterfaceProvider';
import { formCatalog, formCatalogError } from '../../services/formCatalog';
import type { CatalogProject, ProjectSyncState } from '../../types/formCatalog';
import { formatAppDate } from '../../utils/dateTime';
import PatientLinks from './PatientLinks';
import IntegrationRuns from './IntegrationRuns';

const INTERVAL_OPTIONS = [
  { value: 60, zh: '每 1 分钟', en: 'Every 1 min' },
  { value: 300, zh: '每 5 分钟', en: 'Every 5 min' },
  { value: 600, zh: '每 10 分钟', en: 'Every 10 min' },
  { value: 1800, zh: '每 30 分钟', en: 'Every 30 min' },
  { value: 3600, zh: '每 1 小时', en: 'Every 1 hour' },
];

type SyncView = 'projects' | 'mappings' | 'history';

function parseView(value: string | null): SyncView {
  if (value === 'mappings' || value === 'history') return value;
  return 'projects';
}

export default function ProjectSyncConfig() {
  const { text } = useInterface();
  const [searchParams, setSearchParams] = useSearchParams();
  const view = parseView(searchParams.get('view'));

  const setView = (next: SyncView, projectId?: number) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'projects') params.delete('view');
    else params.set('view', next);
    if (projectId && projectId > 0) params.set('project', String(projectId));
    setSearchParams(params, { replace: true });
  };

  const [projects, setProjects] = useState<CatalogProject[]>([]);
  const [states, setStates] = useState<ProjectSyncState[]>([]);
  const [loading, setLoading] = useState(true);
  const [catalogError, setCatalogError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [syncingId, setSyncingId] = useState<number | null>(null);
  const [savingId, setSavingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [statesRes, projectsRes] = await Promise.all([
        formCatalog.projectSyncStates().catch(() => ({ data: { projects: [] as ProjectSyncState[] } })),
        formCatalog.projects({ limit: 200 })
          .then(res => ({ items: res.data.data || [], err: '' }))
          .catch(() => ({ items: [] as CatalogProject[], err: text('无法读取上游获授权项目列表，当前仅展示已记录项目。', 'Could not load authorized upstream projects.') })),
      ]);
      setStates(statesRes.data.projects || []);
      setProjects(projectsRes.items);
      setCatalogError(projectsRes.err);
    } catch (cause) {
      setError(formCatalogError(cause, text('加载同步配置失败。', 'Failed to load sync configuration.')));
    } finally {
      setLoading(false);
    }
  }, [text]);

  useEffect(() => { void load(); }, [load]);

  const stateById = new Map(states.map(item => [item.project_id, item]));
  const merged: ProjectSyncState[] = projects.map(proj => {
    const existing = stateById.get(proj.project_id);
    if (existing) return { ...existing, project_name: existing.project_name || proj.name };
    return {
      source_origin: '',
      project_id: proj.project_id,
      project_name: proj.name,
      auto_sync_enabled: false,
      interval_seconds: 300,
      status: 'idle',
      last_attempt_at: null,
      last_success_at: null,
      last_people_sync_at: null,
      last_forms_sync_at: null,
      last_people_result: null,
      last_forms_result: null,
      last_error_code: null,
      last_error_message: '',
      consecutive_failures: 0,
      next_attempt_at: null,
      scheduler_enabled: true,
    };
  });
  for (const state of states) {
    if (!merged.some(item => item.project_id === state.project_id)) {
      merged.push(state);
    }
  }
  merged.sort((a, b) => a.project_id - b.project_id);

  const upsertState = (next: ProjectSyncState) => {
    setStates(current => {
      const exists = current.some(item => item.project_id === next.project_id);
      return exists ? current.map(item => item.project_id === next.project_id ? next : item) : [...current, next];
    });
  };

  const handleSave = async (item: ProjectSyncState, patch: { auto_sync_enabled?: boolean; interval_seconds?: number }) => {
    setSavingId(item.project_id);
    setError('');
    setNotice('');
    const enabled = patch.auto_sync_enabled ?? item.auto_sync_enabled;
    const interval = patch.interval_seconds ?? item.interval_seconds;
    try {
      const { data } = await formCatalog.updateProjectSync(item.project_id, {
        auto_sync_enabled: enabled,
        interval_seconds: interval,
        project_name: item.project_name || undefined,
      });
      upsertState(data);
      setNotice(enabled
        ? text(`已保存项目 #${item.project_id} 配置：开启自动同步（每 ${Math.round(data.interval_seconds / 60)} 分钟）。`, `Saved auto sync for project #${item.project_id}.`)
        : text(`已关闭项目 #${item.project_id} 的自动同步。`, `Disabled auto sync for project #${item.project_id}.`));
    } catch (cause) {
      setError(formCatalogError(cause, text('保存同步配置失败。', 'Failed to save configuration.')));
    } finally {
      setSavingId(null);
    }
  };

  const handleSyncNow = async (item: ProjectSyncState) => {
    if (syncingId !== null) return;
    setSyncingId(item.project_id);
    setError('');
    setNotice('');
    try {
      const { data } = await formCatalog.triggerProjectSync(item.project_id, {
        project_name: item.project_name || undefined,
      });
      upsertState(data.state);
      setNotice(text(
        `项目 #${item.project_id} 同步完成：人员新增 ${data.people?.created ?? 0}、已存在 ${data.people?.existing ?? 0}；问卷共 ${data.forms?.total ?? 0} 份（新增 ${data.forms?.new ?? 0}，变更 ${data.forms?.updated ?? 0}）。`,
        `Project #${item.project_id} synced: ${data.people?.created ?? 0} new / ${data.people?.existing ?? 0} existing people; ${data.forms?.total ?? 0} forms.`,
      ));
    } catch (cause) {
      setError(formCatalogError(cause, text('立即同步失败，请稍后重试。', 'Sync failed. Try again later.')));
    } finally {
      setSyncingId(null);
    }
  };

  const enabledCount = merged.filter(item => item.auto_sync_enabled).length;
  const syncedCount = merged.filter(item => item.last_success_at).length;

  return (
    <Box>
      <WorkspaceHeading mb={0.5} title={text('同步配置', 'Sync settings')} />
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
        {text(
          '统一管理问卷平台项目接入：① 配置同步项目与频率 → ② 管理人员与问卷映射 → ③ 查看同步记录与运维状态。',
          'Unified questionnaire integration: (1) project sync settings → (2) people & form mappings → (3) sync history & ops.',
        )}
      </Typography>

      <Tabs
        value={view}
        onChange={(_, next: SyncView) => setView(next)}
        sx={{ mb: 2, borderBottom: 1, borderColor: 'divider' }}
      >
        <Tab value="projects" label={text('项目同步', 'Project sync')} />
        <Tab value="mappings" label={text('人员与问卷映射', 'Mappings')} />
        <Tab value="history" label={text('同步记录', 'Sync history')} />
      </Tabs>

      {view === 'projects' && (
        <Box>
          <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mb: 2 }}>
            <Chip size="small" variant="outlined" label={text(`可访问项目 ${merged.length} 个`, `${merged.length} projects`)} />
            <Chip size="small" variant="outlined" color={syncedCount > 0 ? 'success' : 'default'} label={text(`已同步 ${syncedCount} 个`, `${syncedCount} synced`)} />
            <Chip size="small" variant="outlined" color={enabledCount > 0 ? 'primary' : 'default'} label={text(`自动同步中 ${enabledCount} 个`, `${enabledCount} auto-sync`)} />
          </Stack>

          {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>{error}</Alert>}
          {notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice('')}>{notice}</Alert>}
          {catalogError && <Alert severity="warning" sx={{ mb: 2 }}>{catalogError}</Alert>}

          <Paper variant="outlined" sx={{ p: 2 }}>
            <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1} sx={{ mb: 1.5 }} flexWrap="wrap" useFlexGap>
              <Typography component="h2" variant="h6">{text('可同步的问卷平台项目', 'Authorized upstream projects')}</Typography>
              <Button size="small" disabled={loading} onClick={() => void load()}>{text('刷新项目列表', 'Refresh')}</Button>
            </Stack>

            {loading && (
              <Stack direction="row" alignItems="center" spacing={1} sx={{ py: 2 }}>
                <CircularProgress size={18} />
                <Typography variant="body2">{text('正在读取项目列表…', 'Loading projects…')}</Typography>
              </Stack>
            )}

            {!loading && merged.length === 0 && (
              <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
                {text('当前没有获授权的项目。请先在问卷平台将项目授权给本系统。', 'No authorized source projects found.')}
              </Typography>
            )}

            <Stack spacing={1.5}>
              {merged.map(item => (
                <Paper key={item.project_id} variant="outlined" sx={{ p: 1.75 }}>
                  <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} alignItems={{ xs: 'stretch', md: 'center' }} justifyContent="space-between">
                    <Box sx={{ flex: 1, minWidth: 220 }}>
                      <Stack direction="row" alignItems="center" spacing={1} flexWrap="wrap" useFlexGap>
                        <Typography fontWeight={700}>{item.project_name || text('项目', 'Project')} #{item.project_id}</Typography>
                        <Chip size="small"
                          label={item.status === 'succeeded' ? text('同步正常', 'Healthy') : item.status === 'failed' ? text('同步异常', 'Failed') : item.status === 'running' ? text('同步中', 'Running') : text('未同步', 'Not synced')}
                          color={item.status === 'succeeded' ? 'success' : item.status === 'failed' ? 'error' : 'default'} />
                        {!item.scheduler_enabled && item.auto_sync_enabled && (
                          <Chip size="small" variant="outlined" color="warning" label={text('后台定时器未开启', 'Scheduler disabled')} />
                        )}
                      </Stack>
                      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                        {text('人员', 'People')}: {item.last_people_sync_at ? formatAppDate(item.last_people_sync_at, 'minute') : text('未同步', 'Never')}
                        {item.last_people_result ? ` (+${item.last_people_result.created}/${item.last_people_result.existing})` : ''}
                        {' · '}
                        {text('问卷', 'Forms')}: {item.last_forms_sync_at ? formatAppDate(item.last_forms_sync_at, 'minute') : text('未同步', 'Never')}
                        {item.last_forms_result ? ` (${item.last_forms_result.total})` : ''}
                      </Typography>
                      {item.status === 'failed' && item.last_error_code && (
                        <Typography variant="caption" color="error.main">{item.last_error_message || item.last_error_code}</Typography>
                      )}
                    </Box>

                    <Stack direction="row" alignItems="center" spacing={1} flexWrap="wrap" useFlexGap>
                      <TextField select size="small" label={text('同步频率', 'Interval')} value={item.interval_seconds || 300}
                        disabled={savingId === item.project_id}
                        sx={{ minWidth: 120 }}
                        onChange={e => void handleSave(item, { interval_seconds: Number(e.target.value) })}>
                        {INTERVAL_OPTIONS.map(opt => (
                          <MenuItem key={opt.value} value={opt.value}>{text(opt.zh, opt.en)}</MenuItem>
                        ))}
                      </TextField>
                      <Stack direction="row" alignItems="center" spacing={0.25}>
                        <Typography variant="body2">{text('自动', 'Auto')}</Typography>
                        <Switch size="small" checked={item.auto_sync_enabled} disabled={savingId === item.project_id}
                          inputProps={{ 'aria-label': `${text('自动同步项目', 'Auto sync project')} ${item.project_id}` }}
                          onChange={(_, checked) => void handleSave(item, { auto_sync_enabled: checked })} />
                      </Stack>
                      <Button size="small" variant="contained" disabled={syncingId !== null} onClick={() => void handleSyncNow(item)}>
                        {syncingId === item.project_id ? text('同步中…', 'Syncing…') : text('立即同步', 'Sync now')}
                      </Button>
                      <Button size="small" variant="outlined" onClick={() => setView('mappings', item.project_id)}>
                        {text('管理映射', 'Manage mappings')}
                      </Button>
                    </Stack>
                  </Stack>
                </Paper>
              ))}
            </Stack>
          </Paper>
        </Box>
      )}

      {view === 'mappings' && <PatientLinks embedded />}
      {view === 'history' && <IntegrationRuns embedded />}
    </Box>
  );
}
