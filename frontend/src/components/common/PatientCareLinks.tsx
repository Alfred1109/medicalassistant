import { Button, Stack } from '@mui/material';
import { Link, useLocation } from 'react-router-dom';
import { useInterface } from '../../interface/InterfaceProvider';
import { careDestinations, careRouteState, scopedPlanContext } from '../../utils/clinicalNavigation';

type Props = { role: string; accountId: string; patientId: string };

export default function PatientCareLinks({ role, accountId, patientId }: Props) {
  const { text } = useInterface();
  const { state } = useLocation();
  if (!patientId || (role !== 'doctor' && role !== 'health_manager')) return null;
  const actor = { role, id: accountId };
  const plan = scopedPlanContext(actor, patientId, state?.planContext);
  const journey = careRouteState(actor, patientId, state?.patientDirectory, state?.returnTo, plan);
  const destinations = careDestinations(role, patientId, plan);
  return <Stack component="nav" aria-label={text('患者康复流程', 'Patient care steps')}
    direction="row" flexWrap="wrap" gap={1} mt={2}>
    <Button component={Link} state={journey} to={journey.returnTo}>{text('返回患者工作区', 'Patient workspace')}</Button>
    <Button component={Link} state={journey} to={destinations.plan}>{text('康复训练方案', 'Rehabilitation plan')}</Button>
    <Button component={Link} state={journey} to={destinations.progress}>{text('查看训练反馈与周期验收', 'Training feedback and review')}</Button>
  </Stack>;
}
