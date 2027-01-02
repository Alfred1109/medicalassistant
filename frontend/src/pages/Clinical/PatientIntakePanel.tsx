import ReportUpload from './ReportUpload';
import SectionDisclosure from '../../components/common/SectionDisclosure';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Alert, Box, Button, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel,
  MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import AssignmentIndOutlined from '@mui/icons-material/AssignmentIndOutlined';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import httpClient from '../../services/httpClient';
import { patientDomainErrorCopy } from '../../services/patientErrors';
import { formatAppDate } from '../../utils/dateTime';
import { useFormExit } from '../../hooks/useFormExit';
import { useDraftExitGuard } from '../../components/Layout/DraftExitGuard';

const KIDNEY_TYPES = {
  non_dialysis: ['慢性肾病（未透析）', 'CKD without dialysis'],
  hemodialysis: ['血液透析', 'Hemodialysis'],
  peritoneal_dialysis: ['腹膜透析', 'Peritoneal dialysis'],
  transplant: ['肾移植', 'Kidney transplant'],
  unsure: ['不确定', 'Not sure'],
} as const;
type KidneyType = keyof typeof KIDNEY_TYPES;
type Decision = 'approved' | 'returned';
type Proposal = { kidney_type: KidneyType | ''; treatment: string; access: string; concerns: string; goal: string; report_ids: string[] };
type Revision = { revision: number; proposal: Proposal; submitted_at: string; review: { decision: Decision; note: string; reviewed_at: string } | null };
type Intake = Revision & { status: 'pending' | Decision; history: Revision[] };
type Report = { id: string; filename: string; report_date: string };
const EMPTY: Proposal = { kidney_type: '', treatment: '', access: '', concerns: '', goal: '', report_ids: [] };

