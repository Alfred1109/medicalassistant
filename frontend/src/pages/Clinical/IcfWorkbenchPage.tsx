import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import PreparationReturn from '../../components/common/PreparationReturn';
import PatientDirectoryStart from '../../components/common/PatientDirectoryStart';
// ICF 工作台（T71）：ICF 结构化评估、指标自动预警、正式报告查看/审核/导出。
// 临床口径说明：类目字典、指标阈值与判定结论均为后端可配置默认值，
// 统一标注「待临床确认，可后台维护」；页面不做本地临床判定。
import React, { useCallback, useEffect, useState } from 'react';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import {
  Alert, Box, Button, Chip, Divider, FormControlLabel, MenuItem, Paper,
  Stack, Switch, Tab, Tabs, TextField, Typography,
} from '@mui/material';
import { useSelector } from 'react-redux';
import { useSearchParams } from 'react-router-dom';
import type { RootState } from '../../store';
import { useScopedPatientOption } from '../../hooks/usePatientOptions';
import PatientSelect from '../../components/common/PatientSelect';
import {
  ICF_DOMAINS, ICF_DOMAIN_LABELS, ICF_PENDING_CONFIRMATION_NOTE,
  icfError, icfMetricStateLabel,
  icfMetricValueText, icfQualifierLabel, validateIcfItems,
} from '../../utils/icf';
import type { IcfItemInput } from '../../utils/icf';
import {
  icfApi, type IcfAssessment, type IcfMetricConfig, type IcfMetricsResult,
  type IcfReport,
} from '../../services/icfService';
import { useInterface } from '../../interface/InterfaceProvider';
import { useDraftExitGuard } from '../../components/Layout/DraftExitGuard';
import PatientJourneyBar from '../../components/common/PatientJourneyBar';
import { useFormExit } from '../../hooks/useFormExit';

export default function IcfWorkbenchPage() {
  const { text } = useInterface();
  const actor = useSelector((state: RootState) => state.auth.user);
  const [searchParams, setSearchParams] = useSearchParams();
  if (!actor || !['doctor', 'health_manager', 'admin'].includes(actor.role)) {
    return <Alert severity="error">{text('当前账号无权访问 ICF 工作台。', 'Your account cannot access the ICF workbench.')}</Alert>;
  }
  const patientId = searchParams.get('patientId') || '';
  const setPatient = (id: string) => {
    const next = new URLSearchParams(searchParams);
    if (id) next.set('patientId', id);
    else next.delete('patientId');
    if (id !== patientId) setSearchParams(next, { replace: !!patientId, state: null });
  };
  return <IcfWorkspace key={`${actor.id}:${actor.role}:${patientId}`} role={actor.role}
    actorId={actor.id} patientId={patientId} setPatient={setPatient} />;
}

