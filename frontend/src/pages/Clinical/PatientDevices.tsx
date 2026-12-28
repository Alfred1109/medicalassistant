import PatientCareLinks from '../../components/common/PatientCareLinks';
import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { patientDomainErrorCopy } from '../../services/patientErrors';
import DeviceBinding from '../Patient/DeviceBinding';
import { useInterface } from '../../interface/InterfaceProvider';
import { useScopedPatientOption, type PatientOption } from '../../hooks/usePatientOptions';
import PatientSelect from '../../components/common/PatientSelect';
import { patientWorkspaceReturn, type PatientDirectoryContext } from '../../utils/clinicalNavigation';

export default function PatientDevices() {
  const actor = useSelector((state: RootState) => state.auth.user);
  const { text } = useInterface();
  if (!actor || (actor.role !== 'doctor' && actor.role !== 'health_manager')) return <Alert severity="warning">
    {text('请从医护工作站进入患者设备管理。', 'Open patient device management from a clinical workspace.')}
  </Alert>;
  return <PatientDevicesWorkspace key={`${actor.id}:${actor.role}`} actorId={actor.id} role={actor.role} />;
}

function PatientDevicesWorkspace({ actorId, role }: { actorId: string; role: string }) {
  const { text } = useInterface();
  const location = useLocation();
  const workspaceState = location.state as { returnTo?: string; patientDirectory?: PatientDirectoryContext } | null;
  const [searchParams, setSearchParams] = useSearchParams();
  const [chosen, setChosen] = useState<PatientOption | null>(null);
  const [managing, setManaging] = useState(false);
  const patientId = searchParams.get('patientId') || '';
  const selectedHere = chosen?.id === patientId ? chosen : null;
  const scoped = useScopedPatientOption(role, actorId, selectedHere ? '' : patientId);
  const selected = selectedHere ?? scoped.data;

  const changePatient = (patient: PatientOption | null) => {
    setChosen(patient);
    const next = new URLSearchParams(searchParams);
    if (patient) next.set('patientId', patient.id);
    else next.delete('patientId');
    setSearchParams(next, { replace: true, state: location.state });
  };

  return <Box>
    <PatientCareLinks role={role} accountId={actorId} patientId={patientId} name={selected?.name} />
    <WorkspaceHeading title={text('患者设备管理', 'Patient devices')}>
      {selected && <Button component={Link} size="small"
        to={patientWorkspaceReturn(role, selected.id, workspaceState?.returnTo)}
        state={{ patientDirectory: workspaceState?.patientDirectory }}>
        {text('返回患者工作区', 'Return to patient workspace')}
      </Button>}
    </WorkspaceHeading>
    <Stack spacing={2} sx={{ mb: 3 }}>
      {selected && <Typography color="text.secondary">{text('当前患者：', 'Current patient: ')}{selected.name}</Typography>}
      <PatientSelect role={role} actorId={actorId} size="small" label={text('选择患者', 'Select a patient')}
        value={selected ?? undefined} onChange={changePatient} disabled={managing} sx={{ maxWidth: 400 }} />
      {!patientId && <Typography variant="body2" color="text.secondary">
        {text('请选择患者，查看或管理该患者的设备。', 'Select a patient to view or manage their devices.')}
      </Typography>}
      {scoped.loading && <CircularProgress size={24} />}
      {!!scoped.error && <Alert severity="error" action={<Button onClick={scoped.reload}>{text('重试', 'Retry')}</Button>}>
        {patientDomainErrorCopy(scoped.error) ?? text('无法读取所选患者，请核对患者范围。', 'The selected patient could not be loaded.')}
      </Alert>}
    </Stack>
    {selected && <DeviceBinding key={selected.id} patientId={selected.id}
      patientName={selected.name} onManagingChange={setManaging} />}
  </Box>;
}
