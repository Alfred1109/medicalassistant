import { useInterface } from '../../interface/InterfaceProvider';
import { useCallback, useMemo, useState } from 'react';
import { Box, Button, MenuItem, Paper, Tab, Tabs, TextField, Typography } from '@mui/material';
import { formCatalog } from '../../services/formCatalog';
import { useFormCatalog } from '../../hooks/useFormCatalog';
import type { CatalogCenter, CatalogProject, ImportedPerson, CatalogSubject } from '../../types/formCatalog';
import CatalogPageState from '../../components/Admin/CatalogPageState';
import PatientLinkPanel from '../../components/Admin/PatientLinkPanel';
import FormBindingPanel from '../../components/Admin/FormBindingPanel';
import ProjectPeoplePanel from '../../components/Admin/ProjectPeoplePanel';
import AdminQuestionnaireFlow from '../../components/Admin/AdminQuestionnaireFlow';

import { useFormExit } from '../../hooks/useFormExit';
import { useAdminId } from '../../components/Admin/useAdminScope';

export default function PatientLinks() {
  const actor = useAdminId();
  return actor ? <SourceWorkspace key={actor} /> : null;
}

function SourceWorkspace() {
  const [guard, setGuard] = useState({ dirty: false, busy: false });
  const exit = useFormExit(guard.dirty, guard.busy, () => {});
  const panelGuard = { onGuard: setGuard, requestChange: exit.requestChange };
  const changeSelection = (value: string, change: (id: number) => void) => {
    const id = Number(value);
    exit.requestChange(() => change(id));
  };
  const { label: uiLabel } = useInterface();
  const [projectId, setProjectId] = useState(0);
  const [centerId, setCenterId] = useState(0);
  const [review, setReview] = useState<ImportedPerson | null>(null);
  const [subjectPage, setSubjectPage] = useState(0);
  const [subjectId, setSubjectId] = useState(0);
  const [tab, setTab] = useState(0);
  const projectLoader = useCallback((cursor: string | undefined, signal: AbortSignal) => formCatalog.projects({ cursor }, signal), []);
  const projects = useFormCatalog<CatalogProject>('projects', projectLoader);
  const centerLoader = useCallback((cursor: string | undefined, signal: AbortSignal) => formCatalog.centers(projectId, { cursor }, signal), [projectId]);
  const centers = useFormCatalog<CatalogCenter>(`centers:${projectId}`, projectId ? centerLoader : null);
  const subjectLoader = useCallback((cursor: string | undefined, signal: AbortSignal) => formCatalog.subjects(projectId, centerId, { cursor, limit: 20, include_names: true }, signal), [projectId, centerId]);
  const subjects = useFormCatalog<CatalogSubject>(`subjects:${projectId}:${centerId}`, projectId && centerId ? subjectLoader : null);
  const project = projects.items.find(item => item.project_id === projectId) || null;
  const center = centers.items.find(item => item.center_id === centerId && item.project_id === projectId) || null;
  const options = subjects.items.filter(item => item.project_id === projectId && item.center_id === centerId);
  const imported = useMemo(() => review && review.source_project_id === projectId &&
    review.subject_id === subjectId && review.center_id === centerId
    ? { project_id: projectId, center_id: centerId, subject_id: subjectId,
        code: review.subject_code || '', display_name: review.name, status: '导入记录' }
    : null, [review, projectId, subjectId, centerId]);
  const subject = options.find(item => item.subject_id === subjectId) || imported;

  const visible = options.slice(subjectPage * 20, subjectPage * 20 + 20);
  if (subject && !visible.includes(subject)) visible.unshift(subject);

  return <Box>
    {exit.prompt}
    <AdminQuestionnaireFlow />
    <Typography variant="h5" component="h1" gutterBottom>{uiLabel("患者与问卷来源")}</Typography>
    <Paper variant="outlined" sx={{ p: 2, mb: 1 }}>
      <TextField select fullWidth label={uiLabel("来源项目")} value={projectId || ''} onChange={event => { changeSelection(event.target.value, id => { setReview(null); setSubjectPage(0); setProjectId(id); setCenterId(0); setSubjectId(0); }); }} disabled={projects.loading}>
        <MenuItem value="" disabled>{uiLabel("请选择项目")}</MenuItem>
        {projects.items.map(item => <MenuItem sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }} key={item.project_id} value={item.project_id}>{item.name} {uiLabel("· 项目 #")}{item.project_id}</MenuItem>)}
      </TextField>
      <CatalogPageState {...projects} />
      {!projects.loading && !projects.error && projects.items.length === 0 && <Typography variant="body2" sx={{ mt: 1 }}>{uiLabel("当前没有可访问的项目。请先在问卷平台配置明确的项目授权。")}</Typography>}
      {project && <Typography variant="caption" component="p" sx={{ mt: 1 }}>{uiLabel("来源：")}{project.source.system} · {project.source.environment === 'production' ? '正式环境' : project.source.environment}</Typography>}
    </Paper>
    <Tabs value={tab} onChange={(_, next: number) => exit.requestChange(() => setTab(next))} sx={{ mb: 2 }} variant="scrollable">
      <Tab label={uiLabel("项目人员")} /><Tab label={uiLabel("患者关联")} /><Tab label={uiLabel("问卷用途")} />
    </Tabs>
    <Box hidden={tab !== 0}>
      <ProjectPeoplePanel {...panelGuard} key={projectId} project={project} centers={centers.items}
        onReview={person => exit.requestChange(() => {
          if (!person.center_id || !person.subject_id) return;
          setSubjectPage(0); setReview(person); setCenterId(person.center_id); setSubjectId(person.subject_id); setTab(1);
          requestAnimationFrame(() => document.getElementById("review-source")?.focus());
        })} />
    </Box>
    {tab === 1 && <>
      <Paper variant="outlined" sx={{ p: { xs: 2, md: 3 }, mb: 3 }}>
        <Typography variant="h6" id="review-source" tabIndex={-1} gutterBottom>{uiLabel("选择来源患者")}</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' }, gap: 2 }}>
          <Box>
            <TextField select fullWidth label={uiLabel("所属中心")} value={centerId || ''} disabled={!project || centers.loading} onChange={event => { changeSelection(event.target.value, id => { setReview(null); setSubjectPage(0); setCenterId(id); setSubjectId(0); }); }}>
              <MenuItem value="" disabled>{uiLabel("请选择中心")}</MenuItem>
              {centers.items.filter(item => item.project_id === projectId).map(item => <MenuItem sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }} key={item.center_id} value={item.center_id}>{item.name || item.center_code} {uiLabel("· 中心 #")}{item.center_id}</MenuItem>)}
            </TextField><CatalogPageState {...centers} />
          </Box>
          <Box>
            <TextField select fullWidth label={uiLabel("项目受试者")} value={subjectId || ''} disabled={!center || subjects.loading} onChange={event => changeSelection(event.target.value, setSubjectId)}>
              <MenuItem value="" disabled>{uiLabel("请选择受试者代码")}</MenuItem>
              {visible.map(item => <MenuItem sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }} key={item.subject_id} value={item.subject_id}>{item.display_name || '姓名待核实'} · {item.code || '受试者 #' + item.subject_id} · {({ screening: '筛查中', enrolled: '已入组', completed: '已完成', withdrawn: '已退出' } as Record<string,string>)[item.status] || item.status}</MenuItem>)}
            </TextField><CatalogPageState {...subjects} more={false} reload={() => { setSubjectPage(0); void subjects.reload(); }} />
            {(subjectPage > 0 || subjects.more || options.length > 20) && <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Button disabled={!subjectPage || subjects.loading} onClick={() => setSubjectPage(subjectPage - 1)}>上一页</Button>
              <Typography variant="body2">第 {subjectPage + 1} 页</Typography>
              <Button disabled={subjects.loading || (!subjects.more && options.length <= (subjectPage + 1) * 20)}
                onClick={async () => {
                  if (options.length <= (subjectPage + 1) * 20 && !await subjects.next()) return;
                  setSubjectPage(subjectPage + 1);
                }}>下一页</Button>
            </Box>}
          </Box>
        </Box>
        {project && !centers.loading && !centers.error && centers.items.length === 0 && <Typography variant="body2" sx={{ mt: 2 }}>{uiLabel("该项目没有获授权的中心。")}</Typography>}
        {center && !subjects.loading && !subjects.error && options.length === 0 && <Typography variant="body2" sx={{ mt: 2 }}>{uiLabel("该中心没有获授权的受试者。")}</Typography>}
      </Paper>
      <PatientLinkPanel {...panelGuard} key={`${projectId}:${centerId}:${subjectId}`} project={project} center={center} subject={subject} suggested={review?.subject_id === subjectId ? review : null} />
    </>}
    {tab === 2 && <FormBindingPanel {...panelGuard} key={projectId} project={project} />}
  </Box>;
}
