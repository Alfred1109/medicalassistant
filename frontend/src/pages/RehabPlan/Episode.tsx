import AutoAwesome from '@mui/icons-material/AutoAwesome';
import SectionDisclosure from '../../components/common/SectionDisclosure';
import { ReportPeriods } from './ReportPeriods';
import { CareVisit, VisitLink } from './CareVisit';
import type { Overview } from './PlanOverview';
import { useDecision } from '../../hooks/useDecision';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Box, Divider, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel,
  MenuItem, Stack, TextField, Typography } from '@mui/material';
import api from '../../services/httpClient';
import { nextOperationAttempt, OperationAttempt, workbenchError } from '../../utils/rehabClinicalWorkbench';

import { CoordinationReview, stageReview, validateAdvice, type Advice } from './CoordinationReview';
import type { PlanStage } from '../../utils/clinicalNavigation';

type Ref = { id: string; version: number };
type Assignment = {
  revision: number; episode_id: string | null; goal: { target: string; measure: string; due: string };
  monitoring: string; evidence: Ref[]; outcome: string; conclusion: string | null;
};
type Course = {digest:string; ready:boolean; closure?:{outcome:string; conclusion:string; at:string};
  members:{plan_id:string; name:string; target:string; status:string; reassessment?:Ref; completed_at?:string}[]};
type Snapshot = {
  overview?: Overview;
  pending_analysis?: { run: string; at: string };
  course?:Course;
  decisions?:{note:string; decision:string; source:string; at:string}[];
  plan_id: string; context: { patient_id: string; latest_vital_at?: string; next_visit_at?: string };
  assignment: Assignment | null; closed: boolean; requires_binding: boolean;
  courses: {id: string; concluded?:boolean; title: string; created_at: string}[];
  related?: {plan_id: string; goal: Assignment['goal']; outcome: string}[];
  visits: (Ref & {title: string; reviewed_at: string})[]; more: boolean;
  reviews?: {at:string; note:string; current:boolean}[];
  facts?: {chart_revision?:number; revision:number; assessments:number; report_windows:number[]; reports: number; verified: number; stale: boolean; expired_cycles: number; pending_review: boolean};
};
type Brief = { references?: {title:string; version:string}[]; reviewed:boolean; digest:string; facts: Snapshot["facts"]; source: string; items: {code: string; text: string}[] };
const empty: Assignment = { revision: 0, episode_id: null, goal: {target: '', measure: '', due: ''},
  monitoring: 'active', evidence: [], outcome: 'tracking', conclusion: null };
const time = (v?: string) => v ? new Date(v).toLocaleString('zh-CN', {hour12:false}) : '暂无';
const same = (a: Ref, b: Ref) => a.id === b.id && a.version === b.version;
const outcomes: Record<string,string> = { tracking: '跟踪中', achieved: '已达成', not_achieved: '未达成', unknown: '无法评价' };

const episodePath = (planId:string) => '/rehabilitation/publications/plans/' + encodeURIComponent(planId) + '/episode';

export async function readEpisode(planId:string,patientId:string,skip=0,signal?:AbortSignal) {
  const {data} = await api.get<Snapshot>(episodePath(planId), {params:{skip},signal});
  if (data.plan_id !== planId || data.context.patient_id !== patientId) throw Error();
  return data;
}

export function EpisodeFacts({ data, showPeriods = true }: { data: Snapshot; showPeriods?: boolean }) {
  const { facts, overview } = data;
  if (!facts) return null;
  return <Stack spacing={0.5}>
    {facts.chart_revision && <Typography variant="body2">病历档案 · 第 {facts.chart_revision} 版（仅标记版本，未解读正文）</Typography>}
    <Typography variant="body2">本方案自报 {facts.reports} 条，其中已核验 {facts.verified} 条。到期待验收周期 {facts.expired_cycles} 个。</Typography>
    <Typography variant="body2">方案评估 {facts.assessments} 条</Typography>
    {showPeriods && (overview?.periods ? <ReportPeriods periods={overview.periods} /> :
      facts.report_windows && <Typography variant="body2" color="text.secondary">
        最近连续两个完整 14 天时段（不含今天，北京时间），自报分别为 {facts.report_windows.join('、')} 条。记录量不代表依从性或疗效。
      </Typography>)}
  </Stack>;
}

