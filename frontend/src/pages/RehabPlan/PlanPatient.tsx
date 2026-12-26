import { Button, Typography } from '@mui/material';
import { useScopedPatientOption } from '../../hooks/usePatientOptions';
import { useInterface } from '../../interface/InterfaceProvider';

// Never substitute another match, even when names coincide or a partial ID matches.
export function PlanPatient({ actorId, patientId }: { actorId: string; patientId: string }) {
  const { text } = useInterface();
  const { data: patient, error, loading, reload } = useScopedPatientOption('admin', actorId, patientId);
  return <Typography component="div" sx={{ overflowWrap: 'anywhere' }}>
    {text('患者：', 'Patient: ')}{loading ? text('读取中…', 'Loading…') : patient?.name || text('暂未核实姓名', 'Name unavailable')}
    {' · '}{text('档案尾号 ', 'Record ending ')}{patientId.slice(-6)}
    {!!error && <Button size="small" onClick={reload}>{text('重试', 'Retry')}</Button>}
  </Typography>;
}
