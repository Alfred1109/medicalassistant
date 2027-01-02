import { Link } from 'react-router-dom';
import { careDestinations, planReturn } from '../../utils/clinicalNavigation';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { ArrowBack, AutoAwesome } from '@mui/icons-material';
import { useDecision } from '../../hooks/useDecision';
import { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  IconButton, MenuItem, Paper, Stack, TextField, Typography,
} from '@mui/material';
import { rehabReports, type RehabReport, type RehabReportSummary } from '../../services/rehabReports';
import { formatAppDate } from '../../utils/dateTime';

interface Context {
  outcome?: boolean;
  publicationId?: string;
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

function comparisonPeriod(from: string, to: string) {
  const start = new Date(from);
  const end = new Date(to);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return '时间未记录';
  const sameDay = beijingDay.format(start) === beijingDay.format(end);
  if (sameDay && Math.floor(start.getTime() / 60000) === Math.floor(end.getTime() / 60000)) {
    return beijingDay.format(start) + '（同一分钟内记录）';
  }
  const formatter = new Intl.DateTimeFormat('zh-CN', {
    timeZone:'Asia/Shanghai', dateStyle:'short', timeStyle:sameDay ? 'short' : undefined,
  });
  return formatter.format(start) + ' 至 ' + formatter.format(end) + (sameDay ? '（北京时间）' : '');
}

function ReportContent({ row }: { row: RehabReport }) {
  const facts = row.snapshot;
  return <Stack spacing={2}>
    <Box sx={{ pb: 1.5, borderBottom: 1, borderColor: 'divider', overflowWrap: 'anywhere' }}>
      <Stack direction="row" justifyContent="space-between" alignItems="flex-start" flexWrap="wrap" gap={1}>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="h6" fontWeight={700}>{facts.patient_name} · {facts.plan_name}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}><span style={{whiteSpace:'nowrap'}}>{row.start_date}</span> 至 <span style={{whiteSpace:'nowrap'}}>{row.end_date}</span></Typography>
        </Box>
        <Chip size="small" color="primary" variant="outlined" label={(row.kind === 'outcome' ? '效果报告' : '阶段报告') + (row.status === 'published' ? ' · 已发布' : ' · 草稿')} />
      </Stack>
    </Box>

