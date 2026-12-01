import PatientSelect from '../../components/common/PatientSelect';
import React, { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Paper, Stack, Tab, Tabs, TextField, Typography } from '@mui/material';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import httpClient from '../../services/httpClient';
import { patientDomainErrorCopy } from '../../services/patientErrors';
import type { RootState } from '../../store';
import type { PatientOption } from '../../hooks/usePatientOptions';
import { CLINICAL_RECORD_TABS, type PatientDirectoryContext } from '../../utils/clinicalNavigation';
import { useInterface } from '../../interface/InterfaceProvider';
import EducationCoursePanel from './EducationCoursePanel';

interface Portrait {
  recorded_at: string;
  patient: { id: string; name: string; source_project_id?: number | null };
  followups: Array<{ id: string; status: string; scheduled_time: string; actual_time: string; void: boolean; display_state: string }>;
  plans: Array<{ id: string; status: string; void: boolean; published: boolean; published_time: string }>;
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

async function sendFile(url: string, body: FormData) {
  return httpClient.post(url, body, { transformRequest: [(data, headers) => { headers.delete('Content-Type'); return data; }] });
}

export default function ClinicalWorkbench() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor ? <ClinicalWorkspace key={`${actor.role}:${actor.id}`} actor={actor} /> : null;
}