export default function Episode({ planId, patientId, doctor, disabled, onSaved, contextLabel, stage, onStage, identity, task }: {
  task?: { label: string; claimedByOther?: boolean; onReviewed: (current: boolean) => void };
  stage?: PlanStage; onStage?: (stage: PlanStage) => void; identity?: string;
  contextLabel?: string;
  planId: string; patientId: string; doctor: boolean; disabled: boolean; onSaved: () => void;
}) {
  const titleId = useId();
  const { ask, prompt } = useDecision(patientId + planId);
  const [reviewResult, setReviewResult] = useState<'current' | 'unconfirmed'>();
  const url = episodePath(planId);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Snapshot>();
  const [form, setForm] = useState(empty);
  const [brief, setBrief] = useState<Brief>();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [advice,setAdvice] = useState<Advice>();
  const [resumeNotice, setResumeNotice] = useState('');
  const [expired, setExpired] = useState(false);
  const [decision,setDecision] = useState('');
  const [receipt,setReceipt] = useState<{ message: string; adopted?: boolean }>();
  const [createdVisit,setCreatedVisit] = useState('');
  const [outcome,setOutcome] = useState('');
  const [summary,setSummary] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const attempt = useRef<OperationAttempt | null>(null);
  const closureNotice = useRef<HTMLDivElement>(null);
  const focusAfterConclusion = useRef(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const focusAfterReview = useRef(false);
  const analysisResult = useRef<HTMLDivElement>(null);
  const analysisError = useRef<HTMLDivElement>(null);
  const focusAnalysis = useRef(false);
  useLayoutEffect(() => {
    if (createdVisit) analysisResult.current?.focus();
  }, [createdVisit]);
  useLayoutEffect(() => {
    if (!busy && focusAnalysis.current) {
      focusAnalysis.current = false;
      (analysisError.current || analysisResult.current || closeButton.current)?.focus();
    }
    if (!busy && focusAfterConclusion.current && closureNotice.current) {
      focusAfterConclusion.current = false;
      closureNotice.current.focus();
      closureNotice.current.scrollIntoView({block:'center'});
    }
    // The submitted review removes its own button. Keep Escape and Tab inside the dialog.
    if (!busy && focusAfterReview.current) {
      focusAfterReview.current = false;
      closeButton.current?.focus({ preventScroll: true });
    }
  }, [busy]);
  const editable = !task && doctor && !data?.closed && !busy && !decision.trim();
  const change = async (patch: Partial<Assignment>) => {
    if (note.trim() && !await ask('discard', '修改疗程会清空未保存的随访准备记录，继续吗？')) return;
    setNote(''); setAdvice(undefined); setReceipt(undefined); setCreatedVisit(''); setForm({...form, ...patch}); setDirty(true); setBrief(undefined); setSaved(false);
  };
  async function analyze() {
    setResumeNotice('');
    focusAnalysis.current = true;
    setAdvice(undefined); setReceipt(undefined); setCreatedVisit(''); setExpired(false);
    const {data:result} = await api.post<Advice>(url + '/agent', {}, {timeout:20000});
    setAdvice(validateAdvice(result));
    setData(previous => previous && {...previous, pending_analysis: undefined});
  }
  async function resume(pending: NonNullable<Snapshot['pending_analysis']>) {
    focusAnalysis.current = true;
    if (!/^[a-f0-9]{24}$/.test(pending.run)) throw Error();
    const {data: result} = await api.get(url + '/agent/' + pending.run);
    if (result?.status === 'changed' || result?.status === 'unavailable') {
      const changes = Array.isArray(result.stages) ? result.stages.join('、') : '';
      setResumeNotice(result.status === 'changed'
        ? (changes || '协作依据') + '已变化，旧分析已停用。请重新分析。'
        : '这次分析已处理或已被替换，请刷新疗程。');
    } else {
      if (result?.status !== 'current' || result.patient_id !== patientId ||
          result.plan_id !== planId || result.advice?.run !== pending.run) throw Error();
      setAdvice(validateAdvice(result.advice));
      setResumeNotice('已接续 ' + time(pending.at) + ' 的分析，系统比对未发现依据变化，未再次调用模型。');
    }
    setData(previous => previous && {...previous, pending_analysis: undefined});
  }
  function start(withAnalysis: boolean) {
    setReviewResult(undefined); setOpen(true); setReceipt(undefined); setCreatedVisit(''); setBrief(undefined); setNote(''); setSaved(false);
    setExpired(false); setAdvice(undefined); setDecision('');
    void run(async () => {
      const snapshot = await read();
      if (withAnalysis) {
        if (snapshot.pending_analysis) await resume(snapshot.pending_analysis);
        else await analyze();
      }
    });
  }
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); }
    catch (e) {
      const status = (e as {response?: {status?: number}}).response?.status;
      if (status && [401, 403, 404].includes(status)) {
        setReceipt(undefined); setCreatedVisit(''); setExpired(false); setAdvice(undefined); setDecision(''); setData(undefined); setBrief(undefined); setForm(empty); setNote(''); setDirty(false); setSaved(false);
      }
      setError(workbenchError(e, '操作失败，请重试或刷新疗程。'));
    }
    finally { setBusy(false); }
  }
  async function read(more = false) {
    const next = await readEpisode(planId, patientId, more ? data?.visits.length : 0);
    if (more && data) {
      setData({...data, visits: [...data.visits, ...next.visits], more: next.more});
    } else {
      setResumeNotice('');
      setExpired(false); setAdvice(undefined); setDecision(''); setSummary(''); setOutcome('');
      setNote(''); setData(next); setForm(next.assignment || empty); setDirty(false); setBrief(undefined);
    }
    return next;
  }
  const discard = async () => (!dirty && !note.trim() && !decision.trim() && !summary.trim() && !outcome) || ask('discard', '放弃未保存的疗程修改、协作意见或随访准备记录？');
  const goToStage = async (next: PlanStage) => {
    if (!onStage || busy || !await discard()) return;
    setOpen(false); setData(undefined); setDirty(false); onStage(next);
  };
  const close = async () => {
    if (busy || !await discard()) return;
    setOpen(false); setData(undefined); setDirty(false);
    if (reviewResult) task?.onReviewed(reviewResult === 'current');
  };
  const reviewBrief = () => run(async () => {
    if (task?.claimedByOther) return;
    if (!brief) return;
    const { data: result } = await api.post<{ reviewed: boolean }>(url + '/brief/review', { digest: brief.digest, note: note.trim() });
    if (result?.reviewed !== true) {
      setError('未能确认清单核对结果，请刷新疗程核对记录，勿重复提交。');
      return;
    }
    if (!task) onSaved();
    setReceipt(undefined); setCreatedVisit(''); setReviewResult('unconfirmed');
    setBrief(undefined); setNote('');
    const latest = await read();
    const confirmed = latest.reviews?.some(row => row.current && row.note === note.trim());
    setReviewResult(confirmed ? 'current' : 'unconfirmed');
    focusAfterReview.current = true;
  });
  const save = () => run(async () => {
    attempt.current = nextOperationAttempt(attempt.current, 'episode', form);
    await api.put(url, {...form, request_id: attempt.current.id});
    setDirty(false); setSaved(true); setData(undefined); onSaved(); await read();
  });
  const canSave = dirty && form.goal.target.trim() && form.goal.measure.trim() && form.goal.due &&
    (form.outcome === 'tracking' || (form.evidence.length && form.conclusion?.trim()));
  return <>
    {prompt}
    <Button disabled={disabled} onClick={() => start(false)} variant={contextLabel ? 'outlined' : 'text'}>{task?.label ?? (contextLabel ? '打开协作助手与疗程' : '疗程目标与随访准备')}</Button>
    {stage && <Button startIcon={<AutoAwesome />} disabled={disabled} variant="text" onClick={() => start(true)}>
      AI 协作 · 分析{stageReview[stage].label}
    </Button>}
    <Dialog open={open} onClose={close} fullWidth maxWidth="sm" aria-labelledby={titleId}>
      <DialogTitle id={titleId}>疗程目标与随访准备
        {contextLabel && <Typography component="span" display="block" variant="body2" sx={{overflowWrap:'anywhere'}}>{contextLabel}</Typography>}
      </DialogTitle>
      <DialogContent dividers sx={{overflowWrap:'anywhere'}}>
        <Stack spacing={2} aria-busy={busy}>
          {identity && <Typography variant="body2" fontWeight={600}>{identity}</Typography>}
          {busy && <Typography role="status">正在处理…</Typography>}
          {reviewResult && <Alert severity={reviewResult === 'current' ? 'success' : 'warning'}>
            {reviewResult === 'current' ? '当前清单已核对。训练核验、随访与结案仍需分别办理。'
              : '已收到清单回执，未能核实为当前依据。请查看最新记录。'}
          </Alert>}
          {saved && <Alert severity="success">已保存疗程与依据。正式处方未改变。</Alert>}
          {error && <Alert ref={analysisError} tabIndex={-1} severity="error">{error}
            <Button disabled={busy} onClick={async () => await discard() && run(async () => { await read(); })}>刷新疗程</Button></Alert>}
          {data && <>
            {task && data.assignment && <Typography variant="body2">
              本阶段目标：{data.assignment.goal.target}<br />复核日：{data.assignment.goal.due}
            </Typography>}
            <Typography variant="body2">患者近期记录 · 最近体征 {time(data.context.latest_vital_at)}<br/>
              下次随访 {time(data.context.next_visit_at)}（不限定本方案）</Typography>
            <Divider />
            <Stack spacing={1}>
              <Typography component="h3" variant="subtitle1">全程协作助手</Typography>
              {!!data.decisions?.length && <SectionDisclosure title="我的近期协作记录">
                <Stack spacing={1}>
                  {data.decisions.map((d, i) => <Typography key={i} variant="body2">
                    {time(d.at)} · {d.source === 'model' ? 'AI 排序' : '规则'} · {d.decision === 'use' ? '采纳为参考' : '不采纳'}：{d.note}
                  </Typography>)}
                </Stack>
              </SectionDisclosure>}
              {receipt && <Alert ref={analysisResult} tabIndex={-1} severity="success">{receipt.message}{createdVisit && !busy && !dirty && !note.trim() && !outcome && !summary.trim() && <VisitLink patientId={patientId} id={createdVisit} />}</Alert>}
              {receipt?.adopted && onStage && !data.closed &&
                <Stack direction="row" useFlexGap flexWrap="wrap">
                  {stage !== 'edit' && <Button disabled={busy} onClick={() => goToStage('edit')}>核对调整草稿</Button>}
                  {stage !== 'progress' && <Button disabled={busy} onClick={() => goToStage('progress')}>核验训练反馈</Button>}
                  {stage !== 'completion' && <Button disabled={busy} onClick={() => goToStage('completion')}>查看复评与结案条件</Button>}
                </Stack>}
              {data.pending_analysis && !dirty && <Box sx={{borderLeft:3,borderColor:'primary.main',pl:1.5}}>
                <Typography variant="subtitle2">上次分析待确认 · {time(data.pending_analysis.at)}</Typography>
                <Button disabled={busy} sx={{minHeight:44}} onClick={() => run(() => resume(data.pending_analysis!))}>
                  核对依据并继续
                </Button>
              </Box>}
              {resumeNotice && !advice && !receipt && !expired && !dirty && <Alert severity="warning" tabIndex={-1} ref={analysisResult}>
                {resumeNotice}
                <Button disabled={busy} sx={{ minHeight:44 }} onClick={async () => await discard() && run(async () => { await read(); })}>
                  刷新疗程
                </Button>
              </Alert>}
              <Button disabled={busy || dirty || !!decision.trim()} sx={{minHeight:44, alignSelf:'flex-start'}} variant="text" onClick={() => run(analyze)}>分析全程依据</Button>
              {expired && <Alert ref={analysisResult} tabIndex={-1} severity="warning">
                依据已变化或该次意见已处理，旧结果已停用。请重新分析后再决定。
                {decision && <Typography variant="body2">原意见（未确认）：{decision}</Typography>}
                <Button disabled={busy} onClick={() => { setDecision(''); void run(analyze); }}>清除原意见并重新分析</Button>
              </Alert>}
              {advice && <>
                {resumeNotice && <Typography role="status" variant="body2" color="text.secondary">{resumeNotice}</Typography>}
                <Typography component="div" tabIndex={-1} ref={analysisResult} variant="body2">{advice.source === 'model' ? 'AI 辅助排序 · 规则核对' : '规则核对 · 未使用模型排序'}</Typography>
                <CoordinationReview advice={advice} stage={stage} onStage={!busy && onStage ? goToStage : undefined} />
                {!task && <CareVisit key={advice.run} advice={advice} url={url} patientId={patientId}
                  doctor={doctor} label={contextLabel || identity || ('患者编号：' + patientId)}
                  disabled={busy || dirty || !!decision.trim() || !!note.trim() || !!summary.trim() || !!outcome}
                  onCreated={(when,id,reassessment) => {
                    setData({...data, context:{...data.context,next_visit_at:when}});
                    setAdvice(undefined); setBrief(undefined); setCreatedVisit(id);
                    setReceipt({ message: (reassessment ? '电话复评' : '电话随访') + '已创建，由你负责。重新分析可核对最新状态。' });
                  }} />}
                <TextField label="协作意见与理由" disabled={busy} value={decision} multiline inputProps={{maxLength:300}}
                  onChange={e => setDecision(e.target.value)}/>
                <Box>{['use','dismiss'].map(choice => <Button key={choice} disabled={busy || !decision.trim()}
                  onClick={() => run(async () => {
                    focusAnalysis.current = true;
                    const response = await api.post<{recorded:boolean; at:string}>(url + '/agent/decision',
                      {run:advice.run, decision:choice, note:decision.trim()}).catch(failure => {
                        if (failure.response?.status !== 409) throw failure;
                        setExpired(true); setAdvice(undefined);
                        return null;
                      });
                    if (!response) return;
                    const receipt = response.data;
                    if (receipt.recorded !== true || !receipt.at) throw Error();
                    setData({...data, decisions:[{note:decision.trim(), decision:choice, source:advice.source,
                      at:receipt.at}, ...(data.decisions || [])].slice(0,5)});
                    setAdvice(undefined); setDecision(''); setReceipt({ message: '协作意见已留痕，未改变临床状态。', adopted: choice === 'use' });
                  })}>{choice === 'use' ? '采纳为参考' : '不采纳'}</Button>)}</Box>
              </>}
            </Stack>
            <Divider />
            {!task && data.course && <Stack spacing={1}>
              <Typography component="h3" variant="subtitle1">疗程进度 · {data.course.members.length} 个方案</Typography>
              {data.course.members.map(m => <Typography key={m.plan_id} variant="body2">
                {m.name} · {m.target} · {m.reassessment ? '已结案，末次复评第 ' + m.reassessment.version + ' 版 · ' + time(m.completed_at)
                  : ['cancelled','canceled','archived'].includes(m.status) ? '已停止' : '尚未结案'}
              </Typography>)}
              {data.course.closure ? <Alert ref={closureNotice} tabIndex={-1} severity="success">疗程已结案 · {outcomes[data.course.closure.outcome]} · {time(data.course.closure.at)}<br/>{data.course.closure.conclusion}</Alert>
                : !data.course.ready ? <Typography variant="body2">各方案结束且至少一项有末次复评后，负责医生可签认疗程结局。</Typography>
                : doctor ? <>
                  <TextField select disabled={busy} label="疗程最终评价" value={outcome} onChange={e => setOutcome(e.target.value)}>
                    {Object.entries(outcomes).filter(([key]) => key !== 'tracking').map(([key,v]) => <MenuItem key={key} value={key}>{v}</MenuItem>)}
                  </TextField>
                  <TextField label="疗程结局与后续安排" multiline value={summary} inputProps={{maxLength:200}} disabled={busy}
                    onChange={e => setSummary(e.target.value)}/>
                  <Button disabled={busy || !outcome || !summary.trim() || !!decision.trim()} onClick={() => run(async () => {
                    if (!await ask('sign', '确认签认整个疗程？签认后不能再加入新方案。')) return;
                    const body = {episode_id:data.assignment!.episode_id,digest:data.course!.digest,outcome,conclusion:summary.trim()};
                    attempt.current = nextOperationAttempt(attempt.current,'conclude',body);
                    await api.post(url + '/conclude',{...body,request_id:attempt.current.id});
                    await read(); focusAfterConclusion.current = true; onSaved();
                  })}>签认疗程结局</Button>
                </> : <Typography>待负责医生签认结局</Typography>}
            </Stack>}
            {data.requires_binding && <Alert severity="warning">存在其他方案。请医生明确关联依据后再生成草稿或选择末次复评。</Alert>}
            {!data.assignment && !editable && !busy && <Typography>本方案尚未关联疗程。</Typography>}
            {data.facts && <>
              <Divider />
              <Typography component="h3" variant="subtitle1">随访准备与依据</Typography>
              <EpisodeFacts data={data} showPeriods={!advice?.periods} />
              {data.facts.stale && <Alert severity="warning">原随访依据已变化，需移除旧版并重新核对。</Alert>}
              {!data.closed && data.assignment && <Button variant="text" sx={{alignSelf:'flex-start', minHeight:44}} disabled={busy || dirty} onClick={() => run(async () => {
                if (!await discard()) return;
                setNote(''); setBrief(undefined); setSaved(false);
                const result = await api.post<Brief>(url + '/brief', {}, {timeout:20000});
                const checklist = result.data;
                if (!/^[a-f0-9]{64}$/.test(checklist?.digest) || !['model', 'fallback', 'rules'].includes(checklist.source)
                    || !Array.isArray(checklist.items) || checklist.items.some(item => !item?.code || !item.text?.trim())) {
                  throw Error('随访清单不完整，请重新准备。');
                }
                setBrief(checklist);
                if (result.data.facts) {
                  if (result.data.facts.revision !== form.revision) {
                    setBrief(undefined); setError('疗程已变化，请刷新后重试。'); return;
                  }
                  setData({...data, facts:result.data.facts});
                }
              })}>准备随访清单</Button>}
              {brief && <Alert severity="info">{brief.source === 'model' ? 'AI 排序候选，待人工核对' :
                brief.source === 'fallback' ? 'AI 暂不可用，按规则列出' : '规则清单'}
                {brief.items.map(item => <div key={item.code}>{item.text}</div>)}
                {brief.references?.map((ref, i) => <div key={i}>同类已审资料索引 · {ref.title}（{ref.version}），适用性待核对</div>)}
                {!brief.items.length && ' · 暂无待办，不代表目标已达成'}</Alert>}
              {brief?.reviewed && <Typography>已核对本次清单，见下方记录。</Typography>}
              {brief && !brief.reviewed && task?.claimedByOther && <Alert severity="info">
                本清单已由同事领取。可查看依据，领取状态变化后请刷新待办。
              </Alert>}
              {brief && !brief.reviewed && !task?.claimedByOther && <Stack spacing={1}>
                <TextField label="随访准备记录（仅医护）" multiline inputProps={{maxLength:200}}
                  disabled={busy} value={note} onChange={e => setNote(e.target.value)} />
                <Button disabled={busy || !note.trim() || !!decision.trim()} onClick={reviewBrief}>记录清单核对，不代替反馈核验</Button>
              </Stack>}
              {data.reviews?.map(r => <Typography key={r.at} variant="body2">
                {time(r.at)} · {r.current ? '当前依据' : '历史依据'} · {r.note}
              </Typography>)}
            </>}
            {data.closed && data.assignment && <Typography variant="body2">
              阶段目标：{data.assignment.goal.target}<br/>评价依据：{data.assignment.goal.measure}
              <br/>目标复核日：{data.assignment.goal.due} · 跟踪已停止
              {data.assignment.conclusion && <><br/>阶段评价：{outcomes[data.assignment.outcome]} · {data.assignment.conclusion}</>}
            </Typography>}
            {!task && !data.closed && (data.assignment || doctor) && <>
              <Divider />
              <Typography component="h3" variant="subtitle1">本方案目标与跟踪</Typography>
              <TextField select label="所属疗程" value={form.episode_id || ''} disabled={!editable}
                SelectProps={{displayEmpty:true, sx:{"&& .MuiSelect-select.MuiSelect-outlined":{whiteSpace:"normal",overflowWrap:"anywhere",height:"auto"}}}} InputLabelProps={{shrink:true}}
                onChange={e => change({episode_id:e.target.value || null})}>
                <MenuItem value="">新建疗程（以本次目标命名）</MenuItem>
                {data.courses.map(c => <MenuItem disabled={c.concluded} key={c.id} sx={{whiteSpace:'normal'}} value={c.id}>{c.title} · {time(c.created_at)}{c.concluded && " · 已结案"}</MenuItem>)}
              </TextField>
              {form.episode_id === data.assignment?.episode_id && data.related?.filter(r => r.plan_id !== planId).map(r => <Typography key={r.plan_id} variant="body2">
                同疗程其他目标：{r.goal.target} · {outcomes[r.outcome]}</Typography>)}
              {(['target','measure','due'] as const).map((key,i) => <TextField key={key} disabled={!editable}
                label={['本方案的康复目标','评价依据与达标条件','目标复核日期'][i]} required InputLabelProps={{shrink:true}}
                type={i === 2 ? 'date' : 'text'} inputProps={{maxLength:200}} value={form.goal[key]}
                onChange={e => change({goal:{...form.goal,[key]:e.target.value}})}/>)}
              <Typography variant="subtitle2">本方案依据 · 仅勾选适用于本方案的已审核随访</Typography>
              {!data.visits.length && <Typography variant="body2">暂无已审核随访，可先保存目标。</Typography>}
              {form.evidence.filter(r => !data.visits.some(v => same(v,r))).map(r =>
                <Button key={r.id} disabled={!editable} onClick={() => change({evidence:form.evidence.filter(x => x !== r)})}>
                  移除未在当前列表的依据 · {r.id.slice(-6)} 第 {r.version} 版</Button>)}
              {data.visits.map(v => <FormControlLabel key={v.id} disabled={!editable}
                control={<Checkbox checked={form.evidence.some(r => same(v,r))} onChange={(_,checked) => {
                  const rest = form.evidence.filter(r => r.id !== v.id);
                  change({evidence:checked ? [...rest,{id:v.id,version:v.version}] : rest});
                }}/>} label={v.title + ' · ' + time(v.reviewed_at) + ' · 第 ' + v.version + ' 版'}/>)}
              {data.more && <Button disabled={busy} onClick={() => run(async () => { await read(true); })}>更多随访</Button>}
              <TextField select disabled={!editable} label="目标评价" value={form.outcome}
                onChange={e => change({outcome:e.target.value, conclusion:null})}>
                {Object.entries(outcomes).map(([k,v]) => <MenuItem key={k} value={k}>{v}</MenuItem>)}
              </TextField>
              {form.outcome !== 'tracking' && <TextField required disabled={!editable} label="医生评价结论（须关联随访）"
                value={form.conclusion || ''} onChange={e => change({conclusion:e.target.value})} inputProps={{maxLength:200}}/>}
              <TextField select disabled={!editable} label="定期跟踪" value={form.monitoring} onChange={e => change({monitoring:e.target.value})}>
                <MenuItem value="active">开启</MenuItem><MenuItem value="paused">暂停</MenuItem><MenuItem value="cancelled">取消</MenuItem>
              </TextField>
            </>}
          </>}
        </Stack>
      </DialogContent>
      <DialogActions><Button ref={closeButton} onClick={close} disabled={busy}>关闭</Button>
        {!task && doctor && data && !data.closed && <Button variant="contained" disabled={busy || !canSave} onClick={save}>确认保存疗程</Button>}
      </DialogActions>
    </Dialog>
  </>;
}
