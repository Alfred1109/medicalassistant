import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import SectionDisclosure from '../../components/common/SectionDisclosure';
import PreparationReturn from '../../components/common/PreparationReturn';
import { useDecision } from '../../hooks/useDecision';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Divider, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { useBlocker } from 'react-router-dom';
import { useDraftExitGuard } from '../../components/Layout/DraftExitGuard';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import api from '../../services/httpClient';
import { nextOperationAttempt, type OperationAttempt } from '../../utils/rehabClinicalWorkbench';

const blank = {
  visit_date: '', source: '', complaint: '', illness: '', history: '', family: '',
  allergies: 'unknown', allergy_detail: '', medication: '', findings: '', diagnosis: '', function: '',
};
type Content = typeof blank;
type Confirmed = { version:number; revision:number; diagnoses:string[]; allergens:string[]; prohibited:string[];
  reason:string; author_name:string };
type Visit = { encounter:number; date:string; complaint:string; revisions:number[]; author:string };
export type Chart = {
  timeline?: Visit[];
  confirmed_facts?: Confirmed;
  fact_history?: (Confirmed & {at:string})[];
  patient_id: string; revision: number;
  references?: {
    records: {title:string; content:string}[];
    intake?: {status:string; proposal:{concerns:string; goal:string}};
  };
  record: null | { revision: number; author_name: string; role: string; at: string; content: Content };
};
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });

export default function ChartEntry({ patientId, name: _name, doctor, back, version, switchTo, returnPlan, returnWorkspace }: {
  version?: number; switchTo:(version?:number)=>void; returnPlan?: () => void; returnWorkspace?: () => void;
  patientId: string; name: string; doctor: boolean; back: () => void;
}) {
  const [saved, setSaved] = useState(0);
  const url = '/clinical/patients/' + encodeURIComponent(patientId) + '/chart';
  const load = useCallback(async (signal: AbortSignal) => {
    const { data } = await api.get<Chart>(url, { signal, params: { revision: version } });
    if (data.patient_id !== patientId || (data.record?.revision ?? 0) !== (version ?? data.revision)) throw Error();
    return data;
  }, [url, patientId, version]);
  const { data, error, loading, reload } = useAsyncResource(load);
  return <Stack spacing={2} sx={{ pt: 1.5, pb: 2, overflowWrap: 'anywhere' }}>
    <WorkspaceHeading mb={0} title="患者病历档案">
      <Box sx={{display:'flex', flexWrap:'wrap'}}>
        {returnPlan && <Button onClick={returnPlan}>返回康复方案</Button>}
        <PreparationReturn patientId={patientId} />
        {returnWorkspace && <Button onClick={returnWorkspace}>返回患者工作区</Button>}
        <Button onClick={back}>返回健康档案</Button></Box>
    </WorkspaceHeading>
    {saved > 0 && <Alert severity="success">已保存第 {saved} 版，可在此回查。未修改处方或患者自报。</Alert>}
    {loading && <Typography role="status">正在读取病历…</Typography>}
    {!!error && <Alert severity="error" action={<Button onClick={reload}>重试</Button>}>病历未加载，请核对患者及访问权限。</Alert>}
    {data && <Editor key={patientId + ':' + (version || data.revision)} chart={data} url={url} doctor={doctor} historical={!!version} reload={reload}
      switchTo={v => { setSaved(0); switchTo(v); }} onChange={() => setSaved(0)}
      onSaved={revision => { setSaved(revision); reload(); window.scrollTo(0, 0); }} />}
  </Stack>;
}

