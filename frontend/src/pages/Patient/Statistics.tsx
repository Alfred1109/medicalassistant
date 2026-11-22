import React from 'react';
import { Alert, Box, Button, Card, CardContent, Grid, Paper, Stack, Typography } from '@mui/material';
import { Link } from 'react-router-dom';
import { rehabPublications, PublishedRehabPage } from '../../services/rehabPublications';
import { useInterface } from '../../interface/InterfaceProvider';

const Statistics: React.FC = () => {
  const { text } = useInterface();
  const [planPage, setPlanPage] = React.useState<PublishedRehabPage | null>(null);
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
    } catch (failure: any) {
      setPlanPage(null);
      setError(failure?.response?.data?.detail || text('康复方案暂时无法加载，请重试。', 'Rehabilitation plans could not be loaded. Please retry.'));
    } finally {
      setLoading(false);
    }
  }, [page]);

  React.useEffect(() => { void loadPlans(); }, [loadPlans]);

  return <Box>
    <Typography variant="h5" component="h1" gutterBottom>{text('我的康复数据', 'My rehabilitation data')}</Typography>
    <Alert severity="info" sx={{ mb: 3 }}>
      {text('方案和患者执行自述来自当前已发布方案及反馈记录。系统尚未定义训练场次与完成率口径，因此不显示推算的完成率或训练时长。', 'Plans and patient reports come from currently published plans and feedback. Training sessions and completion-rate rules are not yet defined, so estimated completion rates and durations are not shown.')}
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
          <Typography variant="h6">{text('训练完成率与时长', 'Exercise completion and duration')}</Typography>
          <Typography variant="h4" color="text.disabled" sx={{ my: 1 }}>{text('暂不可计算', 'Not yet available')}</Typography>
          <Typography color="text.secondary">{text('患者自述记录描述单次感受；目前没有经确认的训练场次归并和统计规则。', 'Patient reports describe individual experiences; confirmed rules for grouping sessions and calculating statistics are not yet available.')}</Typography>
        </CardContent></Card>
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
