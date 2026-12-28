import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { formatAppDate } from '../../utils/dateTime';
import { Link } from 'react-router-dom';
import React from 'react';
import {
  Box,
  Typography,
  Paper,
  Grid,
  Card,
  CardContent,
  Divider,
  Alert,
  Button,
  CircularProgress,
} from '@mui/material';
import { useSelector } from 'react-redux';
import { CountBreakdown, metricGrid } from '../../components/Analytics/HealthSummary';
import api from '../../services/httpClient';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { apiErrorMessage } from '../../services/patientErrors';
import { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';

// 医护工作统计（医生 GET /doctors/statistics；康复治疗师 GET /health-managers/statistics，
// 后端均为真实聚合，见 doctor_router.py / health_manager_router.py）
// patientCount: 关联患者数；rehabPlans: 康复方案总数/进行中/已完成；
// followUps: 仅康复治疗师端返回（随访总数/已完成/待完成）
interface WorkStatistics {
  patientCount: number;
  rehabPlans: { total: number; active: number; completed: number };
  patientSelfReportsThisMonth: {
    total: number; completed: number; partial: number; not_done: number;
    periodStart: string; periodEnd: string;
  };
  medicationSelfReportsThisMonth?: {
    total: number; taken: number; skipped: number; takenRate: number | null;
    periodStart: string; periodEnd: string;
  };
  followUps?: { total: number; completed: number; pending: number };
}

// The scope total includes states for which the API doesn't supply a separate count.
function otherStates(total: number | undefined, first: number | undefined, second: number | undefined, name: string) {
  if (total == null || first == null || second == null || total <= first + second) return [];
  return [{ name, count: total - first - second }];
}

const Statistics: React.FC = () => {
  const { text } = useInterface();
  // 医生与康复治疗师共用本页面，但统计端点按角色分域（各自后端都有角色守卫）
  const actor = useSelector((state: RootState) => state.auth.user);
  const userRole = actor?.role;
  const isHealthManager = userRole === 'health_manager';
  const staffPath = isHealthManager ? '/app/health-manager' : '/app/doctor';
  const statisticsPath = isHealthManager ? '/health-managers/statistics' : '/doctors/statistics';

  // One scoped response, not the length of an independently paged patient directory.
  const read = React.useCallback(async (signal: AbortSignal) => {
    const { data } = await api.get<WorkStatistics>(statisticsPath, { signal });
    const reports = data?.patientSelfReportsThisMonth;
    const plans = data?.rehabPlans;
    const visits = data?.followUps;
    const counts = [data?.patientCount, plans?.total, plans?.active, plans?.completed,
      reports?.total, reports?.completed, reports?.partial, reports?.not_done,
      ...(isHealthManager ? [visits?.total, visits?.completed, visits?.pending] : [])];
    if (counts.some(value => value === undefined || !Number.isSafeInteger(value) || value < 0)
      || plans.active + plans.completed > plans.total
      || (isHealthManager && visits && visits.pending + visits.completed > visits.total)
      || reports.completed + reports.partial + reports.not_done !== reports.total
      || !reports?.periodStart || !reports?.periodEnd
      || !Number.isFinite(Date.parse(reports.periodStart)) || !Number.isFinite(Date.parse(reports.periodEnd))) {
      throw new Error('统计信息不完整，请重新读取。');
    }
    return data;
  }, [actor?.id, statisticsPath, isHealthManager]);
  const { data: workStats, loading, error: failure, reload: loadStats } = useAsyncResource(read, Boolean(actor));
  const plans = workStats?.rehabPlans;
  const visits = workStats?.followUps;
  const other = text('其他状态', 'Other statuses');
  const error = failure ? apiErrorMessage(failure, '获取患者统计数据失败') : null;
  return (
    <Box>
      <WorkspaceHeading title={text('康复统计分析', 'Rehabilitation Statistics')} />

      {error && (
        <Alert
          severity="error"
          sx={{ mb: 3 }}
          action={
            <Button color="inherit" size="small" onClick={loadStats}>
              {text('重试', 'Retry')}
            </Button>
          }
        >
          {error}
        </Alert>
      )}

      <Grid container spacing={2} sx={metricGrid}>
        {/* 归属患者总数（非当前页） */}
        <Grid item xs={12} md={6} lg={isHealthManager ? 3 : 4}>
          <Card>
            <CardContent>
              <Typography variant="subtitle1">
                {text('负责患者总数', 'Assigned patients')}
              </Typography>
              {loading ? (
                <CircularProgress size={24} sx={{ my: 1.5 }} />
              ) : (
                <Typography variant="h5" className="health-value" color="primary">
                  <Box component={Link} to={staffPath + '/patients'} aria-label={text('打开患者目录','Open patient list')}
                    sx={{display:'inline-flex',alignItems:'center',minHeight:44,color:'inherit',gap:1}}>
                    {workStats?.patientCount ?? '—'} {text('位', 'patients')} <Box component="span" aria-hidden>›</Box>
                  </Box>
                </Typography>
              )}
            </CardContent>
          </Card>
        </Grid>

        {/* 康复方案统计（统计端点 rehabPlans） */}
        <Grid item xs={12} md={6} lg={isHealthManager ? 3 : 4}>
          <Card>
            <CardContent>
              <Typography variant="subtitle1">
                {isHealthManager ? text('所管患者的方案', 'Plans for assigned patients') : text('我负责的方案', 'Plans I own')}
              </Typography>
              {loading ? (
                <CircularProgress size={24} sx={{ my: 1.5 }} />
              ) : (
                <CountBreakdown rows={[
                  {name:text('进行中','Active'), count:plans?.active ?? null},
                  {name:text('已完成','Completed'), count:plans?.completed ?? null},
                  ...otherStates(plans?.total, plans?.active, plans?.completed, other),
                ]} />
              )}
              <Divider sx={{ my: 1 }} />
              <Typography variant="body2" color="text.secondary">
                {text('合计 ', 'Total ')}{workStats?.rehabPlans.total ?? '—'}
              </Typography>
            </CardContent>
          </Card>
        </Grid>

        {/* 统计患者自报条数，不将其解释为已核验训练场次。 */}
        <Grid item xs={12} md={6} lg={isHealthManager ? 3 : 4}>
          <Card>
            <CardContent>
              <Typography variant="subtitle1">
                {text('本月患者自报', 'Patient self-reports this month')}
              </Typography>
              {loading ? (
                <CircularProgress size={24} sx={{ my: 1.5 }} />
              ) : (
                <Typography variant="h5" className="health-value" color="primary">
                  {workStats ? `${workStats.patientSelfReportsThisMonth.total} ${text('条', 'reports')}` : '--'}
                </Typography>
              )}
              <Divider sx={{ my: 1 }} />
              <Typography variant="body2" color="text.secondary">
                {workStats ? <>{text('执行时间：', 'Execution dates: ')}{formatAppDate(workStats.patientSelfReportsThisMonth.periodStart, 'minute', { invalid: '—', assumeUtc: true })} {text('至', 'to')} {formatAppDate(workStats.patientSelfReportsThisMonth.periodEnd, 'minute', { invalid: '—', assumeUtc: true })}</>
                  : text('自报统计暂不可用。', 'Self-report statistics are unavailable.')}
              </Typography>
            </CardContent>
          </Card>
        </Grid>

        {/* 随访统计（仅康复治疗师端返回 followUps） */}
        {isHealthManager && (
          <Grid item xs={12} md={6} lg={isHealthManager ? 3 : 4}>
            <Card>
              <CardContent>
                <Typography variant="subtitle1">
                  {text('随访', 'Follow-ups')}
                </Typography>
                {loading ? (
                  <CircularProgress size={24} sx={{ my: 1.5 }} />
                ) : (
                  <CountBreakdown rows={[
                    {name:text('已完成','Completed'), count:visits?.completed ?? null},
                    {name:text('待完成','Pending'), count:visits?.pending ?? null},
                    ...otherStates(visits?.total, visits?.completed, visits?.pending, other),
                  ]} />
                )}
                <Divider sx={{ my: 1 }} />
                <Typography variant="body2" color="text.secondary">
                  {text('合计 ', 'Total ')}{workStats?.followUps?.total ?? '—'} <Button component={Link} variant="text" to={staffPath + '/follow-ups'}>{text('查看随访','Open visits')}</Button>
                </Typography>
              </CardContent>
            </Card>
          </Grid>
        )}

        <Grid item xs={12}>
          <Paper sx={{ p: { xs: 2, sm: 3 }, borderRadius: 'var(--radius-panel)' }}>
            <Typography variant="h6" gutterBottom>
              {text('本月自报完成情况', 'Self-reported activity this month')}
            </Typography>
            {workStats && <CountBreakdown rows={[
              { name: text('已完成', 'Completed'), count: workStats.patientSelfReportsThisMonth.completed },
              { name: text('部分完成', 'Partial'), count: workStats.patientSelfReportsThisMonth.partial },
              { name: text('未完成', 'Not done'), count: workStats.patientSelfReportsThisMonth.not_done },
            ]} />}
            <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
              {!workStats ? null : workStats.medicationSelfReportsThisMonth?.takenRate == null
                ? text('本月暂无用药自报，服药比例不可用', 'Medication rate unavailable: no dose reports this month.')
                : text(`本月用药自报已服 ${workStats.medicationSelfReportsThisMonth.taken} / 共 ${workStats.medicationSelfReportsThisMonth.total}，已服比例 ${Math.round(workStats.medicationSelfReportsThisMonth.takenRate * 100)}%。`, `Medication self-reports taken ${workStats.medicationSelfReportsThisMonth.taken} of ${workStats.medicationSelfReportsThisMonth.total} (${Math.round(workStats.medicationSelfReportsThisMonth.takenRate * 100)}%).`)}
            </Typography>
          </Paper>
        </Grid>
      </Grid>
    </Box>
  );
};

export default Statistics;
