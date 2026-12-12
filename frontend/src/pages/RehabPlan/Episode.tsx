import React, { useLayoutEffect, useRef, useState } from 'react';
import { Alert, Box, Divider, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel,
  MenuItem, Stack, TextField, Typography } from '@mui/material';
import api from '../../services/httpClient';
import { nextOperationAttempt, OperationAttempt, workbenchError } from '../../utils/rehabClinicalWorkbench';

type Ref = { id: string; version: number };
type Assignment = {
  revision: number; episode_id: string | null; goal: { target: string; measure: string; due: string };
  monitoring: string; evidence: Ref[]; outcome: string; conclusion: string | null;
};
type Course = {digest:string; ready:boolean; closure?:{outcome:string; conclusion:string; at:string};
  members:{plan_id:string; name:string; target:string; status:string; reassessment?:Ref; completed_at?:string}[]};
type Advice = {run:string; source:string; references:{title:string;version:string}[];
  items:{code:string; title:string; attention:boolean; evidence:string; action:string}[]};
type Snapshot = {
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

export default function Episode({ planId, patientId, doctor, disabled, onSaved }: {
  planId: string; patientId: string; doctor: boolean; disabled: boolean; onSaved: () => void;
}) {
  const url = '/rehabilitation/publications/plans/' + encodeURIComponent(planId) + '/episode';
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Snapshot>();
  const [form, setForm] = useState(empty);
  const [brief, setBrief] = useState<Brief>();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [advice,setAdvice] = useState<Advice>();
  const [decision,setDecision] = useState('');
  const [receipt,setReceipt] = useState('');
  const [outcome,setOutcome] = useState('');
  const [summary,setSummary] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const attempt = useRef<OperationAttempt | null>(null);
  const closureNotice = useRef<HTMLDivElement>(null);
  const focusAfterConclusion = useRef(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const focusAfterReview = useRef(false);
  useLayoutEffect(() => {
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
  const editable = doctor && !data?.closed && !busy && !decision.trim();
  const change = (patch: Partial<Assignment>) => {
    if (note.trim() && !window.confirm('修改疗程会清空未保存的随访准备记录，继续吗？')) return;
    setNote(''); setAdvice(undefined); setReceipt(''); setForm({...form, ...patch}); setDirty(true); setBrief(undefined); setSaved(false);
  };
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); }
    catch (e) {
      const status = (e as {response?: {status?: number}}).response?.status;
      if (status && [401, 403, 404].includes(status)) {
        setAdvice(undefined); setDecision(''); setData(undefined); setBrief(undefined); setForm(empty); setNote(''); setDirty(false); setSaved(false);
      }
      setError(workbenchError(e, '操作失败，请重试或刷新疗程。'));
    }
    finally { setBusy(false); }
  }
  async function read(more = false) {
    const {data: next} = await api.get<Snapshot>(url, {params: {skip: more ? data?.visits.length : 0}});
    if (next.plan_id !== planId || next.context.patient_id !== patientId) throw Error();
    if (more && data) {
      setData({...data, visits: [...data.visits, ...next.visits], more: next.more});
    } else {
      setAdvice(undefined); setDecision(''); setSummary(''); setOutcome('');
      setNote(''); setData(next); setForm(next.assignment || empty); setDirty(false); setBrief(undefined);
    }
  }
  const discard = () => (!dirty && !note.trim() && !decision.trim() && !summary.trim() && !outcome) || window.confirm('放弃未保存的疗程修改或随访准备记录？');
  const close = () => { if (!busy && discard()) { setOpen(false); setData(undefined); setDirty(false); } };
  const save = () => run(async () => {
    attempt.current = nextOperationAttempt(attempt.current, 'episode', form);
    await api.put(url, {...form, request_id: attempt.current.id});
    setDirty(false); setSaved(true); setData(undefined); onSaved(); await read();
  });
  const canSave = dirty && form.goal.target.trim() && form.goal.measure.trim() && form.goal.due &&
    (form.outcome === 'tracking' || (form.evidence.length && form.conclusion?.trim()));
  return <>
    <Button disabled={disabled} onClick={() => {
      setOpen(true); setReceipt(''); setBrief(undefined); setNote(''); setSaved(false); void run(() => read());
    }}>疗程目标与随访准备</Button>
    <Dialog open={open} onClose={close} fullWidth maxWidth="sm" aria-labelledby="episode-title">
      <DialogTitle id="episode-title">疗程目标与随访准备</DialogTitle>
      <DialogContent dividers sx={{overflowWrap:'anywhere'}}>
        <Stack spacing={2} aria-busy={busy}>
          {busy && <Typography role="status">正在处理…</Typography>}
          {saved && <Alert severity="success">已保存疗程与依据。正式处方未改变。</Alert>}
          {error && <Alert severity="error">{error}
            <Button disabled={busy} onClick={() => discard() && run(() => read())}>刷新疗程</Button></Alert>}
          {data && <>
            <Typography variant="body2">患者近期记录 · 最近体征 {time(data.context.latest_vital_at)}<br/>
              下次随访 {time(data.context.next_visit_at)}（不限定本方案）</Typography>
            <Divider />
            <Stack spacing={1}>
              <Typography component="h3" variant="subtitle1">全程协作助手</Typography>
              <Typography variant="body2">按已保存资料核对六个阶段。建议仅供参考，不会执行处方或完成待办。</Typography>
              {!!data.decisions?.length && <Box component="details">
                <summary style={{cursor:'pointer'}}>我的近期协作记录</summary>
                {data.decisions.map((d,i) => <Typography key={i} variant="body2" mt={1}>
                  {time(d.at)} · {d.source === 'model' ? 'AI 排序' : '规则'} · {d.decision === 'use' ? '采纳为参考' : '不采纳'}：{d.note}
                </Typography>)}
              </Box>}
              {receipt && <Alert severity="success">{receipt}</Alert>}
              <Button disabled={busy || dirty || !!decision.trim()} variant="outlined" onClick={() => run(async () => {
                setAdvice(undefined); setReceipt('');
                const {data:result} = await api.post<Advice>(url + '/agent', {}, {timeout:20000});
                if (!result.run || result.items?.length !== 6) throw Error();
                setAdvice(result);
              })}>分析全程依据</Button>
              {advice && <>
                <Typography variant="body2">{advice.source === 'model' ? 'AI 辅助排序 · 规则核对' : '规则核对 · 未使用模型排序'}</Typography>
                {advice.items.map(item => <Box key={item.code}>
                  <Typography fontWeight={600}>{item.title}{item.attention && ' · 需关注'}</Typography>
                  <Typography variant="body2" color="text.secondary">{item.evidence}</Typography>
                  <Typography variant="body2">{item.action}</Typography>
                </Box>)}
                {advice.references.map((ref,i) => <Typography key={i}>已审资料索引：{ref.title} · {ref.version}</Typography>)}
                <TextField label="协作意见与理由" disabled={busy} value={decision} multiline inputProps={{maxLength:300}}
                  onChange={e => setDecision(e.target.value)}/>
                <Box>{['use','dismiss'].map(choice => <Button key={choice} disabled={busy || !decision.trim()}
                  onClick={() => run(async () => {
                    const {data:receipt} = await api.post<{at:string}>(url + '/agent/decision',{run:advice.run, decision:choice, note:decision.trim()});
                    setData({...data, decisions:[{note:decision.trim(), decision:choice, source:advice.source,
                      at:receipt.at}, ...(data.decisions || [])].slice(0,5)});
                    setAdvice(undefined); setDecision(''); setReceipt('协作意见已留痕，未改变临床状态。');
                  })}>{choice === 'use' ? '采纳为参考' : '不采纳'}</Button>)}</Box>
              </>}
            </Stack>
            <Divider />
            {data.course && <Stack spacing={1}>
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
                    if (!window.confirm('确认签认整个疗程？签认后不能再加入新方案。')) return;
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
              {data.facts.chart_revision && <Typography>病历档案 · 第 {data.facts.chart_revision} 版（仅标记版本，未解读正文）</Typography>}
              <Typography>本方案自报 {data.facts.reports} 条，其中已核验 {data.facts.verified} 条。到期待验收周期 {data.facts.expired_cycles} 个。</Typography>
              {data.facts.report_windows && <Typography variant="body2" color="text.secondary">
                方案评估 {data.facts.assessments} 条 · 最近连续两个完整 14 天时段（不含今天，北京时间），
                自报分别为 {data.facts.report_windows.join('、')} 条。记录量不代表依从性或疗效。
              </Typography>}
              {data.facts.stale && <Alert severity="warning">原随访依据已变化，需移除旧版并重新核对。</Alert>}
              {!data.closed && <Button variant="outlined" disabled={busy || dirty} onClick={() => run(async () => {
                if (!discard()) return;
                setNote(''); setBrief(undefined); setSaved(false);
                const result = await api.post<Brief>(url + '/brief', {}, {timeout:20000}); setBrief(result.data);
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
              {brief && !brief.reviewed && <Stack spacing={1}>
                <TextField label="随访准备记录（仅医护）" multiline inputProps={{maxLength:200}}
                  disabled={busy} value={note} onChange={e => setNote(e.target.value)} />
                <Button disabled={busy || !note.trim() || !!decision.trim()} onClick={() => run(async () => {
                  await api.post(url + '/brief/review',{digest:brief.digest,note:note.trim()});
                  onSaved(); await read();
                  focusAfterReview.current = true;
                })}>记录清单核对，不代替反馈核验</Button>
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
            {!data.closed && (data.assignment || doctor) && <>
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
              {data.more && <Button disabled={busy} onClick={() => run(() => read(true))}>更多随访</Button>}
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
        {doctor && data && !data.closed && <Button variant="contained" disabled={busy || !canSave} onClick={save}>确认保存疗程</Button>}
      </DialogActions>
    </Dialog>
  </>;
}
