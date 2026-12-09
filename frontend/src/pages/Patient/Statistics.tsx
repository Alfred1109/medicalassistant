import React from 'react';
import { Alert, Box, Button, Card, CardContent, Grid, Paper, Stack, Typography } from '@mui/material';
import { Link } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { rehabPublications, PublishedRehabPage, PatientRehabFeedback } from '../../services/rehabPublications';
import { useInterface } from '../../interface/InterfaceProvider';
import { apiService } from '../../services/api';
import type { RootState } from '../../store';
import { summarizeFollowUpCompletion } from '../../constants/followup';

const Statistics: React.FC = () => {
  const { text } = useInterface();
  const patientId = useSelector((state: RootState) => state.auth.user?.id) || '';
  const [planPage, setPlanPage] = React.useState<PublishedRehabPage | null>(null);
  const [reports, setReports] = React.useState<PatientRehabFeedback[]>([]);
  const [followupCompletion, setFollowupCompletion] = React.useState<ReturnType<typeof summarizeFollowUpCompletion> | null>(null);
  const [page, setPage] = React.useState(0);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');

  const loadPlans = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data } = await rehabPublications.myPlans(page * 20, 20);
      if (!Array.isArray(data.items) || !Number.isSafeInteger(data.total) || data.skip !== page * 20
          || !data.status_counts || !Number.isSafeInteger(data.status_counts.active)
          || !Number.isSafeInteger(data.status_counts.completed)) throw new Error('康复方案统计格式异常');
      setPlanPage(data);
      const feedback = await Promise.all(data.items.map(plan => rehabPublications.feedback(plan.id, 0, 100)));
      setReports(feedback.flatMap(page => page.data.items));
      if (patientId) {
        const followups = await apiService.getFollowUps(patientId, { limit: 100 });
        const rows = Array.isArray(followups.data) ? followups.data : [];
        setFollowupCompletion(summarizeFollowUpCompletion(rows.map(row => String(row.status))));
      }
    } catch (failure: any) {
      setPlanPage(null);
      setReports([]);
      setFollowupCompletion(null);
      setError(failure?.response?.data?.detail || text('康复方案暂时无法加载，请重试。', 'Rehabilitation plans could not be loaded. Please retry.'));
    } finally {
      setLoading(false);
    }
  }, [page, patientId]);

  React.useEffect(() => { void loadPlans(); }, [loadPlans]);
  const reportCounts = { completed: 0, partial: 0, not_done: 0 };
  for (const report of reports) reportCounts[report.execution_status] += 1;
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
      {text('训练按已发布方案上的自报次数统计：已完成计入分子，部分完成和未完成计入分母。系统不记录训练分钟。随访完成率只计已完成，作废记录不进入分母。', 'Exercise counts use self-reports on published plans: completed reports form the numerator, and partial or missed reports stay in the denominator. Duration in minutes is not recorded. Follow-up completion counts only completed visits and excludes voided records.')}
    </Alert>
    {error && <Alert severity="error" sx={{ mb: 3 }} action={<Button onClick={() => void loadPlans()}>{text('重试', 'Retry')}</Button>}>{error}</Alert>}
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
          <Typography variant="h6">{text('自报完成率', 'Self-reported completion')}</Typography>
          <Typography variant="h3" color="primary" sx={{ my: 1 }}>{loading ? '…' : reportRate == null ? '—' : `${Math.round(reportRate * 100)}%`}</Typography>
          <Typography color="text.secondary">{text(`已完成 ${reportCounts.completed} / 共 ${reportTotal} 次自报。不换算分钟，也不等于医护已核验场次。`, `Completed ${reportCounts.completed} of ${reportTotal} self-reports. Minutes are not recorded, and these counts are not clinician-verified sessions.`)}</Typography>
          <Typography variant="body2" sx={{ mt: 1 }}>{text('随访完成率', 'Follow-up completion')}{' '}{followupCompletion?.value == null ? '—' : `${Math.round(followupCompletion.value * 100)}%`}{' '}{text(`（${followupCompletion?.completed ?? '—'} / ${followupCompletion?.total ?? '—'}，作废 ${followupCompletion?.excluded ?? '—'}）`, `(${followupCompletion?.completed ?? '—'} / ${followupCompletion?.total ?? '—'}, voided ${followupCompletion?.excluded ?? '—'})`)}</Typography>
        </CardContent></Card>
      </Grid>
      <Grid item xs={12}>
        <Paper sx={{ p: 3 }}>
          <Typography variant="h6" gutterBottom>{text('自报次数', 'Self-reports')}</Typography>
          <Box sx={{ width: '100%', height: 220 }}>
            <ResponsiveContainer>
              <BarChart data={chartRows}>
                <XAxis dataKey="name" />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="count" name={text('次数', 'Count')} fill="#1565c0" />
              </BarChart>
            </ResponsiveContainer>
          </Box>
        </Paper>
      </Grid>
      <Grid item xs={12}>
        <Paper sx={{ p: 3 }}>
          <Stack spacing={2}>
            <Typography variant="h6">{text('最近发布的方案', 'Recently published plans')}</Typography>
            {loading ? <Typography color="text.secondary">{text('加载中…', 'Loading…')}</Typography>
              : error ? <Alert severity="error">{text('方案统计加载失败，无法确认方案数量或状态。', 'Plan statistics could not be loaded, so counts and statuses are unavailable.')}</Alert>
              : !planPage?.items.length ? <Alert severity="info">{text('暂无医护发布的康复方案。', 'No rehabilitation plans have been published by your care team.')}</Alert>
              : planPage.items.map(plan => <Box key={plan.id}>
                <Typography variant="subtitle1">{plan.content.name || text('康复方案', 'Rehabilitation plan')}</Typography>
                <Typography variant="body2" color="text.secondary">{plan.content.goal || text('未填写目标', 'No goal provided')}</Typography>
                <Button component={Link} to={`/app/rehab-plans/${plan.id}`}>{text('查看方案与我的执行反馈', 'View plan and my feedback')}</Button>
              </Box>)}
            {planPage && planPage.total > (page + 1) * planPage.limit && <Button disabled={loading} onClick={() => setPage(value => value + 1)} sx={{ alignSelf: 'flex-start' }}>{text('下一页', 'Next')}</Button>}
            {page > 0 && <Button disabled={loading} onClick={() => setPage(value => value - 1)} sx={{ alignSelf: 'flex-start' }}>{text('上一页', 'Previous')}</Button>}
          </Stack>
        </Paper>
      </Grid>
    </Grid>
  </Box>;
};

export default Statistics;
