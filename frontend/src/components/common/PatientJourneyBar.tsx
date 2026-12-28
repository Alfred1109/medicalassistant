import { useCallback } from 'react';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import { Link, useLocation } from 'react-router-dom';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import type { PatientOption } from '../../hooks/usePatientOptions';
import { useInterface } from '../../interface/InterfaceProvider';
import { rehabClinicalWorkbench } from '../../services/rehabClinicalWorkbench';
import { PatientNavigation } from './PatientNavigation';
import { careRouteState, patientWorkspaceReturn, planReturn, scopedPlanContext } from '../../utils/clinicalNavigation';

type Props = {
  actor: { id: string; role: string };
  patient: PatientOption;
  current: 'assessment' | 'visits';
};

// Assessments and visits are patient-scoped. Resolve any navigation hint separately
// so a missing or stale plan cannot block care or be mistaken for a clinical link.
export default function PatientJourneyBar({ actor, patient, current }: Props) {
  const { text } = useInterface();
  const { state } = useLocation();
  const hint = scopedPlanContext(actor, patient.id, state?.planContext);
  const planId = hint?.planId;
  const patientId = patient.id;
  const read = useCallback(async (signal: AbortSignal) => {
    if (!planId) return null;
    const { data } = await rehabClinicalWorkbench.get(planId, signal);
    if (data?._id !== planId || data.patient_id !== patientId || !data.name?.trim()) throw Error('invalid plan scope');
    return data;
  }, [patientId, planId]);
  const plan = useAsyncResource(read, !!planId && !!patient.name);
  const journey = careRouteState(actor, patientId, state?.patientDirectory, state?.returnTo, plan.data ? hint : undefined);
  const resume = planReturn(patientId, journey.planContext);
  // A return location restores the selected plan only in the workspace, never as visit evidence.
  const back = hint && (plan.data || plan.error) ? journey.returnTo
    : patientWorkspaceReturn(actor.role, patientId, state?.returnTo);
  return <PatientNavigation patient={patient} role={actor.role} state={{ ...journey, returnTo: back }} tab={current}>
    <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1} sx={{ mb: 1.5, overflowWrap: 'anywhere' }}>
      <Box sx={{ minWidth: 0, flex: '1 1 14rem' }}>
        {patient.name && <Typography fontWeight={600}>{text('当前患者：', 'Current patient: ')}{patient.name}</Typography>}
        {plan.loading && <Typography variant="body2" role="status">{text('正在核对方案…', 'Checking plan…')}</Typography>}
        {plan.data && <Typography variant="body2" color="text.secondary">
          {text('参考方案：', 'Reference plan: ')}{plan.data.name}
        </Typography>}
      </Box>
      {resume && <Button component={Link} to={resume} state={journey}>{text('返回康复方案', 'Return to plan')}</Button>}
      <Button component={Link} to={back} state={journey}>
        {current === 'assessment' ? text('返回患者工作区', 'Return to patient workspace') : text('返回该患者工作区', 'Return to patient workspace')}
      </Button>
    </Stack>
    {!!plan.error && <Alert severity="warning" action={<Button onClick={plan.reload}>{text('重试', 'Retry')}</Button>}>
      {text('原方案未核实，已切回患者范围。可从方案列表重新选择。', 'Plan not verified. Select a plan from this patient’s list.')}
    </Alert>}
  </PatientNavigation>;
}
