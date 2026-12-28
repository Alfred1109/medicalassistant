import PatientCareLinks from './PatientCareLinks';
import type { ReactNode } from 'react';
import { Alert, Box, Button, Typography } from '@mui/material';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { useScopedPatientOption, type PatientOption } from '../../hooks/usePatientOptions';
import { useInterface } from '../../interface/InterfaceProvider';

// A scoped list must never show the unfiltered list while identity is loading or unavailable.
export default function PatientListScope({ children, clearLabel }: { clearLabel:string; children: (patient?: PatientOption) => ReactNode }) {
  const actor = useSelector((state: RootState) => state.auth.user);
  const { text } = useInterface();
  const [params] = useSearchParams();
  const { pathname } = useLocation();
  const scoped = (actor?.role === 'doctor' || actor?.role === 'health_manager') && params.has('patientId');
  const id = params.get('patientId') ?? '';
  const valid = scoped && params.getAll('patientId').length === 1 && /^[\w-]{1,128}$/.test(id);
  const patient = useScopedPatientOption(actor?.role, actor?.id, valid ? id : undefined);
  if (!actor) return null;
  if (!scoped) return <Box key={actor.role + ':' + actor.id}>{children()}</Box>;
  return <Box key={actor.role + ':' + actor.id + ':' + id}>
    {valid && <PatientCareLinks role={actor.role} accountId={actor.id} patientId={id} name={patient.data?.name} />}
    <Box sx={{display:'flex', alignItems:'center', gap:1, flexWrap:'wrap', mb:1}}>
      {patient.data && <Typography sx={{overflowWrap:'anywhere'}} fontWeight={600}>
        {patient.data.name} · {text('编号尾号 ', 'ID ending in ')}{id.slice(-6)}
      </Typography>}
      <Button component={Link} to={pathname} sx={{ml:'auto',minHeight:44}}>{clearLabel}</Button>
    </Box>
    {patient.loading ? <Typography role="status">{text('正在核对患者…','Checking patient…')}</Typography>
      : patient.data ? children(patient.data)
      : <Alert severity="warning" action={valid && <Button onClick={patient.reload}>{text('重试','Retry')}</Button>}>
        {text('无法核实这位患者，请返回患者列表重新选择。','Unable to verify this patient. Select a patient again.')}
      </Alert>}
  </Box>;
}
