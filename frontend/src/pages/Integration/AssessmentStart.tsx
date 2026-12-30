import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, LinearProgress, Paper, Stack, Typography } from '@mui/material';
import { useNavigate } from 'react-router-dom';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useFormExit } from '../../hooks/useFormExit';
import { useInterface } from '../../interface/InterfaceProvider';
import { formIntegrationService as service, type AssessmentForm, type FillCandidatePatient } from '../../services/formIntegrationService';

function MedVaultEntry({ form }: { form?: AssessmentForm }) {
  const { text } = useInterface();
  const [enabled, setEnabled] = useState(false);
  const entry = useAsyncResource(useCallback((signal: AbortSignal) => service.assessmentEntry(form, signal), [form]), enabled);
  return <Stack spacing={1} alignItems="flex-start">
    <Button aria-expanded={enabled} onClick={() => setEnabled(!enabled)}>
      {text('患者尚未关联康复档案？', 'Patient not linked yet?')}
    </Button>
    {enabled && <>
      <Typography variant="body2">{text('在 MedVault 核对账号、项目和患者身份。表单支持基本信息时可办理入组，保存草稿也可能入组。提交后需另行核验档案，不会自动写入这里的评估记录。',
        'Check the MedVault account, project and patient. Forms with basic information may enroll a patient even on draft save. Verify the link separately. This does not add a local assessment.')}</Typography>
      {entry.loading && <LinearProgress sx={{ width:'100%' }} />}
      {!!entry.error && <Alert severity="warning" action={<Button onClick={entry.reload}>{text('重试','Retry')}</Button>}>
        {text('暂时无法核实入口，请检查项目授权和表单版本。','Check project access and form version.')}
      </Alert>}
      {entry.data && <Button component="a" variant="outlined" href={entry.data} target="_blank" rel="noopener noreferrer">
        {form ? text('在 MedVault 填表（新窗口）','Open MedVault in a new tab')
          : text('前往 MedVault 选表（新窗口）','Choose a form in MedVault (new tab)')}
      </Button>}
    </>}
  </Stack>;
}

