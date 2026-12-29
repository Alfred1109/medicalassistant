import PatientCareLinks from '../../components/common/PatientCareLinks';
import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import ClinicalReviewQueue, { useClinicalReviewQueue } from '../Clinical/ClinicalReviewQueues';
import { taskPosition, taskReturn, taskSource } from '../../utils/clinicalTasks';
import PatientDirectoryStart from '../../components/common/PatientDirectoryStart';
import { useScopedPatientOption, type PatientOption } from '../../hooks/usePatientOptions';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import PatientSelect from '../../components/common/PatientSelect';
import { patientWorkspaceReturn } from '../../utils/clinicalNavigation';
import { healthDataVitalDisplay, healthDataLabDisplay, healthDataType, healthDataQualityFlags, healthDataNumber, healthObservations, isTrendObservation, healthDataTimestamp, type HealthDataFact, type HealthObservation } from '../../utils/healthDataFacts';
import HealthDataQualityNotice from '../../components/common/HealthDataQualityNotice';
import React from 'react';
import { formatAppDate } from '../../utils/dateTime';
import {
  Box,
  Typography,
  Paper,
  Grid,
  Card,
  CardContent,
  TextField,
  MenuItem,
  Tabs,
  Tab,
  Button,
  Stack,
  Chip,
  Alert,
  CircularProgress,
} from '@mui/material';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import RefreshIcon from '@mui/icons-material/Refresh';
import TimelineIcon from '@mui/icons-material/Timeline';
import FavoriteIcon from '@mui/icons-material/Favorite';
import OpacityIcon from '@mui/icons-material/Opacity';
import LocalHospitalIcon from '@mui/icons-material/LocalHospital';
import MonitorWeightIcon from '@mui/icons-material/MonitorWeight';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { apiService, assignedPatientsApi } from '../../services/api';
import AnalyticsChart from '../../components/Analytics/AnalyticsChart';
import { RootState } from '../../store';
import { useInterface } from '../../interface/InterfaceProvider';

// 选项卡面板属性接口
interface TabPanelProps {
  children?: React.ReactNode;
  index: number;
  value: number;
}

// 健康数据文档统一使用 HealthDataFact；字段兼容由 healthDataFacts 工具集中处理。
// 生命体征摘要卡片
interface VitalCard {
  type: string;
  label: string;
  unit: string;
  value: string;
  time: string;
  qualityFlags: string[];
}

// 血压趋势点
interface BPTrendPoint {
  date: string;
  systolic?: number;
  diastolic?: number;
}

// 血糖记录行
interface GlucoseRow {
  id: string;
  value: string;
  unit: string;
  time: string;
  timestamp: string;
  reference?: string;
  interpretation?: string;
  qualityFlags: string[];
}

// 用药记录行（来自医生健康档案 medications 字段）
interface MedicationRow {
  id: string;
  name: string;
  dosage: string;
  frequency: string;
  purpose: string;
  startDate: string;
  endDate: string;
}

// 康复计划摘要（GET /rehabilitation/plans?patient_id=）
interface RehabPlanSummary {
  id: string;
  name: string;
  status: string;
  goal: string;
  frequency: string;
  startDate: string;
  endDate: string;
  exerciseCount: number | null;
}

// 生命体征类型定义（与后端 vital_type 约定一致，见 schemas/health_record.py:594）
const VITAL_TYPES: Array<{ type: string; label: string; unit: string }> = [
  { type: 'heart_rate', label: '心率', unit: 'bpm' },
  { type: 'body_temperature', label: '体温', unit: '°C' },
  { type: 'respiratory_rate', label: '呼吸频率', unit: '次/分钟' },
  { type: 'oxygen_saturation', label: '血氧饱和度', unit: '%' },
  { type: 'weight', label: '体重', unit: 'kg' },
  { type: 'blood_pressure_systolic', label: '收缩压（独立分量）', unit: 'mmHg' },
  { type: 'blood_pressure_diastolic', label: '舒张压（独立分量）', unit: 'mmHg' },
];

// 选项卡面板组件
function TabPanel(props: TabPanelProps) {
  const { children, value, index, ...other } = props;

  return (
    <div
      role="tabpanel"
      hidden={value !== index}
      id={`data-monitoring-tabpanel-${index}`}
      aria-labelledby={`data-monitoring-tab-${index}`}
      {...other}
    >
      {value === index && (
        <Box sx={{ px: { xs: 0, sm: 3 }, py: 2 }}>
          {children}
        </Box>
      )}
    </div>
  );
}

