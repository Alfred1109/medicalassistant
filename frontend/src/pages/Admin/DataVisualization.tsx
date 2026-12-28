import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { metricGrid } from '../../components/Analytics/HealthSummary';
import React, { useState, useCallback } from 'react';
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
  Alert,
  SelectChangeEvent,
} from '@mui/material';
import DownloadIcon from '@mui/icons-material/Download';
import type { ChartDataType, TimeRange } from '../../types/dataAnalysis';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import AnalyticsChart from '../../components/Analytics/AnalyticsChart';
import { analyticsService } from '../../services/analyticsService';
import { useInterface } from '../../interface/InterfaceProvider';

function csvCell(value: unknown): string {
  if (value == null) return '';
  let raw = String(value);
  // Prevent an imported cell from becoming a spreadsheet formula.
  if (typeof value === 'string' && /^[\s]*[=+\-@\t\r]/.test(raw)) raw = `'${raw}`;
  return `"${raw.replace(/"/g, '""')}"`;
}

function periodText(value: unknown): string {
  return typeof value === 'string' ? value.replace('T', ' ').replace(/\.\d+(?=[+-]\d\d:\d\d$)/, '') : '';
}

function CountingRules({ note }: { note?: string }) {
  const { text } = useInterface();
  if (!note) return null;
  return (
    <Box component="details" sx={{ mb: 1 }}>
      <Box component="summary" sx={{ cursor: 'pointer', typography: 'body2', color: 'primary.main', py: 1.5 }}>
        {text('统计口径', 'Counting rules')}
      </Box>
      <Typography variant="body2" color="text.secondary">{note}</Typography>
    </Box>
  );
}

