import { AutoAwesome } from '@mui/icons-material';
import { useDecision } from '../../hooks/useDecision';
import { useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  MenuItem, Paper, Stack, TextField, Typography,
} from '@mui/material';
import { rehabReports, type RehabReport, type RehabReportSummary } from '../../services/rehabReports';
import { formatAppDate } from '../../utils/dateTime';

interface Context {
  outcome?: boolean;
  patientId?: string;
  planId?: string;
  startDate?: string;
  endDate?: string;
  role: string;
}

function errorMessage(error: unknown, fallback: string) {
  const body = (error as { response?: { data?: { message?: unknown; detail?: { msg?: string }[] } } })?.response?.data;
  if (typeof body?.message === 'string') return body.message;
  return body?.detail?.[0]?.msg?.replace(/^Value error, /, '') || fallback;
}

const beijingDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });

function inputDay(value: string | undefined, fallback: string) {
  if (!value) return fallback;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : beijingDay.format(date);
}

function ReportContent({ row }: { row: RehabReport }) {
  const facts = row.snapshot;
  return <Stack spacing={2}>
    <Paper variant="outlined" sx={{ p: 2, borderRadius: 2, bgcolor: 'background.default' }}>
      <Stack direction="row" justifyContent="space-between" alignItems="flex-start" flexWrap="wrap" gap={1}>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="h6" fontWeight={700}>{facts.patient_name} · {facts.plan_name}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{row.start_date} 至 {row.end_date}</Typography>
        </Box>
        {row.kind !== 'outcome' && <Chip size="small" color="primary" variant="outlined" label="阶段报告" />}
      </Stack>
    </Paper>

    {row.kind === 'outcome' && <Stack spacing={1.25} sx={{overflowWrap:'anywhere'}}>
      <Typography variant="h6" component="h3">本期前后对照</Typography>
      <Typography variant="body2" color="text.secondary">前后变化不能单独证明训练效果。</Typography>
      {!facts.comparisons?.length && <Alert severity="warning">暂无可比记录，请补充复评或调整日期。</Alert>}
      {facts.comparisons?.map((item,i) => <Box key={i} sx={{borderLeft:3,borderColor:'primary.main',pl:1.5}}>
        <Typography variant="subtitle2">{item.title} · {item.label}</Typography>
        <Stack direction="row" alignItems="center" gap={1.5} flexWrap="wrap">
          <Typography variant="h6" sx={{fontVariantNumeric:'tabular-nums'}}>{item.prior} → {item.value}</Typography>
          <Chip size="small" color="primary" variant="outlined" label={'变化 ' + item.change} />
        </Stack>
        <Typography variant="caption" color="text.secondary">
          {item.source === 'plan' ? '方案初评与复评' : item.source === 'icf' ? '患者同期评估' : '已核验训练视频'} · {new Date(item.from).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})} 至 {new Date(item.to).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})}
        </Typography>
      </Box>)}
      {facts.comparisons?.some(item => item.source === 'video') &&
        <Typography variant="caption" color="text.secondary">视频角度仅供参考，不替代临床测量。</Typography>}
    </Stack>}
    {row.kind !== 'outcome' && <ReportBackground row={row} />}
  </Stack>;
}

