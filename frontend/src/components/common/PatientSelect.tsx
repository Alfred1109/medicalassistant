import { useEffect, useState } from 'react';
import { Autocomplete, TextField, type TextFieldProps } from '@mui/material';
import { usePatientDirectory } from '../../hooks/usePatientDirectory';
import { patientDomainErrorCopy } from '../../services/patientErrors';
import type { PatientOption } from '../../hooks/usePatientOptions';
import { useInterface } from '../../interface/InterfaceProvider';

const PAGE_SIZE = 20;

type Option = { patient: PatientOption } | { page: number; label: string };
type Props = Pick<TextFieldProps, 'label' | 'size' | 'sx' | 'fullWidth' | 'disabled' | 'required' | 'error'> & {
  role: string;
  actorId: string;
  showReference?: boolean;
  value?: PatientOption;
  onChange: (item: PatientOption | null) => void;
};

export default function PatientSelect({ role, actorId, value, onChange, sx, fullWidth, disabled, showReference, ...field }: Props) {
  const { text } = useInterface();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const searchChanged = input.trim() !== query;
  const { data, error, loading, reload } = usePatientDirectory(role, actorId, query, page, PAGE_SIZE, open && !searchChanged);

  useEffect(() => {
    if (!open || !searchChanged) return;
    const timer = window.setTimeout(() => {
      setQuery(input.trim());
      setPage(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [input, open, searchChanged]);

  const items: Option[] = (data?.patients ?? []).map(patient => ({ patient }));
  if (page > 0 && data && !searchChanged) items.unshift({ page: page - 1, label: text('上一页患者', 'Previous patients') });
  if (data?.hasMore) items.push({ page: page + 1, label: text('下一页患者', 'Next patients') });
  const selected = value ? { patient: value } : null;
  const includesSelected = value && data?.patients.some(patient => patient.id === value.id);
  const options = selected && !includesSelected ? [...items, selected] : items;
  const patientLabel = (patient: PatientOption) => showReference
    ? patient.name + ' · ' + text('档案尾号 ', 'Record ending ') + patient.id.slice(-6)
    : patient.name;

  return <Autocomplete<Option> open={open} onOpen={() => setOpen(true)} onClose={(_, reason) => {
    if (reason !== 'selectOption') {
      setOpen(false);
      setQuery('');
      setInput('');
      setPage(0);
    }
  }}
    openOnFocus autoHighlight options={options} filterOptions={() => items} value={selected}
    fullWidth={fullWidth} disabled={disabled} sx={sx} loading={loading || searchChanged}
    noOptionsText={error
      ? <button type="button" onMouseDown={event => event.preventDefault()} onClick={reload}>
        {patientDomainErrorCopy(error) ?? text('患者目录读取失败，重试', 'Patient search failed. Retry.')}
      </button>
      : text('没有找到可访问的患者', 'No matching patients in your directory')}
    loadingText={text('正在搜索患者…', 'Searching patients…')}
    getOptionLabel={option => 'patient' in option ? option.patient.name : option.label}
    isOptionEqualToValue={(a, b) => 'patient' in a && 'patient' in b && a.patient.id === b.patient.id}
    onInputChange={(_, next, reason) => {
      if (reason === 'input' || reason === 'clear') setInput(next);
    }}
    onChange={(_, option) => {
      if (option && 'page' in option) {
        setPage(option.page);
        return;
      }
      onChange(option?.patient ?? null);
      setOpen(false);
      setQuery('');
      setInput('');
      setPage(0);
    }}
    renderOption={(props, option) => 'patient' in option
      ? <li {...props} key={option.patient.id}>
          <span>{patientLabel(option.patient)}{option.patient.diagnosis ? ' · ' + option.patient.diagnosis : ''}</span>
        </li>
      : <li {...props} key={option.page}>{option.label} ›</li>}
    renderInput={params => <TextField {...params} {...field}
      placeholder={text('搜索姓名、患者编号或诊断', 'Search name, patient ID or diagnosis')}
      helperText={showReference && value ? text('档案尾号 ', 'Record ending ') + value.id.slice(-6) : undefined}
      inputProps={{ ...params.inputProps, maxLength: 100 }} />}
  />;
}