function IcfWorkspace({ role, actorId, patientId: initialPatientId, setPatient }: {
  role: string; actorId: string; patientId: string; setPatient: (id: string) => void;
}) {
  const { text } = useInterface();
  const patientId = initialPatientId;
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const exit = useFormExit(dirty, busy, () => {});
  useDraftExitGuard(dirty || busy, exit.requestChange);
  const [tab, setTab] = useState(0);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');


  const medical = role === 'doctor' || role === 'health_manager';
  const scoped = useScopedPatientOption(role, actorId, initialPatientId);
  const scopedPatient = scoped.data;
  const activePatientId = medical && initialPatientId ? scopedPatient?.id || '' : patientId;


  const run = useCallback(async (action: () => Promise<void>) => {
    setError(''); setMessage('');
    try { await action(); } catch (failure) {
      // 本地校验错误（无 response）直接展示 message；后端错误走统一文案。
      const local = (failure as Error)?.message;
      setError(icfError(failure, local || '操作失败，请稍后重试。'));
    }
  }, []);

  const write = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await run(action); } finally { setBusy(false); }
  };
  const tabProps = { patientId: activePatientId, medical, run, write, onMessage: setMessage, onDirty: setDirty };
  return (
    <Box sx={{ width: '100%', minWidth: 0 }}>
      {exit.prompt}
      {medical && patientId && <PatientJourneyBar actor={{ id: actorId, role }}
        patient={scopedPatient ?? {id: patientId, name: ''}} current="assessment" />}
      <Stack spacing={2}>
        <WorkspaceHeading mb={0} title={text('ICF 评估工作台', 'ICF Assessment Workbench')} />
        <PreparationReturn patientId={patientId} />
        {
          <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 2 } }}>
            <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} alignItems={{ md: 'center' }}>
              <PatientSelect disabled={busy} label={text('选择患者', 'Select a patient')} size="small" sx={{ minWidth: { xs: 0, md: 240 } }}
                role={role} actorId={actorId} value={scopedPatient ?? (patientId ? { id: patientId, name: patientId } : undefined)}
                onChange={patient => setPatient(patient?.id ?? '')} />
              {scoped.loading && <Typography variant="body2" role="status">{text('正在核对患者范围…', 'Checking patient access…')}</Typography>}
              {!!scoped.error && <Alert severity="error" action={<Button onClick={scoped.reload}>{text('重试','Retry')}</Button>}>{icfError(scoped.error, text('无法读取所选患者。', 'Could not load the selected patient.'))}</Alert>}
            </Stack>
          </Paper>
        }
        {!patientId && !busy && <PatientDirectoryStart role={role} actorId={actorId}
          action={text('进入评估', 'Open assessment')} onChoose={patient => setPatient(patient.id)} />}
        {patientId && <Alert severity="info">{text(ICF_PENDING_CONFIRMATION_NOTE, 'Default categories, thresholds and decisions require clinical confirmation.')}</Alert>}
        {error && <Alert severity="error">{error}</Alert>}
        {message && <Alert severity="success">{message}</Alert>}
        {patientId && <Paper variant="outlined">
          <Tabs value={tab} onChange={(_, next) => exit.requestChange(() => { setTab(next); setError(''); setMessage(''); })} aria-label={text('ICF 工作区', 'ICF workspace')}
            sx={{ '& .MuiTab-root': { minWidth: 0, flex: { xs: '1 1 0', sm: '0 1 auto' },
              px: { xs: 0.5, sm: 2 }, overflowWrap: 'anywhere', textWrap: 'balance' } }}>
            <Tab label={text('ICF 评估', 'ICF assessment')} />
            <Tab label={text('指标与预警', 'Indicators and alerts')} />
            <Tab label={text('患者评估报告', 'Assessment reports')} />
          </Tabs>
          <Divider />
          <Box component="fieldset" disabled={busy} sx={{ minWidth: 0, border: 0, m: 0, p: 2 }}>
            {tab === 0 && <AssessmentTab {...tabProps} />}
            {tab === 1 && <MetricsTab {...tabProps} />}
            {tab === 2 && <ReportTab {...tabProps} />}
          </Box>
        </Paper>}
      </Stack>
    </Box>
  );
}

type TabProps = {
  patientId: string; medical: boolean;
  run: (action: () => Promise<void>) => Promise<void>;
  write: (action: () => Promise<void>) => Promise<void>;
  onMessage: (text: string) => void;
  onDirty: (value: boolean) => void;
};

function useTabDraft(onDirty: TabProps['onDirty'], dirty: boolean) {
  React.useLayoutEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
}

// ---------------- ICF 评估 ----------------

async function loadEnabledCategories(signal: AbortSignal) {
  const { data } = await icfApi.categories(signal);
  if (!Array.isArray(data?.categories) || data.categories.some(row =>
    !row || typeof row.enabled !== 'boolean' || typeof row.id !== 'string' ||
    typeof row.name !== 'string' || typeof row.code !== 'string' || !row.code.trim())) {
    throw new Error('Invalid ICF categories');
  }
  return data.categories.filter(category => category.enabled);
}

