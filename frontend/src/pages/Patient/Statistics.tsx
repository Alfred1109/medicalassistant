import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import React from 'react';
import { Alert, Box, Button, Card, CardContent, Grid, Paper, Stack, Typography } from '@mui/material';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { CountBreakdown, metricGrid } from '../../components/Analytics/HealthSummary';
import { rehabPublications } from '../../services/rehabPublications';
import { useInterface } from '../../interface/InterfaceProvider';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { validPatientFeedback, validPatientPlan } from '../../utils/patientRehabScope';
import { patientClinical } from '../../services/patientClinical';
import { apiService } from '../../services/api';
import type { RootState } from '../../store';
import { summarizeFollowUpCompletion } from '../../constants/followup';

async function loadVisits(signal: AbortSignal) {
  const patientId = await patientClinical.selfId(signal);
  const statuses = new Map<string, string>();
  for (;;) {
    const { data } = await apiService.getFollowUps(patientId, { skip: statuses.size, limit: 100 }, signal);
    if (!Array.isArray(data)) throw new Error('随访格式异常');
    for (const row of data) {
      if (!row.id || statuses.has(row.id) || row.patient_id !== patientId || !row.status) throw new Error('随访范围异常');
      statuses.set(row.id, row.status);
    }
    if (data.length < 100) return summarizeFollowUpCompletion([...statuses.values()]);
  }
}

function reportCountsForPage() {
  return { completed: 0, partial: 0, not_done: 0, types: new Map<string, number>() };
}

async function feedbackCounts(id: string, account: string, signal: AbortSignal) {
  const seen = new Set<string>();
  const counts = reportCountsForPage();
  for (;;) {
    const { data } = await rehabPublications.feedback(id, seen.size, 100, signal);
    if (!Number.isSafeInteger(data.total) || !Array.isArray(data.items) ||
        seen.size + data.items.length > data.total) throw new Error('反馈格式异常');
    for (const row of data.items) {
      if (!validPatientFeedback(row, id, account) || seen.has(row.id)) {
        throw new Error('反馈范围异常');
      }
      seen.add(row.id);
      counts[row.execution_status]++;
      // The API resolves this from the exact published version, including historical reports.
      const kind = row.intervention_type || 'unknown';
      counts.types.set(kind, (counts.types.get(kind) || 0) + 1);
    }
    if (seen.size === data.total) return counts;
    if (!data.items.length) throw new Error('反馈不完整');
  }
}

const Statistics: React.FC = () => {
  const account = useSelector((state: RootState) => state.auth.user?.id);
  return account ? <PatientStatistics account={account} key={account} /> : null;
};