function Editor({ chart, url, doctor, historical, switchTo, onSaved, onChange, reload }: {
  chart: Chart; url: string; doctor: boolean; historical: boolean;
  switchTo: (v?: number) => void; onSaved: (revision: number) => void; onChange: () => void; reload: () => void;
}) {
  const { record, revision, references } = chart;
  const intake = references?.intake;
  const [form, setForm] = useState<Content>(() => record?.content ?? { ...blank, visit_date: today() });
  const [newVisit, setNewVisit] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const confirmed = chart.confirmed_facts;
  const [terms, setTerms] = useState({diagnoses:confirmed?.diagnoses.join('\n') || '',
    allergens:confirmed?.allergens.join('\n') || '', prohibited:confirmed?.prohibited.join('\n') || '', reason:''});
  const { ask, prompt } = useDecision(url);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const attempt = useRef<OperationAttempt | null>(null);
  const discard = useCallback(async () => !busy && (!(dirty || reviewing) || ask('discard', '尚有未保存的病历内容，确定放弃修改？')), [dirty, busy, reviewing, ask]);
  const blocker = useBlocker(dirty || busy || reviewing);
  useEffect(() => {
    if (blocker.state === 'blocked') {
      void discard().then(ok => { if (ok) blocker.proceed(); else blocker.reset(); });
    }
  }, [blocker, discard]);
  useDraftExitGuard(dirty || busy || reviewing, action => { void discard().then(ok => { if (ok) action(); }); });
  useEffect(() => {
    if (!dirty && !busy && !reviewing) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, busy, reviewing]);

  function update(key: keyof Content, value: string) {
    setForm({ ...form, [key]: value });
    setDirty(true); setError(''); onChange();
  }
  async function verify() {
    if (!terms.reason.trim() || !doctor || historical || busy || dirty) return;
    if (!await ask('replace', '以此清单替换此前的医生确认事实？空白项将不再参与本来源的规则检查。原始病历和既有处方不变。')) return;
    const list = (value:string) => Array.from(new Set(value.split('\n').map(x => x.trim()).filter(Boolean)));
    const body = {revision, fact_version:confirmed?.version || 0, confirmed:true,
      diagnoses:list(terms.diagnoses), allergens:list(terms.allergens), prohibited:list(terms.prohibited),
      reason:terms.reason.trim()};
    attempt.current = nextOperationAttempt(attempt.current, 'facts', body);
    setBusy(true); setError('');
    try {
      const {data} = await api.put(url + '/facts', {...body, request_id:attempt.current.id});
      if (data.version !== body.fact_version + 1) throw Error();
      setReviewing(false); reload();
    } catch (err:any) {
      if ([401,403,404].includes(err.response?.status)) { reload(); return; }
      setError(err.response?.status === 409 ? '依据已更新，请取消确认并刷新病历。' : '确认未完成，请核对内容后重试。');
    } finally { setBusy(false); }
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (reviewing) return;
    if (busy || historical || !dirty || conflict) return;
    if (!form.complaint.trim() || (form.allergies === 'reported' && !form.allergy_detail.trim())) {
      setError('请补全主诉和已报告的过敏详情，不能只输入空格。'); return;
    }
    if (form.allergies !== 'reported' && form.allergy_detail.trim()) {
      setError('已有过敏详情，请核对过敏情况或清空详情。'); return;
    }
    if (!doctor && form.source === 'consultation') {
      setError('请重新核对本次资料来源，接诊记录仅由医生填写。'); return;
    }
    setBusy(true); setError('');
    try {
      const body = { ...form, revision, ...(newVisit ? {new_encounter:true} : {}) };
      attempt.current = nextOperationAttempt(attempt.current, 'chart', body);
      const { data } = await api.put(url, { ...body, request_id: attempt.current.id });
      if (data.patient_id !== chart.patient_id || data.revision !== revision + 1) throw Error();
      onSaved(data.revision);
    } catch (err) {
      const status = (err as {response?: {status?: number}}).response?.status;
      if (status && [401, 403, 404].includes(status)) { reload(); return; }
      setConflict(status === 409);
      setError(status === 409 ? '病历或访问权限已变化。本页修改已保留，请另开健康档案核对，不能覆盖新版本。'
        : status === 422 ? '日期或资料格式不正确，请核对后重试。' : '未能确认是否已保存，请保持内容不变重试。');
    } finally { setBusy(false); }
  }

  function field(key: keyof Content, label: string, options?: Record<string, string>) {
    const date = key === 'visit_date';
    return <TextField fullWidth size="small" label={label} select={!!options} type={date ? 'date' : 'text'}
      multiline={!date && !options} minRows={date || options ? undefined : 2}
      required={date || key === 'source' || key === 'complaint' || (key === 'allergy_detail' && form.allergies === 'reported')}
      InputLabelProps={date ? { shrink: true } : undefined}
      disabled={busy || reviewing} InputProps={{ readOnly: historical }} inputProps={date ? { max: today() } : { maxLength: 2000 }}
      value={form[key]} onChange={e => update(key, e.target.value)}>
      {options && Object.entries(options).map(([value, title]) =>
        <MenuItem key={value} value={value} disabled={!doctor && value === 'consultation'}>{title}</MenuItem>)}
    </TextField>;
  }
  const pair = { display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2,minmax(0,1fr))' } };
  return <Paper component="form" onSubmit={save} autoComplete="off" variant="outlined" sx={{p:{xs:2,sm:3}}}>
    {prompt}
    <Stack spacing={2.5}>
      {!!chart.timeline?.length && <SectionDisclosure title={`就诊时间轴 · ${chart.timeline.length} 次记录`}>
        <Stack spacing={1.5}>
          {chart.timeline.map(v => <Box key={v.encounter}>
            <Typography variant="body2">{v.date} · {v.author} · {v.complaint}</Typography>
            <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap mt={0.5}>
              {v.revisions.map((n, i) => <Button size="small" key={n} disabled={busy || n === record?.revision}
                onClick={() => switchTo(n === revision ? undefined : n)}>
                第 {n} 版{i === 0 && ' · 本次最新'}</Button>)}
            </Stack>
          </Box>)}
        </Stack>
      </SectionDisclosure>}
      {!historical && record && <Stack spacing={1}>
        <Typography variant="h6" component="h2">临床事实 · 医生确认</Typography>
        {confirmed ? <>
          <Typography variant="body2">{confirmed.author_name} · 依据病历第 {confirmed.revision} 版 · 事实第 {confirmed.version} 版</Typography>
          <Typography>诊断：{confirmed.diagnoses.join('、') || '未列出'}<br/>
            过敏原：{confirmed.allergens.join('、') || '未列出'}<br/>
            禁用关键词：{confirmed.prohibited.join('、') || '未列出'}<br/>核对说明：{confirmed.reason}</Typography>
          {!!chart.fact_history?.length && <SectionDisclosure title="查看历次确认与更正">
            <Stack spacing={1.5}>
              {chart.fact_history.map(item => <Box key={item.version}>
                <Typography variant="body2" fontWeight={600}>事实第 {item.version} 版 · {item.author_name} · {new Date(item.at).toLocaleString()}</Typography>
                <Typography variant="body2" color="text.secondary">诊断：{item.diagnoses.join('、') || '未列出'} · 过敏原：{item.allergens.join('、') || '未列出'}
                  <br />禁用关键词：{item.prohibited.join('、') || '未列出'} · {item.reason}</Typography>
                <Button size="small" disabled={busy || item.revision === revision} onClick={() => switchTo(item.revision)}>核对病历第 {item.revision} 版</Button>
              </Box>)}
            </Stack>
          </SectionDisclosure>}
          {confirmed.revision !== revision && <Alert severity="warning">病历已有更新。原确认事实仍有效，请医生复核。</Alert>}
        </> : <Typography variant="body2">尚未确认。病历正文不直接参与处方检查。</Typography>}
        {doctor && !reviewing && !newVisit && <Box><Button disabled={busy || dirty} onClick={() => {
          setReviewing(true); setError(''); onChange();
        }}>核对临床事实</Button></Box>}
        {reviewing && <>
          <Alert severity="info">逐行录入已核实的条目，每类最多 40 项，每项最多 100 字。禁用关键词命中处方项文字会阻止新发布。未列出不表示否认病史。</Alert>
          {(['diagnoses','allergens','prohibited','reason'] as const).map((key,i) => <TextField key={key}
            label={['确认诊断','确认过敏原','禁用关键词','核对依据或更正原因'][i]}
            value={terms[key]} multiline minRows={2} disabled={busy} onChange={e => setTerms({...terms,[key]:e.target.value})}/>)}
          {error && <Alert severity="error">{error}</Alert>}
          <Box><Button disabled={busy || !terms.reason.trim()} variant="contained" onClick={verify}>确认用于规则检查</Button>
            <Button disabled={busy} onClick={async () => await discard() && reload()}>取消并刷新</Button></Box>
        </>}
        <Divider/>
      </Stack>}
      {record && !historical && !reviewing && <Box>
        <Button disabled={busy} onClick={async () => {
          if (!await discard()) return;
          setForm(newVisit ? record.content : {...blank,visit_date:today()});
          setNewVisit(!newVisit); setDirty(false); setError(''); onChange();
        }}>{newVisit ? '取消新增就诊' : '新增一次就诊'}</Button>
      </Box>}
      <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1} flexWrap="wrap">
        <Typography variant="h6" component="h2">{historical ? '历史病历 · 只读' : newVisit ? '新增就诊' : record ? '修订病历' : '首次录入'}</Typography>
        {record && !newVisit && <Typography variant="body2">第 {record.revision} 版 · {record.author_name}
          （{record.role === 'doctor' ? '医生' : '康复治疗师'}） · {new Date(record.at).toLocaleString('zh-CN')}</Typography>}
      </Stack>
      {record && revision > 1 && <Box>
        {record.revision > 1 && <Button disabled={busy} onClick={() => switchTo(record.revision - 1)}>上一版</Button>}
        {historical && record.revision < revision && <Button onClick={() => switchTo(record.revision + 1 === revision ? undefined : record.revision + 1)}>下一版</Button>}
        {historical && <Button onClick={() => switchTo()}>回到最新版</Button>}
      </Box>}
      {references && (references.records.length > 0 || intake) && <Box component="details">
        <Typography component="summary" sx={{cursor:'pointer', color:'primary.main',display:'list-item'}}>
          查阅已有资料（只读，不自动填入）
        </Typography>
        {intake && <Box sx={{mt:1}}>
          <Typography variant="subtitle2">患者自报 · {intake.status === 'approved' ? '已审阅' :
            intake.status === 'returned' ? '已退回' : '待审阅'}</Typography>
          <Typography variant="body2">关注：{intake.proposal.concerns}&emsp;目标：{intake.proposal.goal}</Typography>
        </Box>}
        {references.records.length > 0 && <Typography sx={{mt:1}} variant="subtitle2">原始病历（最近三份可见文本）</Typography>}
        {references.records.map((r,i) => <Box key={i} sx={{mt:1}}>
          <Typography variant="subtitle2">{r.title}</Typography>
          <Typography variant="body2" sx={{whiteSpace:'pre-wrap'}}>{r.content}</Typography>
        </Box>)}
      </Box>}
      <Box sx={pair}>{field('visit_date','就诊日期')}{field('source','资料来源',{
        interview:'患者或家属陈述', document:'已有病历转录', consultation:'医生本人接诊'})}</Box>
      {field('complaint','主诉及持续时间')}
      {field('illness','现病史与诊疗经过')}
      <Divider />
      <Typography variant="subtitle1" component="h2">病史与用药</Typography>
      <Box sx={pair}>{field('history','既往史与手术史')}{field('family','个人史与家族史')}</Box>
      {field('allergies','过敏情况',{unknown:'未询问或不详', denied:'明确否认过敏史', reported:'有过敏史'})}
      {(form.allergies === 'reported' || form.allergy_detail) && field('allergy_detail','过敏原与反应')}
      {field('medication','当前用药、剂量与频次')}
      <Divider />
      <Typography variant="subtitle1" component="h2">检查与康复情况</Typography>
      <Box sx={pair}>{field('findings','查体与辅助检查')}{field('diagnosis','已记录的诊断及依据')}</Box>
      {field('function','功能受限、康复经过与诉求')}
      {!reviewing && (error || conflict) && <Alert severity="error">{error || '版本冲突，请重新核对。'}
        {conflict && <Button onClick={async () => await discard() && reload()}>放弃本次修改并刷新</Button>}
      </Alert>}
      {!historical && !reviewing && <Box><Button type="submit" variant="contained" disabled={!dirty || busy || conflict}>
        {busy ? '保存中…' : newVisit ? '保存本次就诊' : record ? '保存为新版本' : '保存病历'}</Button></Box>}
    </Stack>
  </Paper>;
}
