import { patientFileSection, patientFile } from '../Patient/patientFile';
import ReportUpload from './ReportUpload';
import { WorkspaceHistory } from '../../components/Layout/useWorkspaceHistory';
import PreparationReturn from '../../components/common/PreparationReturn';
import CareJourney from "./CareJourney";
import {
  MedicalInformationOutlined, FactCheckOutlined, AssessmentOutlined, FitnessCenterOutlined,
  TrendingUpOutlined, EventNoteOutlined, TipsAndUpdatesOutlined, FolderOutlined, MonitorHeartOutlined,
  DevicesOutlined, QuizOutlined, DriveFileRenameOutline, TimelineOutlined, TuneOutlined, ExpandMore, ExpandLess, AutoAwesomeOutlined,
} from '@mui/icons-material';
import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import PatientDirectoryStart from '../../components/common/PatientDirectoryStart';
import PatientSelect from '../../components/common/PatientSelect';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, Paper, Stack, Tab, Tabs, TextField, Typography } from '@mui/material';
import PatientPanorama, {planStageLabel, type Plan} from './PatientPanorama';
import { Navigate, Link, useLocation, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import httpClient from '../../services/httpClient';
import { patientDomainErrorCopy } from '../../services/patientErrors';
import type { RootState } from '../../store';
import type { PatientOption } from '../../hooks/usePatientOptions';
import { careDestinations, careRouteState, scopedPlanContext, CLINICAL_RECORD_TABS, type PatientDirectoryContext } from '../../utils/clinicalNavigation';
import { useInterface } from '../../interface/InterfaceProvider';
import EducationCoursePanel from './EducationCoursePanel';
import PatientIntakePanel from './PatientIntakePanel';
import RehabReports from '../RehabPlan/RehabReports';
import { formatAppDate } from '../../utils/dateTime';

interface Portrait {
  recorded_at: string;
  patient_tasks?: { review_count: number; next: { kind: 'review' | 'review_details' | 'attention' | 'scheduled'; id: string } | null };
  patient: { id: string; name: string; source_project_id?: number | null };
  followups: Array<{ id: string; status: string; scheduled_time: string; actual_time: string; void: boolean; display_state: string }>;
  plans: Plan[];
  timeline: Array<{ kind: string; id: string; state: string }>;
  missing_followup_time: number;
  overdue_followups: number;
}
interface Material { id: string; title: string; body: string; assignment_id?: string; status?: string; feedback?: string; guidance?: string }
interface Finding { label: string; value: string; unit: string; source: string }
interface Extracted { label: string; value: string; unit: string; source: string }
interface ReportRow { review_history?: { action: string; note?: string; content_revision?: number | null; accepted?: boolean; at?: string }[]; mutation_version: number; review_current: boolean; id: string; filename: string; report_date: string; parse_status: string; review_status: string; review_note: string; findings: Finding[]; extracted_values?: Extracted[] }
interface VoiceRow { id: string; transcription_status: string; transcript: string | null; size: number }
interface IndicatorRow { id: string; label: string; source_label: string; unit: string; low: number | null; high: number | null; icf_code: string; state?: string; source_unit?: string; report_date?: string; value?: string | null }
interface IndicatorResult { configured: boolean; message: string; indicators: IndicatorRow[]; coverage?: { matched: number; defined: number } | null; within_bounds?: { inside: number; compared: number } | null }
interface VoiceEvent { id: string; kind: string }
interface ShareRow { id: string; target_project_id: number; status: string; can_withdraw?: boolean }
const SHARE_STATUS: Record<string, string> = {
  pending_source_authorization: '等待来源方授权',
  source_approved: '来源方已批准',
  source_denied: '来源方已拒绝',
  withdrawn: '已撤回',
};
interface Scope { same_project: boolean | null; clinical_access: boolean; message: string; share_granted: boolean }
const displayLabel: Record<string, string> = {
  void: '作废', missing_time: '缺少时间', overdue: '计划时间已过，仍未完成', recorded: '有记录',
  followup: '随访', plan: '方案', education: '宣教', report: '报告', voice: '语音',
  assigned: '已分配', read: '已阅读', pending: '待审核', reviewed: '已审核', rejected: '已退回',
  not_transcribed: '未转写', browser_suggested: '浏览器识别，待医护确认', manual: '人工确认',
  published: '已发布', draft: '草稿', lost: '已失访',
  unit_mismatch: '报告与参考单位不符，未参与统计', invalid_bounds: '参考范围待核实',
  missing: '没有已审核结果', unbounded: '已记录，未设上下限', not_numeric: '结果不是数字',
  inside: '在录入的上下限内', outside: '超出录入的上下限',
};

const timeLabel: Record<string, string> = { present: '有时间', missing: '缺少时间', invalid: '时间无法读取' };
const followupStatus: Record<string, string> = {
  scheduled: '已安排', rescheduled: '已改期', awaiting_fill: '待填报', pending_schedule: '待安排',
  pending: '待处理', in_review: '待审阅', overdue: '已逾期', missed: '未到访', lost: '已失访',
  completed: '已完成', cancelled: '已取消', canceled: '已取消',
};
const planStatus: Record<string, string> = {
  draft: '草稿', active: '进行中', completed: '已完成', archived: '已归档', cancelled: '已取消', canceled: '已取消',
};

function focusEpisode() {
  const target = document.getElementById('episode-assistance');
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'center' });
}

async function sendFile(url: string, body: FormData) {
  return httpClient.post(url, body, { transformRequest: [(data, headers) => { headers.delete('Content-Type'); return data; }] });
}

export default function ClinicalWorkbench() {
  const actor = useSelector((state: RootState) => state.auth.user);
  const [params] = useSearchParams();
  if (actor?.role === 'patient' && params.get('tab') === 'education') return <Navigate to="/app/patient/education" replace />;
  return actor ? <ClinicalWorkspace key={`${actor.role}:${actor.id}`} actor={actor} /> : null;
}