function AssessmentTab({ patientId, medical, run, write, onMessage, onDirty }: TabProps) {
  const { text } = useInterface();
  const dictionary = useAsyncResource(loadEnabledCategories, medical && !!patientId);
  const [assessments, setAssessments] = useState<IcfAssessment[]>([]);
  const [loadedPatient, setLoadedPatient] = useState('');
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [draftSource, setDraftSource] = useState('manual');
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  useTabDraft(onDirty, draftSource !== 'manual' || Object.values(draft).some(Boolean) || Object.values(reviewNotes).some(Boolean));

  const loadAssessments = useCallback(() => run(async () => {
    if (!patientId) { setAssessments([]); setLoadedPatient(''); return; }
    const { data } = await icfApi.assessments(patientId);
    if (!Array.isArray(data.assessments) || data.assessments.some(row => row.patient_id !== patientId)) throw Error('评估记录与当前患者不符，请重新加载。');
    setAssessments(data.assessments);
    setLoadedPatient(patientId);
  }), [run, patientId]);

  useEffect(() => { void loadAssessments(); }, [loadAssessments]);

  const submit = () => write(async () => {
    if (!patientId) throw new Error('请先选择患者。');
    const items: IcfItemInput[] = Object.entries(draft)
      .filter(([, value]) => value !== '')
      .map(([code, value]) => ({
        code,
        qualifier: /^\d+$/.test(value.trim()) ? Number(value.trim()) : value.trim(),
      }));
    const validated = validateIcfItems(items);
    const { data } = await icfApi.createAssessment(patientId, {
      items: validated.map(item => ({ code: item.code, qualifier: item.qualifier, note: item.note })),
      source: draftSource,
    });
    if (!data?.id || data.patient_id !== patientId) throw Error('保存结果与当前患者不符，请核对评估记录。');
    onMessage('ICF 评估已保存，等待医护审核。');
    setDraft({}); setDraftSource('manual');
    await loadAssessments();
  });

  const review = (assessment: IcfAssessment, accepted: boolean) => write(async () => {
    // 审核备注必填（与后端 REVIEW_NOTE_REQUIRED 对齐）。
    const note = (reviewNotes[assessment.id] ?? '').trim();
    if (!note) throw new Error('请填写审核意见后再提交审核。');
    const { data } = await icfApi.reviewAssessment(assessment.id, {
      accepted, note, expected_version: assessment.mutation_version,
    });
    if (data?.id !== assessment.id || data.patient_id !== patientId) throw Error('审核结果与当前评估不符，请核对记录。');
    onMessage(accepted ? '评估已审核通过。' : '评估已驳回。');
    setReviewNotes(previous => ({ ...previous, [assessment.id]: '' }));
    await loadAssessments();
  });

  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="text.secondary">
          {text('限定值：0 无问题 / 1 轻度 / 2 中度 / 3 重度 / 4 完全；也可录入定性描述（1-20 字）。', 'Qualifier scale: 0 none / 1 mild / 2 moderate / 3 severe / 4 complete; a 1–20 character description is also allowed. ')}
      </Typography>
      {dictionary.loading && <Typography role="status">{text('正在读取评估类目…', 'Loading assessment categories…')}</Typography>}
      {!!dictionary.error && <Alert severity="warning" action={<Button onClick={dictionary.reload}>{text('重试', 'Retry')}</Button>}>
        {text('评估类目暂不可用，无法新增评估。', 'Categories unavailable. New assessments are disabled.')}
      </Alert>}
      {dictionary.data?.length === 0 && <Alert severity="info">{text('暂无已启用的评估类目。', 'No assessment categories are enabled.')}</Alert>}
      {dictionary.data && dictionary.data.length > 0 && (
        <Paper variant="outlined" sx={{ p: 2 }}>
          <Typography variant="subtitle2">{text('新增评估', 'New assessment')}</Typography>
          <TextField select size="small" label={text('评估来源', 'Assessment source')} value={draftSource}
            onChange={event => setDraftSource(event.target.value)} sx={{ mt: 1, width: 200, maxWidth: '100%' }}>
            <MenuItem value="manual">{text('手工评估', 'Manual assessment')}</MenuItem>
            <MenuItem value="followup">{text('随访结果', 'Follow-up')}</MenuItem>
            <MenuItem value="plan">{text('康复方案', 'Rehabilitation plan')}</MenuItem>
          </TextField>
          {ICF_DOMAINS.map(domain => {
            const rows = (dictionary.data ?? []).filter(category => category.domain === domain);
            if (rows.length === 0) return null;
            return (
              <Box key={domain} sx={{ mt: 2 }}>
                <Typography variant="subtitle2">{ICF_DOMAIN_LABELS[domain]}</Typography>
                <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} sx={{ mt: 1 }} useFlexGap flexWrap="wrap">
                  {rows.map(category => (
                    <TextField key={category.id}
                      label={`${category.code} ${category.name}`}
                      size="small" sx={{ width: { xs: '100%', sm: 260 } }}
                      value={draft[category.code] ?? ''}
                      placeholder={text('0-4 或定性', '0–4 or text')}
                      onChange={event => setDraft(previous => ({ ...previous, [category.code]: event.target.value }))}
                    />
                  ))}
                </Stack>
              </Box>
            );
          })}
          <Button variant="contained" sx={{ mt: 2 }} onClick={submit}>{text('保存评估', 'Save assessment')}</Button>
        </Paper>
      )}
      <Typography variant="subtitle2">{text('评估记录', 'Assessment records')}{loadedPatient ? '' : text('（请先选择患者）', '(select a patient first)')}</Typography>
      {assessments.map(assessment => (
        <Box key={assessment.id} sx={{ p: 2, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }}>
          <Stack direction="row" spacing={1} alignItems="center">
            <Chip size="small" label={
              assessment.review_status === 'reviewed' ? text('已审核', 'Reviewed')
                : assessment.review_status === 'rejected' ? text('已驳回', 'Rejected') : text('待审核', 'Pending review')} />
            <Typography variant="body2">
              {assessment.source === 'followup' ? text('随访结果', 'Follow-up') : assessment.source === 'plan' ? text('康复方案', 'Rehabilitation plan') : text('手工评估', 'Manual assessment')}
              ｜{text('评估时间 ', 'Assessed ')}{assessment.assessed_at?.slice(0, 16).replace('T', ' ')}
              ｜{text('版本', 'Version')} v{assessment.content_revision}
            </Typography>
          </Stack>
          <Stack direction="row" spacing={1} sx={{ mt: 1 }} useFlexGap flexWrap="wrap">
            {(assessment.items ?? []).map(item => (
              <Chip key={item.code} size="small" variant="outlined"
                label={`${item.code} ${item.name}：${icfQualifierLabel(item.qualifier)}`} />
            ))}
          </Stack>
          {medical && assessment.review_status === 'pending' && (
            <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} sx={{ mt: 1 }}>
              <TextField size="small" label={text('审核意见（必填）', 'Review notes (required)')}
                value={reviewNotes[assessment.id] ?? ''}
                onChange={event => setReviewNotes(previous => ({ ...previous, [assessment.id]: event.target.value }))}
                sx={{ flexGrow: 1 }} />
              <Button size="small" variant="contained"
                onClick={() => review(assessment, true)}>{text('通过', 'Approve')}</Button>
              <Button size="small" color="error"
                onClick={() => review(assessment, false)}>{text('驳回', 'Reject')}</Button>
            </Stack>
          )}
        </Box>
      ))}
    </Stack>
  );
}

