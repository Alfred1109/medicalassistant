import { useCallback, useLayoutEffect, useRef } from 'react';
import { Alert, Box, Button, DialogActions, DialogContent, DialogTitle, GlobalStyles, LinearProgress,
  Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import api from '../../services/httpClient';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { formatAppDate } from '../../utils/dateTime';
import { apiErrorMessage } from '../../services/patientErrors';

type Row = {title:string; label:string; value:number|null; prior:number|null; change:string|null};
type Report = {
  baseline_status?: 'matched'|'no_plan'|'no_date'|'no_prior';
  id:string; patient_id:string; date:string|null; previous_date:string|null; notes?:string;
  source:'model'|'rules'|'empty'; synthesis:string; highlights:string[]; questions:string[]; missing:string[]; rows:Row[];
};
const date = (value:string|null) => formatAppDate(value,'minute',{empty:'时间未记录'});
const printStyles = {'@media print': {
  '@page': {size:'A4', margin:'16mm'},
  'body > :not(.assessment-print), .assessment-print .MuiBackdrop-root, .assessment-print .MuiDialogActions-root': {display:'none !important'},
  'body, .assessment-print, .assessment-print .MuiDialog-container, .assessment-print .MuiDialog-paper, .assessment-print .MuiDialogContent-root': {
    position:'static !important', display:'block !important', height:'auto !important', maxHeight:'none !important',
    width:'100% !important', maxWidth:'none !important', margin:'0 !important', overflow:'visible !important', boxShadow:'none !important',
  },
  '.assessment-print tr, .assessment-print li': {breakInside:'avoid'},
  '.assessment-print h3': {breakAfter:'avoid'},
  '.assessment-print #assessment-title': {outline:'none', borderBottom:'2px solid currentColor'},
}};

export default function AssessmentDraft({id, patientId, patient, phase, back, close}:{
  id:string; patientId:string; patient:string; phase:string; back:()=>void; close:()=>void;
}) {
  const load = useCallback(async (signal:AbortSignal) => {
    const {data} = await api.post<Report>('/rehabilitation/assessments/'+encodeURIComponent(id)+'/report-draft',
      {}, {params:{patient_id:patientId},signal,timeout:50000});
    if (data?.id !== id || data.patient_id !== patientId || !Array.isArray(data.rows)
        || ![data.highlights,data.questions,data.missing].every(Array.isArray)) throw Error('报告与当前评估不符');
    return data;
  },[id,patientId]);
  const {data:r,loading,error,reload} = useAsyncResource(load);
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { title.current?.focus(); }, []);
  const count = r?.rows.filter(x=>x.value != null).length ?? 0;
  const paired = r?.rows.filter(x=>x.change != null).length ?? 0;
  const gaps = r?.rows.filter(x=>x.value == null && x.prior != null) ?? [];
  const baseline = r?.previous_date ? '同方案上次记录 '+date(r.previous_date)
    : r?.baseline_status === 'no_plan' ? '本次未关联方案，不跨方案对照'
    : r?.baseline_status === 'no_date' ? '本次时间缺失，无法确定前次记录'
    : '无可用的同方案前次记录';
  const heading = (title:string) => <Typography variant="subtitle1" component="h3" fontWeight={700}>{title}</Typography>;
  return <>
    <GlobalStyles styles={printStyles}/>
    <DialogTitle id="assessment-title" tabIndex={-1} ref={title}>康复评估报告 · 待医护复核</DialogTitle>
    <DialogContent dividers sx={{px:{xs:1.5,sm:3}, overflowWrap:'anywhere'}}>
      {loading && <Stack spacing={2} role="status"><LinearProgress/>正在核对评估记录并整理报告…</Stack>}
      {!!error && <Alert severity="error" action={<Button onClick={reload}>重试</Button>}>
        {apiErrorMessage(error,'未能核实报告，请重新生成。')}</Alert>}
      {r && <Stack spacing={2}>
        <Box>
          <Typography fontWeight={700}>{patient} · {phase}</Typography>
          <Typography variant="body2" color="text.secondary">本次记录 {date(r.date)}</Typography>
          <Typography variant="body2" color="text.secondary">{baseline}</Typography>
        </Box>
        {r.source==='rules' && <Alert severity="info">未采用 AI 编排，以下按原始记录整理。</Alert>}
        <Box sx={{p:2,borderRadius:'var(--radius-inset)',bgcolor:'var(--rehab-accent-soft)'}}>
          {heading('评估摘要')}
          <Typography variant="body2" sx={{mb:1}}>本次记录 {count} 项，其中 {paired} 项有同名对照。{r.source==='model' && 'AI 编排重点，数值取自原始记录。'}</Typography>
          {r.synthesis && <Typography fontWeight={600} mb={1}>{r.synthesis}</Typography>}
          {!!gaps.length && <Typography variant="body2" mb={1}>前次有记录、本次无有效数值：{gaps.map(x=>x.title+' · '+x.label).join('、')}。请复核缺项，不计算差值。</Typography>}
          {r.highlights.map((line,i)=><Typography key={i} sx={{lineHeight:1.8}}>{line}</Typography>)}
          {!count && <Typography>缺少可用的量化指标，暂不能描述变化。</Typography>}
        </Box>
        {!!r.rows.length && <Box>
          {heading('指标对照')}
          <Table size="small" aria-label="指标对照" sx={{tableLayout:'fixed',fontVariantNumeric:'tabular-nums','& thead':{bgcolor:'action.hover'},'& td':{fontSize:'1rem',overflowWrap:'anywhere'},'& th, & td':{px:{xs:0.4,sm:1},py:1},'& th:first-of-type':{width:'40%'}}}>
            <TableHead><TableRow><TableCell>评估项目</TableCell>{['前次','本次','差值'].map(x=><TableCell key={x} align="right">{x}</TableCell>)}</TableRow></TableHead>
            <TableBody>{r.rows.map((row,i)=><TableRow key={i}>
              <TableCell component="th" scope="row"><Typography display="block" variant="caption" color="text.secondary">{row.title}</Typography>{row.label}</TableCell>
              <TableCell align="right">{row.prior ?? '—'}</TableCell>
              <TableCell align="right" sx={{fontWeight:750,color:'primary.main'}}>{row.value ?? '—'}</TableCell>
              <TableCell align="right">{row.change ?? '—'}</TableCell>
            </TableRow>)}</TableBody>
          </Table>
          <Typography variant="caption" color="text.secondary">差值＝本次 − 前次</Typography>
        </Box>}
        {r.notes && <Box>{heading('本次评估备注 · 原文')}<Typography whiteSpace="pre-wrap">{r.notes}</Typography></Box>}
        <Box>{heading('复评与核对事项')}
          {!!r.missing.length && <Typography>本次缺少有效记录：{r.missing.join('、')}。缺项不按零分或满分处理。</Typography>}
          <Box component="ol" sx={{pl:2.5,my:1}}>{r.questions.map(q=><li key={q}>{q}</li>)}</Box>
        </Box>
        <Typography variant="caption" color="text.secondary">医护工作草稿 · 未签发。数值变化不等同于疗效，不据此自动调整处方。</Typography>
      </Stack>}
    </DialogContent>
    <DialogActions sx={{flexWrap:'wrap','& button':{minWidth:0,px:1}}}>
      <Button onClick={back}>原始记录</Button>
      {r && <Button variant="contained" onClick={()=>window.print()}>打印草稿</Button>}
      <Button onClick={close}>关闭</Button>
    </DialogActions>
  </>;
}