export default function PatientIntakePanel({ patientId, role }: { patientId: string; role: string }) {
  const { text } = useInterface();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const path = '/clinical/patients/' + encodeURIComponent(patientId);
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<Proposal>(EMPTY);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const saving = submitting || uploading;
  const [receipt, setReceipt] = useState('');
  const baseline = useRef('');
  const handledIntake = useRef(false);
  const panel = useRef<HTMLElement>(null);
  const { data: record, loading, error: loadError, reload } = useAsyncResource(useCallback(async signal => {
    const { data } = await httpClient.get<Intake | null>(path + '/intake', { signal });
    if (data !== null && (!data.proposal || !Array.isArray(data.history))) throw new Error('Invalid intake response');
    return data;
  }, [path]));
  const openIntake = () => {
    const initial = record?.proposal || EMPTY;
    baseline.current = JSON.stringify(initial);
    setDraft(initial); setError(''); setStep(1);
  };
  useEffect(() => {
    if (searchParams.get('action') !== 'intake') { handledIntake.current = false; return; }
    if (handledIntake.current || loading || step) return;
    if (role === 'doctor' || role === 'health_manager') {
      handledIntake.current = true;
      const next = new URLSearchParams(searchParams);
      next.delete('action');
      setSearchParams(next, { replace: true, state: location.state });
      panel.current?.focus({ preventScroll: true });
      panel.current?.scrollIntoView({ block: 'center' });
      return;
    }
    if (role !== 'patient' || loadError) return;
    handledIntake.current = true;
    const next = new URLSearchParams(searchParams);
    next.delete('tab');
    next.delete('action');
    setSearchParams(next, { replace: true, state: location.state });
    if (!record || record.status === 'returned') openIntake();
  }, [searchParams, setSearchParams, location.state, role, loading, loadError, step, record]);
  const dirty = step > 0 && baseline.current !== JSON.stringify(draft);
  const exit = useFormExit(dirty, step > 0 && saving, () => setStep(0));
  useDraftExitGuard(dirty || (step > 0 && saving), exit.requestChange);
  const reports = useAsyncResource(useCallback(async signal => {
    const { data } = await httpClient.get<{ reports: Report[] }>(path + '/reports', { signal });
    return data.reports;
  }, [path]), role === 'patient' && step > 0 || Boolean(record?.proposal.report_ids.length));
  // A successful upload remains removable even if re-reading the list fails.
  const [uploaded, setUploaded] = useState<Report[]>([]);
  const choices = new Map([...uploaded, ...(reports.data ?? [])].map(report => [report.id, report]));
  draft.report_ids.forEach((id, index) => {
    if (!choices.has(id)) choices.set(id, {id, filename:text('已关联报告','Linked report') + ' ' + (index + 1), report_date:''});
  });
  const reportLink = (id: string) => {
    const query = new URLSearchParams(location.search);
    query.set('tab', 'reports');
    query.set('reportId', id);
    return <Button key={id} size="small" component={Link} to={{ pathname: location.pathname, search: query.toString() }}
      state={location.state}>{reports.data?.find(report => report.id === id)?.filename || id}</Button>;
  };
  const statusLabel = (status: Intake['status']) => status === 'pending'
    ? text('待医生核对', 'Awaiting doctor review')
    : status === 'approved' ? text('医生已确认', 'Confirmed by a doctor') : text('退回补充', 'Returned for updates');
  const typeLabel = (value: Proposal['kidney_type']) => value ? text(KIDNEY_TYPES[value][0], KIDNEY_TYPES[value][1]) : '';
  const change = (key: 'treatment' | 'access' | 'concerns' | 'goal') => (event: React.ChangeEvent<HTMLInputElement>) =>
    setDraft(current => ({ ...current, [key]: event.target.value }));
  const showProposal = (proposal: Proposal) => {
    const items = [
      [text('肾病情况', 'Kidney condition'), typeLabel(proposal.kidney_type)],
      proposal.treatment ? [text('治疗情况', 'Treatment'), proposal.treatment] : null,
      proposal.access ? [text('治疗通路', 'Access'), proposal.access] : null,
      [text('当前问题', 'Current concerns'), proposal.concerns],
      [text('康复目标', 'Rehabilitation goal'), proposal.goal],
    ].filter((entry): entry is [string, string] => Boolean(entry));
    return (
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 1.25 }}>
        {items.map(([label, value], idx) => (
          <Box key={label} sx={{
            p: 1.5, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover',
            gridColumn: idx >= items.length - 2 ? { sm: '1 / -1' } : undefined,
          }}>
            <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 0.25 }}>{label}</Typography>
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.6 }}>{value}</Typography>
          </Box>
        ))}
      </Box>
    );
  };
  const send = async (decision?: Decision) => {
    setSaving(true);
    setError('');
    setReceipt('');
    try {
      const { data } = await httpClient.post<Intake>(path + '/intake' + (decision ? '/review' : ''), decision
        ? { expected_revision: record?.revision, decision, note: note.trim() }
        : { expected_revision: record?.revision ?? 0, ...draft });
      const expectedStatus = decision || 'pending';
      if (data?.status !== expectedStatus || data.revision !== (record?.revision ?? 0) + 1) {
        throw new Error('Intake receipt could not be verified');
      }
      window.dispatchEvent(new Event("intake-updated"));
      setStep(0);
      setNote('');
      setReceipt(statusLabel(expectedStatus));
      reload();
    } catch (failure) {
      const detail = (failure as { response?: { data?: { detail?: { message?: string } } } }).response?.data?.detail;
      setError(patientDomainErrorCopy(failure) || detail?.message || text('提交结果未确认，请刷新后核对。', 'Submission is unconfirmed. Refresh to check the result.'));
    } finally {
      setSaving(false);
    }
  };

  const statusColor = (status: Intake['status']) => status === 'approved' ? 'success' : status === 'returned' ? 'error' : 'warning';
  const intakeSteps = [
    text('已提交', 'Submitted'),
    text('医生核对', 'Doctor review'),
    text('已确认', 'Confirmed'),
  ];
  const activeStep = !record ? -1 : record.status === 'approved' ? 2 : 1;

  return <Paper ref={panel} id="patient-intake" tabIndex={-1} component="section" aria-label={text('肾病入组资料', 'Kidney care intake')} elevation={0} sx={{ p: { xs: 2, sm: 2.5 }, borderRadius: 'var(--radius-panel)', bgcolor: 'var(--rehab-surface-lowest)', boxShadow: '0 1px 2px color-mix(in srgb, var(--rehab-ink) 4%, transparent), 0 4px 14px color-mix(in srgb, var(--rehab-ink) 3%, transparent)' }}>
    <Stack spacing={2}>
      <Stack direction="row" spacing={1.25} alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1}>
        <Stack direction="row" spacing={1.25} alignItems="center">
          <Box sx={{ width: 38, height: 38, borderRadius: 'var(--radius-control)', display: 'grid', placeItems: 'center', bgcolor: 'rgba(56, 189, 248, 0.14)', color: '#38bdf8', flexShrink: 0 }}>
            <AssignmentIndOutlined fontSize="small" />
          </Box>
          <Box>
            <Typography component="h2" variant="subtitle1" fontWeight={700} sx={{ lineHeight: 1.25 }}>{text('肾病入组资料', 'Kidney care intake')}</Typography>
            {record && (
              <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                {formatAppDate(record.submitted_at, 'minute', { assumeUtc: true })}
              </Typography>
            )}
          </Box>
        </Stack>
        {record && <Chip size="small" color={statusColor(record.status)} label={statusLabel(record.status)} sx={{ fontWeight: 700 }} />}
      </Stack>
      {record && record.status !== 'returned' && (
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 1 }}>
          {intakeSteps.map((label, idx) => {
            const done = idx <= activeStep;
            return (
              <Stack key={label} spacing={0.5} alignItems="center">
                <Box sx={{ width: '100%', height: 4, borderRadius: 'var(--radius-pill)', bgcolor: done ? (record.status === 'approved' ? 'success.main' : 'primary.main') : 'var(--rehab-surface-highest)' }} />
                <Typography variant="caption" fontWeight={done ? 700 : 400} color={done ? 'text.primary' : 'text.secondary'}>{label}</Typography>
              </Stack>
            );
          })}
        </Box>
      )}
      {loading && <Typography role="status" variant="body2" color="text.secondary">{text('正在读取入组资料…', 'Loading intake…')}</Typography>}
      {Boolean(loadError) && <Alert severity="warning" action={<Button onClick={reload}>{text('重试', 'Retry')}</Button>}>
        {patientDomainErrorCopy(loadError) || text('暂时无法读取入组资料。', 'Could not load intake.')}
      </Alert>}
      {receipt && <Alert severity="success">{receipt}</Alert>}
      {!loading && !loadError && !record && <Typography variant="body2" color="text.secondary">{text('尚未提交入组资料。', 'No intake on record.')}</Typography>}
      {record && <>
        {showProposal(record.proposal)}
        {!!record.proposal.report_ids.length && <Stack direction="row" alignItems="center" flexWrap="wrap" spacing={1}>
          <Typography variant="body2" color="text.secondary">{text('关联报告', 'Linked reports')}</Typography>{record.proposal.report_ids.map(reportLink)}
        </Stack>}
        {record.review && (
          <Box sx={{ p: 1.5, borderRadius: 'var(--radius-inset)', borderLeft: 3, borderColor: record.status === 'approved' ? 'success.main' : 'warning.main', bgcolor: 'action.hover' }}>
            <Typography variant="caption" color="text.secondary" display="block">{text('医生意见', 'Doctor note')}</Typography>
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', mt: 0.25 }}>{record.review.note}</Typography>
          </Box>
        )}
        {!!record.history.length && <SectionDisclosure title={text('查看历次提交', 'View prior submissions')}>
          {record.history.map(version => <Stack spacing={0.5} key={version.revision} sx={{ '& + &': { mt: 1.5, pt: 1.5, borderTop: 1, borderColor: 'divider' } }}>
            <Typography fontWeight={600}>{formatAppDate(version.submitted_at, 'minute', { assumeUtc: true })}</Typography>
            {showProposal(version.proposal)}
            {version.review && <Typography variant="body2">{text('医生意见', 'Doctor note')} · {version.review.note}</Typography>}
          </Stack>)}
        </SectionDisclosure>}
        {role === 'doctor' && record.status === 'pending' && <>
          <TextField label={text('核对说明', 'Review note')} value={note} multiline required inputProps={{ maxLength: 1000 }}
            onChange={event => setNote(event.target.value)} disabled={saving} />
          <Stack direction="row" spacing={1}>
            <Button variant="contained" disabled={saving || !note.trim()} onClick={() => void send('approved')}>{text('确认入组资料', 'Confirm intake')}</Button>
            <Button disabled={saving || !note.trim()} onClick={() => void send('returned')}>{text('退回补充', 'Return for updates')}</Button>
          </Stack>
        </>}
      </>}
      {role === 'patient' && !loading && !loadError && (!record || record.status === 'returned') && (
        <Button variant="outlined" sx={{ alignSelf: 'flex-start' }}
          onClick={openIntake}>
          {record ? text('补充并重新提交', 'Update and resubmit') : text('填写入组资料', 'Start intake')}
        </Button>
      )}
      {error && !step && <Alert severity="warning" action={<Button onClick={() => { setError(''); reload(); }}>{text('刷新', 'Refresh')}</Button>}>{error}</Alert>}
    </Stack>
    <Dialog open={step > 0} fullWidth maxWidth="sm" onClose={exit.requestClose}>
      <DialogTitle>{step === 1 ? text('治疗情况与报告', 'Treatment and reports') : text('当前问题与目标', 'Concerns and rehabilitation goal')}</DialogTitle>
      <DialogContent><Stack spacing={2} sx={{ pt: 1 }}>
        {step === 1 ? <>
          <TextField select required label={text('肾病情况', 'Kidney condition')} value={draft.kidney_type}
            onChange={event => setDraft({ ...draft, kidney_type: event.target.value as KidneyType })}>
            {Object.entries(KIDNEY_TYPES).map(([value, labels]) => <MenuItem key={value} value={value}>{text(labels[0], labels[1])}</MenuItem>)}
          </TextField>
          <TextField label={text('治疗情况（可选）', 'Treatment (optional)')} value={draft.treatment}
            onChange={change('treatment')} inputProps={{ maxLength: 500 }} />
          <TextField label={text('治疗通路（可选）', 'Access (optional)')} value={draft.access}
            onChange={change('access')} inputProps={{ maxLength: 500 }} />
          <Typography variant="body2">{text('关联本人已上传的检查报告（可选，最多 6 份）', 'Link up to six uploaded reports (optional)')}</Typography>
          <SectionDisclosure title={text('上传新的检查报告', 'Upload a new test report')}>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{text('上传后会自动勾选。即使取消入组，报告也会保存在健康档案中。', 'Reports are selected automatically and stay in your records even if you cancel intake.')}</Typography>
            <ReportUpload patientId={patientId} onBusy={setUploading} disabled={draft.report_ids.length >= 6}
              onUploaded={report => {
                const { id } = report;
                setUploaded([...Array.from(choices.values()).filter(item => item.id !== id && draft.report_ids.includes(item.id)), report]);
                setDraft(current => current.report_ids.includes(id) ? current : { ...current, report_ids: [...current.report_ids, id] });
                reports.reload();
              }} />
          </SectionDisclosure>
          {reports.loading && <Typography variant="body2">{text('正在读取报告…', 'Loading reports…')}</Typography>}
          {Boolean(reports.error) && <Alert severity="warning" action={<Button onClick={reports.reload}>{text('重试','Retry')}</Button>}>{text('报告暂时无法读取，可以先填写资料。', 'Reports are unavailable. Intake can still be completed.')}</Alert>}
          {Array.from(choices.values()).map(report => <FormControlLabel key={report.id}
            sx={{overflowWrap:'anywhere'}} label={[report.filename, report.report_date].filter(Boolean).join(' · ')}
            control={<Checkbox checked={draft.report_ids.includes(report.id)}
              disabled={saving || (draft.report_ids.length >= 6 && !draft.report_ids.includes(report.id))}
              onChange={(_, checked) => setDraft(current => ({ ...current, report_ids: checked
                ? [...current.report_ids, report.id] : current.report_ids.filter(id => id !== report.id) }))} />} />)}
        </> : <>
          <TextField label={text('当前问题', 'Current concerns')} required multiline value={draft.concerns} onChange={change('concerns')}
            inputProps={{ maxLength: 1000 }} disabled={saving} />
          <TextField label={text('康复目标', 'Rehabilitation goal')} required multiline value={draft.goal} onChange={change('goal')}
            inputProps={{ maxLength: 1000 }} disabled={saving} />
        </>}
        {error && <Alert severity="warning">{error}</Alert>}
      </Stack></DialogContent>
      <DialogActions>
        <Button disabled={saving} onClick={exit.requestClose}>{text('取消', 'Cancel')}</Button>
        {step === 1 ? <Button variant="contained" disabled={saving || !draft.kidney_type} onClick={() => setStep(2)}>{text('下一步', 'Next')}</Button>
          : <>
            <Button disabled={saving} onClick={() => setStep(1)}>{text('上一步', 'Back')}</Button>
            <Button variant="contained" disabled={saving || !draft.concerns.trim() || !draft.goal.trim()}
              onClick={() => void send()}>{text('提交医生核对', 'Submit for doctor review')}</Button>
          </>}
      </DialogActions>
    </Dialog>
    {exit.prompt}
  </Paper>;
}
