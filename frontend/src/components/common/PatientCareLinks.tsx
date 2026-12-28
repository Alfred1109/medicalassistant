import { useLocation } from 'react-router-dom';
import { PatientNavigation } from './PatientNavigation';
import { careRouteState, scopedPlanContext } from '../../utils/clinicalNavigation';

type Props = { role: string; accountId: string; patientId: string; name?: string; tab?: 'chart' | 'tools' };

// Patient tools use the patient selected by their own page (path or query).
export default function PatientCareLinks({ role, accountId, patientId, name = '', tab = 'tools' }: Props) {
  const { state } = useLocation();
  if (!patientId || (role !== 'doctor' && role !== 'health_manager')) return null;
  const actor = { role, id: accountId };
  const plan = scopedPlanContext(actor, patientId, state?.planContext);
  const journey = careRouteState(actor, patientId, state?.patientDirectory, state?.returnTo, plan);
  return <PatientNavigation key={patientId} role={role} patient={{ id: patientId, name }} state={journey} tab={tab} />;
}
