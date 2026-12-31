import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import React, { useState } from 'react';
import { Alert, Button, Container, Paper, Stack, Tab, Tabs, TextField } from '@mui/material';
import { useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import PatientSelect from '../../components/common/PatientSelect';
import { useScopedPatientOption, type PatientOption } from '../../hooks/usePatientOptions';
import type { QualityFact, QualityFilters } from '../../types/quality';
import { qualityFilters } from '../../utils/quality';
import QualityMonitoringPanel from './QualityMonitoringPanel';
import ClinicalQualityPanel from './ClinicalQualityPanel';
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
  const [query, setQuery] = useSearchParams();
  const [picked, setPicked] = useState<PatientOption | null>(null);
  const appliedId = query.get('patientId') || '';
  const from = query.get('from') || '';
  const to = query.get('to') || '';
  const [patientId, setPatientId] = useState(appliedId);
  // The applied scope comes from the URL, independently of an uncommitted selection.
  const appliedScoped = useScopedPatientOption(actor.role, actor.id, appliedId);
  const appliedPatient = appliedScoped.data?.id === appliedId ? appliedScoped.data : null;
  const scoped = useScopedPatientOption(actor.role, actor.id, patientId !== appliedId && picked?.id !== patientId ? patientId : '');
  const resolvedPatient = patientId === appliedId ? appliedPatient : picked?.id === patientId ? picked : scoped.data?.id === patientId ? scoped.data : null;
  const [startDate, setStartDate] = useState(from);
  const [endDate, setEndDate] = useState(to);
  const [filterError, setFilterError] = useState('');
  React.useEffect(() => {
    setPatientId(appliedId); setStartDate(from); setEndDate(to); setFilterError('');
  }, [appliedId, from, to]);
  const value = query.get('tab');
  const tab = value === 'followup' || value === 'indicators' || value === 'rehab_plan' ? value : 'issues';
  const setTab = (next: string) => setQuery(previous => {
    const updated = new URLSearchParams(previous); updated.set('tab', next); return updated;
  });
  const processTab = tab === 'followup' || tab === 'rehab_plan';
  const [createFact, setCreateFact] = useState<QualityFact | null>(null);
  const [issueId, setIssueId] = useState<string | null>(null);
  const [issueRefresh, setIssueRefresh] = useState(0);
  const medical = actor.role === 'doctor' || actor.role === 'health_manager';
  const filters = React.useMemo((): QualityFilters | null => {
    try { return qualityFilters(appliedId, processTab ? from : '', processTab ? to : ''); }
    catch { return null; }
  }, [appliedId, processTab, from, to]);
  const updateFilters = (id: string, start: string, end: string) => {
    try {
      qualityFilters(id, start, end);
      const next = new URLSearchParams(query);
      for (const [key, val] of [['patientId', id], ['from', start], ['to', end]]) {
        if (val) next.set(key, val); else next.delete(key);
      }
      setFilterError(''); setQuery(next);
    } catch (failure) { setFilterError((failure as Error).message); }
  };
  const apply = () => updateFilters(patientId, processTab ? startDate : from, processTab ? endDate : to);
  const clear = () => {
    setPicked(null); setPatientId(''); setStartDate(''); setEndDate(''); updateFilters('', '', '');
  };
  const patientNames = new Map<string,string>(appliedPatient ? [[appliedPatient.id, appliedPatient.name]] : []);
  const scopeKey = JSON.stringify(filters);
  return (
    <Container maxWidth="xl" disableGutters>
      <Stack spacing={2}>
        <WorkspaceHeading mb={0} title={text('过程质控工作台', 'Quality Workbench')} />
        <Tabs
          value={tab}
          onChange={(_, value) => setTab(value)}
          aria-label={text('质控工作区', 'Quality workspace')}
          variant="scrollable"
          scrollButtons="auto"
          allowScrollButtonsMobile
          sx={{ borderBottom: 1, borderColor: 'divider' }}
        >
          <Tab value="issues" label={text('人工问题处置', 'Issue handling')} />
          <Tab value="rehab_plan" label={text('康复方案过程', 'Rehabilitation plans')} />
          <Tab value="followup" label={text('随访过程', 'Follow-ups')} />
          <Tab value="indicators" label={text('正式质控', 'Clinical quality')} />
        </Tabs>

        {tab !== 'indicators' && (
          <Paper variant="outlined" sx={{ p: 2 }}>
            <Stack spacing={1.5}>
              <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} alignItems={{ xs: 'stretch', md: 'center' }} flexWrap="wrap" useFlexGap>
                <PatientSelect
                  role={actor.role}
                  actorId={actor.id}
                  size="small"
                  sx={{ minWidth: { xs: 0, md: 240 }, flex: { md: '0 1 260px' } }}
                  label={text('指定患者（选填）', 'Patient (optional)')}
                  value={patientId ? resolvedPatient ?? ((patientId === appliedId ? appliedScoped.loading : scoped.loading) ? undefined : { id: patientId, name: patientId }) : undefined}
                  onChange={patient => { setPicked(patient); setPatientId(patient?.id || ''); }}
                />
                {processTab && (
                  <>
                    <TextField label={text('开始日期', 'Start date')} type="date" size="small" value={startDate} onChange={event => setStartDate(event.target.value)} InputLabelProps={{ shrink: true }} sx={{ minWidth: 160 }} />
                    <TextField label={text('结束日期', 'End date')} type="date" size="small" value={endDate} onChange={event => setEndDate(event.target.value)} InputLabelProps={{ shrink: true }} sx={{ minWidth: 160 }} />
                  </>
                )}
                <Stack direction="row" spacing={1} sx={{ ml: { md: 'auto' } }}>
                  <Button variant="contained" size="small" onClick={apply}>{text('应用筛选', 'Apply')}</Button>
                  <Button size="small" onClick={clear}>{text('清除', 'Clear')}</Button>
                </Stack>
              </Stack>
              {filterError && <Alert severity="error">{filterError}</Alert>}
            </Stack>
          </Paper>
        )}

        {tab === 'indicators' && <ClinicalQualityPanel actor={actor} />}
        {!filters && tab !== 'indicators' && <Alert severity="error">{text('日期范围无效，请重新设置筛选。', 'Invalid date range. Update the filters.')}</Alert>}
        {filters && (tab === 'issues' ? <QualityIssueList key={scopeKey} patientId={filters.patient_id} actor={actor} patientNames={patientNames} refresh={issueRefresh} onOpen={setIssueId} /> : tab === 'indicators' ? null :
          <QualityMonitoringPanel key={`${scopeKey}:${tab}`} filters={filters} source={tab} patientNames={patientNames} canCreate={medical}
            onCreate={fact => { if (fact.issue_eligible && fact.source_reference_state === 'valid') setCreateFact(fact); }} />)}
        {createFact && medical && <CreateQualityIssueDialog key={`${createFact.source_type}:${createFact.source_id}`} fact={createFact}
          onClose={() => setCreateFact(null)} onCreated={id => { setCreateFact(null); setIssueId(id); setIssueRefresh(value => value + 1); setTab('issues'); }} />}
        {issueId && <QualityIssueDetailDialog key={`${actor.id}:${issueId}`} issueId={issueId} actor={actor} onClose={() => setIssueId(null)} onChanged={() => setIssueRefresh(value => value + 1)} />}
      </Stack>
    </Container>
  );
}
