import { useEffect, useState } from 'react';
import { Alert, Button, Checkbox, FormControlLabel, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import { rehabClinicalWorkbench as api, type GenerationBasisPreview, type GenerationCategory,
  type SignedDraftRule } from '../../services/rehabClinicalWorkbench';
import { interventionLabels, workbenchError } from '../../utils/rehabClinicalWorkbench';

const PAGE_SIZE = 20;
const categories: GenerationCategory[] = ['diet', 'exercise', 'medication', 'psychology'];
const empty = { question_id: '', equals: '', clinical_reference: '', category: 'diet' as GenerationCategory,
  name: '', description: '', confirmed: false };

export default function ReviewedDraftRules({ basis, disabled }: { basis: GenerationBasisPreview; disabled: boolean }) {
  const { label } = useInterface();
  const [rules, setRules] = useState<SignedDraftRule[]>([]);
  const [skip, setSkip] = useState(0);
  const [total, setTotal] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [form, setForm] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const scope = basis.matching_definition;
  const update = <K extends keyof typeof empty>(key: K, value: typeof empty[K]) =>
    setForm(current => ({ ...current, [key]: value }));

  useEffect(() => {
    const controller = new AbortController();
    api.generationRules(skip, PAGE_SIZE, controller.signal).then(({ data }) => {
      if (controller.signal.aborted) return;
      setRules(data.items);
      setTotal(data.total);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(workbenchError(failure, '签认规则读取失败。'));
    });
    return () => controller.abort();
  }, [skip, refresh]);

  const mutate = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await action();
      setSkip(0);
      setRefresh(value => value + 1);
    } catch (failure) {
      setError(workbenchError(failure, '签认规则操作未完成，请重试。'));
    } finally {
      setBusy(false);
    }
  };

  const signRule = () => mutate(async () => {
    if (!scope || !form.confirmed) return;
    await api.signGenerationRule({
      source: basis.basis.source, definition_sha256: scope.sha256, question_id: form.question_id,
      equals: form.equals.trim(), clinical_reference: form.clinical_reference.trim(),
      item: { intervention_type: form.category, name: form.name.trim(), description: form.description.trim() },
      confirmed: true,
    });
    setForm(empty);
  });

  const controlsDisabled = busy || disabled;
  return <Paper variant="outlined" sx={{ p: 2 }}>
    <Stack spacing={1.5}>
      <Typography variant="subtitle1">{label('我的临床签认规则')}</Typography>
      <Typography variant="body2" color="text.secondary">
        {label('从正式临床依据录入一条候选。规则按当前问卷定义、题目编号与已审阅答卷的文本值精确匹配。')}
      </Typography>
      {error && <Alert severity="error">{error}</Alert>}
      {scope?.questions.length ? <>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5}>
          <TextField fullWidth select label={label('已审阅题目编号')} value={form.question_id} disabled={controlsDisabled}
            onChange={event => update('question_id', event.target.value)}>
            {scope.questions.map(id => <MenuItem key={id} value={id}>{id}</MenuItem>)}
          </TextField>
          <TextField fullWidth label={label('需匹配的文本值')} value={form.equals} disabled={controlsDisabled}
            inputProps={{ maxLength: 300 }} onChange={event => update('equals', event.target.value)} />
          <TextField fullWidth select label={label('干预类别')} value={form.category} disabled={controlsDisabled}
            onChange={event => update('category', event.target.value as GenerationCategory)}>
            {categories.map(category => <MenuItem key={category} value={category}>{label(interventionLabels[category])}</MenuItem>)}
          </TextField>
        </Stack>
        <TextField fullWidth label={label('已批准的临床依据及版本')} value={form.clinical_reference} disabled={controlsDisabled}
          inputProps={{ maxLength: 500 }} onChange={event => update('clinical_reference', event.target.value)} />
        <TextField fullWidth label={label('候选名称')} value={form.name} disabled={controlsDisabled}
          inputProps={{ maxLength: 200 }} onChange={event => update('name', event.target.value)} />
        <TextField fullWidth multiline minRows={2} label={label('已核实的候选内容')} value={form.description} disabled={controlsDisabled}
          inputProps={{ maxLength: 5000 }} onChange={event => update('description', event.target.value)} />
        <FormControlLabel label={label('我已核实临床依据、适用条件及候选内容，确认签认规则')}
          control={<Checkbox checked={form.confirmed} disabled={controlsDisabled}
            onChange={event => update('confirmed', event.target.checked)} />} />
        <Button sx={{ alignSelf: 'flex-start' }} variant="outlined" disabled={controlsDisabled || !form.confirmed
            || !form.question_id || !form.equals.trim() || !form.clinical_reference.trim() || !form.name.trim() || !form.description.trim()}
          onClick={signRule}>{label('签认规则')}</Button>
      </> : <Alert severity="info">{label('这份随访没有可匹配的已审核文本答案及问卷定义。')}</Alert>}
      {rules.map(rule => <Stack key={rule.id} direction="row" gap={1} alignItems="center" justifyContent="space-between">
        <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
          {label(interventionLabels[rule.item.intervention_type])} · {rule.item.name} · {rule.clinical_reference}
        </Typography>
        <Button size="small" disabled={controlsDisabled} color="warning"
          onClick={() => mutate(() => api.retireGenerationRule(rule.id))}>{label('停用')}</Button>
      </Stack>)}
      {total > PAGE_SIZE && <Stack direction="row" gap={1}>
        <Button disabled={controlsDisabled || skip === 0} onClick={() => setSkip(value => value - PAGE_SIZE)}>{label('上一页')}</Button>
        <Button disabled={controlsDisabled || skip + PAGE_SIZE >= total} onClick={() => setSkip(value => value + PAGE_SIZE)}>{label('下一页')}</Button>
      </Stack>}
    </Stack>
  </Paper>;
}