const limit = 20;
export default function AssessmentStart({ base }: { base: string }) {
  const { text } = useInterface();
  const navigate = useNavigate();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [form, setForm] = useState<AssessmentForm>();
  const [patient, setPatient] = useState<FillCandidatePatient>();
  const [offset, setOffset] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const exit = useFormExit(false, saving, () => navigate(base));
  const list = useAsyncResource(useCallback(async (signal: AbortSignal) => {
    if (!form) {
      const page = await service.assessmentForms(offset, limit, signal);
      if (!Number.isSafeInteger(page.total) || !Array.isArray(page.forms) || page.forms.some(f => !['initial_assessment', 'reassessment'].includes(f.purpose)
        || !/^[a-f0-9]{24}$/.test(f.binding_id))) throw Error('Invalid assessment catalog');
      return page;
    }
    const page = await service.listFillCandidates(offset, limit, signal, undefined, form.binding_id);
    if (!Number.isSafeInteger(page.total) || !Array.isArray(page.patients) || page.patients.some(p => !p.patient_id || !Array.isArray(p.references)
      || p.references.some(r => r.project_id !== form.project_id || r.forms.length !== 1
        || r.forms[0].binding_id !== form.binding_id || r.forms[0].version !== form.version
        || r.forms[0].form_id !== form.form_id || r.forms[0].purpose !== form.purpose))) throw Error('Assessment changed');
    return page;
  }, [form, offset]));
  const choose = (next?: AssessmentForm) => {
    setPatient(undefined); setOffset(0); setError(''); setForm(next);
  };
  const reference = patient?.references.length === 1 ? patient.references[0] : undefined;
  const create = async () => {
    if (!patient || !form || !reference || saving) return;
    setSaving(true);
    try {
      const task = await service.createFillTask({
        patientId: patient.patient_id, remoteProjectId: reference.project_id,
        remoteCenterId: reference.center_id, remoteSubjectId: reference.subject_id,
        remoteQuestionnaireId: form.form_id, formBindingId: form.binding_id,
        formPurpose: form.purpose, allowedOrigin: window.location.origin,
      });
      if (!mounted.current) return;
      exit.markSaved();
      navigate(base + '/form-fill/' + encodeURIComponent(task.id), { state: { assessmentPatient: patient.patient_id, returnTo: base + '/form-fill' } });
    } catch {
      if (!mounted.current) return;
      setPatient(undefined);
      setError(text('未能确认创建结果。请先查看问卷任务，再核对患者关联和表单版本。', 'Check existing tasks, patient and form before retrying.'));
      list.reload();
    } finally { setSaving(false); }
  };
  const title = (f: AssessmentForm) => [f.title, f.purpose === 'initial_assessment' ? text('初评','Initial') : text('复评','Reassessment'),
    text('项目 ', 'Project ') + f.project_id, text('版本 ', 'Version ') + f.version].join(' · ');
  const name = (p: FillCandidatePatient) => (p.name || text('患者','Patient')) + text(' · 尾号 ', ' · ID ending ') + p.patient_id.slice(-4);
  const page = list.data;
  return <Stack spacing={2} sx={{ maxWidth:720, mx:'auto', overflowWrap:'anywhere' }}>
    <Typography component="h1" variant="h5">{text('开始评估','Start assessment')}</Typography>
    {form && <Stack direction="row" alignItems="center" justifyContent="space-between">
      <Typography>{title(form)}</Typography>
      <Button disabled={saving} sx={{ flexShrink:0 }} onClick={() => choose()}>{text('换表','Change form')}</Button>
    </Stack>}
    {error && <Alert severity="warning" action={<Button onClick={() => navigate(base + '/form-fill')}>{text('查看任务','Tasks')}</Button>}>{error}</Alert>}
    {patient && reference ? <Paper variant="outlined" sx={{ p:2 }}>
      <Typography variant="h6" component="h2">{text('确认评估对象','Confirm patient')}</Typography>
      <Typography>{name(patient)}</Typography>
      <Typography>{text('中心 ', 'Center ')}{reference.center_id} · {text('受试者 ', 'Subject ')}{reference.subject_id}</Typography>
      <Stack direction="row" mt={2} justifyContent="space-between">
        <Button disabled={saving} onClick={() => setPatient(undefined)}>{text('重新选人','Change patient')}</Button>
        <Button disabled={saving} variant="contained" onClick={create}>{text('确认并填写','Confirm and open')}</Button>
      </Stack>
    </Paper> : <>
      <Typography component="h2" variant="h6">{form ? text('选择已核验的患者','Select a verified patient') : text('选择评估表','Select an assessment form')}</Typography>
      {list.loading && <LinearProgress />}
      {!!list.error && <Alert severity="error" action={<Button onClick={list.reload}>{text('重试','Retry')}</Button>}>{text('暂时无法读取，请检查项目授权或重新选表。','Check access and try again.')}</Alert>}
      {page && !('forms' in page ? page.forms.length : page.patients.length) && <Alert severity="info">{text('暂无可用关联，请核对项目、表单和患者档案。','No eligible records. Check project, form and patient links.')}</Alert>}
      {page && 'forms' in page && page.forms.map(f => <Button key={f.binding_id} variant="outlined" sx={{ minHeight:48 }} onClick={() => choose(f)}>{title(f)}</Button>)}
      {page && 'patients' in page && page.patients.map(p => p.references.length === 1
        ? <Button key={p.patient_id} variant="outlined" sx={{ minHeight:48 }} onClick={() => setPatient(p)}>{name(p)} · {text('中心 ', 'Center ')}{p.references[0].center_id}</Button>
        : <Alert key={p.patient_id} severity="warning">{name(p)} · {text('档案关联不唯一，请人工核验。','Ambiguous record. Verify manually.')}</Alert>)}
      {page && (offset > 0 || page.total > limit) && <Stack direction="row" justifyContent="space-between">
        <Button disabled={!offset} onClick={() => setOffset(offset - limit)}>{text('上一页','Previous')}</Button>
        <Button disabled={offset + limit >= page.total} onClick={() => setOffset(offset + limit)}>{text('下一页','Next')}</Button>
      </Stack>}
      {!form && page && 'forms' in page && page.total === 0 && <MedVaultEntry />}
      {form && page && 'patients' in page && page.patients.length > 0 && <MedVaultEntry key={form.binding_id} form={form} />}
    </>}
  </Stack>;
}
