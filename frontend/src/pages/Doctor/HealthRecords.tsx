import PatientCareLinks from '../../components/common/PatientCareLinks';
import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import PatientSelect from '../../components/common/PatientSelect';
import PatientDirectoryStart from '../../components/common/PatientDirectoryStart';
import ChartEntry from "./ChartEntry";
import React, { useCallback, useState } from 'react';
import { Link, useLocation, useParams, useNavigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import {
  Box,
  Typography,
  Paper,
  Tabs,
  Tab,
  Divider,
  Grid,
  Card,
  CardContent,
  List,
  ListItem,
  ListItemText,
  Chip,
  Button,
  CircularProgress,
  Alert,
} from '@mui/material';
import { WorkspaceHistory } from '../../components/Layout/useWorkspaceHistory';
import RefreshIcon from '@mui/icons-material/Refresh';
import { assignedPatientsApi } from '../../services/api';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { RootState } from '../../store';
import { PatientHealthRecord } from '../../types/patient.types';
import { healthDataPayload, healthDataQualityFlags, healthDataType, healthDataValueText } from '../../utils/healthDataFacts';
import { formatAppDate } from '../../utils/dateTime';
import { useInterface } from '../../interface/InterfaceProvider';
import { scopedPlanContext, planReturn, patientWorkspaceReturn, type PatientDirectoryContext } from '../../utils/clinicalNavigation';

interface TabPanelProps {
  children?: React.ReactNode;
  index: number;
  value: number;
}

function TabPanel(props: TabPanelProps) {
  const { children, value, index, ...other } = props;

  return (
    <div
      role="tabpanel"
      hidden={value !== index}
      id={`health-record-panel-${index}`}
      aria-labelledby={`health-record-tab-${index}`}
      {...other}
    >
      {value === index && <Box sx={{ p: { xs: 1.5, sm: 3 } }}>{children}</Box>}
    </div>
  );
}

// 空的健康记录模板，在没有数据时使用
const emptyHealthRecord: PatientHealthRecord = {
  id: '',
  name: '',
  age: 0,
  gender: '',
  height: 0,
  weight: 0,
  bloodType: '',
  allergies: [],
  emergencyContact: '',
  medicalHistory: [],
  rehabHistory: [],
  medications: [],
  vitalSigns: []
};

const HealthRecords: React.FC = () => {
  const { text } = useInterface();
  const location = useLocation();
  const previous = React.useContext(WorkspaceHistory)?.previous?.path;
  const workspaceState = location.state as { returnTo?: string; patientDirectory?: PatientDirectoryContext } | null;
  const { patientId } = useParams<{ patientId: string }>();
  const navigate = useNavigate();
  const [tabValue, setTabValue] = useState(0);
  const role = useSelector((state: RootState) => state.auth.user?.role);
  const actorId = useSelector((state: RootState) => state.auth.user?.id);
  const planContext = actorId && role && patientId
    ? scopedPlanContext({ id: actorId, role }, patientId, location.state?.planContext) : undefined;
  const resume = patientId && planReturn(patientId, planContext);
  const planState = { planContext, patientDirectory: workspaceState?.patientDirectory, returnTo: workspaceState?.returnTo };
  const patientsPath = role === 'health_manager' ? '/app/health-manager/patients' : '/app/doctor/patients';

  // 使用API钩子获取患者健康记录（医生与康复治疗师各走自己的授权端点）
  const loadRecord = useCallback(async (signal: AbortSignal) => {
    if (!actorId || !patientId) throw Error('需要重新核对当前账号和患者');
    const response = await assignedPatientsApi(role).getPatientHealthRecord(patientId, signal);
    return response.data;
  }, [role, patientId, actorId]);
  const { data: healthRecord, loading, error: loadError, reload } =
    useAsyncResource(loadRecord, Boolean(patientId) && (role === 'doctor' || role === 'health_manager'));
  const error = loadError instanceof Error ? loadError : loadError ? new Error('获取健康记录失败') : null;

  if (!patientId) {
    if (!actorId || (role !== 'doctor' && role !== 'health_manager')) return null;
    const chart = new URLSearchParams(location.search).get('entry') === 'chart';
    const openRecord = (patient: { id: string } | null) => {
      if (patient) navigate(location.pathname.replace(/\/$/, '') + '/' + encodeURIComponent(patient.id) + location.search);
    };
    return <Box>
      <WorkspaceHeading title={chart ? text('病历录入与查阅', 'Visit notes') : text('健康档案', 'Health record')} />
      <PatientSelect role={role} actorId={actorId} label={text('选择患者', 'Select a patient')}
        sx={{ maxWidth: 420 }} fullWidth onChange={openRecord} />
      <PatientDirectoryStart role={role} actorId={actorId} action={chart ? text('打开病历', 'Open visit notes') : text('查看健康档案', 'View health record')}
        onChoose={openRecord} />
    </Box>;
  }

  // 处理重试请求
  const handleRetry = () => {
    reload();
  };

  // 使用实际的健康记录或使用空记录（而不是模拟数据）
  const record = healthRecord || emptyHealthRecord;
  const query = new URLSearchParams(location.search);
  const navigation = actorId && role && <PatientCareLinks role={role} accountId={actorId} patientId={patientId}
    name={healthRecord?.name} tab={query.get('entry') === 'chart' ? 'chart' : 'tools'} />;
  if (healthRecord && query.get("entry") === "chart") {
    const version = query.get('revision');
    if (version !== null && (!/^[1-9]\d{0,9}$/.test(version) || Number(version)>2147483647)) {
      return <>{navigation}<Alert severity="error">病历版本无效。<Button onClick={() => navigate({search:'?entry=chart'}, {state:location.state,replace:true})}>查看当前病历</Button></Alert></>;
    }
    return <>{navigation}<ChartEntry key={JSON.stringify([actorId, role, patientId, version])} patientId={patientId}
      version={version ? Number(version) : undefined}
      switchTo={v=>{
        if(v) query.set('revision',String(v)); else query.delete('revision');
        navigate({search:query.toString()},{state:location.state,replace:true});
      }}
      returnPlan={resume ? () => navigate(resume, {state:planState}) : undefined}
      returnWorkspace={workspaceState?.returnTo ? () => navigate(patientWorkspaceReturn(role ?? '',patientId,workspaceState.returnTo),
        { state: planState }) : undefined}
      name={record.name} doctor={role === "doctor"} back={() => {
        query.delete("entry"); query.delete("revision"); navigate({search: query.toString()}, {state: location.state, replace: true});
      }} /></>;
  }
  query.set("entry", "chart");
  const workspace = patientWorkspaceReturn(role ?? '', patientId, workspaceState?.returnTo);

  const handleTabChange = (_event: React.SyntheticEvent, newValue: number) => {
    setTabValue(newValue);
  };

  return (
    <>
      {navigation}
    <Box sx={{ pt: 1.5, pb: { xs: 0, sm: 2, lg: 3 }, overflowWrap: 'anywhere' }}>
      <Box display="flex" alignItems="center" justifyContent="space-between" gap={1} mb={3} flexWrap="wrap">
        <WorkspaceHeading mb={0} title={text('患者健康档案', 'Patient Health Record')} />
        <Box display="flex" flexWrap="wrap" gap={1}>
          {healthRecord && <Button variant="contained" component={Link} to={{search: query.toString()}}
            state={location.state}>{text('病历录入与查阅', 'Open chart')}</Button>}
          <Button variant="text" component={Link} to={patientsPath} state={{ patientDirectory: workspaceState?.patientDirectory }}>
            {text('患者列表', 'Patient list')}
          </Button>
          {resume && <Button variant="text" component={Link} to={resume} state={planState}>
            {text('返回康复方案', 'Return to plan')}
          </Button>}
          {previous !== workspace && <Button variant="text" component={Link} to={workspace} state={planState}>
            {text('返回患者工作区', 'Return to patient workspace')}
          </Button>}
          {error && <Button variant="outlined" color="error" startIcon={<RefreshIcon />} onClick={handleRetry}>
            {text('重新加载', 'Reload')}
          </Button>}
        </Box>
      </Box>

      {/* 显示错误信息 */}
      {error && (
        <Alert severity="error" sx={{ mb: 3 }}>
          获取健康记录失败: {error.message}
        </Alert>
      )}

      {loading ? (
        <Box display="flex" justifyContent="center" alignItems="center" height="50vh">
          <CircularProgress />
          <Typography variant="body1" sx={{ ml: 2 }}>
            加载患者健康记录...
          </Typography>
        </Box>
      ) : error ? null : (
        <Grid container spacing={2.5}>
          <Grid item xs={12}>
            <Card variant="outlined">
              <CardContent sx={{ p: { xs: 2, sm: 2.5 }, '&:last-child': { pb: { xs: 2, sm: 2.5 } } }}>
                <Box display="flex" alignItems="baseline" flexWrap="wrap" gap={1.5} mb={1.25}>
                  <Typography variant="h5" component="h2">
                    {record.name || '未知患者'}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    基本信息
                  </Typography>
                </Box>
                <Divider sx={{ mb: 1.5 }} />
                <Grid container spacing={2}>
                  <Grid item xs={6} sm={4} md={2}>
                    <Typography variant="caption" color="text.secondary" display="block">年龄</Typography>
                    <Typography variant="body2" fontWeight={600}>{record.age || '未知'} {record.age ? '岁' : ''}</Typography>
                  </Grid>
                  <Grid item xs={6} sm={4} md={2}>
                    <Typography variant="caption" color="text.secondary" display="block">性别</Typography>
                    <Typography variant="body2" fontWeight={600}>{record.gender || '未知'}</Typography>
                  </Grid>
                  <Grid item xs={6} sm={4} md={2}>
                    <Typography variant="caption" color="text.secondary" display="block">身高</Typography>
                    <Typography variant="body2" fontWeight={600}>{record.height ? `${record.height} cm` : '未知'}</Typography>
                  </Grid>
                  <Grid item xs={6} sm={4} md={2}>
                    <Typography variant="caption" color="text.secondary" display="block">体重</Typography>
                    <Typography variant="body2" fontWeight={600}>{record.weight ? `${record.weight} kg` : '未知'}</Typography>
                  </Grid>
                  <Grid item xs={6} sm={4} md={2}>
                    <Typography variant="caption" color="text.secondary" display="block">血型</Typography>
                    <Typography variant="body2" fontWeight={600}>{record.bloodType || '未知'}</Typography>
                  </Grid>
                  <Grid item xs={6} sm={4} md={2}>
                    <Typography variant="caption" color="text.secondary" display="block">紧急联系人</Typography>
                    <Typography variant="body2" fontWeight={600}>{record.emergencyContact || '无紧急联系人'}</Typography>
                  </Grid>
                  <Grid item xs={12}>
                    <Box display="flex" alignItems="center" flexWrap="wrap" gap={0.75}>
                      <Typography variant="caption" color="text.secondary">过敏史：</Typography>
                      {record.allergies && record.allergies.length > 0 ? (
                        record.allergies.map((allergy, index) => (
                          <Chip
                            key={index}
                            label={allergy}
                            size="small"
                            color="error"
                          />
                        ))
                      ) : (
                        <Typography variant="body2" color="text.secondary">未记录过敏史</Typography>
                      )}
                    </Box>
                  </Grid>
                </Grid>
              </CardContent>
            </Card>
          </Grid>

          <Grid item xs={12}>
            <Paper sx={{ width: '100%' }}>
              <Tabs
                value={tabValue}
                onChange={handleTabChange}
                variant="scrollable"
                scrollButtons="auto"
                allowScrollButtonsMobile
                aria-label={text('健康档案标签', 'Health record sections')}
              >
                {[
                  text('病史记录', 'Medical history'),
                  text('康复记录', 'Rehabilitation history'),
                  text('用药记录', 'Medications'),
                  text('生命体征', 'Vital signs'),
                ].map((label, index) => (
                  <Tab key={index} id={`health-record-tab-${index}`} aria-controls={`health-record-panel-${index}`} label={label} />
                ))}
              </Tabs>

              <TabPanel value={tabValue} index={0}>
                <Typography variant="h6" gutterBottom>病史记录</Typography>
                {record.medicalHistory && record.medicalHistory.length > 0 ? (
                  <List>
                    {record.medicalHistory.map((history, index) => (
                      <React.Fragment key={index}>
                        <ListItem alignItems="flex-start">
                          <ListItemText
                            primary={
                              <Box display="flex" justifyContent="space-between">
                                <Typography variant="subtitle1">{history.diagnosis}</Typography>
                                <Typography variant="body2" color="textSecondary">
                                  {history.date}
                                </Typography>
                              </Box>
                            }
                            secondary={
                              <>
                                <Typography component="span" variant="body2" color="textPrimary">
                                  医生: {history.doctor}
                                </Typography>
                                <Typography component="span" variant="body2" display="block">
                                  医院: {history.hospital}
                                </Typography>
                              </>
                            }
                          />
                        </ListItem>
                        {index < record.medicalHistory.length - 1 && <Divider />}
                      </React.Fragment>
                    ))}
                  </List>
                ) : (
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
                    暂无病史记录
                  </Typography>
                )}
              </TabPanel>

              <TabPanel value={tabValue} index={1}>
                <Typography variant="h6" gutterBottom>康复记录</Typography>
                {record.rehabHistory && record.rehabHistory.length > 0 ? (
                  <List>
                    {record.rehabHistory.map((rehab, index) => (
                      <React.Fragment key={index}>
                        <ListItem alignItems="flex-start">
                          <ListItemText
                            primary={
                              <Box display="flex" justifyContent="space-between">
                                <Typography variant="subtitle1">{rehab.type}</Typography>
                                <Typography variant="body2" color="textSecondary">
                                  {rehab.date}
                                </Typography>
                              </Box>
                            }
                            secondary={
                              <>
                                <Typography component="span" variant="body2" color="textPrimary">
                                  详情: {rehab.details}
                                </Typography>
                                <Typography component="span" variant="body2" display="block">
                                  频率: {rehab.frequency}, 时长: {rehab.duration}
                                </Typography>
                              </>
                            }
                          />
                        </ListItem>
                        {index < record.rehabHistory.length - 1 && <Divider />}
                      </React.Fragment>
                    ))}
                  </List>
                ) : (
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
                    暂无康复记录
                  </Typography>
                )}
              </TabPanel>

              <TabPanel value={tabValue} index={2}>
                <Typography variant="h6" gutterBottom>用药记录</Typography>
                {record.medications && record.medications.length > 0 ? (
                  <List>
                    {record.medications.map((medication, index) => (
                      <React.Fragment key={index}>
                        <ListItem alignItems="flex-start">
                          <ListItemText
                            primary={
                              <Box display="flex" justifyContent="space-between">
                                <Typography variant="subtitle1">{medication.name}</Typography>
                                <Chip
                                  label={medication.endDate === '长期' ? '长期用药' : '短期用药'}
                                  color={medication.endDate === '长期' ? 'warning' : 'info'}
                                  size="small"
                                />
                              </Box>
                            }
                            secondary={
                              <>
                                <Typography component="span" variant="body2" color="textPrimary">
                                  剂量: {medication.dosage}, 频率: {medication.frequency}
                                </Typography>
                                <Typography component="span" variant="body2" display="block">
                                  开始时间: {medication.startDate}, 结束时间: {medication.endDate}
                                </Typography>
                              </>
                            }
                          />
                        </ListItem>
                        {index < record.medications.length - 1 && <Divider />}
                      </React.Fragment>
                    ))}
                  </List>
                ) : (
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
                    暂无用药记录
                  </Typography>
                )}
              </TabPanel>

              <TabPanel value={tabValue} index={3}>
                <Box display="flex" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1} mb={1}>
                  <Typography variant="h6">生命体征</Typography>
                  {(role === 'doctor' || role === 'health_manager') && (
                    <Button
                      component={Link}
                      size="small"
                      variant="text"
                      to={`${role === 'health_manager' ? '/app/health-manager' : '/app/doctor'}/monitoring/${encodeURIComponent(patientId)}`}
                      state={location.state}
                    >
                      {text('前往监测查看趋势', 'View trends in Monitoring')}
                    </Button>
                  )}
                </Box>
                <Typography variant="caption" color="text.secondary" display="block" mb={1}>
                  {text('这里展示档案中的历史体征快照与质量标记；连续曲线请前往「监测」。', 'Archive snapshots and quality flags. Open Monitoring for continuous trends.')}
                </Typography>
                {record.vitalSigns && record.vitalSigns.length > 0 ? (
                  <List>
                    {record.vitalSigns.map((vitalSign, index) => (
                      <React.Fragment key={index}>
                        <ListItem alignItems="flex-start">
                          <ListItemText
                            disableTypography
                            primary={
                              <Box display="flex" justifyContent="space-between">
                                <Typography variant="subtitle1">{healthDataType(vitalSign) || '体征记录'}</Typography>
                                <Typography variant="body2" color="textSecondary">
                                  {formatAppDate(vitalSign.recorded_at, 'localeZh24', { assumeUtc: true, empty: '时间未提供' })}
                                </Typography>
                              </Box>
                            }
                            secondary={
                              <Box>
                                <Typography variant="body2">
                                  {healthDataValueText(healthDataPayload(vitalSign).value)} {healthDataPayload(vitalSign).unit || ''}
                                </Typography>
                                {!!healthDataQualityFlags(vitalSign).length && <Typography variant="body2" color="warning.main">
                                  数据质量标记：{healthDataQualityFlags(vitalSign).join('、')}
                                </Typography>}
                              </Box>
                            }
                          />
                        </ListItem>
                        {index < record.vitalSigns.length - 1 && <Divider />}
                      </React.Fragment>
                    ))}
                  </List>
                ) : (
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
                    暂无生命体征记录
                  </Typography>
                )}
              </TabPanel>
            </Paper>
          </Grid>
        </Grid>
      )}
    </Box>
    </>
  );
};

export default HealthRecords;