// 将 ISO 时间格式化为展示字符串
const formatTime = (iso?: string): string =>
  formatAppDate(iso, 'minute', { assumeUtc: true, empty: '未知时间', invalid: iso ? String(iso) : '未知时间' });

// 图表 x 轴短标签
const formatChartLabel = (iso?: string): string => {
  return formatAppDate(iso, 'MM-dd HH:mm', { parse: 'native', assumeUtc: true, invalid: iso ? String(iso) : '' });
};

// 数值型体征值转字符串（血压等复合值单独处理）
const vitalValueText = (value: any): string => {
  if (value === null || value === undefined || value === '') return '-';
  if (typeof value === 'number') return String(Math.round(value * 10) / 10);
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
};

// 患者下拉项展示文案
const DataMonitoring: React.FC = () => {
  const actor = useSelector((state: RootState) => state.auth.user);
  return <MonitoringForActor key={`${actor?.id}:${actor?.role}`} actor={actor} />;
};

function MonitoringForActor({ actor }: { actor: RootState['auth']['user'] }) {
  const { text } = useInterface();
  const role = actor?.role;
  const location = useLocation();
  const recordsBase = role === 'health_manager' ? '/app/health-manager' : '/app/doctor';
  const { patientId: routePatientId } = useParams<{ patientId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedPatient = searchParams.get('patientId') ?? routePatientId ?? '';
  // 状态管理
  const views = ['vitals', 'blood', 'medications', 'rehab'];
  const tabValue = Math.max(0, views.indexOf(searchParams.get('view') || ''));
  const monitoringQueue = useClinicalReviewQueue('alerts', 'active', !!actor && !requestedPatient,
    actor ? taskPosition(actor, false, 'monitoring', location.state?.taskPosition).page : 0);
  const back = actor && taskReturn(actor, requestedPatient, null, location.state?.taskOrigin);
  const requestedPlan = searchParams.get('planId');
  const updateQuery = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    next.set(key, value);
    setSearchParams(next, { replace: true, state: location.state });
  };
  const [selectedPatient, setSelectedPatient] = React.useState<string>('');
  const selectedPatientRef = React.useRef('');
  const requestGeneration = React.useRef(0);
  const [loadedPatientId, setLoadedPatientId] = React.useState('');
  const [chosen, setChosen] = React.useState<PatientOption | null>(null);
  const scoped = useScopedPatientOption(role, actor?.id, chosen?.id === requestedPatient ? '' : requestedPatient);
  const patientName = (chosen?.id === requestedPatient ? chosen?.name : scoped.data?.name) || requestedPatient;

  React.useEffect(() => {
    selectedPatientRef.current = requestedPatient;
    setSelectedPatient(requestedPatient);
  }, [requestedPatient]);

  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [vitals, setVitals] = React.useState<VitalCard[]>([]);
  const [heartRateTrend, setHeartRateTrend] = React.useState<Array<{ date: string; value: number }>>([]);
  const [temperatureTrend, setTemperatureTrend] = React.useState<Array<{ date: string; value: number }>>([]);
  const [healthObservationsData, setHealthObservationsData] = React.useState<HealthObservation[]>([]);
  const [bpTrend, setBpTrend] = React.useState<BPTrendPoint[]>([]);
  const [latestBP, setLatestBP] = React.useState<{ value: string; time: string; qualityFlags: string[] } | null>(null);
  const [glucoseData, setGlucoseData] = React.useState<GlucoseRow[]>([]);
  const [medications, setMedications] = React.useState<MedicationRow[]>([]);
  const loadPlans = React.useCallback(async (signal: AbortSignal) => {
    const { data } = await apiService.rehabilitation.getPlans(requestedPatient, signal);
    if (!Array.isArray(data)) throw new Error('方案列表格式异常');
    const ids = new Set<string>();
    return data.map((plan): RehabPlanSummary => {
      const id = String(plan?._id ?? plan?.id ?? '');
      if (!id || plan.patient_id !== requestedPatient || ids.has(id)) throw new Error('方案范围异常');
      ids.add(id);
      return {
        id,
        name: String(plan?.name ?? '未命名康复计划'),
        status: String(plan?.status ?? 'unknown'),
        goal: plan?.goal ? String(plan.goal) : '',
        frequency: plan?.frequency ? String(plan.frequency) : '',
        startDate: plan?.start_date ? formatTime(plan.start_date).split(' ')[0] : '-',
        endDate: plan?.end_date ? formatTime(plan.end_date).split(' ')[0] : '-',
        exerciseCount: Array.isArray(plan?.exercises) ? plan.exercises.length : null,
      };
    });
  }, [requestedPatient]);
  const plans = useAsyncResource(loadPlans, !!requestedPatient && tabValue === 3);
  const rehabPlan = requestedPlan !== null ? plans.data?.find(plan => plan.id === requestedPlan)
    : plans.data?.length === 1 ? plans.data[0] : undefined;
  const planQuery = new URLSearchParams({ patientId: requestedPatient });
  if (rehabPlan) planQuery.set('planId', rehabPlan.id);
  const statusText = (status: string) => ({
    active: text('进行中', 'Active'), completed: text('已完成', 'Completed'), draft: text('草稿', 'Draft'),
    cancelled: text('已取消', 'Cancelled'), canceled: text('已取消', 'Cancelled'),
  } as Record<string, string>)[status] || status;
  // 加载选中患者的监测数据
  const loadPatientData = React.useCallback(async () => {
    const patientId = selectedPatient;
    if (!patientId || patientId !== selectedPatientRef.current) return;
    const request = ++requestGeneration.current;
    setLoading(true);
    setError(null);
    setLoadedPatientId('');

    try {
      const [vitalRes, labRes, recordRes] = await Promise.all([
        // 生命体征（含血压、血糖体征），真实接口 GET /health-records/health-data
        apiService.getHealthData(patientId, { data_type: 'vital_sign', limit: 200 }),
        // 化验结果（血糖也可能记录在此），真实接口 GET /health-records/health-data?data_type=lab_result
        apiService.getHealthData(patientId, { data_type: 'lab_result', limit: 50 }),
        // 医生侧健康档案（用药记录来源），失败不阻塞其余数据
        assignedPatientsApi(role).getPatientHealthRecord(patientId).catch(() => null),
      ]);
      if (request !== requestGeneration.current || patientId !== selectedPatientRef.current) return;

      const vitalDocs: HealthDataFact[] = Array.isArray(vitalRes.data) ? vitalRes.data : [];
      const labDocs: HealthDataFact[] = Array.isArray(labRes.data) ? labRes.data : [];
      const observations = healthObservations(vitalDocs);
      setHealthObservationsData(observations);

      // 按记录时间升序排列，便于取"最新值"与绘制趋势
      const sortedVitals = [...vitalDocs].sort((a, b) =>
        healthDataTimestamp(a.recorded_at ?? a.created_at ?? '') - healthDataTimestamp(b.recorded_at ?? b.created_at ?? '')
      );

      // 生命体征摘要：每个类型取最新一条
      const latestByType = new Map<string, HealthDataFact>();
      sortedVitals.forEach(doc => {
        const type = healthDataType(doc);
        if (type) latestByType.set(type, doc);
      });

      const vitalCards: VitalCard[] = VITAL_TYPES
        .filter(v => latestByType.has(v.type))
        .map(v => {
          const doc = latestByType.get(v.type)!;
          const display = healthDataVitalDisplay(doc);
          return {
            type: v.type,
            label: v.label,
            unit: display.unit || v.unit,
            value: vitalValueText(display.value),
            time: formatTime(doc?.recorded_at ?? doc?.created_at),
            qualityFlags: healthDataQualityFlags(doc),
          };
        });
      setVitals(vitalCards);

      // 趋势：心率 / 体温历史
      const trendOf = (type: string) => observations
        .filter(point => point.type === type && isTrendObservation(point))
        .map(point => ({ date: formatChartLabel(point.timestamp), value: point.value! }));
      setHeartRateTrend(trendOf('heart_rate'));
      setTemperatureTrend(trendOf('body_temperature'));

      // 血压：最新值 + 趋势
      const bpDocs = sortedVitals.filter(doc => healthDataType(doc) === 'blood_pressure');
      const bpPoints: BPTrendPoint[] = observations
        .filter(point => ['blood_pressure_systolic', 'blood_pressure_diastolic'].includes(point.type)
          && isTrendObservation(point))
        .map(point => ({ date: formatChartLabel(point.timestamp),
          [point.type === 'blood_pressure_systolic' ? 'systolic' : 'diastolic']: point.value! }));
      setBpTrend(bpPoints);
      if (bpDocs.length > 0) {
        const latestDoc = bpDocs[bpDocs.length - 1];
        const display = healthDataVitalDisplay(latestDoc);
        setLatestBP({
          value: vitalValueText(display.value),
          time: formatTime(latestDoc?.recorded_at ?? latestDoc?.created_at),
          qualityFlags: healthDataQualityFlags(latestDoc),
        });
      } else {
        setLatestBP(null);
      }

      // 血糖：体征类型 blood_glucose + 化验结果中含"血糖/葡萄糖"的记录
      const glucoseRows: GlucoseRow[] = [];
      sortedVitals
        .filter(doc => healthDataType(doc) === 'blood_glucose')
        .forEach(doc => {
          const display = healthDataVitalDisplay(doc);
          glucoseRows.push({
            qualityFlags: healthDataQualityFlags(doc),
            id: String(doc.id ?? doc._id ?? Math.random()),
            value: vitalValueText(display.value),
            unit: display.unit,
            time: formatTime(doc?.recorded_at ?? doc?.created_at),
            timestamp: doc.recorded_at ?? doc.created_at ?? '',
          });
        });
      labDocs.forEach(doc => {
        const display = healthDataLabDisplay(doc);
        const testName = display.testName;
        if (testName.includes('血糖') || testName.includes('葡萄糖')) {
          glucoseRows.push({
            qualityFlags: healthDataQualityFlags(doc),
            id: String(doc.id ?? doc._id ?? Math.random()),
            value: vitalValueText(display.value),
            unit: display.unit,
            time: formatTime(doc?.recorded_at ?? doc?.created_at),
            timestamp: doc.recorded_at ?? doc.created_at ?? '',
            reference: display.reference,
            interpretation: display.interpretation,
          });
        }
      });
      glucoseRows.sort((a, b) => healthDataTimestamp(b.timestamp) - healthDataTimestamp(a.timestamp));
      setGlucoseData(glucoseRows);

      // 用药记录：来自医生健康档案（GET /doctors/health-records/{patient_id} 的 medications 字段）
      const meds = (recordRes?.data as any)?.medications;
      setMedications(Array.isArray(meds)
        ? meds.map((med: any, index: number) => ({
            id: String(med?.id ?? med?._id ?? index),
            name: String(med?.name ?? med?.medication_name ?? med?.drug_name ?? '未知药品'),
            dosage: String(med?.dosage ?? med?.dose ?? '-'),
            frequency: String(med?.frequency ?? med?.dosage_frequency ?? '-'),
            purpose: String(med?.purpose ?? med?.indication ?? '-'),
            startDate: String(med?.start_date ?? med?.startDate ?? '-'),
            endDate: String(med?.end_date ?? med?.endDate ?? '-'),
          }))
        : []);

      setLoadedPatientId(patientId);
    } catch (err: any) {
      if (request !== requestGeneration.current || patientId !== selectedPatientRef.current) return;
      console.error('加载患者监测数据失败:', err);
      setError(err?.response?.data?.detail || err?.message || '加载患者监测数据失败，请稍后重试');
    } finally {
      if (request === requestGeneration.current) setLoading(false);
    }
  }, [selectedPatient, role]);

  React.useEffect(() => () => { requestGeneration.current += 1; }, []);

  React.useEffect(() => {
    if (requestedPatient && selectedPatient === requestedPatient) void loadPatientData();
  }, [requestedPatient, selectedPatient, loadPatientData]);

  const changePatient = (patient: PatientOption | null) => {
    const id = patient?.id || '';
    setChosen(patient);
    selectedPatientRef.current = id;
    setSelectedPatient(id);
    const next = new URLSearchParams(searchParams);
    next.delete('planId');
    if (id) next.set('patientId', id);
    else if (routePatientId) next.set('patientId', '');
    else next.delete('patientId');
    setSearchParams(next, { replace: !!requestedPatient, state: location.state });
  };

  // 处理选项卡变更
  const handleTabChange = (_event: React.SyntheticEvent, newValue: number) => {
    updateQuery('view', views[newValue]);
  };

  // 化验结论标签（后端 interpretation 字段，无则不展示，不自行判定）
  const getInterpretationChip = (interpretation?: string) => {
    if (!interpretation) return null;
    const map: Record<string, { label: string; color: 'success' | 'warning' | 'error' | 'default' }> = {
      normal: { label: '正常', color: 'success' },
      abnormal: { label: '异常', color: 'warning' },
      critical: { label: '危急', color: 'error' },
    };
    const item = map[interpretation] ?? { label: interpretation, color: 'default' as const };
    return <Chip size="small" label={item.label} color={item.color} />;
  };
  const latestVitalTime = healthObservationsData.reduce((latest, point) => {
    const time = healthDataTimestamp(point.timestamp);
    return Number.isFinite(time) && (!latest || time > healthDataTimestamp(latest)) ? point.timestamp : latest;
  }, '');

  return (
    <Box>
      {actor && <PatientCareLinks role={actor.role} accountId={actor.id} patientId={requestedPatient}
        name={selectedPatient === requestedPatient ? patientName : undefined} />}
      <WorkspaceHeading title={text('患者数据监测', 'Patient Data Monitoring')} />
      {!requestedPatient && actor && <Paper variant="outlined" sx={{p:{xs:1.5,sm:2.5}, mb:2}}>
        <ClinicalReviewQueue heading="h2" key={monitoringQueue.page} kind="alerts" basePath={recordsBase} queue={monitoringQueue}
          source={taskSource(actor, false, 'monitoring', {page:monitoringQueue.page})} />
      </Paper>}
      {back && <Button component={Link} to={back.to} state={back.state}>
        {back.state.taskPosition.queue === 'monitoring' ? text('返回监测队列','Back to monitoring') :
          back.home ? text('返回工作台','Back to dashboard') : text('返回任务中心','Back to tasks')}
      </Button>}
      {requestedPatient && selectedPatient === requestedPatient && <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap sx={{ mb: 2, overflowWrap: "anywhere" }}>
        <Typography color="text.secondary">{text('当前患者：', 'Current patient: ')}{patientName}</Typography>
        <Button size="small" sx={{ flexShrink: 0 }} component={Link} to={patientWorkspaceReturn(role ?? '', selectedPatient, location.state?.returnTo)} state={{ patientDirectory: location.state?.patientDirectory }}>
          {text('返回患者工作区', 'Return to patient workspace')}
        </Button>
      </Stack>}

      <Paper sx={{ p: {xs:1.5,sm:2}, mb: 2 }}>
        <Grid container spacing={2} alignItems="center">
          <Grid item xs={12} sm={6} md={4}>
            {actor && <PatientSelect fullWidth size="small" label={text('选择患者', 'Select a patient')} role={actor.role} actorId={actor.id}
              value={requestedPatient ? { id: requestedPatient, name: patientName } : undefined} onChange={changePatient} />}
          </Grid>
          {requestedPatient && <Grid item xs={12} sm={6} md={8} textAlign="right">
            <Button
              variant="text"
              color="primary"
              startIcon={<RefreshIcon />}
              onClick={() => { void loadPatientData(); plans.reload(); }}
              disabled={!selectedPatient || loading}
              sx={{ mr: 1 }}
            >
              {text('刷新数据', 'Refresh data')}
            </Button>
          </Grid>}
        </Grid>
      </Paper>

      {selectedPatient && role === 'health_manager' && <Box sx={{display:'flex', justifyContent:'flex-end', mb:0.5}}>
        <Button component={Link} to={`/app/health-manager/health-data-timeline/${selectedPatient}`}
          startIcon={<TimelineIcon />} sx={{minHeight:44}}>
          {text('查看时间线', 'View timeline')}
        </Button>
      </Box>}

      {!requestedPatient ? (
        actor && <PatientDirectoryStart role={actor.role} actorId={actor.id} action={text('查看监测', 'View readings')} onChoose={changePatient} />
      ) : requestedPatient !== selectedPatient || loading || (loadedPatientId !== selectedPatient && !error) ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', mt: 4 }}>
          <CircularProgress />
        </Box>
      ) : error ? (
        <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>
      ) : (
        <Box sx={{ width: '100%' }}>
          {latestVitalTime && <Typography variant="body2" color="text.secondary" sx={{mb:1}}>
            {text('已载入体征记录中最近时间：', 'Latest loaded vital-sign record: ')}{formatTime(latestVitalTime)}
          </Typography>}
          <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
            <Tabs
              value={tabValue}
              onChange={handleTabChange}
              aria-label={text('健康数据标签', 'Health data tabs')}
              sx={{
                '& .MuiTabs-flexContainer, & .MuiTabs-list': {
                  display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(4, minmax(0, 1fr))' },
                },
                '& .MuiTab-root': { minWidth: 0, maxWidth: 'none', px: 0.5, textTransform: 'none' },
                '& .MuiTabs-indicator': { display: 'none' },
                '& .Mui-selected': { bgcolor: 'action.selected', boxShadow: 'inset 0 -2px currentColor' },
              }}
            >
              <Tab id="data-monitoring-tab-0" aria-controls="data-monitoring-tabpanel-0" icon={<FavoriteIcon />} iconPosition="start" label={text('生命体征', 'Vital signs')} />
              <Tab id="data-monitoring-tab-1" aria-controls="data-monitoring-tabpanel-1" icon={<OpacityIcon />} iconPosition="start" label={text('血压/血糖', 'Blood pressure / glucose')} />
              <Tab id="data-monitoring-tab-2" aria-controls="data-monitoring-tabpanel-2" icon={<LocalHospitalIcon />} iconPosition="start" label={text('用药情况', 'Medications')} />
              <Tab id="data-monitoring-tab-3" aria-controls="data-monitoring-tabpanel-3" icon={<MonitorWeightIcon />} iconPosition="start" label={text('康复进度', 'Rehabilitation progress')} />
            </Tabs>
          </Box>

          {tabValue < 2 && <>
            <HealthDataQualityNotice observations={healthObservationsData}
              label={type => VITAL_TYPES.find(item => item.type === type)?.label || type} />
          </>}
          {/* 生命体征选项卡 */}
          <TabPanel value={tabValue} index={0}>
            <Grid container spacing={3}>
              {vitals.length === 0 ? (
                <Grid item xs={12}>
                  <Alert severity="info">{text('暂无可展示的生命体征摘要。', 'No vital-sign summary to display.')}</Alert>
                </Grid>
              ) : (
                vitals.map((vital) => (
                  <Grid item xs={12} sm={6} md={4} key={vital.type}>
                    <Card variant="outlined">
                      <CardContent sx={{ p: 2, '&:last-child': { pb: 2 } }}>
                        <Box display="flex" justifyContent="space-between" alignItems="center" mb={1}>
                          <Typography variant="subtitle1" component="div">
                            {vital.label}
                          </Typography>
                        </Box>
                        <Box display="flex" alignItems="baseline" sx={{ fontVariantNumeric:'tabular-nums',
                          '& > :first-child': {fontSize:'var(--rehab-metric)'}, '& > :last-child':{flexShrink:0} }}>
                          <Typography variant="h4" component="span">
                            {vital.value}
                          </Typography>
                          <Typography variant="body2" component="span" sx={{ ml: 1 }}>
                            {vital.unit}
                          </Typography>
                        </Box>
                        {vital.qualityFlags.length > 0 && <Chip size="small" color="warning" label={`质量待核查：${vital.qualityFlags.join('、')}`} />}
                        <Typography variant="caption" color="text.secondary" component="div">
                          记录时间: {vital.time}
                        </Typography>
                      </CardContent>
                    </Card>
                  </Grid>
                ))
              )}

              {/* 生命体征历史趋势（真实记录绘制） */}
              {(vitals.length > 0 || heartRateTrend.length > 0 || temperatureTrend.length > 0) && <Grid item xs={12}>
                <Paper sx={{ p: 2 }}>
                  <Typography variant="h6" gutterBottom>生命体征趋势</Typography>
                  {heartRateTrend.length === 0 && temperatureTrend.length === 0 ? (
                    <Alert severity="info">暂无可用于绘制趋势的体征历史记录</Alert>
                  ) : (
                    <Grid container spacing={2}>
                      {heartRateTrend.length > 0 && (
                        <Grid item xs={12} md={temperatureTrend.length > 0 ? 6 : 12}>
                          <AnalyticsChart
                            type="line"
                            data={heartRateTrend}
                            height={250}
                            xKey="date"
                            yKeys={['value']}
                            title="心率趋势 (bpm)"
                          />
                        </Grid>
                      )}
                      {temperatureTrend.length > 0 && (
                        <Grid item xs={12} md={heartRateTrend.length > 0 ? 6 : 12}>
                          <AnalyticsChart
                            type="line"
                            data={temperatureTrend}
                            height={250}
                            xKey="date"
                            yKeys={['value']}
                            title="体温趋势 (°C)"
                          />
                        </Grid>
                      )}
                    </Grid>
                  )}
                </Paper>
              </Grid>}
            </Grid>
          </TabPanel>

          {/* 血压/血糖选项卡 */}
          <TabPanel value={tabValue} index={1}>
            <Grid container spacing={3}>
              {/* 血压部分 */}
              <Grid item xs={12}>
                <Paper sx={{ p: 3, mb: 3 }}>
                  <Typography variant="h6" gutterBottom>血压监测</Typography>
                  <Grid container spacing={3}>
                    <Grid item xs={12} md={bpTrend.length > 0 ? 4 : 12}>
                      <Card variant="outlined">
                        <CardContent>
                          <Typography variant="subtitle1" gutterBottom>最近完整血压记录</Typography>
                          {latestBP ? (
                            <>
                              <Box display="flex" alignItems="baseline" sx={{ fontVariantNumeric:'tabular-nums',
                          '& > :first-child': {fontSize:'var(--rehab-metric)'}, '& > :last-child':{flexShrink:0} }}>
                                <Typography variant="h4" component="span">
                                  {latestBP.value}
                                </Typography>
                                <Typography variant="body2" component="span" sx={{ ml: 1 }}>
                                  mmHg
                                </Typography>
                              </Box>
                              {latestBP.qualityFlags.length > 0 && <Chip size="small" color="warning" label={`质量待核查：${latestBP.qualityFlags.join('、')}`} />}
                              <Typography variant="caption" color="text.secondary">
                                记录于 {latestBP.time}
                              </Typography>
                            </>
                          ) : (
                            <Typography variant="body2" color="text.secondary">
                              暂无完整血压记录，独立分量见下表
                            </Typography>
                          )}
                        </CardContent>
                      </Card>
                    </Grid>
                    {bpTrend.length > 0 && (
                      <Grid item xs={12} md={8}>
                        <AnalyticsChart
                          type="line"
                          data={bpTrend}
                          height={250}
                          xKey="date"
                          yKeys={['systolic', 'diastolic']}
                          colors={{ systolic: 'var(--rehab-chart-third)', diastolic: 'var(--rehab-chart)' }}
                          title="血压趋势 (mmHg)"
                        />
                      </Grid>
                    )}
                  </Grid>
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>血压分量按各自测量时间展示，不将独立读数配对为一次完整血压。</Typography>
                  <TableContainer>
                  <Table size="small">
                    <TableHead><TableRow><TableCell>分量</TableCell><TableCell>原始数值</TableCell><TableCell>记录时间</TableCell><TableCell>质量标记</TableCell></TableRow></TableHead>
                    <TableBody>{healthObservationsData.filter(point => ['blood_pressure_systolic', 'blood_pressure_diastolic'].includes(point.type)).map((point, index) =>
                      <TableRow key={`${point.id}-${point.type}-${index}`}>
                        <TableCell>{point.type === 'blood_pressure_systolic' ? '收缩压' : '舒张压'}</TableCell>
                        <TableCell>{String(point.rawValue ?? '-')} {point.unit}</TableCell>
                        <TableCell>{formatTime(point.timestamp)}</TableCell>
                        <TableCell>{point.qualityFlags.length ? <Chip size="small" color="warning" label={point.qualityFlags.join('、')} /> : '未附质量标记'}</TableCell>
                      </TableRow>)}</TableBody>
                  </Table>
                  </TableContainer>
                </Paper>
              </Grid>

              {/* 血糖部分 */}
              <Grid item xs={12}>
                <Paper sx={{ p: 3 }}>
                  <Typography variant="h6" gutterBottom>血糖监测</Typography>
                  {glucoseData.length === 0 ? (
                    <Alert severity="info">
                      暂无血糖记录（体征记录中无 blood_glucose 类型数据，化验结果中亦无血糖类检测）
                    </Alert>
                  ) : (
                    <>
                      <TableContainer>
                        <Table size="small">
                          <TableHead>
                            <TableRow>
                              <TableCell>数值</TableCell>
                              <TableCell>状态</TableCell>
                              <TableCell>参考范围</TableCell>
                              <TableCell>记录时间</TableCell>
                            </TableRow>
                          </TableHead>
                          <TableBody>
                            {glucoseData.map((row) => (
                              <TableRow key={row.id} hover>
                                <TableCell>
                                  <Box display="flex" alignItems="center">
                                    <Box component="span" sx={{display:"inline-block", maxWidth:"100%",fontVariantNumeric:"tabular-nums"}}>{row.value} {row.unit}</Box>
                                  </Box>
                                </TableCell>
                                <TableCell>
                                  {row.qualityFlags.length ? <Chip size="small" color="warning" label={`质量待核查：${row.qualityFlags.join('、')}`} /> : getInterpretationChip(row.interpretation) ?? (
                                    <Chip size="small" label="未判定" variant="outlined" />
                                  )}
                                </TableCell>
                                <TableCell>{row.reference ?? '-'}</TableCell>
                                <TableCell>{row.time}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </TableContainer>
                      <Box mt={3}>
                        <AnalyticsChart
                          type="line"
                          data={glucoseData
                            .filter(row => row.qualityFlags.length === 0 && healthDataNumber(row.value) !== null)
                            .map(row => ({ date: row.time, value: Number(row.value) }))
                            .reverse()}
                          height={250}
                          xKey="date"
                          yKeys={['value']}
                          title="血糖记录 (按时间)"
                        />
                      </Box>
                    </>
                  )}
                </Paper>
              </Grid>
            </Grid>
          </TabPanel>

          {/* 用药情况选项卡 */}
          <TabPanel value={tabValue} index={2}>
            <Grid container spacing={3}>
              <Grid item xs={12}>
                <Paper sx={{ p: 3, mb: 3 }}>
                  <Box display="flex" justifyContent="space-between" alignItems="center" mb={2}>
                    <Typography variant="h6">当前用药</Typography>
                    <Button
                      variant="outlined"
                      size="small"
                      component={Link}
                      to={`${recordsBase}/health-records/${encodeURIComponent(selectedPatient)}`}
                      state={{ returnTo: `${recordsBase}/monitoring/${encodeURIComponent(selectedPatient)}` }}
                    >
                      查看完整用药史
                    </Button>
                  </Box>

                  {medications.length === 0 ? (
                    <Alert severity="info">
                      暂无用药记录（该患者健康档案的 medications 字段为空）
                    </Alert>
                  ) : (
                    <TableContainer>
                      <Table>
                        <TableHead>
                          <TableRow>
                            <TableCell>药品名称</TableCell>
                            <TableCell>剂量</TableCell>
                            <TableCell>频率</TableCell>
                            <TableCell>用途</TableCell>
                            <TableCell>起止日期</TableCell>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {medications.map((med) => (
                            <TableRow key={med.id} hover>
                              <TableCell>
                                <Typography variant="body2" fontWeight="500">
                                  {med.name}
                                </Typography>
                              </TableCell>
                              <TableCell>{med.dosage}</TableCell>
                              <TableCell>{med.frequency}</TableCell>
                              <TableCell>{med.purpose}</TableCell>
                              <TableCell>
                                {med.startDate} 至 {med.endDate}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </TableContainer>
                  )}
                </Paper>
              </Grid>

            </Grid>
          </TabPanel>

          {/* 康复进度选项卡 */}
          <TabPanel value={tabValue} index={3}>
            <Stack spacing={2} sx={{ overflowWrap: 'anywhere' }}>
              {plans.loading ? <CircularProgress size={24} /> : plans.error ? (
                <Alert severity="error" action={<Button onClick={plans.reload}>{text('重试', 'Retry')}</Button>}>
                  {text('无法确认患者方案', 'Could not verify patient plans')}
                </Alert>
              ) : !plans.data?.length ? (
                <Alert severity="info">{text('该患者暂无康复方案。', 'No rehabilitation plans for this patient.')}</Alert>
              ) : <>
                {!rehabPlan && <Typography role="status">{requestedPlan !== null
                  ? text('原方案不在当前列表，请重新选择。', 'The previous plan is not listed. Select another plan.')
                  : text('有多份方案，请选择要查看的方案。', 'Select one of the available plans.')}</Typography>}
                {(plans.data.length > 1 || !rehabPlan) && <TextField select fullWidth label={text('选择康复方案', 'Select plan')}
                  value={rehabPlan?.id ?? ''} onChange={event => updateQuery('planId', event.target.value)}>
                  {plans.data.map(plan => <MenuItem key={plan.id} value={plan.id} sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                    {plan.name} · {statusText(plan.status)} · {plan.startDate}
                  </MenuItem>)}
                </TextField>}
                {rehabPlan && <>
                  <Typography variant="h6">{rehabPlan.name} · {statusText(rehabPlan.status)}</Typography>
                  {rehabPlan.goal && <Typography>{text('康复目标：', 'Goal: ')}{rehabPlan.goal}</Typography>}
                  <Typography color="text.secondary">{text('开始：', 'Start: ')}{rehabPlan.startDate}{rehabPlan.endDate !== '-' && ' — ' + rehabPlan.endDate}
                    {' · '}{text('训练项目：', 'Exercises: ')}{rehabPlan.exerciseCount ?? '—'}
                    {rehabPlan.frequency && ' · ' + rehabPlan.frequency}</Typography>
                  <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                    <Button variant="contained" component={Link} to={'/app/rehab-progress?' + planQuery}>{text('查看训练反馈与周期', 'Feedback and cycles')}</Button>
                    <Button component={Link} to={'/app/rehab-plans?' + planQuery}>{text('打开方案', 'Open plan')}</Button>
                  </Stack>
                </>}
              </>}
              <Button sx={{ alignSelf: 'flex-start' }} component={Link} to={'/app/rehab-plans?patientId=' + encodeURIComponent(requestedPatient)}>
                {text('查看全部方案', 'All plans')}
              </Button>
            </Stack>
          </TabPanel>
        </Box>
      )}
    </Box>
  );
}

export default DataMonitoring;