// ---------------- 指标与预警 ----------------

function MetricsTab({ patientId, medical, run, write, onMessage, onDirty }: TabProps) {
  const { text } = useInterface();
  const [metrics, setMetrics] = useState<IcfMetricsResult | null>(null);
  const [configs, setConfigs] = useState<IcfMetricConfig[]>([]);
  const [includeDisabled, setIncludeDisabled] = useState(false);
  const [followupRates, setFollowupRates] = useState<Record<string, string>>({});

  useTabDraft(onDirty, Object.keys(followupRates).length > 0);
  const loadConfigs = useCallback(() => run(async () => {
    const { data } = await icfApi.metricConfigs();
    setConfigs(data.metrics);
  }), [run]);

  useEffect(() => { void loadConfigs(); }, [loadConfigs]);

  const compute = () => run(async () => {
    if (!patientId) throw new Error('请先选择患者。');
    const { data } = await icfApi.metrics(patientId);
    if (data.patient_id !== patientId) throw Error('指标与当前患者不符，请重新加载。');
    setMetrics(data);
  });

  const toggleConfig = (config: IcfMetricConfig, enabled: boolean) => write(async () => {
    await icfApi.updateMetricConfig(config.metric_key, { enabled });
    await loadConfigs();
  });

  const saveFollowupConfig = (config: IcfMetricConfig) => write(async () => {
    const text = followupRates[config.id] ?? String(config.params.min_rate ?? 0.8);
    const minRate = Number(text);
    if (!text.trim() || !Number.isFinite(minRate) || minRate < 0 || minRate > 1) throw new Error('完成率阈值须在 0 到 1 之间。');
    await icfApi.updateMetricConfig(config.metric_key, { params: {
      ...config.params, min_rate: minRate, completion_policy: 'conservative_non_void',
    } });
    setFollowupRates(previous => {
      const next = { ...previous }; delete next[config.id]; return next;
    });
    setMetrics(null);
    await loadConfigs();
    onMessage('随访完成率阈值已保存。');
  });

  return (
    <Stack spacing={2}>
      {patientId && (
        <Stack direction="row" spacing={1}>
          <Button variant="outlined" onClick={compute}>{text("试算指标", "Preview metrics")}</Button>
        </Stack>
      )}
      {patientId && <Typography variant="body2" color="text.secondary">{text("阈值待确认 · 随访样本取计划时间前 500 条，作废不计，未知按未完成计", "Unconfirmed thresholds · First 500 by scheduled date; voided excluded, unknown counted as incomplete")}</Typography>}
      {metrics?.metrics.map(metric => (
        <Box key={metric.metric_key} sx={{ p: 2, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }}>
          <Stack direction="row" spacing={1} alignItems="center">
            <Chip size="small" color={metric.state === 'alert' ? 'warning' : metric.state === 'ok' ? 'success' : 'default'}
              label={metric.state === 'alert' ? '试算超阈值' : icfMetricStateLabel(metric.state)} />
            <Typography variant="body1">{metric.name ?? metric.metric_key}</Typography>
            <Typography variant="body2" color="text.secondary">{icfMetricValueText(metric)}</Typography>
          </Stack>
          <Typography variant="body2" sx={{ mt: 0.5 }}>{metric.message}</Typography>
        </Box>
      ))}
      <Divider />
      <FormControlLabel
        control={<Switch checked={includeDisabled} onChange={event => setIncludeDisabled(event.target.checked)} />}
        label="显示已停用指标" />
      {configs.filter(config => includeDisabled || config.enabled).map(config => (
        <Box key={config.id} sx={{ p: 2, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }}>
          <Stack direction="row" spacing={1} alignItems="center">
            <Typography variant="subtitle2">{config.name}</Typography>
            <Chip size="small" label={config.enabled ? '已启用' : '已停用'}
              color={config.enabled ? 'success' : 'default'} />
          </Stack>
          <Typography variant="body2" color="text.secondary">{config.description}</Typography>
          <Typography variant="body2">阈值参数：{JSON.stringify(config.params)}</Typography>
          {config.metric_key === 'followup_completion_rate' && <Stack spacing={1} sx={{ mt: 1 }}>
            <TextField size="small" type="number" label="完成率预警阈值（0—1）" inputProps={{ min: 0, max: 1, step: 0.05 }}
              disabled={!medical}
              value={followupRates[config.id] ?? String(config.params.min_rate ?? 0.8)}
              onChange={event => setFollowupRates(values => ({ ...values, [config.id]: event.target.value }))} />
            {medical && <Button variant="contained" size="small" onClick={() => saveFollowupConfig(config)}>保存完成率配置</Button>}
          </Stack>}
          {medical && (
            <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
              <Button size="small" onClick={() => toggleConfig(config, !config.enabled)}>
                {config.enabled ? '停用' : '启用'}
              </Button>
            </Stack>
          )}
        </Box>
      ))}
    </Stack>
  );
}