    {row.kind === 'outcome' && <Stack spacing={1.5} sx={{overflowWrap:'anywhere'}}>
      {facts.training_count != null && (
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(4, minmax(0, 1fr))' }, gap: 1.25 }}>
          {[
            { label: '已执行/部分', value: facts.training_count, unit: '条' },
            { label: '未执行', value: facts.missed_count, unit: '条' },
            { label: '饮食记录', value: facts.diet_count, unit: '条' },
            { label: '同期日记', value: facts.diary_days, unit: '天' },
          ].map(stat => (
            <Box key={stat.label} sx={{ p: 1.5, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }}>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{stat.label}</Typography>
              <Typography variant="h6" fontWeight={700} sx={{ mt: 0.25, fontVariantNumeric: 'tabular-nums' }}>
                {stat.value ?? 0} <Typography component="span" variant="caption" color="text.secondary">{stat.unit}</Typography>
              </Typography>
            </Box>
          ))}
        </Box>
      )}
      <Typography variant="h6" component="h3">本期前后对照</Typography>
      <Typography variant="body2" color="text.secondary">前后变化不能单独证明训练效果。</Typography>
      {!facts.comparisons?.length && <Alert severity="warning">暂无可比记录，请补充复评或调整日期。</Alert>}
      {facts.comparisons?.map((item, i) => <Box key={i} sx={{
        p: 2, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover', fontVariantNumeric: 'tabular-nums',
      }}>
        <Typography fontWeight={650}>{item.title} · {item.label}</Typography>
        <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap" sx={{ my: 1.25 }}>
          <Box sx={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', flex: '1 1 145px', gap: .75 }}>
            <Box>
              <Typography variant="caption" color="text.secondary">初次</Typography>
              <Typography sx={{ fontWeight: 650, fontSize: '1.85rem', lineHeight: 1.1 }}>{item.prior}</Typography>
            </Box>
            <Typography aria-hidden sx={{ alignSelf: 'end', color: 'text.secondary', fontSize: '1.4rem' }}>→</Typography>
            <Box sx={{ textAlign: 'right' }}>
              <Typography variant="caption" color="text.secondary">末次</Typography>
              <Typography color="primary" sx={{ fontWeight: 750, fontSize: '1.85rem', lineHeight: 1.1 }}>{item.value}</Typography>
            </Box>
          </Box>
          <Typography variant="body2" sx={{ ml: 'auto', py: .5, px: 1.25, borderRadius: 'var(--radius-control)',
            bgcolor: 'background.paper', fontWeight: 650 }}>{item.value === item.prior ? '两次同值' : '变化 ' + item.change}</Typography>
        </Stack>
        <Typography variant="caption" color="text.secondary">
          {item.source === 'plan' ? '方案初评与复评' : item.source === 'icf' ? '患者同期评估' : '已核验训练视频'} · {comparisonPeriod(item.from, item.to)}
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
    { label: facts.verified_training_count == null ? '核验执行反馈' : '核验训练反馈', value: `${facts.verified_training_count ?? facts.verified_feedback_count} / ${facts.verified_training_count == null ? facts.feedback_count : facts.training_count}`, unit: '条', bg: 'var(--rehab-sage-soft)', fg: 'var(--rehab-sage)' },
    { label: '已验收周期', value: `${facts.accepted_cycle_count}`, unit: '个', bg: 'var(--rehab-accent-soft)', fg: 'var(--rehab-accent)' },
  ];
  return <Stack spacing={2}>
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(4, minmax(0, 1fr))' }, gap: 1.25 }}>
      {metrics.map(item => (
        <Paper key={item.label} variant="outlined" sx={{ p: 1.5, borderRadius: 'var(--radius-inset)', bgcolor: item.bg, borderColor: 'transparent' }}>
          <Typography variant="caption" sx={{ color: item.fg, fontWeight: 700, display: 'block' }}>{item.label}</Typography>
          <Typography variant="h6" fontWeight={700} sx={{ color: item.fg, mt: 0.5, fontVariantNumeric: 'tabular-nums' }}>
            {item.value} <Typography component="span" variant="caption" sx={{ color: item.fg, fontWeight: 600 }}>{item.unit}</Typography>
          </Typography>
        </Paper>
      ))}
    </Box>

    <Box sx={{ p: 2, borderTop: 1, borderColor: "divider" }}>
      <Typography component="h3" variant="subtitle2" fontWeight={700} color="text.secondary" gutterBottom>本期康复目标</Typography>
      <Typography sx={{ overflowWrap: 'anywhere', lineHeight: 1.65 }}>{facts.goal || '未记录康复目标'}</Typography>
    </Box>

    <Box sx={{ p: 2, borderTop: 1, borderColor: "divider" }}>
      <Typography component="h3" variant="subtitle2" fontWeight={700} color="text.secondary" gutterBottom>生命体征汇总</Typography>
      {facts.measurements.length === 0 ? (
        <Typography color="text.secondary">暂无体征记录。</Typography>
      ) : (
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 1.25, mt: 1 }}>
          {facts.measurements.map((value, index) => (
            <Box key={`${value.label}-${index}`} sx={{ p: 1.5, borderRadius: 'var(--radius-inset)', bgcolor: 'background.default' }}>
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
    </Box>
  </Stack>;
}

function ReportDialog({ context, reportId, onClose, onChanged }: {
  context: Context; reportId?: string; onClose: () => void; onChanged?: () => void;
}) {
  const { ask, prompt } = useDecision(JSON.stringify([context.patientId, context.planId, reportId]));
  const { patientId, planId: initialPlan, startDate, endDate, role, publicationId } = context;
  const today = beijingDay.format(new Date());
  const [start, setStart] = useState(inputDay(startDate, context.outcome ? beijingDay.format(new Date(Date.now() - 29 * 86400000)) : today.slice(0, 8) + '01'));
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
  const preview = useAsyncResource(useCallback(async (signal: AbortSignal) => {
    const { data } = await rehabReports.readiness(patientId!, {
      plan_id: planId, start_date: start, end_date: end, kind: 'outcome',
    }, signal);
    const counts = [data.comparison_count, data.training_count, data.verified_training_count,
      data.diet_count, data.diary_days, data.followup_count, data.questionnaire_count, data.accepted_cycle_count];
    if (counts.some(n => !Number.isSafeInteger(n) || n < 0) || data.verified_training_count > data.training_count)
      throw Error('报告依据响应无效');
    return data;
  }, [patientId, planId, start, end]), Boolean(outcome && !row && !reportId && patientId && planId &&
    start && end && start <= end && end <= today));
  const missingEvidence = Boolean(outcome && !(preview.data && preview.data.comparison_count > 0));
  const routes = patientId && (role === 'doctor' || role === 'health_manager')
    ? careDestinations(role, patientId) : null;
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
        if (role === 'patient' && (data.id !== reportId || data.status !== 'published' || (initialPlan && data.plan_id !== initialPlan) ||
          (publicationId && (data.kind !== 'outcome' || data.snapshot?.publication_id !== publicationId)))) {
          throw Error('已发布报告不匹配');
        }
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
  }, [reportId, initialPlan, patientId, revision, role, publicationId]);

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
    if (!refresh && missingEvidence) return;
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

  return <Dialog open onClose={close} PaperProps={{sx:{borderRadius:{xs:0,sm:'var(--radius-panel)'},m:{xs:0,sm:4},width:{xs:'100%',sm:'calc(100% - 64px)'},
    height:{xs:'100dvh',sm:'auto'},maxHeight:{xs:'100dvh',sm:'calc(100dvh - 64px)'},
    '& .MuiDialogActions-root':{pb:'max(12px,env(safe-area-inset-bottom))'}}}} fullWidth maxWidth="sm" aria-labelledby="rehab-report-title">
    {prompt}
    <DialogTitle id="rehab-report-title" sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: '1.2rem', letterSpacing: '-.02em', py: { xs: 1.25, sm: 2 }, px: { xs: 1.25, sm: 3 }, borderBottom: 1, borderColor: 'divider' }}>
      <IconButton aria-label="返回" onClick={close} size="small" sx={{ display: { xs: 'inline-flex', sm: 'none' }, width: 36, height: 36 }}>
        <ArrowBack fontSize="small" />
      </IconButton>
      <Box component="span">{outcome ? '康复效果评估报告' : row ? '康复报告' : '生成阶段报告'}</Box>
    </DialogTitle>
    <DialogContent dividers sx={{px:{xs:1.75,sm:3}}}><Stack spacing={2}>
      {loading && <CircularProgress size={22} aria-label="正在读取报告资料" />}
      {error && <Alert severity="error" action={!row && (reportId || !initialPlan) ?
        <Button color="inherit" onClick={() => reload(n => n + 1)}>重新加载</Button> : undefined}>{error}</Alert>}
      {notice && <Alert severity={notice.startsWith('AI') ? 'info' : 'success'}>{notice}</Alert>}
      {composing && <Alert role="status" icon={<CircularProgress size={18} />} severity="info">AI 起草中…</Alert>}
      {outcome && (!row && !reportId || editable && !insufficient) && <Typography variant="caption" color="text.secondary">AI 仅接收指标变化方向和资料类别。</Typography>}
      {!loading && !row && !reportId && <>
        {!initialPlan && (plans.length > 0 ? <TextField select label="已发布康复方案" value={planId} onChange={e => setPlanId(e.target.value)}>
          {plans.map(plan => <MenuItem key={plan.id} value={plan.id}>{plan.name}</MenuItem>)}
        </TextField> : !error && <Alert severity="info">请先为该患者发布康复方案。</Alert>)}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
          <TextField fullWidth type="date" label="开始日期" value={start} InputLabelProps={{ shrink: true }}
            inputProps={{ max: end || today }} onChange={e => setStart(e.target.value)} />
          <TextField fullWidth type="date" label="结束日期" value={end} InputLabelProps={{ shrink: true }}
            inputProps={{ min: start, max: today }} onChange={e => setEnd(e.target.value)} />
        </Stack>
        {preview.loading && <Typography role="status">正在核对报告依据…</Typography>}
        {!!preview.error && <Alert severity="warning" action={<Button onClick={preview.reload}>重试</Button>}>
          {errorMessage(preview.error, '无法核对资料，请确认日期和方案。')}
        </Alert>}
        {preview.data && <Alert severity={preview.data.comparison_count ? 'success' : 'info'} role="status">
          <Typography fontWeight={650}>{preview.data.comparison_count
            ? `可起草 · ${preview.data.comparison_count} 项前后对照`
            : '缺少可比记录 · 请扩大日期范围，或补充同项复评'}</Typography>
          训练核验 {preview.data.verified_training_count} / {preview.data.training_count} · 已验收 {preview.data.accepted_cycle_count} 期
          <br />审阅随访 {preview.data.followup_count} 次 · 核验问卷 {preview.data.questionnaire_count} 份
          <br />餐食 {preview.data.diet_count} 条 · 同期日记 {preview.data.diary_days} 天
          {!preview.data.comparison_count && routes && <Stack direction="row" flexWrap="wrap">
            <Button component={Link} to={routes.assessment}>查看评估</Button>
            <Button component={Link} to={routes.visits}>查看随访</Button>
          </Stack>}
        </Alert>}
      </>}
      {row && row.status !== 'published' && <ReportContent row={row} />}
      {editable && <>
        {outcome && !insufficient && <Button startIcon={<AutoAwesome />} disabled={busy} variant="outlined"
          onClick={async () => {
            if (!row || ((conclusion || nextSteps) && !await ask('discard','重新生成将替换当前内容，继续吗？'))) return;
            void perform(() => compose(row));
          }}>AI 重新起草</Button>}
        <TextField label="本期结论" value={conclusion} disabled={busy} multiline minRows={2} inputProps={{ maxLength: 2000 }}
          onChange={e => { setConclusion(e.target.value); setConfirmed(false); }} />
        <TextField label="下一步安排" value={nextSteps} disabled={busy} multiline minRows={2} inputProps={{ maxLength: 2000 }}
          helperText="患者可见，请写清谁来跟进、患者需要做什么。"
          onChange={e => { setNextSteps(e.target.value); setConfirmed(false); }} />
        {confirmed && <Alert severity="info">发布后患者可查看和下载。</Alert>}
      </>}
      {row?.status === 'published' && <>
        <div><Typography color="primary" fontWeight={700}>本期结论</Typography><Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{row.conclusion}</Typography></div>
        <ReportContent row={row} />
        <Box sx={{borderTop:1,borderColor:'divider',pt:2}}><Typography color="primary" fontWeight={700}>下一步安排</Typography><Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{row.next_steps}</Typography></Box>
        {outcome && routes && patientId && <Stack direction="row" flexWrap="wrap" gap={1}>
          {role === 'doctor' && <Button component={Link} variant="outlined"
            to={planReturn(patientId, {patientId, planId:row.plan_id, stage:'completion'}) ?? routes.plan}>查看结案条件</Button>}
          <Button component={Link} variant="outlined" to={routes.plan}>管理下一阶段方案</Button>
        </Stack>}
      </>}
      {row && outcome && <Box component="details">
        <Box component="summary" sx={{cursor:'pointer',color:'primary.main',py:1.5}}>报告依据</Box>
        <ReportBackground row={row} />
      </Box>}
    </Stack></DialogContent>
    <DialogActions sx={{ flexWrap: 'wrap', rowGap: 0.5 }}>
      <Button onClick={close} disabled={busy}>关闭</Button>
      {!row && !reportId && <Button variant="contained" disabled={busy || loading || missingEvidence || !planId || !start || !end || start > end || end > today}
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

// Fetch the signed-off text only for the leading report of the expanded plan.
function PublishedSummary({ report, planId }: { report: RehabReportSummary; planId?: string }) {
  const [preview, setPreview] = useState<RehabReport>();
  useEffect(() => {
    const controller = new AbortController();
    rehabReports.detail(report.id, controller.signal).then(({ data }) => {
      if (!controller.signal.aborted && data.id === report.id && data.plan_id === planId &&
          data.status === 'published' && data.revision === report.revision) setPreview(data);
    }).catch(() => { /* The full detail action below retains error and retry handling. */ });
    return () => controller.abort();
  }, [report.id, report.revision, planId]);
  if (!preview) return null;
  const metric = preview.snapshot?.comparisons?.[0];
  return <Stack spacing={1} sx={{overflowWrap:'anywhere'}}>
    {metric && <Box>
      <Typography variant="body2" color="text.secondary">{metric.title} · {metric.label} · {metric.source === 'plan' ? '初评与复评' : metric.source === 'icf' ? '同期评估' : '已核验训练视频'}</Typography>
      <Typography sx={{fontWeight:700,fontVariantNumeric:'tabular-nums',fontSize:'1.45rem'}}>
        {metric.prior === metric.value ? metric.value + ' · 两次同值' : metric.prior + ' → ' + metric.value + ' · 变化 ' + metric.change}
      </Typography>
    </Box>}
    <Typography sx={{whiteSpace:'pre-wrap',lineHeight:1.6, display:'-webkit-box',WebkitBoxOrient:'vertical',WebkitLineClamp:3,overflow:'hidden'}}>{preview.conclusion}</Typography>
    {preview.next_steps && <Typography variant="body2" color="text.secondary" sx={{whiteSpace:'pre-wrap',display:'-webkit-box',WebkitBoxOrient:'vertical',WebkitLineClamp:2,overflow:'hidden'}}>下一步 · {preview.next_steps}</Typography>}
  </Stack>;
}

export default function RehabReports({ context, initialOutcome }: { context: Context; initialOutcome?: string }) {
  const { patientId, planId, role } = context;
  const [dialog, setDialog] = useState<{ id?: string; outcome?:boolean; direct?:boolean } | undefined>(() =>
    role === 'patient' && planId && context.publicationId && typeof initialOutcome === 'string' && /^[a-f\d]{64}$/i.test(initialOutcome)
      ? { id: initialOutcome, outcome: true, direct: true } : undefined);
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

  const patient = role === 'patient';
  const displayed = patient ? rows.filter(row => row.status === 'published') : rows;
  // The API sorts by period end. Prefer outcomes only within the most recent period.
  const lead = patient && page === 0
    ? displayed.find(row => row.kind === 'outcome' && row.end_date === displayed[0]?.end_date) ?? displayed[0]
    : undefined;
  const ordered = lead ? [lead, ...displayed.filter(row => row !== lead)] : displayed;
  return <Paper component="section" variant="outlined" sx={patient ? {border:0, py:1} : {p:2}}><Stack spacing={1.5}>
    <Stack direction="row" flexWrap="wrap" alignItems="center" justifyContent="space-between" gap={1}>
      <Typography component="h2" variant="h6">{patient && !page ? '已发布报告' : '历史报告'}</Typography>
      {role !== 'patient' && <Button variant="contained" startIcon={<AutoAwesome />} onClick={() => setDialog({outcome:true})}>康复效果</Button>}
      {role !== 'patient' && <Button variant="outlined" onClick={() => setDialog({})}>生成阶段报告</Button>}
    </Stack>
    {state.loading && <CircularProgress size={20} aria-label="正在读取康复报告" />}
    {state.error && <Alert severity="error" action={<Button onClick={() => reload(n => n + 1)}>重试</Button>}>{state.error}</Alert>}
    {!state.loading && !state.error && displayed.length === 0 && <Typography color="text.secondary">
      {role === 'patient' ? '医护尚未发布本方案的康复报告。' : '该患者暂无康复报告。'}
    </Typography>}
    {!state.loading && !state.error && ordered.map(row => <Stack key={row.id} direction={{ xs: 'column', sm: 'row' }}
      spacing={1} justifyContent="space-between" alignItems={{ sm: 'center' }} sx={{ borderTop: 1, borderColor: 'divider', pt: 1 }}>
      <Stack spacing={0.5}>
        <Typography fontWeight={600}>{row.kind === 'outcome' ? '康复效果' : '阶段进展'}{!patient && ' · ' + row.plan_name}</Typography>
        <Typography variant="body2" color="text.secondary"><span style={{whiteSpace:'nowrap'}}>{row.start_date}</span> 至 <span style={{whiteSpace:'nowrap'}}>{row.end_date}</span></Typography>
        {lead === row && !dialog?.direct && <PublishedSummary key={row.id + ':' + row.revision} report={row} planId={planId} />}
      </Stack>
      <Stack direction="row" alignItems="center" spacing={1} sx={{flexShrink:0}}>
        {!patient && <Chip size="small" label={row.status === 'published' ? '已发布' : '草稿'} />}
        <Button variant={lead === row ? 'contained' : 'outlined'}
          aria-label={(row.status === 'published' ? '查看报告' : '打开草稿') + ' · ' + (row.kind === 'outcome' ? '康复效果' : '阶段进展') + ' · ' + row.end_date}
          onClick={() => setDialog({ id: row.id, outcome:row.kind === 'outcome' })}>{row.status === 'published' ? '查看报告' : '打开草稿'}</Button>
      </Stack>
    </Stack>)}
    {(page > 0 || state.more) && <Stack direction="row">
      <Button disabled={state.loading || page === 0} onClick={() => setPage(n => n - 1)}>上一页</Button>
      <Button disabled={state.loading || !state.more} onClick={() => setPage(n => n + 1)}>下一页</Button>
    </Stack>}
    {dialog && <ReportDialog context={{...context,outcome:dialog.outcome,publicationId:dialog.direct ? context.publicationId : undefined}}
      reportId={dialog.id} onClose={() => setDialog(undefined)} onChanged={() => reload(n => n + 1)} />}
  </Stack></Paper>;
}