const DataVisualization: React.FC = () => {
  const { text } = useInterface();
  // 状态管理
  const [timeRange, setTimeRange] = useState<TimeRange>('month');
  const [dataType, setDataType] = useState<ChartDataType>('patient');
  const [tabValue, setTabValue] = useState(0);
  const overview = useAsyncResource(analyticsService.getStatsOverview);
  const statsData = overview.data;
  const patientsAvailable = statsData?.patientCount != null && statsData.dataAvailable?.patientCount !== false;
  const weekChange = patientsAvailable && statsData?.dataAvailable?.weekPatientChange !== false
    ? statsData?.weekPatientChange : null;
  const { data: clinical, error: clinicalError, loading: clinicalLoading, reload: loadClinical } =
    useAsyncResource(analyticsService.getClinicalOperations);
  const loadCharts = useCallback(async (signal: AbortSignal) => {
    const [trendData, distributionData, comparisonData, regionData] = await Promise.all([
      analyticsService.getTrendData(dataType, timeRange, signal),
      analyticsService.getDistributionData(dataType, timeRange, signal),
      analyticsService.getComparisonData(dataType, timeRange, 'lastPeriod', signal),
      analyticsService.getDistributionData('region' as ChartDataType, timeRange, signal),
    ]);
    return { trendData, distributionData, comparisonData, regionData };
  }, [dataType, timeRange]);
  const charts = useAsyncResource(loadCharts, dataType !== 'patient' || patientsAvailable);
  const { trendData = [], distributionData = [], comparisonData = [], regionData = [] } = charts.data ?? {};
  const period = comparisonData[0];
  const loading = charts.loading;
  // 处理类型变更
  const handleDataTypeChange = (event: SelectChangeEvent<string>) => {
    setDataType(event.target.value as ChartDataType);
  };

  // 处理时间范围变更
  const handleTimeRangeChange = (event: SelectChangeEvent<string>) => {
    setTimeRange(event.target.value as TimeRange);
  };

  // 处理标签切换
  const handleTabChange = (_event: React.SyntheticEvent, newValue: number) => {
    setTabValue(newValue);
  };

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
      <WorkspaceHeading title={text('数据可视化', 'Analytics')} />
      {overview.loading && <Typography role="status">{text('正在读取概览…', 'Loading overview…')}</Typography>}
      {!!overview.error && <Alert severity="error" sx={{ mb: 3 }} action={<Button onClick={overview.reload}>{text('重试概览', 'Retry overview')}</Button>}>
        {text('概览暂不可用', 'Overview unavailable')}
      </Alert>}
      {/* 数据概览卡片 */}
      {statsData && <Grid container spacing={2} mb={3} sx={{ ...metricGrid,
        '@media (max-width: 599.95px)': { '@container workspace (min-width: 17rem)': {
          '& > .MuiGrid-item': { flexBasis: '50%', maxWidth: '50%' },
        } },
      }}>
        <Grid item xs={12} sm={6} md={true}>
          <Card>
            <CardContent>
              <Typography color="text.secondary" gutterBottom>
                {text('总患者数', 'Total patients')}
              </Typography>
              <Typography variant="h4" className="health-value" component="div">
                {patientsAvailable ? statsData.patientCount : text('暂不可用', 'Unavailable')}
              </Typography>
              {patientsAvailable && <Typography variant="body2" color="text.secondary">
                {statsData.weekPatientDelta == null
                  ? text('近 7 天新增档案数暂不可用', 'New records over the past 7 days are unavailable')
                  : weekChange == null
                    ? text(`近 7 天新增 ${statsData.weekPatientDelta} 人，较早档案为 0，比例不可计算`, `${statsData.weekPatientDelta} new in 7 days; no earlier records to compare`)
                    : text(`近 7 天新增 ${statsData.weekPatientDelta} 人，占较早档案 ${weekChange}%`, `${statsData.weekPatientDelta} new in 7 days, ${weekChange}% of earlier records`)}
              </Typography>}
            </CardContent>
          </Card>
        </Grid>
        
        <Grid item xs={12} sm={6} md={true}>
          <Card>
            <CardContent>
              <Typography color="text.secondary" gutterBottom>
                {text('总医生数', 'Total doctors')}
              </Typography>
              <Typography variant="h4" className="health-value" component="div">
                {statsData.doctorCount ?? '—'}
              </Typography>
            </CardContent>
          </Card>
        </Grid>
        
        <Grid item xs={12} sm={6} md={true}>
          <Card>
            <CardContent>
              <Typography color="text.secondary" gutterBottom>
                {text('设备总数', 'Total devices')}
              </Typography>
              <Typography variant="h4" className="health-value" component="div">
                {statsData.totalDevices ?? '—'}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {statsData.activeDeviceRate == null ? text('活跃率 —', 'Active rate —')
                  : text(`活跃率 ${statsData.activeDeviceRate}%`, `Active ${statsData.activeDeviceRate}%`)}
              </Typography>
            </CardContent>
          </Card>
        </Grid>
        
        {statsData?.dataAvailable?.avgTrainingTime !== false && statsData?.avgTrainingTime != null && (
          <Grid item xs={12} sm={6} md={true}>
            <Card>
              <CardContent>
                <Typography color="text.secondary" gutterBottom>
                  {text('平均训练时长', 'Average training duration')}
                </Typography>
                <Typography variant="h4" className="health-value" component="div">
                  {text(`${statsData.avgTrainingTime}分钟`, `${statsData.avgTrainingTime} min`)}
                </Typography>
              </CardContent>
            </Card>
          </Grid>
        )}
        {statsData?.dataAvailable?.rehabilitationRate !== false && statsData?.rehabilitationRate != null && (
          <Grid item xs={12} sm={6} md={true}>
            <Card>
              <CardContent>
                <Typography color="text.secondary" gutterBottom>
                  {text('康复有效率', 'Rehabilitation effectiveness')}
                </Typography>
                <Typography variant="h4" className="health-value" component="div">
                  {`${statsData.rehabilitationRate}%`}
                </Typography>
              </CardContent>
            </Card>
          </Grid>
        )}
      </Grid>}


      <Box component="section" sx={{mb:4}}>
        <Box display="flex" justifyContent="space-between" alignItems={{ xs: 'stretch', sm: 'center' }} mb={3} gap={1.5} flexDirection={{ xs: 'column', sm: 'row' }}>
        <Typography variant="h6" component="h2">{text('数据分析','Analytics')}</Typography>
        <Box display="flex" gap={1} alignItems="center" flexWrap="wrap">
          <FormControl variant="outlined" size="small" sx={{ minWidth: { xs: 0, sm: 120 }, flex: { xs: '1 1 140px', sm: '0 0 auto' } }}>
            <InputLabel id="analytics-type">{text('数据类型', 'Data type')}</InputLabel>
            <Select
              labelId="analytics-type" value={dataType}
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
            <InputLabel id="analytics-range">{text('时间范围', 'Time range')}</InputLabel>
            <Select
              labelId="analytics-range" value={timeRange}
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
            disabled={!charts.data || !(trendData.length || distributionData.length || comparisonData.length)}
            onClick={() => {
              const rows: unknown[][] = [
                [text('种类', 'Type'), text('名称', 'Name'), text('数值', 'Value'), text('对比', 'Comparison'),
                  text('本期开始', 'Current start'), text('本期截止', 'Current as of'),
                  text('上期开始', 'Previous start'), text('上期截止', 'Previous end'), text('时区', 'Timezone'), text('范围', 'Scope')],
                ...trendData.map(row => [text('趋势', 'Trend'), row.date, row.value, '', period?.currentStart, period?.currentEnd, '', '', period?.timeZone, text('本期新增', 'New this period')]),
                ...distributionData.map(row => [text('分布', 'Distribution'), row.name, row.value, '', '', '', '', '', '', text('当前总体', 'Current total')]),
                ...comparisonData.map(row => [text('对比', 'Comparison'), row.category, row.currentValue, row.compareValue, row.currentStart, row.currentEnd, row.compareStart, row.compareEnd, row.timeZone, text('本期与上期相同已过时长，较短周期截至末尾', 'Elapsed portion of current and previous periods, capped at the earlier period end')]),
              ];
              const blob = new Blob([`\uFEFF${rows.map(row => row.map(csvCell).join(',')).join('\n')}`], { type: 'text/csv;charset=utf-8' });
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

      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{text('趋势与对比使用北京时间的自然周期。分布图统计当前总体，不受时间范围影响。', 'Trends and comparisons use Shanghai calendar periods. Distributions show current totals and are not filtered by time.')}</Typography>
      {period?.currentStart && period?.currentEnd && <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        {text(`本期 ${periodText(period.currentStart)} 至 ${periodText(period.currentEnd)}。`, `Current period ${periodText(period.currentStart)} to ${periodText(period.currentEnd)}. `)}
        {period.compareStart && period.compareEnd && text(`上期 ${periodText(period.compareStart)} 至 ${periodText(period.compareEnd)}（不含终点），按相同已过时长比较，较短周期截至末尾。`, `Previous period ${periodText(period.compareStart)} to ${periodText(period.compareEnd)} (end exclusive), matching elapsed time and capped at the period end.`)}
      </Typography>}

      {!!charts.error && <Alert severity="error" sx={{ mb: 3 }} action={<Button onClick={charts.reload}>{text('重试图表', 'Retry charts')}</Button>}>
        {text('当前筛选的图表暂不可用', 'Charts unavailable for the current filters')}
      </Alert>}
      {loading && <Typography role="status">{text('正在读取图表…', 'Loading charts…')}</Typography>}
      {charts.data && <>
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
          <Grid item xs={12} md={6}>
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>
                {dataType === 'patient' && text('新增患者', 'New patients')}
                {dataType === 'doctor' && text('新增医生', 'New doctors')}
                {dataType === 'device' && text('新增设备档案', 'New device records')}
                {dataType === 'rehabilitation' && text('新增康复方案', 'New rehabilitation plans')}
              </Typography>
              <Divider sx={{ mb: 2 }} />
              <AnalyticsChart 
                type="line" countSeries
                data={trendData}
                height={260}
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
                title={text('当前总体分布', 'Current total distribution')}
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
                yKeys={['currentValue', 'compareValue']}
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
              {!patientsAvailable ? <Typography>{text('患者资料暂不可用。', 'Patient information is unavailable.')}</Typography> : regionData.length === 0 ? <Typography>{text('还没有可汇总的患者资料。', 'No patient location data is available yet.')}</Typography> : regionData.map(row => (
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
                title={text('当前总体分布', 'Current total distribution')}
              />
            </Paper>
          </Grid>
          
        </Grid>
      )}
      </>}
      </Box>
      <Typography variant="h6" sx={{ mb: 2 }}>{text('临床记录', 'Clinical records')}</Typography>
      {!!clinicalError && (
        <Alert severity="error" sx={{ mb: 3 }} action={<Button color="inherit" size="small" onClick={loadClinical}>{text('重试', 'Retry')}</Button>}>
          {text('临床记录统计暂不可用', 'Clinical statistics unavailable')}
        </Alert>
      )}
      {clinicalLoading && <Typography role="status">{text('正在读取临床记录…', 'Loading clinical records…')}</Typography>}
      {clinical && <Grid container spacing={2} mb={4} sx={{
        '& > .MuiGrid-item > .MuiPaper-root': { p: { xs: 2, sm: 2.5 }, borderRadius: 'var(--radius-panel)' },
      }}>
        <Grid item xs={12} md={6}>
          <Paper sx={{ p: 3 }}>
            <Typography variant="h6" gutterBottom>{text('随访状态', 'Follow-up status')}</Typography>
            <CountingRules note={clinical?.notes.followUps} />
            {clinical && <Typography variant="body2" sx={{ mb: 2 }}>{text(
              `完成 ${clinical.followUpCompletion.completed} / ${clinical.followUpCompletion.total}，作废 ${clinical.followUpCompletion.excluded}`,
              `Completed ${clinical.followUpCompletion.completed} / ${clinical.followUpCompletion.total}, voided ${clinical.followUpCompletion.excluded}`)}</Typography>}
            <AnalyticsChart countSeries type="bar" height={280} loading={clinicalLoading}
              data={(clinical?.followUps ?? []).filter(row => ['awaiting', 'completed', 'overdue', 'lost'].includes(row.key) || row.count > 0).map(row => ({
                name: followUpLabel(row.key), [text('次数', 'Count')]: row.count,
              }))}
              xKey="name" yKeys={[text('次数', 'Count')]} />
          </Paper>
        </Grid>
        <Grid item xs={12} md={6}>
          <Paper sx={{ p: 3 }}>
            <Typography variant="h6" gutterBottom>{text('方案发布状态', 'Plan publication')}</Typography>
            <CountingRules note={clinical?.notes.plans} />
            {clinicalLoading || clinical?.plans.some(row => row.count > 0)
              ? <AnalyticsChart countSeries type="pie" height={280} loading={clinicalLoading}
                data={(clinical?.plans ?? []).filter(row => row.count > 0).map(row => ({ name: planLabel(row.key), value: row.count }))}
                nameKey="name" valueKey="value" />
              : clinical ? <Typography>{text('还没有康复方案。', 'No rehabilitation plans yet.')}</Typography> : null}
          </Paper>
        </Grid>
        <Grid item xs={12} md={6}>
          <Paper sx={{ p: 3 }}>
            <Typography variant="h6" gutterBottom>{text('近 8 周患者自报', 'Self-reports, last 8 weeks')}</Typography>
            <Typography variant="body2">{text('自报次数不等于医护核验场次', 'Self-reports are not verified sessions')}</Typography>
            <CountingRules note={clinical?.notes.selfReports} />
            <AnalyticsChart countSeries type="bar" height={300} loading={clinicalLoading}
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
          <Grid item xs={12} md={6}>
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>{text('近 8 周用药自报', 'Medication self-reports, last 8 weeks')}</Typography>
              <AnalyticsChart countSeries type="bar" height={280} loading={clinicalLoading}
                data={(clinical?.selfReportsByWeek ?? []).map(row => ({
                  week: row.weekStart.slice(5),
                  [text('已服用', 'Taken')]: row.medicationTaken,
                  [text('跳过', 'Skipped')]: row.medicationSkipped,
                }))}
                xKey="week" yKeys={[text('已服用', 'Taken'), text('跳过', 'Skipped')]} />
            </Paper>
          </Grid>
        )}
        <Grid item xs={12} md={6}>
          <Paper sx={{ p: 3 }}>
            <Typography variant="h6" gutterBottom>{text('近 8 周设备上传', 'Device uploads, last 8 weeks')}</Typography>
            <CountingRules note={clinical?.notes.deviceUploads} />
            <AnalyticsChart countSeries type="line" height={280} loading={clinicalLoading}
              data={(clinical?.deviceUploadsByWeek ?? []).map(row => ({ week: row.weekStart.slice(5), [text('次数', 'Count')]: row.count }))}
              xKey="week" yKeys={[text('次数', 'Count')]} />
          </Paper>
        </Grid>
      </Grid>}


    </Box>
  );
};

export default DataVisualization;