function ReportBackground({row}: {row:RehabReport}) {
  const facts = row.snapshot;
  const metrics = [
    { label: '审阅通过随访', value: `${facts.followup_count}`, unit: '次', bg: 'var(--rehab-mist-soft)', fg: 'var(--rehab-mist)' },
    { label: '已核验问卷', value: `${facts.questionnaire_count}`, unit: '份', bg: 'var(--rehab-butter-soft)', fg: 'var(--rehab-butter)' },
    { label: '核验训练反馈', value: `${facts.verified_feedback_count} / ${facts.feedback_count}`, unit: '条', bg: 'var(--rehab-sage-soft)', fg: 'var(--rehab-sage)' },
    { label: '已验收周期', value: `${facts.accepted_cycle_count}`, unit: '个', bg: 'var(--rehab-accent-soft)', fg: 'var(--rehab-accent)' },
  ];
  return <Stack spacing={2}>
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(4, minmax(0, 1fr))' }, gap: 1.25 }}>
      {metrics.map(item => (
        <Paper key={item.label} variant="outlined" sx={{ p: 1.5, borderRadius: 2, bgcolor: item.bg, borderColor: 'transparent' }}>
          <Typography variant="caption" sx={{ color: item.fg, fontWeight: 700, display: 'block' }}>{item.label}</Typography>
          <Typography variant="h6" fontWeight={700} sx={{ color: item.fg, mt: 0.5, fontVariantNumeric: 'tabular-nums' }}>
            {item.value} <Typography component="span" variant="caption" sx={{ color: item.fg, fontWeight: 600 }}>{item.unit}</Typography>
          </Typography>
        </Paper>
      ))}
    </Box>

    <Paper variant="outlined" sx={{ p: 2, borderRadius: 2 }}>
      <Typography component="h3" variant="subtitle2" fontWeight={700} color="text.secondary" gutterBottom>本期康复目标</Typography>
      <Typography sx={{ overflowWrap: 'anywhere', lineHeight: 1.65 }}>{facts.goal || '未记录康复目标'}</Typography>
    </Paper>

    <Paper variant="outlined" sx={{ p: 2, borderRadius: 2 }}>
      <Typography component="h3" variant="subtitle2" fontWeight={700} color="text.secondary" gutterBottom>生命体征汇总</Typography>
      {facts.measurements.length === 0 ? (
        <Typography color="text.secondary">暂无体征记录。</Typography>
      ) : (
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 1.25, mt: 1 }}>
          {facts.measurements.map((value, index) => (
            <Box key={`${value.label}-${index}`} sx={{ p: 1.5, borderRadius: 1.5, border: 1, borderColor: 'divider', bgcolor: 'background.default' }}>
              <Stack direction="row" justifyContent="space-between" alignItems="baseline" gap={1}>
                <Typography variant="body2" fontWeight={700}>{value.label}</Typography>
                <Typography variant="subtitle1" fontWeight={700} color="primary.main" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                  {value.value} {value.unit}
                </Typography>
              </Stack>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                {formatAppDate(value.at, 'zoned', { timeZone: 'Asia/Shanghai' })} · 本期 {value.count} 条
              </Typography>
            </Box>
          ))}
        </Box>
      )}
    </Paper>
  </Stack>;
}

