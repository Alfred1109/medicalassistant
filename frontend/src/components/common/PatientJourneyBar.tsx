import { useCallback } from 'react';
import { Alert, Button, Paper, Stack, Typography } from '@mui/material';
import { Link, useLocation } from 'react-router-dom';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import type { PatientOption } from '../../hooks/usePatientOptions';
import { useInterface } from '../../interface/InterfaceProvider';
import { rehabClinicalWorkbench } from '../../services/rehabClinicalWorkbench';
import { careDestinations, careRouteState, patientWorkspaceReturn, planReturn, scopedPlanContext } from '../../utils/clinicalNavigation';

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
  const plan = useAsyncResource(read, !!planId);
  const journey = careRouteState(actor, patientId, state?.patientDirectory, state?.returnTo, plan.data ? hint : undefined);
  const to = careDestinations(actor.role, patientId, journey.planContext);
  const resume = planReturn(patientId, journey.planContext);
  // A return location restores the selected plan only in the workspace, never as visit evidence.
  const back = hint ? journey.returnTo : patientWorkspaceReturn(actor.role, patientId, state?.returnTo);
  return <Paper component="nav" aria-label={text('患者康复流程', 'Patient care steps')} variant="outlined"
    sx={{ p: 1.5, mb: 2, overflowWrap: 'anywhere' }}>
    <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" alignItems={{ md: 'center' }} gap={1}>
      <div>
        <Typography variant="subtitle1" fontWeight={700}>{text('当前患者：', 'Current patient: ')}{patient.name}</Typography>
        {plan.loading && <Typography variant="body2" role="status">{text('正在核对方案…', 'Checking plan…')}</Typography>}
        {plan.data && <Typography variant="body2" color="text.secondary">
          {text('参考方案：', 'Reference plan: ')}{plan.data.name}
        </Typography>}
      </div>
      <Stack direction="row" flexWrap="wrap" useFlexGap gap={0.5} sx={{ '& a': { minHeight: 40 } }}>
        <Button component={Link} to={back} state={journey}>
          {current === 'assessment' ? text('返回患者工作区', 'Return to patient workspace') : text('返回该患者工作区', 'Return to patient workspace')}
        </Button>
        {current === 'visits' && <Button component={Link} to={to.assessment} state={journey}>{text('ICF 评估', 'ICF assessment')}</Button>}
        {!plan.loading && <>
          <Button component={Link} to={resume || to.plan} state={journey} sx={{ bgcolor: 'action.hover' }}>
            {resume ? text('返回康复方案', 'Return to plan') : text('康复训练方案', 'Rehabilitation plans')}
          </Button>
          <Button component={Link} to={to.progress} state={journey}>{text('训练进度', 'Training progress')}</Button>
        </>}
        {current === 'assessment' && <Button component={Link} to={to.visits} state={journey}>{text('患者随访', 'Patient visits')}</Button>}
      </Stack>
    </Stack>
    {!!plan.error && <Alert severity="warning" action={<Button onClick={plan.reload}>{text('重试', 'Retry')}</Button>}>
      {text('原方案未核实，已切回患者范围。可从方案列表重新选择。', 'Plan not verified. Select a plan from this patient’s list.')}
    </Alert>}
    {plan.data && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
      {text('本页按患者显示记录，不自动关联参考方案。', 'Records are patient-wide and are not linked to this plan automatically.')}
    </Typography>}
  </Paper>;
}
