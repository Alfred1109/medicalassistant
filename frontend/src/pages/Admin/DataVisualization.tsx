import React, { useState, useEffect } from 'react';
import {
  Box,
  Typography,
  Paper,
  Grid,
  Card,
  CardContent,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Divider,
  Tabs,
  Tab,
  Button,
  Tooltip,
  Alert,
  SelectChangeEvent,
} from '@mui/material';
import DownloadIcon from '@mui/icons-material/Download';
import { 
  ChartDataType, 
  TimeRange, 
  TrendData, 
  DistributionData, 
  ComparisonData, 
  StatsOverview 
} from '../../types/dataAnalysis';
import AnalyticsChart from '../../components/Analytics/AnalyticsChart';
import { analyticsService, ClinicalOperations } from '../../services/analyticsService';
import { useInterface } from '../../interface/InterfaceProvider';

const DataVisualization: React.FC = () => {
  const { text } = useInterface();
  // 状态管理
  const [timeRange, setTimeRange] = useState<TimeRange>('month');
  const [dataType, setDataType] = useState<ChartDataType>('patient');
  const [tabValue, setTabValue] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statsData, setStatsData] = useState<StatsOverview | null>(null);
  const [trendData, setTrendData] = useState<TrendData[]>([]);
  const [distributionData, setDistributionData] = useState<DistributionData[]>([]);
  const [comparisonData, setComparisonData] = useState<ComparisonData[]>([]);
  const [exportLoading] = useState(false);
  const [regionData, setRegionData] = useState<DistributionData[]>([]);
  const [clinical, setClinical] = useState<ClinicalOperations | null>(null);
  const [clinicalLoading, setClinicalLoading] = useState(false);
  const [clinicalError, setClinicalError] = useState<string | null>(null);
  // 处理类型变更
  const handleDataTypeChange = (event: SelectChangeEvent<string>) => {
    setDataType(event.target.value as ChartDataType);
  };

  // 处理时间范围变更
  const handleTimeRangeChange = (event: SelectChangeEvent<string>) => {
    setTimeRange(event.target.value as TimeRange);
  };

  // 处理标签切换
  const handleTabChange = (event: React.SyntheticEvent, newValue: number) => {
    setTabValue(newValue);
  };

  // 加载数据
  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      // 并行加载多个数据源
      const [stats, trend, distribution, comparison] = await Promise.all([
        analyticsService.getStatsOverview(),
        analyticsService.getTrendData(dataType, timeRange),
        analyticsService.getDistributionData(dataType, timeRange),
        analyticsService.getComparisonData(dataType, timeRange, 'lastPeriod')
      ]);

      setStatsData(stats);
      setTrendData(trend);
      setDistributionData(distribution);
      setComparisonData(comparison);
      const region = await analyticsService.getDistributionData('region' as ChartDataType, timeRange);
      setRegionData(region);
    } catch (err: any) {
      // 错误不再静默吞掉（原实现会回退模拟数据），改为明确的错误态
      console.error('加载数据失败:', err);
      setError(err?.response?.data?.detail || err?.message || text('加载数据失败，请稍后重试', 'Could not load analytics. Please retry.'));
    } finally {
      setLoading(false);
    }
  };

  const loadClinical = async () => {
    setClinicalLoading(true);
    setClinicalError(null);
    try {
      setClinical(await analyticsService.getClinicalOperations());
    } catch (err: any) {
      setClinical(null);
      setClinicalError(err?.response?.data?.detail || err?.message || text('临床记录统计加载失败', 'Clinical records could not be loaded'));
    } finally {
      setClinicalLoading(false);
    }
  };

  // 当数据类型或时间范围变化时重新加载数据
  useEffect(() => {
    loadData();
  }, [dataType, timeRange, text]);

  useEffect(() => {
    loadClinical();
  }, [text]);

  const followUpLabel = (key: string) => ({
    awaiting: text('待填写', 'Awaiting'),
    in_review: text('审阅中', 'In review'),
    completed: text('已完成', 'Completed'),
    overdue: text('逾期', 'Overdue'),
    lost: text('失访', 'Lost'),
    missed: text('未到访', 'Missed'),
    void: text('作废', 'Voided'),
    other: text('其他', 'Other'),
  }[key] || key);
  const planLabel = (key: string) => ({
    draft: text('草稿', 'Draft'),
    in_progress: text('进行中', 'In progress'),
    completed: text('已完成', 'Completed'),
    unpublished: text('未发布', 'Unpublished'),
    stopped: text('已停止', 'Stopped'),
  }[key] || key);

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'center' }} mb={3} gap={1.5} flexDirection={{ xs: 'column', sm: 'row' }}>
        <Typography variant="h5" component="h1">
          {text('数据可视化', 'Analytics')}
        </Typography>
        <Box display="flex" gap={1} alignItems="center" flexWrap="wrap">
          <FormControl variant="outlined" size="small" sx={{ minWidth: { xs: 0, sm: 120 }, flex: { xs: '1 1 140px', sm: '0 0 auto' } }}>
            <InputLabel>{text('数据类型', 'Data type')}</InputLabel>
            <Select
              value={dataType}
              onChange={handleDataTypeChange}
              label={text('数据类型', 'Data type')}
            >
              <MenuItem value="patient">{text('患者数据', 'Patient data')}</MenuItem>
              <MenuItem value="doctor">{text('医生数据', 'Doctor data')}</MenuItem>
              <MenuItem value="device">{text('设备数据', 'Device data')}</MenuItem>
              <MenuItem value="rehabilitation">{text('康复数据', 'Rehabilitation data')}</MenuItem>
            </Select>
          </FormControl>
          
          <FormControl variant="outlined" size="small" sx={{ minWidth: { xs: 0, sm: 120 }, flex: { xs: '1 1 140px', sm: '0 0 auto' } }}>
            <InputLabel>{text('时间范围', 'Time range')}</InputLabel>
            <Select
              value={timeRange}
              onChange={handleTimeRangeChange}
              label={text('时间范围', 'Time range')}
            >
              <MenuItem value="day">{text('今日', 'Today')}</MenuItem>
              <MenuItem value="week">{text('本周', 'This week')}</MenuItem>
              <MenuItem value="month">{text('本月', 'This month')}</MenuItem>
              <MenuItem value="quarter">{text('季度', 'This quarter')}</MenuItem>
              <MenuItem value="year">{text('年度', 'This year')}</MenuItem>
            </Select>
          </FormControl>
          
          <Button
            variant="outlined"
            size="small"
            startIcon={<DownloadIcon />}
            disabled={exportLoading}
            onClick={() => {
              const rows = [
                ...trendData.map(row => `${text('趋势', 'Trend')},${row.date},${row.value}`),
                ...distributionData.map(row => `${text('分布', 'Distribution')},${row.name},${row.value}`),
                ...comparisonData.map(row => `${text('对比', 'Comparison')},${row.category},${row.currentValue},${row.compareValue}`),
              ];
              const blob = new Blob([`\uFEFF${text('种类,名称,数值,对比', 'Type,Name,Value,Comparison')}\n${rows.join('\n')}`], { type: 'text/csv;charset=utf-8' });
              const url = URL.createObjectURL(blob);
              const anchor = document.createElement('a');
              anchor.href = url;
              anchor.download = 'analytics.csv';
              anchor.click();
              URL.revokeObjectURL(url);
            }}
          >
            {text('导出当前图表', 'Export current charts')}
          </Button>
        </Box>
      </Box>

      {/* 数据说明（后端 analytics 域已诚实化：全部真实聚合，无随机模拟值） */}
      <Alert severity="info" sx={{ mb: 3 }}>
        {text('上方统计建档数量：患者按性别、医生按科室、方案按记录状态。下方临床记录使用已保存的随访、自报、方案发布状态和设备上传。系统不计算康复有效率和满意度。', 'The charts above count created records: patients by sex, doctors by department, and plans by stored status. The clinical section uses saved follow-ups, self-reports, plan publication, and device uploads. Effectiveness and satisfaction are not calculated.')}
      </Alert>

      {/* 请求失败错误态（分析端点不可达/无权限时展示） */}
      {error && (
        <Alert
          severity="error"
          sx={{ mb: 3 }}
          action={
            <Button color="inherit" size="small" onClick={loadData}>
              {text('重试', 'Retry')}
            </Button>
          }
        >
          {error}
        </Alert>
      )}

      {/* 数据概览卡片 */}
      <Grid container spacing={3} mb={4}>
        <Grid item xs={12} sm={6} md={3}>
          <Card>
            <CardContent>
              <Typography color="text.secondary" gutterBottom>
                {text('总患者数', 'Total patients')}
              </Typography>
              <Typography variant="h4" component="div">
                {statsData?.patientCount || 0}
              </Typography>
              <Typography 
                variant="body2" 
                color={(statsData?.weekPatientChange || 0) > 0 ? "success.main" : "error.main"}
              >
                {(statsData?.weekPatientChange || 0) > 0 ? "+" : ""}
                {text(`${statsData?.weekPatientChange || 0}% 较上周`, `${statsData?.weekPatientChange || 0}% from last week`)}
              </Typography>
            </CardContent>
          </Card>
        </Grid>
        
        <Grid item xs={12} sm={6} md={3}>
          <Card>
            <CardContent>
              <Typography color="text.secondary" gutterBottom>
                {text('总医生数', 'Total doctors')}
              </Typography>
              <Typography variant="h4" component="div">
                {statsData?.doctorCount || 0}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {text('包含专科医生和康复师', 'Includes specialists and rehabilitation therapists')}
              </Typography>
            </CardContent>
          </Card>
        </Grid>
        
        <Grid item xs={12} sm={6} md={3}>
          <Card>
            <CardContent>
              <Typography color="text.secondary" gutterBottom>
                {text('设备总数', 'Total devices')}
              </Typography>
              <Typography variant="h4" component="div">
                {statsData?.totalDevices || 0}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {text(`活跃率: ${statsData?.activeDeviceRate || 0}%`, `Active: ${statsData?.activeDeviceRate || 0}%`)}
              </Typography>
            </CardContent>
          </Card>
        </Grid>
        
        {statsData?.dataAvailable?.avgTrainingTime !== false && statsData?.avgTrainingTime != null && (
          <Grid item xs={12} sm={6} md={3}>
            <Card>
              <CardContent>
                <Typography color="text.secondary" gutterBottom>
                  {text('平均训练时长', 'Average training duration')}
                </Typography>
                <Typography variant="h4" component="div">
                  {text(`${statsData.avgTrainingTime}分钟`, `${statsData.avgTrainingTime} min`)}
                </Typography>
              </CardContent>
            </Card>
          </Grid>
        )}
        {statsData?.dataAvailable?.rehabilitationRate !== false && statsData?.rehabilitationRate != null && (
          <Grid item xs={12} sm={6} md={3}>
            <Card>
              <CardContent>
                <Typography color="text.secondary" gutterBottom>
                  {text('康复有效率', 'Rehabilitation effectiveness')}
                </Typography>
                <Typography variant="h4" component="div">
                  {`${statsData.rehabilitationRate}%`}
                </Typography>
              </CardContent>
            </Card>
          </Grid>
        )}
      </Grid>

      <Typography variant="h6" sx={{ mb: 2 }}>{text('临床记录', 'Clinical records')}</Typography>
      {clinicalError && (
        <Alert severity="error" sx={{ mb: 3 }} action={<Button color="inherit" size="small" onClick={loadClinical}>{text('重试', 'Retry')}</Button>}>
          {clinicalError}
        </Alert>
      )}
      <Grid container spacing={3} mb={4}>
        <Grid item xs={12} md={6}>
          <Paper sx={{ p: 3 }}>
            <Typography variant="h6" gutterBottom>{text('随访状态', 'Follow-up status')}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{clinical?.notes.followUps}</Typography>
            {clinical && <Typography variant="body2" sx={{ mb: 2 }}>{text(
              `完成 ${clinical.followUpCompletion.completed} / ${clinical.followUpCompletion.total}，作废 ${clinical.followUpCompletion.excluded}`,
              `Completed ${clinical.followUpCompletion.completed} / ${clinical.followUpCompletion.total}, voided ${clinical.followUpCompletion.excluded}`)}</Typography>}
            <AnalyticsChart type="bar" height={280} loading={clinicalLoading}
              data={(clinical?.followUps ?? []).filter(row => ['awaiting', 'completed', 'overdue', 'lost'].includes(row.key) || row.count > 0).map(row => ({
                name: followUpLabel(row.key), [text('次数', 'Count')]: row.count,
              }))}
              xKey="name" yKeys={[text('次数', 'Count')]} />
          </Paper>
        </Grid>
        <Grid item xs={12} md={6}>
          <Paper sx={{ p: 3 }}>
            <Typography variant="h6" gutterBottom>{text('方案发布状态', 'Plan publication')}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{clinical?.notes.plans}</Typography>
            {clinicalLoading || clinical?.plans.some(row => row.count > 0)
              ? <AnalyticsChart type="pie" height={280} loading={clinicalLoading}
                data={(clinical?.plans ?? []).filter(row => row.count > 0).map(row => ({ name: planLabel(row.key), value: row.count }))}
                nameKey="name" valueKey="value" />
              : clinical ? <Typography>{text('还没有康复方案。', 'No rehabilitation plans yet.')}</Typography> : null}
          </Paper>
        </Grid>
        <Grid item xs={12}>
          <Paper sx={{ p: 3 }}>
            <Typography variant="h6" gutterBottom>{text('近 8 周患者自报', 'Self-reports, last 8 weeks')}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{clinical?.notes.selfReports}</Typography>
            <AnalyticsChart type="bar" height={300} loading={clinicalLoading}
              data={(clinical?.selfReportsByWeek ?? []).map(row => ({
                week: row.weekStart.slice(5),
                [text('已完成', 'Completed')]: row.completed,
                [text('部分完成', 'Partial')]: row.partial,
                [text('未完成', 'Not done')]: row.not_done,
              }))}
              xKey="week" yKeys={[text('已完成', 'Completed'), text('部分完成', 'Partial'), text('未完成', 'Not done')]} />
          </Paper>
        </Grid>
        {(clinical?.selfReportsByWeek ?? []).some(row => row.medicationTaken + row.medicationSkipped > 0) && (
          <Grid item xs={12}>
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>{text('近 8 周用药自报', 'Medication self-reports, last 8 weeks')}</Typography>
              <AnalyticsChart type="bar" height={280} loading={clinicalLoading}
                data={(clinical?.selfReportsByWeek ?? []).map(row => ({
                  week: row.weekStart.slice(5),
                  [text('已服用', 'Taken')]: row.medicationTaken,
                  [text('跳过', 'Skipped')]: row.medicationSkipped,
                }))}
                xKey="week" yKeys={[text('已服用', 'Taken'), text('跳过', 'Skipped')]} />
            </Paper>
          </Grid>
        )}
        <Grid item xs={12}>
          <Paper sx={{ p: 3 }}>
            <Typography variant="h6" gutterBottom>{text('近 8 周设备上传', 'Device uploads, last 8 weeks')}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{clinical?.notes.deviceUploads}</Typography>
            <AnalyticsChart type="line" height={280} loading={clinicalLoading}
              data={(clinical?.deviceUploadsByWeek ?? []).map(row => ({ week: row.weekStart.slice(5), [text('次数', 'Count')]: row.count }))}
              xKey="week" yKeys={[text('次数', 'Count')]} />
          </Paper>
        </Grid>
      </Grid>

      {/* 图表视图选项卡 */}
      <Box sx={{ borderBottom: 1, borderColor: 'divider', mb: 3 }}>
        <Tabs value={tabValue} onChange={handleTabChange} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile aria-label={text('分析视图', 'Analytics views')}>
          <Tab label={text('趋势分析', 'Trends')} />
          <Tab label={text('对比分析', 'Comparisons')} />
          <Tab label={text('分布分析', 'Distributions')} />
        </Tabs>
      </Box>

      {/* 趋势分析 */}
      {tabValue === 0 && (
        <Grid container spacing={3}>
          <Grid item xs={12}>
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>
                {dataType === 'patient' && text('新增患者', 'New patients')}
                {dataType === 'doctor' && text('新增医生', 'New doctors')}
                {dataType === 'device' && text('新增设备档案', 'New device records')}
                {dataType === 'rehabilitation' && text('新增康复方案', 'New rehabilitation plans')}
              </Typography>
              <Divider sx={{ mb: 2 }} />
              <AnalyticsChart 
                type="line"
                data={trendData}
                height={400}
                loading={loading}
                xKey="date"
                yKeys={["value"]}
                title={`${timeRange === 'day' ? text('今日', 'Today') : timeRange === 'week' ? text('本周', 'This week') : timeRange === 'month' ? text('本月', 'This month') : timeRange === 'quarter' ? text('季度', 'Quarter') : text('年度', 'Year')} ${text('趋势', 'trend')}`}
              />
            </Paper>
          </Grid>
          
          <Grid item xs={12} md={6}>
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>
                {dataType === 'patient' && text('患者性别分布', 'Patient sex distribution')}
                {dataType === 'doctor' && text('医生科室分布', 'Doctor department distribution')}
                {dataType === 'device' && text('设备类型分布', 'Device type distribution')}
                {dataType === 'rehabilitation' && text('方案记录状态', 'Stored plan status')}
              </Typography>
              <Divider sx={{ mb: 2 }} />
              <AnalyticsChart 
                type="pie"
                data={distributionData}
                height={300}
                loading={loading}
                nameKey="name"
                valueKey="value"
                title={text('分布情况', 'Distribution')}
              />
            </Paper>
          </Grid>
          
        </Grid>
      )}

      {/* 对比分析 */}
      {tabValue === 1 && (
        <Grid container spacing={3}>
          <Grid item xs={12}>
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>
                {text('本期新增与上一期', 'New records this period and the previous period')}
              </Typography>
              <Divider sx={{ mb: 2 }} />
              <AnalyticsChart 
                type="bar"
                data={comparisonData}
                height={400}
                loading={loading}
                xKey="category"
                yKeys={Object.keys(comparisonData[0] || {}).filter(k => k !== 'category')}
                title={text('时间段对比', 'Time period comparison')}
              />
            </Paper>
          </Grid>
          
        </Grid>
      )}

      {/* 分布分析 */}
      {tabValue === 2 && (
        <Grid container spacing={3}>
          <Grid item xs={12} md={6}>
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>
                {text('患者所在地', 'Patient locations')}
              </Typography>
              <Divider sx={{ mb: 2 }} />
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                {text('按患者资料里的城市、地区或地址汇总。没有填写的计入「未填写」，不会补造城市。', 'Grouped by city, region, or address in patient profiles. Blank locations are counted as “Not provided”; no locations are inferred.')}
              </Typography>
              {regionData.length === 0 ? <Typography>{text('还没有可汇总的患者资料。', 'No patient location data is available yet.')}</Typography> : regionData.map(row => (
                <Typography key={row.name}>{row.name}：{row.value}</Typography>
              ))}
            </Paper>
          </Grid>
          
          <Grid item xs={12} md={6}>
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>
                {text('类别分布', 'Category distribution')}
              </Typography>
              <Divider sx={{ mb: 2 }} />
              <AnalyticsChart 
                type="pie"
                data={distributionData}
                height={350}
                loading={loading}
                nameKey="name"
                valueKey="value"
                title={text('类别分布图', 'Category distribution chart')}
              />
            </Paper>
          </Grid>
          
        </Grid>
      )}
    </Box>
  );
};

export default DataVisualization;
