import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { Alert, Box, Button, Container, LinearProgress, Paper, Stack, TextField, Typography } from '@mui/material';
import { Save } from '@mui/icons-material';
import type { RootState } from '../../store';
import PatientSelect from '../../components/common/PatientSelect';
import { usePageBack } from '../../components/Layout/useWorkspaceHistory';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useFormExit } from '../../hooks/useFormExit';
import type { PatientOption } from '../../hooks/usePatientOptions';
import { useInterface } from '../../interface/InterfaceProvider';
import { rehabClinicalWorkbench as api, type ClinicalPlan } from '../../services/rehabClinicalWorkbench';
import { contentForm, contentPayload, emptyContent, workbenchError } from '../../utils/rehabClinicalWorkbench';
import { ClinicalContentFields } from './ClinicalContentFields';
import { PlanPatient } from './PlanPatient';

const list = '/app/rehab-plans';

export default function RehabPlanForm() {
  const actor = useSelector((s: RootState) => s.auth.user);
  const { id } = useParams();
  const { search, state } = useLocation();
  const { label } = useInterface();
  const load = useCallback(async (signal: AbortSignal) => {
    const { data } = await api.get(id!, signal);
    if (data?._id !== id || !data?.patient_id) throw new Error('方案归属异常');
    return data;
  }, [id, actor?.id, actor?.role]);
  const { data, loading, error, reload } = useAsyncResource(load, Boolean(id && actor));
  if (!actor || loading) return <LinearProgress />;
  if (error) return <Alert severity="error" action={<Button onClick={reload}>{label('重试')}</Button>}>
    {workbenchError(error, '无法核对方案和患者，请重新读取。')}</Alert>;
  if (actor.role === 'doctor' || actor.role === 'health_manager') {
    const params = new URLSearchParams(search);
    if (data) {
      params.set('patientId', data.patient_id);
      params.set('planId', data._id);
      params.delete('create');
    } else params.set('create', '1');
    return <Navigate to={list + '?' + params} state={state} replace />;
  }
  if (actor.role !== 'admin') return <Navigate to={list} replace />;
  if (data?.completion) return <Alert severity="info">{label('方案已结案，不能再编辑。')}</Alert>;
  return <BaseForm key={actor.id + ':' + (id || 'new')} actorId={actor.id} plan={data} />;
}

function BaseForm({ actorId, plan }: { actorId: string; plan: ClinicalPlan | null }) {
  const { label, text } = useInterface();
  const { state } = useLocation();
  const navigate = useNavigate();
  const { returnTo } = usePageBack();
  const [patient, setPatient] = useState<PatientOption>();
  const [form, setForm] = useState(() => plan ? contentForm(plan) : emptyContent());
  const [condition, setCondition] = useState(plan?.condition || '');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState('');
  const exit = useFormExit(dirty && !uncertain, busy, () => {});
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || uncertain) return;
    const patientId = plan?.patient_id || patient?.id;
    if (!patientId) { setError(label('请从目录选择患者。')); return; }
    let payload;
    try { payload = contentPayload(form); }
    catch (failure) { setError(label((failure as Error).message)); return; }
    setBusy(true);
    setError('');
    try {
      const { data } = plan ? await api.updateBase(plan, payload, condition.trim())
        : await api.create(patientId, payload, condition.trim());
      if (!alive.current) return;
      if (!data?._id || data.patient_id !== patientId || (plan ? data._id !== plan._id : data.status !== 'draft')) {
        throw new Error('方案回执不匹配');
      }
      exit.markSaved();
      navigate(list + '/' + encodeURIComponent(data._id), { replace: true, state });
    } catch (failure) {
      if (!alive.current) return;
      const status = (failure as {response?: {status?: number}})?.response?.status;
      if (!status || status >= 500) {
        setUncertain(true);
        setError(label('保存结果未确认，请先核对方案列表，避免重复提交。'));
      } else setError(workbenchError(failure, '保存失败，请核对填写内容。'));
    } finally { if (alive.current) setBusy(false); }
  };
  const disabled = busy || uncertain;
  return <Container maxWidth={false} sx={{ ml: 0, width: 'min(100%, 52rem)' }}>
    <Stack spacing={2}>
      <WorkspaceHeading mb={0} title={plan ? text('编辑方案资料','Edit plan details') : text('新建方案草稿','Create plan draft')} />
      {plan && (plan.active_draft_version_id || plan.published_version_id || plan.has_publication_history) &&
        <Alert severity="info">{label('仅修改基础资料，不改变医护草稿或已发布版本。')}</Alert>}
      <Paper component="form" onSubmit={submit} noValidate variant="outlined" sx={{ p: { xs: 2, sm: 3 } }}>
        <Stack spacing={2}>
          <Box component="section" aria-labelledby="plan-recipient-heading">
            <Stack spacing={2}>
              <Typography component="h2" variant="h6" id="plan-recipient-heading">{text('患者与康复需求', 'Patient and rehabilitation needs')}</Typography>
              {plan ? <PlanPatient actorId={actorId} patientId={plan.patient_id} /> :
                <PatientSelect role="admin" actorId={actorId} value={patient} required fullWidth showReference
                  disabled={disabled} label={label('患者')} onChange={value => { setPatient(value ?? undefined); setDirty(true); }} />}
              <TextField label={label('病症/康复需求')} value={condition} disabled={disabled}
                onChange={e => { setCondition(e.target.value); setDirty(true); }} />
            </Stack>
          </Box>
          <Box component="section" aria-labelledby="plan-content-heading">
            <Stack spacing={2}>
              <Typography component="h2" variant="h6" id="plan-content-heading">{text('方案目标与安排', 'Plan goals and schedule')}</Typography>
              <ClinicalContentFields value={form} disabled={disabled} lockStart={!!plan} includePatientInstructions={false}
                onChange={next => { setForm(next); setDirty(true); }} />
            </Stack>
          </Box>
          {error && <Alert severity={uncertain ? 'warning' : 'error'}>{error}</Alert>}
          <Stack direction="row" justifyContent="flex-end">
            {uncertain ? <Button onClick={() => returnTo(state?.returnTo?.split('?')[0] === list ? state.returnTo : list)}>{label('核对方案列表')}</Button>
              : <Button type="submit" variant="contained" startIcon={<Save />} disabled={busy || (!!plan && !dirty)}>
                {busy ? label('保存中…') : plan ? label('保存修改') : label('保存草稿')}
              </Button>}
          </Stack>
        </Stack>
      </Paper>
    </Stack>
    {exit.prompt}
  </Container>;
}
