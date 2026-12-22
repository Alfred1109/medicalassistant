import React from 'react';
import { Alert, Box, Button, Card, CardContent, Grid, Paper, Stack, Typography } from '@mui/material';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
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

async function feedbackCounts(id: string, account: string, signal: AbortSignal) {
  const seen = new Set<string>();
  const counts = { completed: 0, partial: 0, not_done: 0 };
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
    return counts.reduce((sum, item) => ({
      completed: sum.completed + item.completed,
      partial: sum.partial + item.partial,
      not_done: sum.not_done + item.not_done,
    }), { completed: 0, partial: 0, not_done: 0 });
  }, [planPage, account]);
  const feedback = useAsyncResource(loadReports, !!planPage);
  const reportCounts = feedback.data ?? { completed: 0, partial: 0, not_done: 0 };
  const reportTotal = reportCounts.completed + reportCounts.partial + reportCounts.not_done;
  const reportRate = reportTotal ? Math.round((reportCounts.completed / reportTotal) * 1000) / 1000 : null;
  const chartRows = [
    { name: text('已完成', 'Completed'), count: reportCounts.completed },
    { name: text('部分完成', 'Partial'), count: reportCounts.partial },
    { name: text('未完成', 'Not done'), count: reportCounts.not_done },
  ];

  return <Box>
    <Typography variant="h5" component="h1" gutterBottom>{text('我的康复数据', 'My rehabilitation data')}</Typography>
    <Alert severity="info" sx={{ mb: 3 }}>
      {text('训练按本页已发布方案上的自报次数统计：已完成计入分子，部分完成和未完成计入分母。系统不记录训练分钟。随访完成率只计已完成，作废记录不进入分母。', 'Exercise counts use self-reports on this page of published plans: completed reports form the numerator, and partial or missed reports stay in the denominator. Duration in minutes is not recorded. Follow-up completion counts only completed visits and excludes voided records.')}
    </Alert>
    <Grid container spacing={3}>
      <Grid item xs={12} md={6}>
        <Card><CardContent>
          <Typography variant="h6">{text('已发布康复方案', 'Published rehabilitation plans')}</Typography>
          <Typography variant="h3" color="primary" sx={{ my: 1 }}>{loading ? '…' : error ? '—' : planPage?.total}</Typography>
          <Typography color="text.secondary">{text(`仅统计医护发布且当前对本人可见的方案；进行中 ${planPage?.status_counts.active ?? '—'}，已完成 ${planPage?.status_counts.completed ?? '—'}。`, `Only plans published by your care team and visible to you are counted; active ${planPage?.status_counts.active ?? '—'}, completed ${planPage?.status_counts.completed ?? '—'}.`)}</Typography>
          <Button component={Link} to="/app/rehab-plans" sx={{ mt: 1 }}>{text('查看方案和执行反馈', 'View plans and feedback')}</Button>
        </CardContent></Card>
      </Grid>
      <Grid item xs={12} md={6}>
        <Card><CardContent>
          <Typography variant="h6">{text('本页自报完成率', 'Self-reported completion on this page')}</Typography>
          <Typography variant="h3" color="primary" sx={{ my: 1 }}>{loading || feedback.loading ? '…' : reportRate == null ? '—' : `${Math.round(reportRate * 100)}%`}</Typography>
          {feedback.data && <Typography color="text.secondary">{text(`已完成 ${reportCounts.completed} / 共 ${reportTotal} 次自报。不换算分钟，也不等于医护已核验场次。`, `Completed ${reportCounts.completed} of ${reportTotal} self-reports. Minutes are not recorded, and these counts are not clinician-verified sessions.`)}</Typography>}
          {!!feedback.error && <Alert severity="error" action={<Button onClick={feedback.reload}>{text('重试反馈', 'Retry feedback')}</Button>}>{text('训练反馈暂不可用', 'Training feedback unavailable')}</Alert>}
          {!!visits.error && <Alert severity="error" action={<Button onClick={visits.reload}>{text('重试随访', 'Retry visits')}</Button>}>{text('随访统计暂不可用', 'Follow-up statistics unavailable')}</Alert>}
          <Typography variant="body2" sx={{ mt: 1 }}>{text('随访完成率', 'Follow-up completion')}{' '}{visits.loading ? '…' : followupCompletion?.value == null ? '—' : `${Math.round(followupCompletion.value * 100)}%`}{' '}{text(`（${followupCompletion?.completed ?? '—'} / ${followupCompletion?.total ?? '—'}，作废 ${followupCompletion?.excluded ?? '—'}）`, `(${followupCompletion?.completed ?? '—'} / ${followupCompletion?.total ?? '—'}, voided ${followupCompletion?.excluded ?? '—'})`)}</Typography>
        </CardContent></Card>
      </Grid>
      {feedback.data && <Grid item xs={12}>
        <Paper sx={{ p: 3 }}>
          <Typography variant="h6" gutterBottom>{text('本页自报次数', 'Self-reports on this page')}</Typography>
          <Box sx={{ width: '100%', height: 220, overflow: 'clip' }}>
            <ResponsiveContainer>
              <BarChart data={chartRows}>
                <XAxis dataKey="name" interval={0} tick={{ fontSize: 12 }} />
                <YAxis width={40} allowDecimals={false} />
                <Tooltip isAnimationActive={false} />
                <Bar isAnimationActive={false} dataKey="count" name={text('次数', 'Count')} fill="var(--rehab-chart)" />
              </BarChart>
            </ResponsiveContainer>
          </Box>
        </Paper>
      </Grid>}
      <Grid item xs={12}>
        <Paper sx={{ p: 3 }}>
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
