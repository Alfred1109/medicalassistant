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
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import api, { apiService } from '../../services/api';
import { apiErrorMessage } from '../../services/patientErrors';
import { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';

// 医护工作统计（医生 GET /doctors/statistics；健康管理师 GET /health-managers/statistics，
// 后端均为真实聚合，见 doctor_router.py / health_manager_router.py）
// patientCount: 关联患者数；rehabPlans: 康复方案总数/进行中/已完成；
// followUps: 仅健康管理师端返回（随访总数/已完成/待完成）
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
  // 医生与健康管理师共用本页面，但统计端点按角色分域（各自后端都有角色守卫）
  const userRole = useSelector((state: RootState) => state.auth.user?.role);
  const isHealthManager = userRole === 'health_manager';
  const statisticsPath = isHealthManager ? '/health-managers/statistics' : '/doctors/statistics';
  const patientsPath = isHealthManager ? 'GET /health-managers/patients' : 'GET /doctors/patients';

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

      // 工作统计（医生 / 健康管理师各自端点）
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

  // 无数据源的指标卡片（后端无疗效评定类数据，如实展示"暂无数据源"）
  const noSourceMetrics = [
    { label: text('平均康复时间', 'Average rehabilitation time'), unit: text('天', 'days'), desc: text('方案不记录康复天数，因此不计算平均康复时间。', 'Plans do not record a rehabilitation duration, so no average is calculated.') },
    { label: text('康复成功率', 'Rehabilitation success rate'), unit: '%', desc: text('没有疗效评定记录，因此不计算成功率。完成情况看随访完成率和患者自报。', 'No outcome assessment is stored, so no success rate is calculated. Use follow-up completion and self-reports.') },
  ];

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

      <Grid container spacing={3}>
        {/* 患者总数（归属患者列表端点） */}
        <Grid item xs={12} md={6} lg={3}>
          <Card>
            <CardContent>
              <Typography variant="subtitle1">
                {text('患者总数', 'Total patients')}
              </Typography>
              {loading ? (
                <CircularProgress size={24} sx={{ my: 1.5 }} />
              ) : (
                <Typography variant="h5" color="primary">
                  {patientCount ?? '-'} {text('位', 'patients')}
                </Typography>
              )}
              <Divider sx={{ my: 1 }} />
              <Typography variant="body2" color="text.secondary">
                {text('现有康复治疗中的患者总数（来源：', 'Patients currently receiving rehabilitation (source: ')}{patientsPath}{text('）', ')')}
              </Typography>
            </CardContent>
          </Card>
        </Grid>

        {/* 康复方案统计（统计端点 rehabPlans） */}
        <Grid item xs={12} md={6} lg={3}>
          <Card>
            <CardContent>
              <Typography variant="subtitle1">
                {text('康复计划（进行中/已完成）', 'Rehabilitation plans (active/completed)')}
              </Typography>
              {loading ? (
                <CircularProgress size={24} sx={{ my: 1.5 }} />
              ) : (
                <Typography variant="h5" color="primary">
                  {workStats ? `${workStats.rehabPlans.active} / ${workStats.rehabPlans.completed}` : '-'}
                </Typography>
              )}
              <Divider sx={{ my: 1 }} />
              <Typography variant="body2" color="text.secondary">
                {text('本人负责的康复计划，进行中/已完成（总数 ', 'Plans assigned to you, active/completed (total ')}{workStats?.rehabPlans.total ?? 0}{text('，来源：', ', source: ')}{statisticsPath}）
              </Typography>
            </CardContent>
          </Card>
        </Grid>

        {/* 统计患者自报条数，不将其解释为已核验训练场次。 */}
        <Grid item xs={12} md={6} lg={3}>
          <Card>
            <CardContent>
              <Typography variant="subtitle1">
                {text('本月患者自报', 'Patient self-reports this month')}
              </Typography>
              {loading ? (
                <CircularProgress size={24} sx={{ my: 1.5 }} />
              ) : (
                <Typography variant="h5" color="primary">
                  {workStats ? `${workStats.patientSelfReportsThisMonth.total} ${text('条', 'reports')}` : '--'}
                </Typography>
              )}
              <Divider sx={{ my: 1 }} />
              <Typography variant="body2" color="text.secondary">
                {workStats ? <>{text('自报完成 ', 'Completed ')}{workStats.patientSelfReportsThisMonth.completed}{text('，部分完成 ', ', partially completed ')}{workStats.patientSelfReportsThisMonth.partial}{text('，未完成 ', ', not completed ')}{workStats.patientSelfReportsThisMonth.not_done}{text('。按执行时间统计：', '. Execution dates: ')}{workStats.patientSelfReportsThisMonth.periodStart} {text('至', 'to')} {workStats.patientSelfReportsThisMonth.periodEnd}。</>
                  : text('自报统计暂不可用。', 'Self-report statistics are unavailable.')}
              </Typography>
              <Typography variant="caption" color="text.secondary" component="div">
                {text('来源：', 'Source: ')}{statisticsPath}{text('；计数代表患者自述，不代表已核验训练场次。', '; counts reflect patient reports, not verified training sessions.')}
              </Typography>
            </CardContent>
          </Card>
        </Grid>

        {/* 随访统计（仅健康管理师端返回 followUps） */}
        {isHealthManager && (
          <Grid item xs={12} md={6} lg={3}>
            <Card>
              <CardContent>
                <Typography variant="subtitle1">
                  {text('随访（已完成/待完成）', 'Follow-ups (completed/pending)')}
                </Typography>
                {loading ? (
                  <CircularProgress size={24} sx={{ my: 1.5 }} />
                ) : (
                  <Typography variant="h5" color="primary">
                    {workStats?.followUps
                      ? `${workStats.followUps.completed} / ${workStats.followUps.pending}`
                      : '-'}
                  </Typography>
                )}
                <Divider sx={{ my: 1 }} />
                <Typography variant="body2" color="text.secondary">
                  {text('本人负责患者的随访记录，已完成/待完成（总数 ', 'Follow-ups for your patients, completed/pending (total ')}{workStats?.followUps?.total ?? 0}{text('，来源：', ', source: ')}{statisticsPath}）
                </Typography>
              </CardContent>
            </Card>
          </Grid>
        )}

        {noSourceMetrics.map((metric) => (
          <Grid item xs={12} md={6} lg={3} key={metric.label}>
            <Card>
              <CardContent>
                <Typography variant="subtitle1">
                  {metric.label}
                </Typography>
                <Typography variant="h5" color="text.disabled">
                  -- {metric.unit}
                </Typography>
                <Divider sx={{ my: 1 }} />
                <Typography variant="body2" color="text.secondary">
                  {metric.desc}
                </Typography>
                <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
                  {text('当前不计算这两项。', 'These two figures are not calculated.')}
                </Typography>
              </CardContent>
            </Card>
          </Grid>
        ))}

        <Grid item xs={12}>
          <Paper sx={{ p: 3 }}>
            <Typography variant="h6" gutterBottom>
              {text('详细统计数据', 'Detailed statistics')}
            </Typography>
            <Box sx={{ width: '100%', height: 220 }}>
              <ResponsiveContainer>
                <BarChart data={[
                  { name: text('已完成', 'Completed'), count: workStats?.patientSelfReportsThisMonth.completed ?? 0 },
                  { name: text('部分完成', 'Partial'), count: workStats?.patientSelfReportsThisMonth.partial ?? 0 },
                  { name: text('未完成', 'Not done'), count: workStats?.patientSelfReportsThisMonth.not_done ?? 0 },
                ]}>
                  <XAxis dataKey="name" />
                  <YAxis allowDecimals={false} />
                  <Tooltip />
                  <Bar dataKey="count" name={text('次数', 'Count')} fill="#1565c0" />
                </BarChart>
              </ResponsiveContainer>
            </Box>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
              {workStats?.medicationSelfReportsThisMonth?.takenRate == null
                ? text('本月没有逐次用药自报，因此不计算服药比例。', 'No dose self-reports this month, so no medication rate is calculated.')
                : text(`本月用药自报已服 ${workStats.medicationSelfReportsThisMonth.taken} / 共 ${workStats.medicationSelfReportsThisMonth.total}，已服比例 ${Math.round(workStats.medicationSelfReportsThisMonth.takenRate * 100)}%。`, `Medication self-reports taken ${workStats.medicationSelfReportsThisMonth.taken} of ${workStats.medicationSelfReportsThisMonth.total} (${Math.round(workStats.medicationSelfReportsThisMonth.takenRate * 100)}%).`)}
            </Typography>
            <Box sx={{ mt: 2 }}>
              <Alert severity="info">
                {text('柱状图是本月患者自报次数，不是已核验训练场次，也不换算分钟。数据来自 ', 'The bars count this month’s patient self-reports. They are not verified sessions and are not converted to minutes. Source: ')}{statisticsPath}
              </Alert>
            </Box>
          </Paper>
        </Grid>
      </Grid>
    </Box>
  );
};

export default Statistics;
