import { useInterface } from '../../interface/InterfaceProvider';
import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, TextField, Typography } from '@mui/material';
import { formIntegrationService, type FillCandidatePatient, type FillCandidateReference, type FillCandidateForm, type PatientSelfTask } from '../../services/formIntegrationService';

const PAGE_SIZE = 100;
const PURPOSE: Record<string, string> = { initial_assessment: '初评', followup: '随访', reassessment: '复评' };

export default function PatientSelfTaskCreateDialog({ open, patientId, planId, onClose, onCreated }: {
  open: boolean; patientId: string; planId: string; onClose: () => void; onCreated: (task: PatientSelfTask) => void;
}) {
  const { label: uiLabel } = useInterface();
  const [patient, setPatient] = useState<FillCandidatePatient | null>(null);
  const [referenceIndex, setReferenceIndex] = useState('');
  const [formId, setFormId] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !patientId) return;
    const controller = new AbortController();
    setPatient(null); setReferenceIndex(''); setFormId(''); setLoading(true); setError('');
    void (async () => {
      try {
        const page = await formIntegrationService.listFillCandidates(0, PAGE_SIZE, controller.signal, patientId);
        const found = page.patients.find(item => item.patient_id === patientId);
        if (found) { if (!controller.signal.aborted) setPatient(found); return; }
        if (!controller.signal.aborted) setError('当前患者没有可用的已核实问卷来源，请检查患者关联和授权。');
      } catch {
        if (!controller.signal.aborted) setError('无法读取当前患者的已核实问卷来源，请重试。');
      } finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [open, patientId]);

  const reference: FillCandidateReference | undefined = referenceIndex === '' ? undefined : patient?.references[Number(referenceIndex)];
  const form: FillCandidateForm | undefined = reference?.forms.find(item => item.binding_id === formId);
  const close = () => { if (!saving) onClose(); };
  const create = async () => {
    if (!patient || !reference || !form || saving) return;
    setSaving(true); setError('');
    try {
      const task = await formIntegrationService.createPatientSelfTask({
        patientId: patient.patient_id,
        rehabPlanId: planId,
        remoteProjectId: reference.project_id,
        remoteCenterId: reference.center_id,
        remoteSubjectId: reference.subject_id,
        remoteQuestionnaireId: form.form_id,
        formBindingId: form.binding_id,
        formPurpose: form.purpose,
        allowedOrigin: window.location.origin,
      });
      onCreated(task);
    } catch (failure) {
      const detail = (failure as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
      setError(typeof detail === 'string' ? detail : '创建患者自填问卷任务失败，请检查身份委托、患者归属和问卷授权。');
    } finally { setSaving(false); }
  };

  return <Dialog open={open} onClose={close} fullWidth maxWidth="sm">
    <DialogTitle>{uiLabel("为当前患者新建自填问卷任务")}</DialogTitle>
    <DialogContent>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        {uiLabel("患者固定为当前康复方案患者。问卷只显示来源端已核实且当前可分配的候选项。")}{' '}</Typography>
      <Alert severity="info" sx={{ mb: 2 }}>{uiLabel("问卷先加入当前方案草稿。发布方案后，患者才能在方案和问卷待办中看到。")}</Alert>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {loading ? <Box display="flex" justifyContent="center"><CircularProgress size={28} /></Box> : <>
        {patient && <>
          <Typography variant="body2">{uiLabel("患者：")}{patient.name || patient.patient_id}</Typography>
          <TextField select fullWidth margin="normal" label={uiLabel("已核实问卷来源")} value={referenceIndex} disabled={saving}
            onChange={event => { setReferenceIndex(event.target.value); setFormId(''); }}>
            {patient.references.map((item, index) => <MenuItem key={`${item.project_id}-${item.center_id}-${item.subject_id}`} value={String(index)}>
              {uiLabel("项目")}{' '}{item.project_id} {uiLabel("· 中心")}{' '}{item.center_id} {uiLabel("· 受试者")}{' '}{item.subject_id}
            </MenuItem>)}
          </TextField>
          <TextField select fullWidth margin="normal" label={uiLabel("选择问卷")} value={formId} disabled={saving || !reference}
            onChange={event => setFormId(event.target.value)}>
            {(reference?.forms || []).map(item => <MenuItem key={item.binding_id} value={item.binding_id}>
              {item.title} · {PURPOSE[item.purpose] || item.purpose} {uiLabel("· 版本")}{' '}{item.version}
            </MenuItem>)}
          </TextField>
          {reference && !reference.forms.length && <Alert severity="info">{uiLabel("该来源暂无已审核并可分配的问卷。")}</Alert>}
        </>}
      </>}
    </DialogContent>
    <DialogActions><Button disabled={saving} onClick={close}>{uiLabel("取消")}</Button>
      <Button variant="contained" disabled={!form || loading || saving} onClick={() => void create()}>
        {saving ? uiLabel("创建中…") : uiLabel("创建并加入方案")}
      </Button>
    </DialogActions>
  </Dialog>;
}