function ReportDialog({ context, reportId, onClose, onChanged }: {
  context: Context; reportId?: string; onClose: () => void; onChanged?: () => void;
}) {
  const { ask, prompt } = useDecision(JSON.stringify([context.patientId, context.planId, reportId]));
  const { patientId, planId: initialPlan, startDate, endDate, role } = context;
  const today = beijingDay.format(new Date());
  const [start, setStart] = useState(inputDay(startDate, today.slice(0, 8) + '01'));
  const [end, setEnd] = useState(inputDay(endDate, today));
  const [planId, setPlanId] = useState(initialPlan || '');
  const [plans, setPlans] = useState<{ id: string; name: string }[]>([]);
  const [row, setRow] = useState<RehabReport>();
  const [conclusion, setConclusion] = useState('');
  const [nextSteps, setNextSteps] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(Boolean(reportId || (!initialPlan && patientId)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revision, reload] = useState(0);
  const outcome = row ? row.kind === 'outcome' : context.outcome;
  const insufficient = outcome && !row?.snapshot.comparisons?.length;
  const [composing, setComposing] = useState(false);
  const editable = row?.status === 'draft' && (role === 'doctor' || role === 'health_manager');

  function accept(data: RehabReport) {
    setRow(data);
    setConclusion(data.conclusion);
    setNextSteps(data.next_steps);
    setConfirmed(false);
  }

  useEffect(() => {
    const controller = new AbortController();
    if (!reportId && (!patientId || initialPlan)) return;
    setLoading(true);
    setError('');
    const fetchData = async () => {
      if (reportId) {
        const { data } = await rehabReports.detail(reportId, controller.signal);
        if (!controller.signal.aborted) accept(data);
      } else if (patientId) {
        const { data } = await rehabReports.plans(patientId, controller.signal);
        if (!controller.signal.aborted) {
          setPlans(data.items);
          if (data.items.length === 1) setPlanId(data.items[0].id);
        }
      }
    };
    fetchData().catch(() => { if (!controller.signal.aborted) setError('报告资料暂时无法读取。'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [reportId, initialPlan, patientId, revision]);

  async function perform(action: () => Promise<void>) {
    setError('');
    setNotice('');
    setBusy(true);
    try { await action(); }
    catch (failure) { setError(errorMessage(failure, '报告操作未完成，请重试。')); }
    finally { setBusy(false); }
  }

  const compose = async (draft: RehabReport) => {
    setConfirmed(false);
    setComposing(true);
    try {
      const {data} = await rehabReports.compose(draft.id, draft.revision);
      if (!data?.conclusion?.trim() || !data.next_steps?.trim()) throw new Error();
      setConclusion(data.conclusion);
      setNextSteps(data.next_steps);
      setNotice('AI 草稿尚未保存，请复核。');
    } finally { setComposing(false); }
  };

  const generate = (refresh = false) => {
    const period = refresh && row ? {
      plan_id: row.plan_id, start_date: row.start_date, end_date: row.end_date, refresh_revision: row.revision,
    } : { plan_id: planId, start_date: start, end_date: end };
    if (!patientId || !period.plan_id || !period.start_date || !period.end_date) return;
    void perform(async () => {
      const { data } = await rehabReports.generate(patientId, {...period, kind:outcome ? 'outcome' : 'progress'});
      if (refresh) {
        setRow(data);
        setConfirmed(false);
        setNotice(outcome ? '数据已更新，请复核原文。' : '已更新取数，请复核资料。');
      } else accept(data);
      onChanged?.();
      if (!refresh && data.kind === 'outcome' && data.status === 'draft' && data.snapshot.comparisons?.length &&
          !data.conclusion && !data.next_steps) await compose(data);
    });
  };

  const review = (publish: boolean) => {
    if (!row) return;
    void perform(async () => {
      const { data } = await (publish ? rehabReports.publish : rehabReports.save)(row.id, {
        expected_revision: row.revision, conclusion, next_steps: nextSteps,
      });
      accept(data);
      setNotice(publish ? '报告已发布。' : '草稿已保存。');
      onChanged?.();
    });
  };

  const download = () => {
    if (!row) return;
    void perform(async () => {
      const { data } = await rehabReports.pdf(row.id);
      const url = URL.createObjectURL(data);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `康复报告-${row.start_date}-${row.end_date}.pdf`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  };

  const close = async () => {
    if (busy) return;
    if (editable && row && (conclusion !== row.conclusion || nextSteps !== row.next_steps) &&
        !await ask('discard', '结论或下一步安排尚未保存。确定关闭？')) return;
    onClose();
  };

  return <Dialog open onClose={close} PaperProps={{sx:{m:{xs:1,sm:4},width:{xs:'calc(100% - 16px)',sm:'calc(100% - 64px)'},maxHeight:'calc(100dvh - 32px)'}}} fullWidth maxWidth="sm" aria-labelledby="rehab-report-title">
    {prompt}
    <DialogTitle id="rehab-report-title">{outcome ? '康复效果评估报告' : row ? '康复报告' : '生成阶段报告'}</DialogTitle>
    <DialogContent dividers sx={{px:{xs:1.75,sm:3}}}><Stack spacing={2}>
      {loading && <CircularProgress size={22} aria-label="正在读取报告资料" />}
      {error && <Alert severity="error" action={!row && (reportId || !initialPlan) ?
        <Button color="inherit" onClick={() => reload(n => n + 1)}>重新加载</Button> : undefined}>{error}</Alert>}
      {notice && <Alert severity={notice.startsWith('AI') ? 'info' : 'success'}>{notice}</Alert>}
      {composing && <Alert role="status" icon={<CircularProgress size={18} />} severity="info">AI 起草中…</Alert>}
      {outcome && (!row && !reportId || editable && !insufficient) && <Typography variant="caption" color="text.secondary">AI 仅接收各类指标的变化方向统计。</Typography>}
      {!loading && !row && !reportId && <>
        {outcome && <Typography color="text.secondary">日期需覆盖初评和复评。</Typography>}
        {!initialPlan && (plans.length > 0 ? <TextField select label="已发布康复方案" value={planId} onChange={e => setPlanId(e.target.value)}>
          {plans.map(plan => <MenuItem key={plan.id} value={plan.id}>{plan.name}</MenuItem>)}
        </TextField> : !error && <Alert severity="info">请先为该患者发布康复方案。</Alert>)}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
          <TextField fullWidth type="date" label="开始日期" value={start} InputLabelProps={{ shrink: true }}
            inputProps={{ max: end || today }} onChange={e => setStart(e.target.value)} />
          <TextField fullWidth type="date" label="结束日期" value={end} InputLabelProps={{ shrink: true }}
            inputProps={{ min: start, max: today }} onChange={e => setEnd(e.target.value)} />
        </Stack>
      </>}
      {row && <ReportContent row={row} />}
      {editable && <>
        {outcome && !insufficient && <Button startIcon={<AutoAwesome />} disabled={busy} variant="outlined"
          onClick={async () => {
            if (!row || ((conclusion || nextSteps) && !await ask('discard','重新生成将替换当前内容，继续吗？'))) return;
            void perform(() => compose(row));
          }}>AI 重新起草</Button>}
        <TextField label="本期结论" value={conclusion} disabled={busy} multiline minRows={2} inputProps={{ maxLength: 2000 }}
          onChange={e => { setConclusion(e.target.value); setConfirmed(false); }} />
        <TextField label="下一步安排" value={nextSteps} disabled={busy} multiline minRows={2} inputProps={{ maxLength: 2000 }}
          onChange={e => { setNextSteps(e.target.value); setConfirmed(false); }} />
        {confirmed && <Alert severity="info">发布后患者可查看和下载。</Alert>}
      </>}
      {row?.status === 'published' && <>
        <div><Typography fontWeight={600}>本期结论</Typography><Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{row.conclusion}</Typography></div>
        <div><Typography fontWeight={600}>下一步安排</Typography><Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{row.next_steps}</Typography></div>
      </>}
      {row && outcome && <Box component="details">
        <Box component="summary" sx={{cursor:'pointer',color:'primary.main',py:1.5}}>报告依据</Box>
        <ReportBackground row={row} />
      </Box>}
    </Stack></DialogContent>
    <DialogActions sx={{ flexWrap: 'wrap', rowGap: 0.5 }}>
      <Button onClick={close} disabled={busy}>关闭</Button>
      {!row && !reportId && <Button variant="contained" disabled={busy || loading || !planId || !start || !end || start > end || end > today}
        onClick={() => generate()}>{outcome ? 'AI 生成效果报告' : '生成草稿'}</Button>}
      {editable && patientId && <Button disabled={busy} onClick={() => generate(true)}>重新取数</Button>}
      {editable && <Button disabled={busy} onClick={() => review(false)}>保存草稿</Button>}
      {editable && role === 'doctor' && <Button variant="contained" disabled={busy || insufficient || !conclusion.trim() || !nextSteps.trim()}
        onClick={() => confirmed ? review(true) : setConfirmed(true)}>{confirmed ? '确认发布' : '复核发布'}</Button>}
      {row?.status === 'published' && <Button variant="contained" disabled={busy} onClick={download}>下载 PDF</Button>}
    </DialogActions>
  </Dialog>;
}

export function RehabReportAction({ context, label }: { context: Context; label: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button size="small" onClick={() => setOpen(true)}>{label}</Button>
    {open && <ReportDialog context={context} onClose={() => setOpen(false)} />}
  </>;
}

export default function RehabReports({ context }: { context: Context }) {
  const { patientId, planId, role } = context;
  const [dialog, setDialog] = useState<{ id?: string; outcome?:boolean }>();
  const [rows, setRows] = useState<RehabReportSummary[]>([]);
  const [state, setState] = useState({ loading: true, error: '', more: false });
  const [page, setPage] = useState(0);
  const [revision, reload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ loading: true, error: '', more: false });
    rehabReports.list({ patient_id: patientId, plan_id: planId, skip: page * 20 }, controller.signal)
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(data?.items)) throw new Error("Invalid report list");
        setRows(data.items);
        setState({ loading: false, error: '', more: data.has_more });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ loading: false, error: '暂时无法读取康复报告。', more: false });
      });
    return () => controller.abort();
  }, [patientId, planId, page, revision]);

  return <Paper component="section" variant="outlined" sx={{ p: 2 }}><Stack spacing={1.5}>
    <Stack direction="row" flexWrap="wrap" alignItems="center" justifyContent="space-between" gap={1}>
      <Typography component="h2" variant="h6">历史报告</Typography>
      {role !== 'patient' && <Button variant="contained" startIcon={<AutoAwesome />} onClick={() => setDialog({outcome:true})}>康复效果</Button>}
      {role !== 'patient' && <Button variant="outlined" onClick={() => setDialog({})}>生成阶段报告</Button>}
    </Stack>
    {state.loading && <CircularProgress size={20} aria-label="正在读取康复报告" />}
    {state.error && <Alert severity="error" action={<Button onClick={() => reload(n => n + 1)}>重试</Button>}>{state.error}</Alert>}
    {!state.loading && !state.error && rows.length === 0 && <Typography color="text.secondary">
      {role === 'patient' ? '医护尚未发布本方案的康复报告。' : '该患者暂无康复报告。'}
    </Typography>}
    {!state.loading && !state.error && rows.map(row => <Stack key={row.id} direction={{ xs: 'column', sm: 'row' }}
      spacing={1} justifyContent="space-between" alignItems={{ sm: 'center' }} sx={{ borderTop: 1, borderColor: 'divider', pt: 1 }}>
      <Stack spacing={0.5}>
        <Typography fontWeight={600}>{row.kind === 'outcome' ? '康复效果' : '阶段进展'} · {row.plan_name}</Typography>
        <Typography variant="body2" color="text.secondary">{row.start_date} 至 {row.end_date}</Typography>
      </Stack>
      <Stack direction="row" alignItems="center" spacing={1}>
        <Chip size="small" label={row.status === 'published' ? '已发布' : '草稿'} />
        <Button onClick={() => setDialog({ id: row.id, outcome:row.kind === 'outcome' })}>{row.status === 'published' ? '查看报告' : '打开草稿'}</Button>
      </Stack>
    </Stack>)}
    {(page > 0 || state.more) && <Stack direction="row">
      <Button disabled={state.loading || page === 0} onClick={() => setPage(n => n - 1)}>上一页</Button>
      <Button disabled={state.loading || !state.more} onClick={() => setPage(n => n + 1)}>下一页</Button>
    </Stack>}
    {dialog && <ReportDialog context={{...context,outcome:dialog.outcome}} reportId={dialog.id} onClose={() => setDialog(undefined)} onChanged={() => reload(n => n + 1)} />}
  </Stack></Paper>;
}
