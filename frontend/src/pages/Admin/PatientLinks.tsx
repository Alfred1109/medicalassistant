import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useInterface } from '../../interface/InterfaceProvider';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { formatAppDate } from '../../utils/dateTime';
import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Alert, Box, Button, Chip, CircularProgress, Drawer, MenuItem, Paper, Stack, Switch,
  Tab, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Tabs, TextField, Typography,
} from '@mui/material';
import { formCatalog, formCatalogError } from '../../services/formCatalog';
import { useFormCatalog } from '../../hooks/useFormCatalog';
import type { CatalogCenter, CatalogProject, CatalogSubject, ImportedPerson, ProjectSyncState } from '../../types/formCatalog';
import CatalogPageState from '../../components/Admin/CatalogPageState';
import PatientLinkPanel from '../../components/Admin/PatientLinkPanel';
import FormBindingPanel from '../../components/Admin/FormBindingPanel';
import ProjectPeoplePanel from '../../components/Admin/ProjectPeoplePanel';
import AdminQuestionnaireFlow from '../../components/Admin/AdminQuestionnaireFlow';

import { useFormExit } from '../../hooks/useFormExit';
import { useAdminId } from '../../components/Admin/useAdminScope';

function ProjectSubjectLinksTab({ project, centers, revision, onChanged, onGuard, requestChange }: {
  project: CatalogProject;
  centers: CatalogCenter[];
  revision: number;
  onChanged: () => void;
  onGuard: (guard: { dirty: boolean; busy: boolean }) => void;
  requestChange: (action: () => void) => void;
}) {
  const { text } = useInterface();
  const [rows, setRows] = useState<ImportedPerson[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [active, setActive] = useState<ImportedPerson | null>(null);
  const [localRev, setLocalRev] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    formCatalog.importedPeople(project.project_id, controller.signal, {
      skip: page * 20, limit: 20, search: '', progress: '', kind: 'subject', role: '', order: 'name',
    }).then(({ data }) => {
      if (!controller.signal.aborted) {
        setRows(data.people || []);
        setTotal(data.total ?? 0);
      }
    }).catch(cause => {
      if (!controller.signal.aborted) setError(formCatalogError(cause, '无法读取本项目受试者列表。'));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [project.project_id, page, revision, localRev]);

  const centerName = (id?: number | null) =>
    id ? (centers.find(c => c.center_id === id)?.name || centers.find(c => c.center_id === id)?.center_code || `中心 #${id}`) : '未提供中心';

  const activeCenter = active ? (centers.find(c => c.center_id === active.center_id && c.project_id === project.project_id) || null) : null;
  const activeSubject: CatalogSubject | null = active && active.subject_id && active.center_id ? {
    subject_id: active.subject_id,
    project_id: project.project_id,
    center_id: active.center_id,
    display_name: active.name,
    code: active.subject_code || '',
    status: '导入记录',
  } : null;

  const closeDrawer = () => requestChange(() => {
    setActive(null);
    onGuard({ dirty: false, busy: false });
  });

  return (
    <>
      <Paper variant="outlined" sx={{ p: { xs: 2, md: 3 }, mb: 3 }}>
        <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1} sx={{ mb: 1.5 }}>
          <Box>
            <Typography variant="h6">{text('本项目受试者列表', 'Project subjects')}</Typography>
            <Typography variant="body2" color="text.secondary">
              {text('直接查看项目下所有受试者及关联状态，点击行尾「核实关联」即可完成与本系统康复患者的绑定。',
                'View all project subjects and their link status; click Verify link on any row to bind a local patient.')}
            </Typography>
          </Box>
          <Button size="small" disabled={loading} onClick={() => setLocalRev(r => r + 1)}>{text('刷新', 'Refresh')}</Button>
        </Stack>

        {error && <Alert severity="error" sx={{ mb: 1.5 }}>{error}</Alert>}
        {loading && <CircularProgress size={20} sx={{ my: 1 }} />}
        {!loading && !error && rows.length === 0 && (
          <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
            {text('尚未同步到本项目受试者，请点击上方「立即同步」拉取。', 'No subjects synced yet. Click Sync now above.')}
          </Typography>
        )}

        {rows.length > 0 && (
          <TableContainer sx={{ overflowX: 'auto' }}>
            <Table size="small" sx={{ minWidth: 560 }}>
              <TableHead><TableRow>
                <TableCell>{text('受试者', 'Subject')}</TableCell>
                <TableCell>{text('所属中心', 'Center')}</TableCell>
                <TableCell>{text('关联状态', 'Status')}</TableCell>
                <TableCell align="right">{text('操作', 'Action')}</TableCell>
              </TableRow></TableHead>
              <TableBody>
                {rows.map(person => (
                  <TableRow key={person.id}>
                    <TableCell>
                      <Typography fontWeight={600}>{person.name || text('姓名待核实', 'Unnamed')}</Typography>
                      <Typography variant="caption" color="text.secondary">{person.subject_code || `受试者 #${person.subject_id ?? '—'}`}</Typography>
                    </TableCell>
                    <TableCell>{centerName(person.center_id)}</TableCell>
                    <TableCell>
                      <Chip size="small"
                        color={person.link_state === 'linked' ? 'success' : person.link_state === 'pending' ? 'warning' : 'default'}
                        label={person.link_state === 'linked' ? text('已关联', 'Linked') : person.link_state === 'pending' ? text('待关联', 'Pending') : text('资料待补', 'Incomplete')} />
                    </TableCell>
                    <TableCell align="right">
                      {person.subject_id && person.center_id && (
                        <Button size="small" variant={person.link_state === 'linked' ? 'outlined' : 'contained'} onClick={() => setActive(person)}>
                          {person.link_state === 'linked' ? text('查看 / 追加', 'Manage') : text('核实关联', 'Verify link')}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}

        {total > 20 && (
          <Box sx={{ mt: 1.5, display: 'flex', alignItems: 'center', gap: 1 }}>
            <Button size="small" disabled={page === 0 || loading} onClick={() => setPage(p => p - 1)}>{text('上一页', 'Previous')}</Button>
            <Typography variant="body2">{text(`第 ${page + 1} 页，共 ${total} 人`, `Page ${page + 1} · ${total} total`)}</Typography>
            <Button size="small" disabled={(page + 1) * 20 >= total || loading} onClick={() => setPage(p => p + 1)}>{text('下一页', 'Next')}</Button>
          </Box>
        )}
      </Paper>

      <Drawer anchor="right" open={Boolean(active)} onClose={closeDrawer}
        PaperProps={{ role: 'dialog', 'aria-label': '核实患者关联', sx: { width: { xs: '100%', sm: 580 }, maxWidth: '100%', overflowWrap: 'anywhere' } }}>
        <Box sx={{ p: 2, position: 'sticky', top: 0, zIndex: 2, bgcolor: 'background.paper', borderBottom: 1, borderColor: 'divider' }}>
          <Button size="small" onClick={closeDrawer}>{text('← 返回列表', '← Back to list')}</Button>
          <Typography variant="subtitle1" fontWeight={700}>{active?.name} · {active?.subject_code}</Typography>
          <Typography variant="body2" color="text.secondary">{project.name} · {centerName(active?.center_id)}</Typography>
        </Box>
        {active && activeSubject && activeCenter && (
          <Box key={active.id} sx={{ p: 2 }}>
            <PatientLinkPanel
              project={project}
              center={activeCenter}
              subject={activeSubject}
              suggested={active}
              requestChange={requestChange}
              onGuard={onGuard}
              onChanged={() => { setLocalRev(r => r + 1); onChanged(); }}
            />
          </Box>
        )}
      </Drawer>
    </>
  );
}

export default function PatientLinks({ embedded = false }: { embedded?: boolean } = {}) {
  const actor = useAdminId();
  return actor ? <SourceWorkspace key={actor} embedded={embedded} /> : null;
}

function parseTab(value: string | null): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 3 ? parsed : 0;
}

function SourceWorkspace({ embedded = false }: { embedded?: boolean }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [guard, setGuard] = useState({ dirty: false, busy: false });
  const exit = useFormExit(guard.dirty, guard.busy, () => {});
  const panelGuard = { onGuard: setGuard, requestChange: exit.requestChange };
  const { label: uiLabel, text } = useInterface();

  const initialProjectId = Number(searchParams.get('project')) || 0;
  const [projectId, setProjectId] = useState(initialProjectId > 0 ? initialProjectId : 0);
  const [centerId, setCenterId] = useState(0);
  const [revision, setRevision] = useState(0);
  const [formsRevision, setFormsRevision] = useState(0);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncNotice, setSyncNotice] = useState('');
  const [syncError, setSyncError] = useState('');
  const [syncState, setSyncState] = useState<ProjectSyncState | null>(null);
  const [syncedProjects, setSyncedProjects] = useState<ProjectSyncState[]>([]);
  const [subjectPage, setSubjectPage] = useState(0);
  const [subjectId, setSubjectId] = useState(0);
  const [tab, setTab] = useState(() => parseTab(searchParams.get('tab')));

  const updateUrl = useCallback((nextProjectId: number, nextTab: number) => {
    const params = new URLSearchParams(searchParams);
    if (nextProjectId > 0) params.set('project', String(nextProjectId));
    else params.delete('project');
    if (nextTab > 0) params.set('tab', String(nextTab));
    else params.delete('tab');
    setSearchParams(params, { replace: true });
  }, [searchParams, setSearchParams]);

  const changeSelection = (value: string, change: (id: number) => void) => {
    const id = Number(value);
    exit.requestChange(() => change(id));
  };

  const runs = useAsyncResource(useCallback(async (signal: AbortSignal) => {
    const { data } = await formCatalog.projectRuns(projectId, signal);
    return data.runs.filter(run => run.project_id === projectId);
  }, [projectId]), !!projectId);

  const projectLoader = useCallback((cursor: string | undefined, signal: AbortSignal) => formCatalog.projects({ cursor }, signal), []);
  const projects = useFormCatalog<CatalogProject>('projects', projectLoader);
  const centerLoader = useCallback((cursor: string | undefined, signal: AbortSignal) => formCatalog.centers(projectId, { cursor, limit: 200 }, signal), [projectId]);
  const centers = useFormCatalog<CatalogCenter>(`centers:${projectId}`, projectId ? centerLoader : null);
  const subjectLoader = useCallback((cursor: string | undefined, signal: AbortSignal) => formCatalog.subjects(projectId, centerId, { cursor, limit: 20, include_names: true }, signal), [projectId, centerId]);
  const subjects = useFormCatalog<CatalogSubject>(`subjects:${projectId}:${centerId}`, projectId && centerId ? subjectLoader : null);
  const project = projects.items.find(item => item.project_id === projectId) || null;
  const options = subjects.items.filter(item => item.project_id === projectId && item.center_id === centerId);
  const subject = options.find(item => item.subject_id === subjectId) || null;

  useEffect(() => {
    const controller = new AbortController();
    formCatalog.projectSyncStates(controller.signal)
      .then(({ data }) => { if (!controller.signal.aborted) setSyncedProjects(data.projects || []); })
      .catch(() => { /* optional entry list */ });
    return () => controller.abort();
  }, [formsRevision]);

  useEffect(() => {
    setSyncState(null);
    setSyncError('');
    setSyncNotice('');
    if (!projectId) return;
    const controller = new AbortController();
    formCatalog.projectSyncState(projectId, controller.signal)
      .then(({ data }) => { if (!controller.signal.aborted) setSyncState(data); })
      .catch(() => { /* optional summary bar */ });
    return () => controller.abort();
  }, [projectId, formsRevision]);

  const handleSyncNow = async () => {
    if (!project || syncBusy) return;
    setSyncBusy(true);
    setSyncError('');
    setSyncNotice('');
    try {
      const { data } = await formCatalog.triggerProjectSync(project.project_id, {
        project_name: project.name,
      });
      setSyncState(data.state);
      setRevision(r => r + 1);
      setFormsRevision(r => r + 1);
      runs.reload();
      setSyncNotice(text(
        `同步完成：人员新增 ${data.people?.created ?? 0}、已存在 ${data.people?.existing ?? 0}；问卷共 ${data.forms?.total ?? 0} 份（新增 ${data.forms?.new ?? 0}，变更 ${data.forms?.updated ?? 0}）。`,
        `Sync completed: ${data.people?.created ?? 0} new / ${data.people?.existing ?? 0} existing people; ${data.forms?.total ?? 0} forms (${data.forms?.new ?? 0} new, ${data.forms?.updated ?? 0} updated).`,
      ));
    } catch (cause) {
      setSyncError(formCatalogError(cause, text('项目同步失败，请稍后重试。', 'Project sync failed. Try again later.')));
      runs.reload();
    } finally {
      setSyncBusy(false);
    }
  };

  const handleToggleAutoSync = async (enabled: boolean) => {
    if (!project || syncBusy) return;
    setSyncError('');
    setSyncNotice('');
    try {
      const { data } = await formCatalog.updateProjectSync(project.project_id, {
        auto_sync_enabled: enabled,
        project_name: project.name,
      });
      setSyncState(data);
      setSyncNotice(enabled
        ? text(`已开启自动同步（每 ${Math.round(data.interval_seconds / 60)} 分钟检查一次）。`, `Auto sync enabled (every ${Math.round(data.interval_seconds / 60)} min).`)
        : text('已关闭自动同步。', 'Auto sync disabled.'));
    } catch (cause) {
      setSyncError(formCatalogError(cause, text('更新自动同步开关失败。', 'Failed to update auto sync setting.')));
    }
  };

  const visible = options.slice(subjectPage * 20, subjectPage * 20 + 20);
  if (subject && !visible.includes(subject)) visible.unshift(subject);

  return <Box>
    {exit.prompt}
    {!embedded && (
      <WorkspaceHeading mb={1} title={uiLabel('患者与问卷来源')}>
        <AdminQuestionnaireFlow compact />
      </WorkspaceHeading>
    )}
    {project ? (
      <Paper variant="outlined" sx={{ px: 2, py: 1.25, mb: 1.5 }}>
        <Stack direction="row" flexWrap="wrap" alignItems="center" justifyContent="space-between" gap={1.5}>
          <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap" sx={{ flex: 1, minWidth: 220 }}>
            <Button size="small" onClick={() => exit.requestChange(() => {
              setSubjectPage(0); setProjectId(0); setCenterId(0); setSubjectId(0);
              updateUrl(0, 0);
            })}>{text('← 返回项目列表', '← Back to projects')}</Button>
            <Typography fontWeight={700}>{project.name} #{project.project_id}</Typography>
            {syncState && <Chip size="small"
              label={syncState.status === 'succeeded' ? text('同步正常', 'Healthy') : syncState.status === 'failed' ? text('同步异常', 'Failed') : syncState.status === 'running' ? text('同步中', 'Running') : text('待同步', 'Idle')}
              color={syncState.status === 'succeeded' ? 'success' : syncState.status === 'failed' ? 'error' : 'default'} />}
            <Typography variant="caption" color="text.secondary">
              {text('人员', 'People')}: {syncState?.last_people_sync_at ? formatAppDate(syncState.last_people_sync_at, 'minute') : (runs.data?.length ? formatAppDate(runs.data[0].finished_at, 'minute') : text('未同步', 'Not synced'))}
              {' · '}
              {text('问卷', 'Forms')}: {syncState?.last_forms_sync_at ? `${formatAppDate(syncState.last_forms_sync_at, 'minute')} (${syncState.last_forms_result?.total ?? 0})` : text('未同步', 'Not synced')}
            </Typography>
          </Stack>
          <Stack direction="row" alignItems="center" gap={1}>
            <Typography variant="body2">{text('自动同步', 'Auto')}</Typography>
            <Switch size="small" checked={Boolean(syncState?.auto_sync_enabled)} disabled={!syncState || syncBusy}
              inputProps={{ 'aria-label': text('开启或关闭项目自动同步', 'Toggle project auto sync') }}
              onChange={(_, checked) => void handleToggleAutoSync(checked)} />
            <Button size="small" variant="contained" disabled={syncBusy} onClick={() => void handleSyncNow()}>
              {syncBusy ? text('同步中…', 'Syncing…') : text('立即同步', 'Sync now')}
            </Button>
          </Stack>
        </Stack>
      </Paper>
    ) : (
      <Paper variant="outlined" sx={{ px: 1.5, py: 1.25, mb: 1.5 }}>
        <TextField size="small" select fullWidth label={uiLabel('直接选择来源项目')} value="" onChange={event => {
          changeSelection(event.target.value, id => {
            setSubjectPage(0); setProjectId(id); setCenterId(0); setSubjectId(0);
            updateUrl(id, tab);
          });
        }} disabled={projects.loading}>
          <MenuItem value="" disabled>{uiLabel('请选择项目')}</MenuItem>
          {projects.items.map(item => <MenuItem sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }} key={item.project_id} value={item.project_id}>{item.name} {uiLabel('· 项目 #')}{item.project_id}</MenuItem>)}
        </TextField>
        {(projects.loading || projects.error || projects.more) && <CatalogPageState {...projects} />}
        {!projects.loading && !projects.error && projects.items.length === 0 && <Typography variant="body2" sx={{ mt: 1 }}>{uiLabel('当前没有可访问的项目。请先在问卷平台配置明确的项目授权。')}</Typography>}
      </Paper>
    )}

    {syncError && <Alert severity="error" sx={{ mb: 1.5 }} onClose={() => setSyncError('')}>{syncError}</Alert>}
    {syncNotice && <Alert severity="success" sx={{ mb: 1.5 }} onClose={() => setSyncNotice('')}>{syncNotice}</Alert>}

    {!project && !projects.loading && (
      <Paper variant="outlined" sx={{ p: 2.5, mb: 1.5 }}>
        <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1} sx={{ mb: 1.5 }}>
          <Box>
            <Typography variant="subtitle1" fontWeight={700}>{text('已同步的项目', 'Synced projects')}</Typography>
            <Typography variant="body2" color="text.secondary">
              {text('先在「同步记录」配置并同步需要接入的项目，再点击下方项目进入人员映射、患者关联与问卷用途管理。',
                'Configure and sync projects in Sync history first, then select a project below to manage mappings.')}
            </Typography>
          </Box>
          <Button size="small" variant="outlined" component={Link} to="/app/admin/project-sync">
            {text('前往项目同步配置', 'Open sync configuration')}
          </Button>
        </Stack>
        {syncedProjects.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            {text('暂无已同步项目。你可以点击右上角「前往项目同步配置」选择并同步项目，或在上方下拉框直接选择。',
              'No synced projects yet. Open Sync configuration to sync a project, or select one from the dropdown above.')}
          </Typography>
        ) : (
          <Stack spacing={1}>
            {syncedProjects.map(item => (
              <Paper key={item.project_id} variant="outlined" sx={{ p: 1.5, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5 }}>
                <Box sx={{ flex: 1, minWidth: 200 }}>
                  <Stack direction="row" alignItems="center" spacing={1} flexWrap="wrap" useFlexGap>
                    <Typography fontWeight={600}>{item.project_name || text('项目', 'Project')} #{item.project_id}</Typography>
                    <Chip size="small"
                      label={item.status === 'succeeded' ? text('同步正常', 'Healthy') : item.status === 'failed' ? text('同步异常', 'Failed') : text('待同步', 'Idle')}
                      color={item.status === 'succeeded' ? 'success' : item.status === 'failed' ? 'error' : 'default'} />
                    {item.auto_sync_enabled && <Chip size="small" variant="outlined" color="primary" label={text('自动同步中', 'Auto sync')} />}
                  </Stack>
                  <Typography variant="caption" color="text.secondary">
                    {text('人员', 'People')}: {item.last_people_sync_at ? formatAppDate(item.last_people_sync_at, 'minute') : '—'}
                    {' · '}
                    {text('问卷', 'Forms')}: {item.last_forms_sync_at ? `${formatAppDate(item.last_forms_sync_at, 'minute')} (${item.last_forms_result?.total ?? 0})` : '—'}
                  </Typography>
                </Box>
                <Button size="small" variant="contained" onClick={() => {
                  setSubjectPage(0); setProjectId(item.project_id); setCenterId(0); setSubjectId(0);
                  updateUrl(item.project_id, tab);
                }}>{text('进入管理', 'Open')}</Button>
              </Paper>
            ))}
          </Stack>
        )}
      </Paper>
    )}

    <Box hidden={!project}>
      <Tabs aria-label={text('项目工作区', 'Project workspace')} value={tab} onChange={(_, next: number) => exit.requestChange(() => {
        setGuard({ dirty: false, busy: false });
        setTab(next);
        updateUrl(projectId, next);
      })} sx={{ mb: 1.5, '& .MuiTab-root': { minWidth: { xs: 'auto', sm: 96 }, px: { xs: 1.25, sm: 1.5 } } }} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile>
        <Tab label={uiLabel('项目人员')} />
        <Tab label={uiLabel('患者关联')} />
        <Tab label={uiLabel('问卷用途')} />
        <Tab label={uiLabel('同步记录')} />
      </Tabs>
      <Box hidden={tab !== 0}>
        {(centers.more || centers.error) && <CatalogPageState {...centers} />}
        <ProjectPeoplePanel {...panelGuard} key={projectId} project={project} centers={centers.items}
          revision={revision} centerState={centers} onImported={runs.reload} />
      </Box>
      {tab === 1 && project && (
        <ProjectSubjectLinksTab
          project={project}
          centers={centers.items}
          revision={revision}
          onChanged={() => setRevision(r => r + 1)}
          onGuard={setGuard}
          requestChange={exit.requestChange}
        />
      )}
      {tab === 2 && <FormBindingPanel {...panelGuard} key={projectId} project={project} syncRevision={formsRevision} />}
      {tab === 3 && (project ? <Paper variant="outlined" sx={{ p: 2 }}>
        <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1} sx={{ mb: 1 }}>
          <Box>
            <Typography variant="h6">{text('项目导入与同步记录', 'Project sync history')}</Typography>
            <Typography variant="body2" color="text.secondary">{text('来源', 'Source')}: {project.source.system} · {project.source.environment} · {text('最近 50 次', 'Latest 50')}</Typography>
          </Box>
          <Stack direction="row" gap={1}>
            <Button size="small" onClick={runs.reload}>{text('刷新记录', 'Refresh')}</Button>
            <Button size="small" variant="outlined" component={Link} to="/app/admin/integration-runs">{text('前往完整同步记录', 'Open full sync history')}</Button>
          </Stack>
        </Stack>
        {!!runs.error && <Typography role="alert" color="error.main">{text('无法读取导入记录，请重试。', 'Could not load sync history. Try again.')}</Typography>}
        {runs.loading && <Typography>{text('正在读取…', 'Loading…')}</Typography>}
        {!runs.loading && runs.data?.length === 0 && <Typography color="text.secondary">{text('暂无导入记录。', 'No sync records yet.')}</Typography>}
        {runs.data?.map(run => <Box key={run.id} sx={{ borderTop: 1, borderColor: 'divider', py: 1 }}>
          <Stack direction="row" alignItems="center" spacing={1}>
            <Typography fontWeight={600}>{formatAppDate(run.finished_at, 'minute')}</Typography>
            <Chip size="small" variant="outlined" label={run.kind === 'forms_sync' ? text('问卷同步', 'Forms sync') : text('人员导入', 'People import')} />
            <Chip size="small" label={run.status === 'succeeded' ? text('成功', 'Succeeded') : text('失败', 'Failed')}
              color={run.status === 'succeeded' ? 'success' : 'error'} />
          </Stack>
          <Typography variant="body2" color="text.secondary">
            {run.status === 'succeeded'
              ? (run.kind === 'forms_sync'
                ? `${text('新增', 'New')} ${run.created ?? 0}，${text('已有', 'Existing')} ${run.existing ?? 0}${run.message ? ` · ${run.message}` : ''}`
                : `${text('新增', 'New')} ${run.created ?? 0} ${text('人', '')}，${text('已有', 'Existing')} ${run.existing ?? 0} ${text('人', '')}`)
              : `${run.message || run.error_code || text('原因待核实', 'Reason unknown')} · ${text('请在同步记录页核对并重试', 'Check and retry on Sync history')}`}
          </Typography>
        </Box>)}
      </Paper> : <Typography>{text('请先选择来源项目。', 'Please select a source project first.')}</Typography>)}
    </Box>
  </Box>;
}