// ---------------- 正式报告 ----------------

function ReportTab({ patientId, medical, run, write, onMessage, onDirty }: TabProps) {
  const { text } = useInterface();
  const [reports, setReports] = useState<IcfReport[]>([]);
  const [loadedPatient, setLoadedPatient] = useState('');
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  useTabDraft(onDirty, Object.values(reviewNotes).some(Boolean));
  const loadReports = useCallback(() => run(async () => {
    if (!patientId) { setReports([]); setLoadedPatient(''); return; }
    const { data } = await icfApi.reports(patientId);
    if (!Array.isArray(data.reports) || data.reports.some(row => row.patient_id !== patientId)) throw Error('评估报告与当前患者不符，请重新加载。');
    setReports(data.reports);
    setLoadedPatient(patientId);
  }), [run, patientId]);

  useEffect(() => { void loadReports(); }, [loadReports]);

  const review = (report: IcfReport, accepted: boolean) => write(async () => {
    // 审核备注必填（与后端 REVIEW_NOTE_REQUIRED 对齐）。
    const note = (reviewNotes[report.id] ?? '').trim();
    if (!note) throw new Error('请填写审核意见后再提交审核。');
    const { data } = await icfApi.reviewReport(report.id, {
      accepted, note, expected_version: report.mutation_version,
    });
    if (data?.id !== report.id || data.patient_id !== patientId) throw Error('审核结果与当前报告不符，请核对记录。');
    onMessage(accepted ? '报告已审核通过，可导出。' : '报告已驳回。');
    setReviewNotes(previous => ({ ...previous, [report.id]: '' }));
    await loadReports();
  });

  const exportJson = (report: IcfReport) => run(async () => {
    const { data } = await icfApi.exportReportJson(report.id);
    const url = URL.createObjectURL(data);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `icf-report-${report.id}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    onMessage('报告 JSON 已导出。');
  });

  const openHtml = (report: IcfReport) => {
    window.open(icfApi.exportReportHtmlUrl(report.id), '_blank', 'noopener');
  };

  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="text.secondary">
        报告由已审核评估生成，经医护审核后可导出（结构化 JSON / 打印友好 HTML）。
      </Typography>
      {reports.length === 0 && (
        <Typography variant="body2">{loadedPatient ? '暂无患者评估报告。' : '请先选择患者。'}</Typography>
      )}
      {reports.map(report => (
        <Box key={report.id} sx={{ p: 2, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }}>
          <Stack direction="row" spacing={1} alignItems="center">
            <Chip size="small" label={
              report.review_status === 'reviewed' ? '已审核' : report.review_status === 'rejected' ? '已驳回' : '待审核'} />
            <Typography variant="subtitle1">{report.title}</Typography>
          </Stack>
          <Typography variant="body2" color="text.secondary">
            {text('生成时间 ', 'Generated ')}{report.generated_at?.slice(0, 16).replace('T', ' ')} ｜ {text('版本', 'Version')} v{report.content_revision}
          </Typography>
          {medical && report.review_status === 'pending' && (
            <Stack direction={{ xs: 'column', md: 'row' }} spacing={1} sx={{ mt: 1 }}>
              <TextField size="small" label={text('审核意见（必填）', 'Review notes (required)')}
                value={reviewNotes[report.id] ?? ''}
                onChange={event => setReviewNotes(previous => ({ ...previous, [report.id]: event.target.value }))}
                sx={{ flexGrow: 1 }} />
              <Button size="small" variant="contained" onClick={() => review(report, true)}>{text('通过', 'Approve')}</Button>
              <Button size="small" color="error" onClick={() => review(report, false)}>{text('驳回', 'Reject')}</Button>
            </Stack>
          )}
          {report.exportable && (
            <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
              <Button size="small" variant="outlined" onClick={() => exportJson(report)}>{text('导出 JSON', 'Export JSON')}</Button>
              <Button size="small" variant="outlined" onClick={() => openHtml(report)}>{text('打印 / HTML', 'Print / HTML')}</Button>
            </Stack>
          )}
        </Box>
      ))}
    </Stack>
  );
}
