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
import api, { apiService } from '../../services/api';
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

const Statistics: React.FC = () => {
  const { text } = useInterface();
  // 医生与康复治疗师共用本页面，但统计端点按角色分域（各自后端都有角色守卫）
  const userRole = useSelector((state: RootState) => state.auth.user?.role);
  const isHealthManager = userRole === 'health_manager';
  const staffPath = isHealthManager ? '/app/health-manager' : '/app/doctor';
  const statisticsPath = isHealthManager ? '/health-managers/statistics' : '/doctors/statistics';

  // 真实数据源：患者列表（空库如实 []）与工作统计（已真实聚合，无数据时如实为 0）
  const [patientCount, setPatientCount] = React.useState<number | null>(null);
  const [workStats, setWorkStats] = React.useState<WorkStatistics | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const loadStats = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // 患者总数（归属患者列表；空库如实 []，不再返回 mock_* 模拟患者）
      const response = isHealthManager
        ? await apiService.healthManager.getPatients()
        : await apiService.doctor.getPatients();
      const list: any[] = Array.isArray(response.data) ? response.data : [];
      setPatientCount(list.length);

      // 工作统计（医生 / 康复治疗师各自端点）
      const statsRes = await api.get(statisticsPath);
      const reportStats = statsRes.data?.patientSelfReportsThisMonth;
      const reportCounts = ['total', 'completed', 'partial', 'not_done']
        .map(key => Number(reportStats?.[key]));
      if (!reportStats || reportCounts.some(value => !Number.isInteger(value) || value < 0)
          || typeof reportStats.periodStart !== 'string' || !reportStats.periodStart
          || typeof reportStats.periodEnd !== 'string' || !reportStats.periodEnd) {
        throw new Error('患者自报统计响应缺少有效计数或时间范围');
      }
      setWorkStats({
        patientCount: Number(statsRes.data?.patientCount ?? 0),
        rehabPlans: {
          total: Number(statsRes.data?.rehabPlans?.total ?? 0),
          active: Number(statsRes.data?.rehabPlans?.active ?? 0),
          completed: Number(statsRes.data?.rehabPlans?.completed ?? 0),
        },
        patientSelfReportsThisMonth: {
          total: reportCounts[0],
          completed: reportCounts[1],
          partial: reportCounts[2],
          not_done: reportCounts[3],
          periodStart: reportStats.periodStart,
          periodEnd: reportStats.periodEnd,
        },
        medicationSelfReportsThisMonth: statsRes.data?.medicationSelfReportsThisMonth,
        followUps: statsRes.data?.followUps
          ? {
            total: Number(statsRes.data.followUps.total ?? 0),
            completed: Number(statsRes.data.followUps.completed ?? 0),
            pending: Number(statsRes.data.followUps.pending ?? 0),
          }
          : undefined,
      });
    } catch (err: any) {
      console.error('获取患者统计数据失败:', err);
      setWorkStats(null);
      setError(apiErrorMessage(err, '获取患者统计数据失败'));
    } finally {
      setLoading(false);
    }
  }, [isHealthManager, statisticsPath]);

  React.useEffect(() => {
    loadStats();
  }, [loadStats]);

  return (
    <Box>
      <Typography variant="h5" component="h1" gutterBottom>
        {text('康复统计分析', 'Rehabilitation Statistics')}
      </Typography>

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
        {/* 患者总数（归属患者列表端点） */}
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
                    {patientCount ?? '—'} {text('位', 'patients')} <Box component="span" aria-hidden>›</Box>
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
                {text('康复计划', 'Rehabilitation plans')}
              </Typography>
              {loading ? (
                <CircularProgress size={24} sx={{ my: 1.5 }} />
              ) : (
                <CountBreakdown rows={[
                  {name:text('进行中','Active'), count:workStats?.rehabPlans.active ?? null},
                  {name:text('已完成','Completed'), count:workStats?.rehabPlans.completed ?? null},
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
                    {name:text('已完成','Completed'), count:workStats?.followUps?.completed ?? null},
                    {name:text('待完成','Pending'), count:workStats?.followUps?.pending ?? null},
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
          <Paper sx={{ p: { xs: 2, sm: 3 }, borderRadius: '20px' }}>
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