function ClinicalWorkspace({ actor }: { actor: NonNullable<RootState['auth']['user']> }) {
  const { text } = useInterface();
  const location = useLocation();
  const [chosen, setChosen] = useState<PatientOption | null>(null);
  const routeState = location.state as { patientDirectory?: PatientDirectoryContext; workspacePatient?: PatientOption } | null;
  const previousDirectory = routeState?.patientDirectory;
  const returnDirectory = previousDirectory?.actorId === actor.id && previousDirectory.role === actor.role ? previousDirectory : null;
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
  const tab = CLINICAL_RECORD_TABS.includes(queryTab) ? queryTab : 'portrait';
  const [portrait, setPortrait] = useState<Portrait | null>(null);
  const [materials, setMaterials] = useState<Material[]>([]);
  const [feedback, setFeedback] = useState('');
  const [reports, setReports] = useState<ReportRow[]>([]);
  const [reportDate, setReportDate] = useState('');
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
      if (!cancelled) setSelf({ accountId: String(actor.id), patientId: String(data.patient_id || '') });
    }).catch(error => {
      if (!cancelled) setContextError(patientDomainErrorCopy(error) ?? '无法解析当前患者档案，请刷新后重试。');
    });
    return () => { cancelled = true; };
  }, [actor?.id, actor?.role, contextRevision]);

  const handlePatientChange = (id: string) => {
    const next = new URLSearchParams(searchParams);
    if (id) next.set('patientId', id);
    else next.delete('patientId');
    setSearchParams(next, { replace: true, state: location.state });
  };

  const handleTabChange = (_event: React.SyntheticEvent, nextTab: string) => {
    const next = new URLSearchParams(searchParams);
    if (nextTab === 'portrait') next.delete('tab');
    else next.set('tab', nextTab);
    setSearchParams(next, { replace: true, state: location.state });
  };

  const load = async (id: string, resource = tab) => {
    if (!id) return;
    const request = (requestGeneration.current[resource] || 0) + 1;
    requestGeneration.current[resource] = request;
    setResourceStatus(current => ({ ...current, [resource]: { patientId: id, loading: true, error: '' } }));
    const isCurrent = () => requestGeneration.current[resource] === request && id === patientId;
    try {
      if (resource === 'portrait') {
        const { data } = await httpClient.get(`/clinical/patients/${id}/portrait`);
        if (!isCurrent()) return;
        setPortrait(data);
      } else if (resource === 'education') {
        const { data } = await httpClient.get('/clinical/education', { params: { patient_id: id } });
        if (!isCurrent()) return;
        setMaterials(data.materials || []);
      } else if (resource === 'reports') {
        const { data } = await httpClient.get(`/clinical/patients/${id}/reports`);
        if (!isCurrent()) return;
        setReports(data.reports || []);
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
  };

  useEffect(() => {
    if (patientId) void load(patientId, tab);
    return () => { requestGeneration.current[tab] = (requestGeneration.current[tab] || 0) + 1; };
  }, [patientId, tab]);

  useEffect(() => {
    setError('');
    setFeedback('');
    setReportDate('');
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
  const selectedPatientName = (chosen?.id === selected ? chosen?.name : '')
    || (returnDirectory?.patientId === selected ? returnDirectory?.patientName : '')
    || (routeState?.workspacePatient?.id === selected ? routeState?.workspacePatient?.name : '')
    || (resourceStatus.portrait?.patientId === selected && portrait?.patient?.id === selected ? portrait?.patient.name : '') || selected;
  const workspacePath = actor.role === 'health_manager' ? '/app/health-manager' : '/app/doctor';
  const patientDataReady = Boolean(selected && resourceStatus[tab]?.patientId === selected && !resourceStatus[tab]?.loading && !resourceStatus[tab]?.error);

  const isCareStaff = actor.role === 'doctor' || actor.role === 'health_manager';
  const patientQuery = encodeURIComponent(selected);
  const returnTo = location.pathname + location.search;
  const actions = [
    [text('健康档案', 'Health record'), `${workspacePath}/health-records/${patientQuery}`],
    [text('患者随访', 'Patient follow-ups'), `${workspacePath}/follow-ups?patientId=${patientQuery}`],
    [text('康复训练方案', 'Rehabilitation plan'), `/app/rehab-plans?patientId=${patientQuery}`],
    [text('数据监测', 'Monitoring'), `${workspacePath}/monitoring/${patientQuery}`],
    [text('医患沟通', 'Care messages'), `${workspacePath}/communications/${patientQuery}`],
  ];
  const secondaryActions = [
    [text('ICF 评估', 'ICF assessment'), `${workspacePath}/icf?patientId=${patientQuery}`],
    [text('训练进度', 'Training progress'), `/app/rehab-progress?patientId=${patientQuery}`],
    [text('患者设备', 'Patient devices'), `${workspacePath}/devices?patientId=${patientQuery}`],
  ];

  return <Box>
    {returnDirectory && <Button component={Link} to={`${workspacePath}/patients`}
      state={{ patientDirectory: returnDirectory }} size="small" sx={{ mb: 1 }}>
      {text('返回患者目录', 'Back to patient directory')}
    </Button>}
    <Typography variant="h5" component="h1" sx={{ mb: 2 }}>
      {isCareStaff ? text('患者工作区', 'Patient workspace') : text('患者记录', 'Clinical records')}
    </Typography>
    {(isCareStaff || actor.role === 'admin') && <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mb: 2 }}>
      <PatientSelect size="small" label={text('选择患者', 'Select a patient')} role={actor.role} actorId={actor.id}
        value={selected ? { id: selected, name: selectedPatientName } : undefined}
        sx={{ width: { xs: '100%', sm: 340 } }} onChange={patient => {
          setChosen(patient);
          handlePatientChange(patient?.id ?? '');
        }} />
      {actor.role === 'admin' && <TextField size="small" label="患者编号" value={patientId}
        onChange={event => handlePatientChange(event.target.value)} />}
    </Stack>}
    {selected && isCareStaff && <Paper variant="outlined" sx={{ mb: 2, p: { xs: 1.5, sm: 2 }, position: { xs: 'static', sm: 'sticky' }, top: 64, zIndex: 1 }}>
      <Typography variant="subtitle1" fontWeight={600} sx={{ mb: 1 }}>
        {text('当前患者：', 'Current patient: ')}{selectedPatientName}
      </Typography>
      <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
        {actions.map(([label, to]) => <Button key={to} size="small" variant="outlined" component={Link} to={to}
          state={{ returnTo, patientDirectory: returnDirectory }}>{label}</Button>)}
      </Stack>
      <Box component="details" sx={{ mt: 1, '& summary': { cursor: 'pointer', color: 'text.secondary', fontSize: '0.875rem' } }}>
        <summary>{text('评估、进度与设备', 'Assessment, progress and devices')}</summary>
        <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
          {secondaryActions.map(([label, to]) => <Button key={to} size="small" component={Link} to={to}
            state={{ returnTo, patientDirectory: returnDirectory }}>{label}</Button>)}
        </Stack>
      </Box>
    </Paper>}
    {contextError && <Alert severity="warning" sx={{ mb: 2 }}>{contextError}
      <Button size="small" onClick={() => setContextRevision(value => value + 1)}>重试</Button>
    </Alert>}
    {error && <Alert severity="warning" sx={{ mb: 2 }}>{error}</Alert>}
    {resourceStatus[tab]?.patientId === selected && resourceStatus[tab]?.error && <Alert severity="warning" sx={{ mb: 2 }}>
      {resourceStatus[tab].error} <Button size="small" onClick={() => void load(selected, tab)}>重试</Button>
    </Alert>}
    {selected && !patientDataReady && !error && !resourceStatus[tab]?.error && <Typography role="status" color="text.secondary" sx={{ mb: 2 }}>
      {text('正在加载所选患者资料…', 'Loading the selected patient records…')}
    </Typography>}
    {!selected && actor.role === 'patient' && !contextError && <Typography role="status" color="text.secondary" sx={{ mb: 2 }}>
      正在解析本人患者档案…
    </Typography>}
    {!selected && actor.role !== 'admin' && actor.role !== 'patient' && <Alert severity="info" sx={{ mb: 2 }}>
      {text('选择患者后查看档案、报告、宣教和健康指标。', 'Select a patient to view records, reports, education and health indicators.')}
    </Alert>}
    {selected && <Tabs aria-label={text('患者资料', 'Patient information')} value={tab} onChange={handleTabChange}
      variant="scrollable" scrollButtons="auto" sx={{ mb: 2 }}>
      <Tab value="portrait" label={text('画像', 'Overview')} /><Tab value="education" label={text('宣教', 'Education')} />
      <Tab value="reports" label={text('报告', 'Reports')} /><Tab value="voice" label={text('语音', 'Voice')} />
      <Tab value="indicators" label={text('指标', 'Indicators')} /><Tab value="scope" label={text('项目范围', 'Project scope')} />
    </Tabs>}
    {patientDataReady && tab === 'portrait' && portrait && <Stack spacing={1}>
      <Typography>{portrait.patient.name}，来源项目 {portrait.patient.source_project_id ?? '未标记'}，读取时间 {portrait.recorded_at}</Typography>
      <Typography>缺少可用时间的随访：{portrait.missing_followup_time}；计划已过仍未完成：{portrait.overdue_followups}</Typography>
      {portrait.followups.map(row => <Typography key={row.id}>随访 {row.status}，{displayLabel[row.display_state] || row.display_state}，计划时间{timeLabel[row.scheduled_time]}，实际时间{timeLabel[row.actual_time]}</Typography>)}
      {portrait.plans.map(row => <Typography key={row.id}>方案 {row.status}{row.void ? '（作废，不作为当前方案）' : row.published ? '（已发布）' : '（未发布）'}</Typography>)}
      {portrait.timeline.length === 0 && <Typography>还没有随访、方案、宣教、报告或语音记录。</Typography>}
      {portrait.timeline.map(item => <Typography key={`${item.kind}-${item.id}`} color="text.secondary">{displayLabel[item.kind] || item.kind} · {displayLabel[item.state] || item.state}</Typography>)}
    </Stack>}
    {patientDataReady && tab === 'education' && <Stack spacing={2}>
      {clinical && <EducationCoursePanel patientId={selected} />}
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
          <Button size="small" onClick={async () => { await httpClient.post(`/clinical/education/assignments/${item.assignment_id}/guidance`, { guidance: guidance[item.assignment_id!] || '' }); await load(selected); }}>保存指导</Button>
        </>}
      </Box>)}
      {actor.role === 'patient' && materials.filter(item => item.assignment_id && item.status !== 'read').map(item => <Box key={item.assignment_id}>
        <TextField size="small" fullWidth label="阅读反馈" value={feedback} onChange={event => setFeedback(event.target.value)} />
        <Button sx={{ mt: 1 }} onClick={async () => { await httpClient.post(`/clinical/education/assignments/${item.assignment_id}/read`, { feedback }); setFeedback(''); await load(selected); }}>标记已读</Button>
      </Box>)}
    </Stack>}
    {patientDataReady && tab === 'reports' && <Stack spacing={2}>
      <Alert severity="info">{text('带文字的报告会摘录数值。扫描页需要配置视觉模型。摘录的数值须经人工审核后才参与对照。', 'Numbers are extracted from text reports. Scanned pages require a vision model. Extracted values are used for comparison after human review.')}</Alert>
      <TextField size="small" type="date" label="报告日期" value={reportDate} InputLabelProps={{ shrink: true }} onChange={event => setReportDate(event.target.value)} />
      <Button variant="outlined" component="label">上传报告
        <input hidden type="file" accept="application/pdf,image/jpeg,image/png" onChange={async event => {
          const file = event.target.files?.[0];
          if (!file || !selected) return;
          const form = new FormData();
          form.set('file', file); form.set('report_date', reportDate); form.set('stated_patient_id', selected);
          await sendFile(`/clinical/patients/${selected}/reports`, form); await load(selected);
        }} />
      </Button>
      {reports.map(row => <Box key={row.id}>
        <Typography>{row.filename}，日期 {row.report_date}，识别状态：{row.parse_status === 'model_suggested' ? '已摘录，待审核' : '未自动识别'}，审核：{row.review_status === 'pending' ? '待人工审核' : row.review_status === 'reviewed' ? row.review_current ? '已审核当前内容' : '历史审核，需重新核实当前内容' : '已退回'}</Typography>
        <Typography color="text.secondary">从原文抽出的数字还不是已确认指标。人工填写的项目标明来自原件。</Typography>
        {(row.extracted_values || []).map(item => <Typography key={`${row.id}-x-${item.label}-${item.value}`}>{item.label} {item.value} {item.unit}（{item.source}）</Typography>)}
        {(row.findings || []).map(item => <Typography key={`${row.id}-${item.label}`}>{item.label} {item.value} {item.unit}（{item.source}）</Typography>)}
        {row.review_note && <Typography color="text.secondary">{row.review_note}</Typography>}
        {clinical && row.review_history?.map((event, index) => <Typography key={`${row.id}-review-${index}`} variant="caption" display="block">
          {event.content_revision ? `内容版本 ${event.content_revision}` : '历史未版本化审核'}：{event.accepted ? '通过' : '退回'}，{event.note || '未记录说明'}
        </Typography>)}
        <Button size="small" onClick={async () => {
          const { data } = await httpClient.get(`/clinical/reports/${row.id}/content`, { responseType: 'blob' });
          window.open(URL.createObjectURL(data), '_blank');
        }}>查看原件</Button>
        {clinical && <>
          <TextField size="small" placeholder="人工审核说明" value={reviewNote[row.id] || ''} onChange={event => setReviewNote(current => ({ ...current, [row.id]: event.target.value }))} />
          <TextField size="small" placeholder="项目" value={finding[row.id]?.label || ''} onChange={event => setFinding(current => ({ ...current, [row.id]: { ...current[row.id], label: event.target.value, value: current[row.id]?.value || '', unit: current[row.id]?.unit || '' } }))} />
          <TextField size="small" placeholder="结果" value={finding[row.id]?.value || ''} onChange={event => setFinding(current => ({ ...current, [row.id]: { ...current[row.id], label: current[row.id]?.label || '', value: event.target.value, unit: current[row.id]?.unit || '' } }))} />
          <TextField size="small" placeholder="单位" value={finding[row.id]?.unit || ''} onChange={event => setFinding(current => ({ ...current, [row.id]: { ...current[row.id], label: current[row.id]?.label || '', value: current[row.id]?.value || '', unit: event.target.value } }))} />
          <Button size="small" onClick={async () => { const item = finding[row.id]; try { await httpClient.post(`/clinical/reports/${row.id}/findings`, { ...item, expected_version: row.mutation_version }); await load(selected); } catch { setError("报告可能已变化，请重新加载并核实后再操作。"); } }}>记入人工解读</Button>
          <Button size="small" onClick={async () => { try { await httpClient.post(`/clinical/reports/${row.id}/review`, { accepted: true, note: reviewNote[row.id] || '', expected_version: row.mutation_version }); await load(selected); } catch { setError('报告可能已变化，请重新加载并核实后再审核。'); } }}>通过审核</Button>
          <Button size="small" color="warning" onClick={async () => { try { await httpClient.post(`/clinical/reports/${row.id}/review`, { accepted: false, note: reviewNote[row.id] || '', expected_version: row.mutation_version }); await load(selected); } catch { setError('报告可能已变化，请重新加载并核实后再审核。'); } }}>退回</Button>
        </>}
      </Box>)}
    </Stack>}
    {patientDataReady && tab === 'voice' && <Stack spacing={2}>
      <Alert severity="info">{text('浏览器识别的文字待确认。听取原声并保存后，才算完成人工转写。', 'Browser speech recognition is a suggestion. Review the recording and save the text to complete transcription.')}</Alert>
      <Alert severity="info">录音前需要同意保存这段语音。系统保存原声。浏览器识别出的文字标为待确认，听原声核对后再保存。</Alert>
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
            await sendFile(`/clinical/patients/${selected}/voice`, form);
            await load(selected);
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
          const { data } = await httpClient.get(`/clinical/voice/${row.id}/content`, { responseType: 'blob' });
          const audio = new Audio(URL.createObjectURL(data));
          await audio.play();
        }}>播放原录音</Button>
        <TextField size="small" placeholder="听原声后填写转写" value={transcriptDraft[row.id] || ''} onChange={event => setTranscriptDraft(current => ({ ...current, [row.id]: event.target.value }))} />
        <Button size="small" onClick={async () => { await httpClient.post(`/clinical/voice/${row.id}/transcript`, { text: transcriptDraft[row.id] || '' }); await load(selected); }}>保存人工转写</Button>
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
          if (selected) await load(selected);
        }}>保存这条指标</Button>
        {(indicators?.indicators || []).map(item => <Button key={`retire-${item.id}`} size="small" onClick={async () => {
          await httpClient.post(`/clinical/indicators/${item.id}/retire`);
          if (selected) await load(selected);
        }}>停用 {item.label}</Button>)}
      </>}
      {selected && <Button size="small" onClick={async () => {
        const { data } = await httpClient.get(`/clinical/patients/${selected}/indicators.csv`, { responseType: 'blob' });
        const url = URL.createObjectURL(data);
        const anchor = document.createElement('a');
        anchor.href = url; anchor.download = 'indicators.csv'; anchor.click();
        URL.revokeObjectURL(url);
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
          await httpClient.post(`/clinical/patients/${selected}/shares`, { target_project_id: Number(targetProject), reason: shareReason });
          setShareReason(''); await load(selected);
        }}>提交共享申请</Button>
      </>}
      {shares.map(row => <Box key={row.id}>
        <Typography>目标项目 {row.target_project_id}，状态 {SHARE_STATUS[row.status] ?? row.status}</Typography>
        {row.can_withdraw && <Button size="small" onClick={async () => { await httpClient.post(`/clinical/shares/${row.id}/withdraw`); await load(selected); }}>撤回申请</Button>}
      </Box>)}
    </Stack>}
  </Box>;
}
