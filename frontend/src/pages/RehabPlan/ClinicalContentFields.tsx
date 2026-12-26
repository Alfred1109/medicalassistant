import { Stack, TextField } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import type { FormContent } from '../../utils/rehabClinicalWorkbench';

export function ClinicalContentFields({ value, onChange, disabled = false, includePatientInstructions = true, lockStart = false }: {
  value: FormContent; onChange: (value: FormContent) => void; disabled?: boolean; includePatientInstructions?: boolean; lockStart?: boolean;
}) {
  const { label: uiLabel } = useInterface();
  // Do not round a saved instant when only the description changes.
  const step = (date: string) => /:\d{2}:\d{2}(?:\.\d+)?$/.test(date) ? '0.001' : '60';
  const field = (key: keyof FormContent, label: string, multiline = false, required = false) => <TextField
    key={key} label={uiLabel(label)} value={value[key]} disabled={disabled} required={required} fullWidth
    multiline={multiline} minRows={multiline ? 2 : undefined}
    inputProps={{ maxLength: key === 'name' ? 200 : key === 'goal' ? 2000 : key === 'frequency' ? 500 : 5000 }}
    onChange={event => onChange({ ...value, [key]: event.target.value })} />;
  return <Stack spacing={2}>
    {field('name', '方案名称', false, true)}{field('description', '方案说明', true, true)}
    {field('goal', '康复目标', true, true)}
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
      <TextField fullWidth label={uiLabel("开始时间")} type="datetime-local" required value={value.start_date} disabled={disabled || lockStart}
        InputLabelProps={{ shrink: true }} inputProps={{ step: step(value.start_date) }} onChange={event => onChange({ ...value, start_date: event.target.value })} />
      <TextField fullWidth label={uiLabel("结束时间（选填）")} type="datetime-local" value={value.end_date} disabled={disabled}
        InputLabelProps={{ shrink: true }} inputProps={{ step: step(value.end_date) }} onChange={event => onChange({ ...value, end_date: event.target.value })} />
    </Stack>
    {field('frequency', '总体安排（选填）')}{includePatientInstructions && field('patient_instructions', '患者注意事项（选填）', true)}
  </Stack>;
}
