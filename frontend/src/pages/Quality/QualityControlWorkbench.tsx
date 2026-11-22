import React, { useState } from 'react';
import { Alert, Button, Container, Paper, Stack, Tab, Tabs, TextField, Typography } from '@mui/material';
import { useSelector } from 'react-redux';
import api from '../../services/httpClient';
import type { RootState } from '../../store';
import PatientSelect from '../../components/common/PatientSelect';
import { usePatientOptions } from '../../hooks/usePatientOptions';
import type { QualityFact, QualityFilters } from '../../types/quality';
import { qualityError, qualityFilters } from '../../utils/quality';
import QualityMonitoringPanel from './QualityMonitoringPanel';
import QualityIssueList from './QualityIssueList';
import QualityIssueDetailDialog, { CreateQualityIssueDialog } from './QualityIssueDetail';
import { useInterface } from '../../interface/InterfaceProvider';

export default function QualityControlWorkbench() {
  const { text } = useInterface();
  const actor = useSelector((state: RootState) => state.auth.user);
  if (!actor || !['doctor', 'health_manager', 'admin'].includes(actor.role)) return <Alert severity="error">{text('当前账号无权访问过程质控工作台。', 'Your account cannot access the quality workbench.')}</Alert>;
  return <QualityWorkspace key={`${actor.id}:${actor.role}`} actor={{ id: actor.id, role: actor.role }} />;
}

function QualityWorkspace({ actor }: {actor: {id: string; role: string}}) {
  const { text } = useInterface();
  const { patients, loading: patientsLoading, error: patientFailure } = usePatientOptions(actor.role, actor.id);
  const patientError = patientFailure ? qualityError(patientFailure, text('患者目录加载失败，当前仍可查询后端限定的全部授权范围。', 'Could not load the patient directory. You can still query the authorized scope enforced by the server.')) : '';
  const [patientId, setPatientId] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [filters, setFilters] = useState<QualityFilters>({});
  const [filterError, setFilterError] = useState('');
  const [tab, setTab] = useState<'followup' | 'rehab_plan' | 'issues' | 'indicators'>('rehab_plan');
  const [indicatorMessage, setIndicatorMessage] = useState('');
  const [createFact, setCreateFact] = useState<QualityFact | null>(null);
  const [issueId, setIssueId] = useState<string | null>(null);
  const [issueRefresh, setIssueRefresh] = useState(0);
  const medical = actor.role === 'doctor' || actor.role === 'health_manager';
  const apply = () => {
    try { setFilters(qualityFilters(patientId, startDate, endDate)); setFilterError(''); }
    catch (failure) { setFilterError((failure as Error).message); }
  };
  const clear = () => { setPatientId(''); setStartDate(''); setEndDate(''); setFilters({}); setFilterError(''); };
  const patientNames = new Map(patients.map(patient => [patient.id, patient.name]));
  const scopeKey = JSON.stringify(filters);
  return <Container maxWidth="xl"><Stack spacing={2}>
    <Typography variant="h4" component="h1">{text('过程质控工作台', 'Quality Workbench')}</Typography>
    <Typography color="text.secondary">{text('查看真实业务过程，人工核实问题并跟踪整改与复核。临床指标、ICF评分和达标规则仍须按确认口径单独配置。', 'Review operational records, verify issues, and track remediation and review. Clinical indicators, ICF scores, and completion rules require separately confirmed definitions.')}</Typography>
    {!medical && <Alert severity="info">{text('管理员可查看当前记录与处置历史；问题登记、分派和复核由当前获授权的医护操作。', 'Administrators can view records and history. Authorized care staff handle issue registration, assignment, and review.')}</Alert>}
    <Paper variant="outlined" sx={{ p: 2 }}><Stack spacing={2}>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
        {medical ? <PatientSelect label={text('患者范围', 'Patient scope')} value={patientId} size="small" sx={{ minWidth: 230 }}
          onChange={setPatientId} patients={patients} loading={patientsLoading} emptyLabel={text('全部启用且获授权患者', 'All active, authorized patients')} /> : <TextField label={text('患者编号（选填）', 'Patient ID (optional)')} size="small" value={patientId} onChange={event => setPatientId(event.target.value)} />}
        <TextField label={text('开始日期（选填）', 'Start date (optional)')} type="date" size="small" value={startDate} onChange={event => setStartDate(event.target.value)} InputLabelProps={{ shrink: true }} />
        <TextField label={text('结束日期（选填）', 'End date (optional)')} type="date" size="small" value={endDate} onChange={event => setEndDate(event.target.value)} InputLabelProps={{ shrink: true }} />
        <Button variant="contained" onClick={apply}>{text('应用筛选', 'Apply filters')}</Button><Button onClick={clear}>{text('清除筛选', 'Clear filters')}</Button>
      </Stack>
      <Typography variant="body2" color="text.secondary">{text('日期按本地日历日查询，包含所选结束日。日期筛选仅作用过程事实与统计报告。', 'Dates use local calendar days and include the selected end date. Date filters apply only to process facts and reports.')}</Typography>
      {patientError && <Alert severity="warning">{patientError}</Alert>}{filterError && <Alert severity="error">{filterError}</Alert>}
    </Stack></Paper>
    <Tabs value={tab} onChange={(_, value) => { setTab(value); if (value === 'indicators') api.get('/clinical/indicators').then(({ data }) => setIndicatorMessage(data.message)).catch(() => setIndicatorMessage(text('正式指标状态没有加载出来。', 'Could not load the formal indicator status.'))); }} variant="scrollable" scrollButtons="auto" aria-label={text('质控工作区', 'Quality workspace')}>
      <Tab value="rehab_plan" label={text('康复方案过程', 'Rehabilitation plans')} /><Tab value="followup" label={text('随访过程', 'Follow-ups')} /><Tab value="issues" label={text('人工问题处置', 'Issue handling')} /><Tab value="indicators" label={text('正式指标', 'Formal indicators')} />
    </Tabs>
    {tab === 'indicators' && <Alert severity="info">{indicatorMessage || text('正在读取正式指标状态。', 'Loading formal indicator status.')}</Alert>}
    {tab === 'issues' ? <QualityIssueList key={scopeKey} patientId={filters.patient_id} actor={actor} patientNames={patientNames} refresh={issueRefresh} onOpen={setIssueId} /> : tab === 'indicators' ? null :
      <QualityMonitoringPanel key={`${scopeKey}:${tab}`} filters={filters} source={tab} patientNames={patientNames} canCreate={medical}
        onCreate={fact => { if (fact.issue_eligible && fact.source_reference_state === 'valid') setCreateFact(fact); }} />}
    {createFact && medical && <CreateQualityIssueDialog key={`${createFact.source_type}:${createFact.source_id}`} fact={createFact}
      onClose={() => setCreateFact(null)} onCreated={id => { setCreateFact(null); setIssueId(id); setIssueRefresh(value => value + 1); setTab('issues'); }} />}
    {issueId && <QualityIssueDetailDialog key={`${actor.id}:${issueId}`} issueId={issueId} actor={actor} onClose={() => setIssueId(null)} onChanged={() => setIssueRefresh(value => value + 1)} />}
  </Stack></Container>;
}