const PatientStatistics: React.FC<{ account: string }> = ({ account }) => {
  const { text } = useInterface();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const requested = Number(params.get('page'));
  const page = Number.isSafeInteger(requested) && requested > 0 && requested <= 501 ? requested - 1 : 0;
  const setPage = (index: number) => setParams({ page: String(index + 1) });
  const visits = useAsyncResource(loadVisits);
  const followupCompletion = visits.data;
  const loadPlans = React.useCallback(async (signal: AbortSignal) => {
    const { data } = await rehabPublications.myPlans(page * 20, 20, signal);
    if (!Array.isArray(data.items) || !data.items.every(plan => validPatientPlan(plan))
        || data.items.length > 20 || data.limit !== 20 || new Set(data.items.map(plan => plan.id)).size !== data.items.length
        || !Number.isSafeInteger(data.total) || data.total < data.items.length || data.skip !== page * 20
        || !data.status_counts || !Number.isSafeInteger(data.status_counts.active)
        || !Number.isSafeInteger(data.status_counts.completed)) throw new Error('康复方案统计格式异常');
    return data;
  }, [page]);
  const { data: planPage, loading, error, reload } = useAsyncResource(loadPlans);
  React.useEffect(() => {
    if (planPage && page > 0 && page * 20 >= planPage.total) {
      setParams({ page: String(Math.max(1, Math.ceil(planPage.total / 20))) }, { replace: true });
    }
  }, [planPage, page, setParams]);
  React.useEffect(() => {
    const id = location.state?.returnPlan;
    if (planPage?.items.some(item => item.id === id)) document.getElementById('plan-' + id)?.focus();
  }, [planPage, location.state]);
  const loadReports = React.useCallback(async (signal: AbortSignal) => {
    const counts = await Promise.all((planPage?.items ?? []).map(plan => feedbackCounts(plan.id, account, signal)));
    const total = reportCountsForPage();
    for (const item of counts) {
      total.completed += item.completed;
      total.partial += item.partial;
      total.not_done += item.not_done;
      item.types.forEach((n, kind) => total.types.set(kind, (total.types.get(kind) || 0) + n));
    }
    return total;
  }, [planPage, account]);
  const feedback = useAsyncResource(loadReports, !!planPage);
  const reportCounts = feedback.data ?? reportCountsForPage();
  const reportTotal = reportCounts.completed + reportCounts.partial + reportCounts.not_done;
  const reportRate = reportTotal ? reportCounts.completed / reportTotal : null;
  const typeName = (kind: string) => ({
    exercise: text('运动', 'Exercise'), diet: text('饮食', 'Diet'),
    medication: text('用药', 'Medication'), psychology: text('心理', 'Psychological care'),
  }[kind] || text('其他', 'Other'));
  const breakdown = Array.from(reportCounts.types, ([kind, n]) => text(`${typeName(kind)} ${n} 次`, `${typeName(kind)} ${n}`)).join(' · ');
  const chartRows = [
    { name: text('已完成', 'Completed'), count: reportCounts.completed },
    { name: text('部分完成', 'Partial'), count: reportCounts.partial },
    { name: text('未完成', 'Not done'), count: reportCounts.not_done },
  ];

  return <Box>
    <WorkspaceHeading title={text('我的康复数据', 'My rehabilitation data')} />
    <Grid container spacing={2} sx={metricGrid}>
      <Grid item xs={12} md={6}>
        <Card><CardContent>
          <Typography variant="h6">{text('已发布康复方案', 'Published rehabilitation plans')}</Typography>
          <Typography variant="h3" className="health-value" color="primary" sx={{ my: 1 }}>{loading ? '…' : error ? '—' : planPage?.total}</Typography>
          <Typography color="text.secondary">{text(`进行中 ${planPage?.status_counts.active ?? '—'}，已完成 ${planPage?.status_counts.completed ?? '—'}。`, `Active ${planPage?.status_counts.active ?? '—'}, completed ${planPage?.status_counts.completed ?? '—'}.`)}</Typography>
          <Button component={Link} variant="text" to="/app/rehab-plans" sx={{ mt: 1 }}>{text('全部方案', 'All plans')}</Button>
        </CardContent></Card>
      </Grid>
      <Grid item xs={12} md={6}>
        <Card><CardContent>
          <Typography variant="h6">{reportTotal === 1 ? text('执行自报', 'Activity report') : text('本页自报中已完成的占比', 'Share of reports marked complete on this page')}</Typography>
            <Typography variant="h3" className="health-value" color="primary" sx={{ my: 1 }}>{loading || feedback.loading ? '…' : reportTotal === 1 ? text('1 次', '1 report') : reportRate == null ? '—' : `${Math.round(reportRate * 100)}%`}</Typography>

          {feedback.data && reportTotal === 1 && <Typography>{typeName(reportCounts.types.keys().next().value || 'unknown')} · {chartRows.find(row => row.count)?.name}</Typography>}
          {feedback.data && reportTotal === 1 && <Typography variant="body2" color="text.secondary">{text('仅统计本页自报，不代表医护核验结果','This page only. Self-reported, not clinically verified.')}</Typography>}
          {feedback.data && reportTotal !== 1 && <Typography color="text.secondary">{text(`已完成 ${reportCounts.completed} / 共 ${reportTotal} 次自报（非医护核验场次）`, `Completed ${reportCounts.completed} of ${reportTotal} self-reports. Not clinician-verified sessions.`)}</Typography>}
          {!!feedback.error && <Alert severity="error" action={<Button onClick={feedback.reload}>{text('重试反馈', 'Retry feedback')}</Button>}>{text('执行自报暂不可用', 'Activity reports unavailable')}</Alert>}
          {!!visits.error && <Alert severity="error" action={<Button onClick={visits.reload}>{text('重试随访', 'Retry visits')}</Button>}>{text('随访统计暂不可用', 'Follow-up statistics unavailable')}</Alert>}
          <Typography variant="body2" sx={{ mt: 1 }}>{text('随访完成率', 'Follow-up completion')}{' '}{visits.loading ? '…' : followupCompletion?.value == null ? '—' : `${Math.round(followupCompletion.value * 100)}%`}{' '}{text(`（${followupCompletion?.completed ?? '—'} / ${followupCompletion?.total ?? '—'}，作废 ${followupCompletion?.excluded ?? '—'}）`, `(${followupCompletion?.completed ?? '—'} / ${followupCompletion?.total ?? '—'}, voided ${followupCompletion?.excluded ?? '—'})`)}</Typography>
        </CardContent></Card>
      </Grid>
      {feedback.data && reportTotal !== 1 && <Grid item xs={12}>
        <Paper sx={{ p: { xs: 2, sm: 3 }, borderRadius: 'var(--radius-panel)' }}>
          <Typography variant="h6" gutterBottom>{text('本页自报次数', 'Self-reports on this page')}</Typography>
          {reportTotal > 1 && <Typography variant="body2" color="text.secondary">{breakdown}</Typography>}
          <CountBreakdown rows={chartRows} />
        </Paper>
      </Grid>}
      <Grid item xs={12}>
        <Paper sx={{ p: { xs: 2, sm: 3 }, borderRadius: 'var(--radius-panel)' }}>
          <Stack spacing={2}>
            <Typography variant="h6">{text('最近发布的方案', 'Recently published plans')}</Typography>
            {loading ? <Typography color="text.secondary">{text('加载中…', 'Loading…')}</Typography>
              : error ? <Alert severity="error" action={<Button onClick={reload}>{text('重试方案', 'Retry plans')}</Button>}>{text('方案统计加载失败，无法确认方案数量或状态。', 'Plan statistics could not be loaded, so counts and statuses are unavailable.')}</Alert>
              : !planPage?.items.length ? <Alert severity="info">{text('暂无医护发布的康复方案。', 'No rehabilitation plans have been published by your care team.')}</Alert>
              : planPage.items.map(plan => <Box key={plan.id}>
                <Typography variant="subtitle1">{plan.content.name || text('康复方案', 'Rehabilitation plan')}</Typography>
                <Typography variant="body2" color="text.secondary">{plan.content.goal || text('未填写目标', 'No goal provided')}</Typography>
                <Button id={'plan-' + plan.id} state={{ returnTo: location.pathname + '?page=' + (page + 1), returnPlan: plan.id }} component={Link} to={`/app/rehab-plans/${plan.id}`}>{text('查看方案与我的执行反馈', 'View plan and my feedback')}</Button>
              </Box>)}
            {planPage && planPage.total > (page + 1) * planPage.limit && <Button disabled={loading} onClick={() => setPage(page + 1)} sx={{ alignSelf: 'flex-start' }}>{text('下一页', 'Next')}</Button>}
            {page > 0 && <Button disabled={loading} onClick={() => setPage(page - 1)} sx={{ alignSelf: 'flex-start' }}>{text('上一页', 'Previous')}</Button>}
          </Stack>
        </Paper>
      </Grid>
    </Grid>
  </Box>;
};

export default Statistics;