function ClinicalWorkspace({ actor }: { actor: NonNullable<RootState['auth']['user']> }) {
  const { text } = useInterface();
  const location = useLocation();
  const visit = React.useContext(WorkspaceHistory)?.current;
  const [toolsPatient, setToolsPatient] = useState(visit?.expandedToolsFor ?? '');
  React.useLayoutEffect(() => {
    if (visit) visit.expandedToolsFor = toolsPatient;
  }, [visit, toolsPatient]);
  const [showId, setShowId] = useState(false);
  const [chosen, setChosen] = useState<PatientOption | null>(null);
  const routeState = location.state as { patientDirectory?: PatientDirectoryContext; workspacePatient?: PatientOption } | null;
  const previousDirectory = routeState?.patientDirectory;
  const [searchParams, setSearchParams] = useSearchParams();
  const requestGeneration = useRef<Record<string, number>>({});
  const [self, setSelf] = useState<{ accountId: string; patientId: string }>();
  const patientId = actor?.role === 'patient'
    ? (self?.accountId === String(actor.id) ? self.patientId : '')
    : (searchParams.get('patientId') || '');
  const [resourceStatus, setResourceStatus] = useState<Record<string, { patientId: string; loading: boolean; error: string }>>({});
  const [contextError, setContextError] = useState('');
  const [contextRevision, setContextRevision] = useState(0);
  const [error, setError] = useState('');
  const queryTab = searchParams.get('tab') || '';
  const personal = actor.role === 'patient';
  const section = patientFileSection(searchParams.get('action') === 'intake' ? 'intake' : queryTab);
  const tab = personal ? section.tab : CLINICAL_RECORD_TABS.includes(queryTab) ? queryTab : 'portrait';
  const reviewedOnly = personal && searchParams.get('reviewed') === '1';
  const confirmed = (row: ReportRow) => row.review_status === 'reviewed' && row.review_current === true;
  const reportId = tab === 'reports' ? searchParams.get('reportId') : null;
  const [portrait, setPortrait] = useState<Portrait | null>(null);
  const [materials, setMaterials] = useState<Material[]>([]);
  const [reports, setReports] = useState<ReportRow[]>([]);
  const [reviewNote, setReviewNote] = useState<Record<string, string>>({});
  const [voice, setVoice] = useState<VoiceRow[]>([]);
  const [transcriptDraft, setTranscriptDraft] = useState<Record<string, string>>({});
  const [voiceEvents, setVoiceEvents] = useState<VoiceEvent[]>([]);
  const [consent, setConsent] = useState(false);
  const [finding, setFinding] = useState<Record<string, { label: string; value: string; unit: string }>>({});
  const [guidance, setGuidance] = useState<Record<string, string>>({});
  const [shareError, setShareError] = useState(false);
  const [shares, setShares] = useState<ShareRow[]>([]);
  const [targetProject, setTargetProject] = useState('');
  const [shareReason, setShareReason] = useState('');
  const [scope, setScope] = useState<Scope | null>(null);
  const [indicators, setIndicators] = useState<IndicatorResult | null>(null);
  const [rule, setRule] = useState({ label: '', source_label: '', unit: '', low: '', high: '', icf_code: '' });
  const clinical = actor?.role === 'doctor' || actor?.role === 'health_manager' || actor?.role === 'admin';

  useEffect(() => {
    setContextError('');
    setSelf(undefined);
    if (actor?.role !== 'patient') return;
    let cancelled = false;
    httpClient.get('/health-records/patient-context').then(({ data }) => {
      if (!data?.patient_id) throw Error('Patient context missing');
      if (!cancelled) setSelf({ accountId: String(actor.id), patientId: String(data.patient_id || '') });
    }).catch(error => {
      if (!cancelled) setContextError(patientDomainErrorCopy(error) ?? '无法解析当前患者档案，请刷新后重试。');
    });
    return () => { cancelled = true; };
  }, [actor?.id, actor?.role, contextRevision]);

  const choosePatient = (patient: PatientOption | null) => {
    if (patient?.id === patientId) return;
    setToolsPatient('');
    setChosen(patient);
    handlePatientChange(patient?.id ?? '');
  };

  const handlePatientChange = (id: string) => {
    const next = new URLSearchParams(searchParams);
    next.delete('reportId');
    next.delete('planId');
    if (id) next.set('patientId', id);
    else next.delete('patientId');
    setSearchParams(next, { replace: !!patientId, state: null });
  };

  const handleTabChange = (_event: React.SyntheticEvent, nextTab: string) => {
    const next = new URLSearchParams(searchParams);
    next.delete('reportId');
    if (nextTab === 'portrait') next.delete('tab');
    else next.set('tab', nextTab);
    setSearchParams(next, { replace: true, state: location.state });
  };

  const load = useCallback(async (id: string, resource: string) => {
    if (!id) return;
    const request = (requestGeneration.current[resource] || 0) + 1;
    requestGeneration.current[resource] = request;
    setResourceStatus(current => ({ ...current, [resource]: { patientId: id, loading: true, error: '' } }));
    const isCurrent = () => requestGeneration.current[resource] === request && id === patientId;
    try {
      if (resource === 'portrait') {
        const { data } = await httpClient.get(`/clinical/patients/${encodeURIComponent(id)}/portrait`);
        if (!isCurrent()) return;
        if (data?.patient?.id !== id || !Array.isArray(data.plans) || !Array.isArray(data.followups)) throw Error('患者资料不匹配');
        setPortrait(data);
      } else if (resource === 'education') {
        const { data } = await httpClient.get('/clinical/education', { params: { patient_id: id } });
        if (!isCurrent()) return;
        setMaterials(data.materials || []);
      } else if (resource === 'reports') {
        const { data } = await httpClient.get(`/clinical/patients/${id}/reports`);
        if (!isCurrent()) return;
        if (!Array.isArray(data?.reports)) throw Error('Invalid reports');
        setReports(data.reports);
      } else if (resource === 'voice') {
        const { data } = await httpClient.get(`/clinical/patients/${id}/voice`);
        if (!isCurrent()) return;
        setVoice(data.notes || []);
        setVoiceEvents(data.events || []);
      } else if (resource === 'indicators') {
        const { data } = await httpClient.get(`/clinical/patients/${id}/indicators`);
        if (!isCurrent()) return;
        setIndicators(data);
      } else if (resource === 'scope') {
        const { data } = await httpClient.get<Scope>(`/clinical/patients/${id}/scope`);
        if (!isCurrent()) return;
        setScope(data);
        setShares([]);
        setShareError(false);
        if (data.clinical_access) {
          try {
            const result = await httpClient.get(`/clinical/patients/${id}/shares`);
            if (isCurrent()) setShares(result.data.requests || []);
          } catch {
            if (isCurrent()) setShareError(true);
          }
        }
      }
      if (isCurrent()) setResourceStatus(current => ({ ...current, [resource]: { patientId: id, loading: false, error: '' } }));
    } catch (error) {
      if (!isCurrent()) return;
      setResourceStatus(current => ({ ...current, [resource]: { patientId: id, loading: false,
        error: patientDomainErrorCopy(error) ?? '这份患者资料暂时无法打开。' } }));
    }
  }, [patientId]);

  useEffect(() => {
    const generation = requestGeneration.current;
    if (patientId && tab !== 'intake') void load(patientId, tab);
    return () => { generation[tab] = (generation[tab] || 0) + 1; };
  }, [patientId, tab, load]);

  useEffect(() => {
    setError('');
    setReviewNote({});
    setTranscriptDraft({});
    setConsent(false);
    setFinding({});
    setGuidance({});
    setTargetProject('');
    setShareReason('');
    setRule({ label: '', source_label: '', unit: '', low: '', high: '', icf_code: '' });
  }, [patientId]);

  const selected = patientId;
  const returnDirectory = previousDirectory?.actorId === actor.id && previousDirectory.role === actor.role
    && previousDirectory.patientId === selected ? previousDirectory : null;
  const currentPortrait = resourceStatus.portrait?.patientId === selected && !resourceStatus.portrait.loading
    && !resourceStatus.portrait.error && portrait?.patient.id === selected ? portrait : null;
  const selectedPatientName = currentPortrait?.patient.name || (chosen?.id === selected ? chosen?.name : '')
    || (returnDirectory?.patientId === selected ? returnDirectory?.patientName : '')
    || (routeState?.workspacePatient?.id === selected ? routeState?.workspacePatient?.name : '')
    || selected;
  const workspacePath = actor.role === 'health_manager' ? '/app/health-manager' : '/app/doctor';
  const patientDataReady = Boolean(selected && resourceStatus[tab]?.patientId === selected && !resourceStatus[tab]?.loading && !resourceStatus[tab]?.error);
  const isCareStaff = actor.role === 'doctor' || actor.role === 'health_manager';
  // Avoid a moving click target while the overview is inserted above the tools.
  // A failed overview must still leave the independent destinations available.
  const showPatientTools = selected && isCareStaff && (tab !== 'portrait' ||
    (resourceStatus.portrait?.patientId === selected && !resourceStatus.portrait.loading));

  const patientQuery = encodeURIComponent(selected);
  const available = currentPortrait?.plans.filter(p => !p.void) ?? [];
  const requested = searchParams.get('planId');
  // A restored secondary tab has no in-memory portrait. Verify the requested
  // plan against the current patient before enabling plan-specific navigation.
  const needsPortrait = isCareStaff && tab !== 'portrait' && !!requested;
  useEffect(() => {
    if (!needsPortrait || !patientId) return;
    const generation = requestGeneration.current;
    void load(patientId, 'portrait');
    return () => { generation.portrait = (generation.portrait || 0) + 1; };
  }, [needsPortrait, patientId, load]);
  const chosenPlan = requested ? available.find(p => p.id === requested) : available.length === 1 ? available[0] : undefined;
  const previousPlan = scopedPlanContext(actor, selected, location.state?.planContext);
  const journey = careRouteState(actor, selected, returnDirectory, location.pathname + location.search,
    chosenPlan && (previousPlan?.planId === chosenPlan.id ? previousPlan : { planId: chosenPlan.id, stage: 'basis' }));
  const destinations = careDestinations(actor.role, selected, journey.planContext);
  const actions = [
    { label:text('病历录入与查阅', 'Visit notes'), to:destinations.chart, Icon:MedicalInformationOutlined },
    { label:text('ICF 评估', 'ICF assessment'), to:destinations.assessment, Icon:FactCheckOutlined },
    { label:text('康复评估报告', 'Assessment reports'), to:'/app/rehab-assessment?patientId=' + patientQuery, Icon:AssessmentOutlined },
    { label:text('康复方案', 'Rehabilitation plan'), to:destinations.plan, Icon:FitnessCenterOutlined },
    { label:text('训练进度', 'Training progress'), to:destinations.progress, Icon:TrendingUpOutlined },
    { label:text('患者随访', 'Patient follow-ups'), to:destinations.visits, Icon:EventNoteOutlined },
  ];
  const secondaryActions = [
    { label:text('训练推荐', 'Exercise recommendations'), to:'/app/exercise-recommendations?patientId=' + patientQuery, Icon:TipsAndUpdatesOutlined },
    { label:text('健康档案', 'Health record'), to:`${workspacePath}/health-records/${patientQuery}`, Icon:FolderOutlined },
    { label:text('数据监测', 'Monitoring'), to:`${workspacePath}/monitoring/${patientQuery}${chosenPlan ? `?planId=${encodeURIComponent(chosenPlan.id)}` : ""}`, Icon:MonitorHeartOutlined },
    { label:text('患者设备', 'Patient devices'), to:`${workspacePath}/devices?patientId=${patientQuery}`, Icon:DevicesOutlined },
    ...(actor.role === 'health_manager' ? [
      { label:text('健康数据时间线', 'Health timeline'), to:workspacePath + '/health-data-timeline/' + patientQuery, Icon:TimelineOutlined },
      { label:text('健康数据阈值', 'Health thresholds'), to:workspacePath + '/thresholds/' + patientQuery, Icon:TuneOutlined },
    ] : []),
    { label:text('问卷填报', 'Questionnaire tasks'), to:workspacePath + '/form-fill?patientId=' + patientQuery, Icon:QuizOutlined },
    ...(actor.role === 'doctor' ? [
      { label:text('文档与知情同意', 'Documents and consent'), to:workspacePath + '/documents?patientId=' + patientQuery, Icon:DriveFileRenameOutline },
    ] : []),
  ];
  const patientJourney = { ...journey, planContext: undefined };
  const careStep = portrait?.patient_tasks?.next;
  const followupAction = (id: string, action: 'review' | 'details') =>
    `${workspacePath}/follow-ups?${new URLSearchParams({ patientId: selected, followUp: id, action })}`;
  const careStepDetails = careStep ? (() => {
    switch (careStep.kind) {
      case 'review': return { stage: text('随访待审阅', 'Follow-up awaiting review'),
        next: text('责任医护审阅本次随访证据。', 'The responsible clinician reviews the follow-up evidence.'),
        label: text('打开随访审阅', 'Open follow-up review'), href: followupAction(careStep.id, 'review') };
      case 'review_details': return { stage: text('随访待审阅', 'Follow-up awaiting review'),
        next: text('由责任医护审阅，可查看随访记录。', 'The assigned clinician reviews this record.'),
        label: text('查看随访记录', 'View follow-up record'), href: followupAction(careStep.id, 'details') };
      case 'attention': return { stage: text('随访待处理', 'Follow-up needs attention'),
        next: text('责任医护核对当前随访并决定后续安排。', 'The responsible clinician checks the follow-up and decides what comes next.'),
        label: text('打开随访记录', 'Open follow-up record'), href: followupAction(careStep.id, 'details') };
      case 'scheduled': return { stage: text('随访待完成', 'Pending follow-up'),
        next: text('责任医护核对随访安排与待填材料。', 'The responsible clinician checks the appointment and pending forms.'),
        label: text('打开随访记录', 'Open follow-up record'), href: followupAction(careStep.id, 'details') };
    }
  })() : {
    stage: portrait?.patient_tasks ? text('暂无优先随访事项', 'No priority follow-up') : text('查看随访记录', 'Check follow-up records'),
    next: '', label: text('全部随访', 'All follow-ups'), href: destinations.visits,
  };
  const priorityVisit = careStep?.kind === 'review' || careStep?.kind === 'attention';
  const careTone = priorityVisit ? 'warning' : 'primary';
  const careMetrics = portrait ? [
    [text('待审阅随访', 'Follow-ups awaiting review'), portrait.patient_tasks?.review_count ?? '—'],
    [text('逾期未完成', 'Overdue follow-ups'), portrait.overdue_followups],
    [text('随访时间待核对', 'Follow-ups missing a valid time'), portrait.missing_followup_time],
  ] as const : [];

  const followUpSummary = patientDataReady && tab === 'portrait' && currentPortrait && <Paper component="section" aria-label={text('患者康复进度', 'Patient rehabilitation status')}
        variant="outlined" sx={{ mb: 2, p: { xs: 1.5, sm: 2 }, borderLeft: '4px solid', borderLeftColor: `${careTone}.main` }}>
        <Stack spacing={1.5} direction={{xs:'column',lg:'row'}} alignItems={{lg:'center'}} justifyContent="space-between">
          <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'center' }} gap={1.5}>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2" color="text.secondary">
                {isCareStaff ? text('患者随访 · 不按方案筛选', 'Patient follow-ups · not filtered by plan')
                  : text('随访概况', 'Follow-up overview')}
              </Typography>
              <Typography component="h2" variant="h6" sx={{ mt: 0.25, overflowWrap: 'anywhere' }}>
                {actor.role === 'patient' && !careStep && !portrait?.patient_tasks
                  ? text('暂无优先随访信息', 'No priority follow-up information') : careStepDetails.stage}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{careStepDetails.next}</Typography>
            </Box>
            {isCareStaff && <Button component={Link} variant="outlined" to={careStepDetails.href}
              state={patientJourney} sx={{ minHeight: 44, alignSelf: { xs: 'stretch', sm: 'center' }, flexShrink: 0 }}>{careStepDetails.label}</Button>}
          </Stack>
          <Box component="dl" aria-label={text('随访概况', 'Follow-up overview')} sx={{ m: 0, display:'flex',flexWrap:'wrap',gap:1.5 }}>
            {careMetrics.map(([label, value]) => (
              <Box key={label} sx={{display:'flex',alignItems:'baseline',gap:0.5}}>
                <Typography component="dt" variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{label}</Typography>
                <Typography component="dd" variant="body1" fontWeight={700} sx={{ m: 0, fontVariantNumeric: 'tabular-nums' }}>{value}</Typography>
              </Box>
            ))}
          </Box>
        </Stack>
      </Paper>;

  return <Box>
    {isCareStaff && <PreparationReturn patientId={selected} />}
    <WorkspaceHeading title={isCareStaff ? text('患者工作区', 'Patient workspace')
      : personal ? text(section.zh, section.en) : text('患者记录', 'Clinical records')}>
    {(isCareStaff || actor.role === 'admin') && <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{flex:{xs:'1 1 100%', sm:'1 1 340px'},minWidth:0}}>
      <PatientSelect size="small" label={text('选择患者', 'Select a patient')} role={actor.role} actorId={actor.id}
        value={selected ? { id: selected, name: selectedPatientName } : undefined}
        sx={{ width: { xs: '100%', sm: 340 }, ml: { sm: 'auto' } }} onChange={choosePatient} />
      {isCareStaff && currentPortrait && <Typography variant="body2" color="text.secondary" sx={{alignSelf:{sm:'center'}}}>
        {text('编号尾号 ', 'ID ending in ')}{selected.slice(-6)}
      </Typography>}
      {actor.role === 'admin' && !selected && !showId &&
        <Button onClick={() => setShowId(true)}>{text('按完整编号打开', 'Open by full ID')}</Button>}
      {actor.role === 'admin' && (selected || showId) && <TextField size="small" label={text('患者编号', 'Patient ID')} value={patientId}
        onChange={event => handlePatientChange(event.target.value)} />}
    </Stack>}
    </WorkspaceHeading>
      {!personal && priorityVisit && followUpSummary}
      {selected && isCareStaff && currentPortrait && patientDataReady && tab === 'portrait' && <Stack component="section" aria-label={text('方案进度', 'Plan progress')}
        direction="row" flexWrap="wrap" alignItems="center" gap={1} mb={1.5}>
        <Box sx={{ flex: '1 1 10rem', minWidth: 0, overflowWrap: 'anywhere' }}>
          <Typography variant="body2" color="text.secondary">
            {text('当前方案', 'Selected plan')}{chosenPlan && ' · ' + planStageLabel(chosenPlan, text)}
          </Typography>
          <Typography component="h2" variant="subtitle1" fontWeight={700} sx={{ textWrap: 'balance' }}>
            {chosenPlan ? chosenPlan.name || text('未命名方案','Untitled plan') :
              available.length ? text('请选择康复方案','Select a plan') : text('暂无可用方案','No available plan')}
          </Typography>
        </Box>
        {chosenPlan || !available.length ?
          <Button component={Link} state={journey} sx={{ minHeight: 44 }}
            to={chosenPlan?.care_stage === 'active' ? destinations.progress : destinations.plan}>
            {chosenPlan?.care_stage === 'active' ? text('查看训练反馈与周期','View training feedback and cycles')
              : text('查看方案','View plan')}
          </Button> :
          <Button sx={{ minHeight: 44 }} onClick={focusEpisode}>{text('选择方案','Choose plan')}</Button>}
      </Stack>}
      {selected && isCareStaff && currentPortrait && patientDataReady && tab === "portrait" && (chosenPlan || !available.length) &&
        <CareJourney key={actor.id + ":" + selected} patientId={selected} planId={chosenPlan?.id} role={actor.role} state={journey} />}
      {!personal && !priorityVisit && followUpSummary}
    {showPatientTools && <Box key={selected} sx={{ mb: 2 }}>
      <Box component="nav" aria-label={text('患者康复流程','Patient care steps')} sx={{
        display:'grid', gap:0.75, gridTemplateColumns:'repeat(2, minmax(0, 1fr))',
        '@container workspace (min-width: 26rem)': { gridTemplateColumns:'repeat(3, minmax(0, 1fr))' },
        '@container workspace (min-width: 52rem)': { gridTemplateColumns:'repeat(6, minmax(0, 1fr))' },
      }}>
        {actions.map(({label, to, Icon}) => <Button key={to} component={Link} to={to} state={journey}
          size="small" sx={{ minHeight:72, px:0.5, minWidth:0, lineHeight:1.4, bgcolor:'background.paper',
            flexDirection:'column', position:'relative', '&:hover':{borderColor:'primary.main',bgcolor:'action.hover'},
            '&:focus-visible':{outline:'2px solid',outlineColor:'primary.main'}, '&:active':{bgcolor:'action.selected'},
            border:1, borderColor:'divider', color:'text.primary', gap:0.75 }}>
          <Icon color="primary" />{label}
        </Button>)}
      </Box>
      <Stack direction="row" flexWrap="wrap" alignItems="center" justifyContent="space-between" mt={0.5}>
        <Button size="small" sx={{ minHeight: 44 }} endIcon={toolsPatient === selected ? <ExpandLess /> : <ExpandMore />} aria-expanded={toolsPatient === selected} aria-controls="patient-tools"
          onClick={() => setToolsPatient(toolsPatient === selected ? '' : selected)}>
          {toolsPatient === selected ? text('收起工具','Hide tools') : text('更多患者工具','More patient tools')}
        </Button>
        {chosenPlan && patientDataReady && tab === 'portrait' && <Button size="small" startIcon={<AutoAwesomeOutlined />} sx={{ minHeight: 44 }} onClick={focusEpisode}>{text('疗程与 AI 协作','Episode and AI')}</Button>}
      </Stack>
      <Box id="patient-tools" component="nav" aria-label={text('患者相关工具','Patient tools')}
        sx={{ display: toolsPatient === selected ? 'grid' : 'none', gap: 1,
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 8rem), 1fr))' }}>
        {currentPortrait && <Typography variant="body2" fontWeight={600} sx={{gridColumn:'1 / -1',overflowWrap:'anywhere'}}>
          {selectedPatientName} · {text('编号尾号 ', 'ID ending in ')}{selected.slice(-6)}
        </Typography>}
        {secondaryActions.map(({label, to, Icon}) => <Button startIcon={<Icon />} key={to} component={Link} to={to} state={journey}
          variant="outlined" size="small" sx={{ minHeight: 44, minWidth:0, textAlign:'center',overflowWrap:'anywhere' }}>{label}</Button>)}
      </Box>
    </Box>}
    {contextError && <Alert severity="warning" sx={{ mb: 2 }}
      action={<Button size="small" onClick={() => setContextRevision(value => value + 1)}>重试</Button>}>
      {contextError}
    </Alert>}
    {error && <Alert severity="warning" sx={{ mb: 2 }}>{error}</Alert>}
    {resourceStatus[tab]?.patientId === selected && resourceStatus[tab]?.error && <Alert severity="warning" sx={{ mb: 2 }}
      action={<Button size="small" onClick={() => void load(selected, tab)}>重试</Button>}>
      {resourceStatus[tab].error}
    </Alert>}
    {selected && tab !== 'intake' && !patientDataReady && !error && !resourceStatus[tab]?.error && <Typography role="status" color="text.secondary" sx={{ mb: 2 }}>
      {text('正在加载所选患者资料…', 'Loading the selected patient records…')}
    </Typography>}
    {!selected && actor.role === 'patient' && !contextError && <Typography role="status" color="text.secondary" sx={{ mb: 2 }}>
      正在解析本人患者档案…
    </Typography>}
    {!selected && clinical && <PatientDirectoryStart role={actor.role} actorId={actor.id}
      action={isCareStaff ? text('打开工作区', 'Open workspace') : text('查看记录', 'View record')} onChoose={choosePatient} />}
    {selected && tab === 'intake' && <PatientIntakePanel key={selected} patientId={selected} role={actor.role} />}
    {selected && !personal && <Tabs aria-label={text('患者资料', 'Patient information')} value={tab} onChange={handleTabChange}
      variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile sx={{ mb: 2, p:.5, borderRadius:'16px',
        bgcolor:'background.paper', '& .MuiTabs-indicator':{display:'none'},
        '& .Mui-selected':{bgcolor:'action.selected',borderRadius:'12px',fontWeight:700} }}>
      <Tab value="portrait" label={isCareStaff ? text('患者画像','Patient overview') : text('画像', 'Overview')} /><Tab value="education" label={text('宣教', 'Education')} />
      <Tab value="reports" label={text('报告', 'Reports')} /><Tab value="voice" label={text('语音', 'Voice')} />
      <Tab value="indicators" label={text('指标', 'Indicators')} /><Tab value="scope" label={text('项目范围', 'Project scope')} />
    </Tabs>}
    {patientDataReady && tab === 'portrait' && portrait && <Stack spacing={2}>
      {isCareStaff && <PatientPanorama key={selected} patientId={selected} patientName={portrait.patient.name}
        doctor={actor.role==='doctor'} base={workspacePath} plans={available} selected={chosenPlan?.id || ''}
        state={journey} onSelect={id=>{
          const next=new URLSearchParams(searchParams);
          next.set('planId',id);
          setSearchParams(next, { replace: true, state: { patientDirectory: returnDirectory } });
        }}/>}
      {actor.role === 'admin' && <PatientIntakePanel key={selected} patientId={selected} role={actor.role} />}
      <Paper component="section" variant="outlined" aria-label={text('病例记录', 'Patient case records')} sx={{ p: 2 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'center' }} gap={1}>
          <Box sx={{ minWidth: 0 }}>
            <Typography component="h2" variant="h6" sx={{ overflowWrap: 'anywhere' }}>{portrait.patient.name}</Typography>
            <Typography variant="caption" color="text.secondary">
              {text('来源项目', 'Source project')} {portrait.patient.source_project_id ?? text('未标记', 'Unspecified')}
              {' · '}{text('读取时间', 'Read at')} {formatAppDate(portrait.recorded_at, 'minute', { assumeUtc: true, invalid: '—' })}
            </Typography>
          </Box>
          {actor.role === 'admin' && <Button component={Link} size="small" variant="outlined"
            to={`/app/admin/service-packages?patientId=${patientQuery}`}>{text('管理此患者的机构服务包', 'Manage this patient’s service packages')}</Button>}
        </Stack>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' }, gap: 2, mt: 2 }}>
          <Box>
            <Typography component="h3" variant="subtitle2">{text('随访记录', 'Follow-ups')}</Typography>
            <Stack component="ul" spacing={1} sx={{ m: 0, p: 0, mt: 1, listStyle: 'none' }}>
              {portrait.followups.map(row => <Box component="li" key={row.id} sx={{ p: 1.25, bgcolor: 'action.hover', borderRadius: 1 }}>
                <Stack direction="row" flexWrap="wrap" useFlexGap gap={0.75} alignItems="center">
                  <Typography variant="body2">{followupStatus[row.status] || row.status}</Typography>
                  {row.void && <Chip label={text('作废', 'Voided')} size="small" variant="outlined" />}
                  {!row.void && row.display_state === 'overdue' && <Chip label={text('计划已过仍未完成', 'Overdue')} size="small" variant="outlined" color="warning" />}
                </Stack>
                <Typography variant="caption" color="text.secondary">
                  {text('计划时间', 'Scheduled time')} {timeLabel[row.scheduled_time] ?? '—'}
                  {' · '}{text('实际时间', 'Actual time')} {timeLabel[row.actual_time] ?? '—'}
                </Typography>
              </Box>)}
              {!portrait.followups.length && <Typography component="li" variant="body2" color="text.secondary">{text('暂无随访记录', 'No follow-ups')}</Typography>}
            </Stack>
          </Box>
          <Box>
            <Typography component="h3" variant="subtitle2">{text('康复方案', 'Rehabilitation plans')}</Typography>
            <Stack component="ul" spacing={1} sx={{ m: 0, p: 0, mt: 1, listStyle: 'none' }}>
              {portrait.plans.map(row => <Stack component="li" key={row.id} direction="row" alignItems="center" flexWrap="wrap"
                useFlexGap gap={1} sx={{ p: 1.25, bgcolor: 'action.hover', borderRadius: 1 }}>
                {isCareStaff && row.name && <Typography variant="body2" fontWeight={600} sx={{overflowWrap:'anywhere'}}>{row.name}</Typography>}
                <Typography variant="body2">{planStatus[row.status] || row.status}</Typography>
                <Chip size="small" variant="outlined" label={row.void ? text('作废', 'Voided')
                  : row.published ? text('已发布', 'Published') : text('未发布', 'Unpublished')} />
              </Stack>)}
              {!portrait.plans.length && <Typography component="li" variant="body2" color="text.secondary">{text('暂无康复方案', 'No rehabilitation plans')}</Typography>}
            </Stack>
          </Box>
        </Box>
        <Typography component="h3" variant="subtitle2" sx={{ mt: 2 }}>{text('病例动态', 'Case activity')}</Typography>
        {portrait.timeline.length > 0 ? <Stack component="ul" direction="row" flexWrap="wrap" useFlexGap gap={1}
          sx={{ m: 0, p: 0, mt: 1, listStyle: 'none' }}>
          {portrait.timeline.map(item => <Box component="li" key={`${item.kind}-${item.id}`}>
            <Chip size="small" variant="outlined" label={`${displayLabel[item.kind] || item.kind} · ${displayLabel[item.state] || followupStatus[item.state] || item.state}`} />
          </Box>)}
        </Stack> : <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{text('暂无随访、方案、宣教、报告或语音动态', 'No follow-up, plan, education, report or voice activity')}</Typography>}
      </Paper>
    </Stack>}
    {patientDataReady && tab === 'education' && <Stack spacing={2}>
      {clinical && <EducationCoursePanel key={selected} patientId={selected} onMaterialsChange={setMaterials} />}
      {materials.map(item => <Box key={item.assignment_id || item.id}>
        <Typography fontWeight="medium">{item.title}</Typography>
        <Typography sx={{ whiteSpace: 'pre-wrap' }}>{item.body}</Typography>
        {item.status && <Typography color="text.secondary">进度：{item.status === 'read' ? '已阅读' : '已分配，尚未阅读'}{item.feedback ? `。患者反馈：${item.feedback}` : ''}{item.guidance ? `。医护指导：${item.guidance}` : ''}</Typography>}
        <Button size="small" onClick={() => {
          if (!window.speechSynthesis) { setError('当前浏览器不能朗读。'); return; }
          window.speechSynthesis.cancel();
          window.speechSynthesis.speak(new SpeechSynthesisUtterance(item.body));
        }}>朗读正文</Button>
        {clinical && item.assignment_id && <>
          <TextField size="small" placeholder="给患者的指导" value={guidance[item.assignment_id] || ''} onChange={event => setGuidance(current => ({ ...current, [item.assignment_id || '']: event.target.value }))} />
          <Button variant="contained" size="small" onClick={async () => {
            try {
              await httpClient.post(`/clinical/education/assignments/${item.assignment_id}/guidance`, { guidance: guidance[item.assignment_id!] || '' });
              await load(selected, tab);
            } catch {
              setError('保存宣教指导失败，请重试。');
            }
          }}>保存指导</Button>
        </>}
      </Box>)}
    </Stack>}
    {selected && tab === 'reports' && isCareStaff && <Box sx={{ mb: 2 }}>
      <RehabReports key={selected + ":" + chosenPlan?.id} context={{ patientId: selected, role: actor.role, planId: requested ? chosenPlan?.id : undefined }} />
    </Box>}
    {patientDataReady && tab === 'reports' && <Stack spacing={2}>
      {!reportId && !reviewedOnly && <ReportUpload key={selected} patientId={selected} onUploaded={() => void load(selected, tab)} />}
      {personal && !reportId && <Stack direction="row" flexWrap="wrap" gap={1}>
        <Button component={Link} to={patientFile('reports') + (reviewedOnly ? '' : '&reviewed=1')} sx={{minHeight:44}}>
          {reviewedOnly ? text('全部检查报告','All test reports') : text('仅看已审核','Reviewed only')}
        </Button>
        <Button onClick={() => void load(selected, tab)} sx={{minHeight:44}}>{text('刷新列表','Refresh list')}</Button>
      </Stack>}
      {!reportId && !reports.some(row=>!reviewedOnly || confirmed(row)) && <Typography color="text.secondary">
        {reviewedOnly ? text('目前没有已通过审核的报告。','No reviewed reports yet.') : text('暂无检查报告','No test reports yet')}
      </Typography>}
      {reportId && <Stack direction="row" spacing={1} alignItems="center">
        {!reports.some(report => report.id === reportId) && <Typography color="text.secondary">
          {text('该关联报告暂不可读。', 'The linked report is unavailable.')}
        </Typography>}
        <Button size="small" onClick={() => {
          const next = new URLSearchParams(searchParams);
          next.delete('reportId');
          next.delete('reviewed');
          setSearchParams(next, { replace: true, state: location.state });
        }}>{personal ? text('全部检查报告','All test reports') : text('查看该患者全部报告', 'View all patient reports')}</Button>
      </Stack>}
      {reports.filter(row => reportId ? row.id === reportId : !reviewedOnly || confirmed(row)).map(row => <Paper key={row.id} sx={{ p:2, overflowWrap:'anywhere' }}>
        {personal ? <>
          <Typography fontWeight={600}>{row.filename} · {row.report_date}</Typography>
          <Typography color="text.secondary">{confirmed(row) ? text('医护已审核','Reviewed by your care team')
            : row.review_status === 'rejected' ? text('已退回','Returned')
            : row.review_status === 'reviewed' ? text('报告已变更，需重新审核','Changed since review')
            : text('等待医护审核','Awaiting review')}</Typography>
          {confirmed(row) && (row.findings || []).map(item => <Typography key={item.label}>
            {item.label} {item.value} {item.unit}
          </Typography>)}
          {confirmed(row) && (row.extracted_values || []).map(item => <Typography key={item.label + item.value}>
            {text('原件摘录','Extract')} · {item.label} {item.value} {item.unit}
          </Typography>)}
        </> : <>
          <Typography>{row.filename}，日期 {row.report_date}，识别状态：{row.parse_status === 'model_suggested' ? '已摘录，待审核' : '未自动识别'}，审核：{row.review_status === 'pending' ? '待人工审核' : row.review_status === 'reviewed' ? row.review_current ? '已审核当前内容' : '历史审核，需重新核实当前内容' : '已退回'}</Typography>
          {(row.extracted_values || []).map(item => <Typography key={`${row.id}-x-${item.label}-${item.value}`}>{item.label} {item.value} {item.unit}（{item.source}）</Typography>)}
          {(row.findings || []).map(item => <Typography key={`${row.id}-${item.label}`}>{item.label} {item.value} {item.unit}（{item.source}）</Typography>)}
        </>}
        {row.review_note && <Typography color="text.secondary">{row.review_note}</Typography>}
        {clinical && row.review_history?.map((event, index) => <Typography key={`${row.id}-review-${index}`} variant="caption" display="block">
          {event.content_revision ? `内容版本 ${event.content_revision}` : '历史未版本化审核'}：{event.accepted ? '通过' : '退回'}，{event.note || '未记录说明'}
        </Typography>)}
        <Button size="small" onClick={async () => {
          try {
            const { data } = await httpClient.get(`/clinical/reports/${row.id}/content`, { responseType: 'blob' });
            const url = URL.createObjectURL(data);
            window.open(url, '_blank');
            window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
          } catch {
            setError('打开报告原件失败，请重试。');
          }
        }}>查看原件</Button>
        {clinical && <>
          <TextField size="small" placeholder="人工审核说明" value={reviewNote[row.id] || ''} onChange={event => setReviewNote(current => ({ ...current, [row.id]: event.target.value }))} />
          <TextField size="small" placeholder="项目" value={finding[row.id]?.label || ''} onChange={event => setFinding(current => ({ ...current, [row.id]: { ...current[row.id], label: event.target.value, value: current[row.id]?.value || '', unit: current[row.id]?.unit || '' } }))} />
          <TextField size="small" placeholder="结果" value={finding[row.id]?.value || ''} onChange={event => setFinding(current => ({ ...current, [row.id]: { ...current[row.id], label: current[row.id]?.label || '', value: event.target.value, unit: current[row.id]?.unit || '' } }))} />
          <TextField size="small" placeholder="单位" value={finding[row.id]?.unit || ''} onChange={event => setFinding(current => ({ ...current, [row.id]: { ...current[row.id], label: current[row.id]?.label || '', value: current[row.id]?.value || '', unit: event.target.value } }))} />
          <Button size="small" onClick={async () => { const item = finding[row.id]; try { await httpClient.post(`/clinical/reports/${row.id}/findings`, { ...item, expected_version: row.mutation_version }); await load(selected, tab); } catch { setError("报告可能已变化，请重新加载并核实后再操作。"); } }}>记入人工解读</Button>
          <Button size="small" onClick={async () => { try { await httpClient.post(`/clinical/reports/${row.id}/review`, { accepted: true, note: reviewNote[row.id] || '', expected_version: row.mutation_version }); await load(selected, tab); } catch { setError('报告可能已变化，请重新加载并核实后再审核。'); } }}>通过审核</Button>
          <Button size="small" color="warning" onClick={async () => { try { await httpClient.post(`/clinical/reports/${row.id}/review`, { accepted: false, note: reviewNote[row.id] || '', expected_version: row.mutation_version }); await load(selected, tab); } catch { setError('报告可能已变化，请重新加载并核实后再审核。'); } }}>退回</Button>
        </>}
      </Paper>)}
    </Stack>}
    {patientDataReady && tab === 'voice' && <Stack spacing={2}>
      <Alert severity="info">录音将保存原声，需本人同意。</Alert>
      <Button size="small" variant={consent ? 'contained' : 'outlined'} onClick={() => setConsent(true)}>同意保存本次录音</Button>
      <Button variant="outlined" disabled={!consent || !selected} onClick={async () => {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          const recorder = new MediaRecorder(stream);
          const chunks: Blob[] = [];
          let heard = '';
          const speechWindow = window as Window & { SpeechRecognition?: new () => { lang: string; continuous: boolean; onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; start: () => void; stop: () => void }; webkitSpeechRecognition?: new () => { lang: string; continuous: boolean; onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; start: () => void; stop: () => void } };
          const SpeechRecognition = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;
          const recognition = SpeechRecognition ? new SpeechRecognition() : null;
          if (recognition) {
            recognition.lang = 'zh-CN';
            recognition.continuous = true;
            recognition.onresult = event => {
              heard = Array.from(event.results).map(result => result[0]?.transcript || '').join('');
            };
            try { recognition.start(); } catch { heard = ''; }
          }
          recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
          recorder.onstop = async () => {
            stream.getTracks().forEach(track => track.stop());
            try { recognition?.stop(); } catch { /* 识别器可能已经结束 */ }
            const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
            const form = new FormData();
            form.set('file', new File([blob], 'voice.webm', { type: blob.type }));
            form.set('consent', 'true');
            if (heard.trim()) form.set('browser_transcript', heard.trim());
            try {
              await sendFile(`/clinical/patients/${selected}/voice`, form);
              await load(selected, tab);
            } catch {
              setError('上传语音失败，请重试。');
            }
          };
          recorder.start();
          window.setTimeout(() => { if (recorder.state !== 'inactive') recorder.stop(); }, 5000);
        } catch {
          await httpClient.post(`/clinical/patients/${selected}/voice-events`, { kind: 'permission_denied' }).catch(() => undefined);
          setError('没有拿到麦克风权限。这次失败已记下，没有保存录音，也没有生成转写。');
        }
      }}>录制 5 秒语音</Button>
      {voiceEvents.map(event => <Typography key={event.id}>失败记录：麦克风权限被拒绝</Typography>)}
      {voice.map(row => <Box key={row.id}>
        <Typography>语音 {row.size} 字节，转写：{displayLabel[row.transcription_status] || row.transcription_status}</Typography>
        {row.transcript && <Typography color="text.secondary">{row.transcript}</Typography>}
        <Button size="small" onClick={async () => {
          try {
            const { data } = await httpClient.get(`/clinical/voice/${row.id}/content`, { responseType: 'blob' });
            const url = URL.createObjectURL(data);
            const audio = new Audio(url);
            audio.onended = () => URL.revokeObjectURL(url);
            await audio.play();
          } catch {
            setError('播放原录音失败，请重试。');
          }
        }}>播放原录音</Button>
        <TextField size="small" placeholder="听原声后填写转写" value={transcriptDraft[row.id] || ''} onChange={event => setTranscriptDraft(current => ({ ...current, [row.id]: event.target.value }))} />
        <Button variant="contained" size="small" onClick={async () => {
          try {
            await httpClient.post(`/clinical/voice/${row.id}/transcript`, { text: transcriptDraft[row.id] || '' });
            await load(selected, tab);
          } catch {
            setError('保存人工转写失败，请重试。');
          }
        }}>保存人工转写</Button>
      </Box>)}
    </Stack>}
    {patientDataReady && tab === 'indicators' && <Stack spacing={2}>
      <Alert severity="info">{indicators?.message || '还没有对照结果。'}</Alert>
      {indicators?.coverage && <Typography>已有审核结果的指标 {indicators.coverage.matched} / {indicators.coverage.defined}</Typography>}
      {indicators?.within_bounds && <Typography>落在医护录入上下限内的 {indicators.within_bounds.inside} / {indicators.within_bounds.compared}</Typography>}
      {(indicators?.indicators || []).map(item => <Typography key={item.id}>{item.label}：{item.value ?? '无已审核结果'} {item.source_unit}{item.report_date && `（报告日期 ${item.report_date}）`}，{displayLabel[item.state || ''] || item.state}{item.icf_code ? `，ICF 编码 ${item.icf_code}（只保存，不评分）` : ''}</Typography>)}
      {clinical && <>
        <TextField size="small" label="指标名称" value={rule.label} onChange={event => setRule(current => ({ ...current, label: event.target.value }))} />
        <TextField size="small" label="对应的已审核项目名" value={rule.source_label} onChange={event => setRule(current => ({ ...current, source_label: event.target.value }))} />
        <TextField size="small" label="单位" value={rule.unit} onChange={event => setRule(current => ({ ...current, unit: event.target.value }))} />
        <TextField size="small" label="下限（选填）" value={rule.low} onChange={event => setRule(current => ({ ...current, low: event.target.value }))} />
        <TextField size="small" label="上限（选填）" value={rule.high} onChange={event => setRule(current => ({ ...current, high: event.target.value }))} />
        <TextField size="small" label="ICF 编码（选填，不参与评分）" value={rule.icf_code} onChange={event => setRule(current => ({ ...current, icf_code: event.target.value }))} />
        <Button variant="outlined" onClick={async () => {
          const low = rule.low.trim() === '' ? null : Number(rule.low);
          const high = rule.high.trim() === '' ? null : Number(rule.high);
          if ((low !== null && !Number.isFinite(low)) || (high !== null && !Number.isFinite(high))
              || (low !== null && high !== null && low > high)) {
            setError('请核对上下限，输入有效数字并确保下限不超过上限。');
            return;
          }
          try {
            await httpClient.post('/clinical/indicators', {
              label: rule.label, source_label: rule.source_label, unit: rule.unit, icf_code: rule.icf_code, low, high,
            });
          } catch {
            setError('指标保存未确认，请核对输入并刷新字典。');
            return;
          }
          setRule({ label: '', source_label: '', unit: '', low: '', high: '', icf_code: '' });
          if (selected) await load(selected, tab);
        }}>保存这条指标</Button>
        {(indicators?.indicators || []).map(item => <Button key={`retire-${item.id}`} size="small" onClick={async () => {
          try {
            await httpClient.post(`/clinical/indicators/${item.id}/retire`);
            if (selected) await load(selected, tab);
          } catch {
            setError('停用指标失败，请重试。');
          }
        }}>停用 {item.label}</Button>)}
      </>}
      {selected && <Button size="small" onClick={async () => {
        try {
          const { data } = await httpClient.get(`/clinical/patients/${selected}/indicators.csv`, { responseType: 'blob' });
          const url = URL.createObjectURL(data);
          const anchor = document.createElement('a');
          anchor.href = url; anchor.download = 'indicators.csv'; anchor.click();
          URL.revokeObjectURL(url);
        } catch {
          setError('下载指标对照失败，请重试。');
        }
      }}>下载这次对照</Button>}
    </Stack>}
    {patientDataReady && tab === 'scope' && scope && <Stack spacing={2}>
      <Alert severity={scope.clinical_access ? 'info' : 'warning'}>{scope.share_granted ? '此患者已有生效的跨中心授权。' : scope.message}</Alert>
      {shareError && <Alert severity="warning">共享申请记录暂时无法加载。
        <Button size="small" onClick={() => void load(selected, 'scope')}>重试</Button>
      </Alert>}
      {clinical && scope.clinical_access && <>
        <TextField size="small" label="目标项目编号" value={targetProject} onChange={event => setTargetProject(event.target.value)} />
        <TextField size="small" label="申请原因" value={shareReason} onChange={event => setShareReason(event.target.value)} />
        <Button variant="outlined" onClick={async () => {
          const projectId = Number(targetProject.trim());
          if (!targetProject.trim() || !Number.isInteger(projectId) || projectId <= 0) {
            setError('请输入有效的目标项目编号。');
            return;
          }
          try {
            await httpClient.post(`/clinical/patients/${selected}/shares`, { target_project_id: projectId, reason: shareReason });
            setShareReason('');
            await load(selected, tab);
          } catch {
            setError('提交共享申请失败，请核对信息后重试。');
          }
        }}>提交共享申请</Button>
      </>}
      {shares.map(row => <Box key={row.id}>
        <Typography>目标项目 {row.target_project_id}，状态 {SHARE_STATUS[row.status] ?? row.status}</Typography>
        {row.can_withdraw && <Button size="small" onClick={async () => {
          try {
            await httpClient.post(`/clinical/shares/${row.id}/withdraw`);
            await load(selected, tab);
          } catch {
            setError('撤回共享申请失败，请重试。');
          }
        }}>撤回申请</Button>}
      </Box>)}
    </Stack>}
  </Box>;
}
