import { matchesFollowupReview } from '../../shared/contracts';
import { useInterface } from '../../interface/InterfaceProvider';
import { useEffect, useState } from 'react';
import { Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from '@mui/material';
import { ExpandMore } from '@mui/icons-material';
import { apiService } from '../../services/api';
import httpClient from '../../services/httpClient';
import { formIntegrationService, type FillTask } from '../../services/formIntegrationService';
import type { FollowUpRecord } from '../../types/followup';
import { buildFollowUpReviewRequest, canReviewFollowUp, followUpError, followUpEvidenceSource, loadFollowUpReviewTask, verifiedReviewTask, type ReviewEvidenceTask } from '../../utils/followupReview';
import { getFollowUpStatusInfo } from '../../constants/followup';

const valueText = (value: unknown): string => value === null || value === undefined || value === '' ? '未提供' :
  typeof value === 'object' ? JSON.stringify(value) : String(value);

export function FollowUpReviewEvidence({ record, task }: { record: FollowUpRecord; task: ReviewEvidenceTask | FillTask | null }) {
  const { label: uiLabel } = useInterface();
  const source = followUpEvidenceSource(record);
  const manual = source === 'manual_entry';
  const answers = record.answers ?? [];
  const questions = new Map((record.questions ?? []).map(question => [question.question_id, question.question_text]));
  return <Stack spacing={1.5}>
    <Box sx={{ p: 2, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover', display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 1 }}>
      <Typography variant="body2"><strong>{uiLabel("患者：")}</strong>{record.patient_name || record.patient_id}</Typography>
      <Typography variant="body2"><strong>{uiLabel("状态：")}</strong>{getFollowUpStatusInfo(record.status).label}</Typography>
      <Typography variant="body2" sx={{ gridColumn: { sm: '1 / -1' }, overflowWrap: 'anywhere' }}><strong>{uiLabel("随访说明：")}</strong>{valueText(record.description)}</Typography>
      <Typography variant="caption" color="text.secondary" sx={{ gridColumn: { sm: '1 / -1' }, overflowWrap: 'anywhere' }}>
        {uiLabel("当前提交：")}{valueText(record.current_evidence?.submission_id)} {uiLabel("· 版本：")}{valueText(record.current_evidence?.submitted_version)}
      </Typography>
    </Box>
    {record.current_evidence?.legacy && <Alert severity="info">{uiLabel("这是服务端从历史记录核实的来源，原记录没有提交编号。")}</Alert>}
    {source === 'ambiguous' || source === 'unknown' ? <Alert severity="warning">{uiLabel("当前证据来源")}{source === 'ambiguous' ? '存在冲突' : '尚未确定'}{uiLabel("，请先核查，当前不能批准。")}</Alert> : manual ? <>
      <Alert severity="info">{uiLabel("来源：手工录入。以下为已保存的录入内容。")}</Alert>
      <Typography>{uiLabel("录入时间：")}{valueText(record.completion_data?.completed_at)}</Typography>
      <Typography sx={{ whiteSpace: 'pre-wrap' }}>{uiLabel("随访结果：")}{valueText(record.follow_up_result ?? record.completion_data?.result)}</Typography>
      <Typography sx={{ whiteSpace: 'pre-wrap' }}>{uiLabel("备注：")}{valueText(record.notes ?? record.completion_data?.notes)}</Typography>
      {answers.length === 0 && <Typography color="text.secondary">{uiLabel("没有录入问题回答。")}</Typography>}
      {answers.map((answer, index) => <Box key={`${answer.question_id}-${index}`}>
        <Typography fontWeight={600}>{questions.get(answer.question_id) || `问题 ${answer.question_id}`}</Typography>
        <Typography sx={{ whiteSpace: 'pre-wrap' }}>{valueText(answer.answer_text ?? answer.answer_value)}</Typography>
      </Box>)}
    </> : <>
      <Alert severity="info">{uiLabel("来源：")}{task && 'evidenceSource' in task && task.evidenceSource === 'patient_self' ? '患者本人填写' : '外部表单'}{uiLabel("。答卷引用用于追溯，只有下方成功加载的确认证据快照属于本次可见内容；当前源答卷状态仍以表单平台为准。")}</Alert>
      <Typography>{uiLabel("任务：")}{valueText(record.effective_response?.task_id)}</Typography>
      <Typography>{uiLabel("答卷：")}{valueText(record.effective_response?.response_id)}</Typography>
      <Typography>{uiLabel("提交时间：")}{valueText(record.effective_response?.submitted_at)}</Typography>
      {task && verifiedReviewTask(record, task) && <>
        <Typography>{uiLabel("核实时间：")}{valueText(task.confirmation?.verified_at)}</Typography>
        <Typography variant="subtitle2">{uiLabel("已确认的回答快照（以问题编号标识）")}</Typography>
        {task.confirmation?.answers.map((answer, index) => <Box key={`${answer.question_id}-${index}`}>
          <Typography fontWeight={600}>{uiLabel("问题")}{' '}{answer.question_id}</Typography>
          <Typography sx={{ whiteSpace: 'pre-wrap' }}>{valueText(answer.answer_text)}</Typography>
        </Box>)}
      </>}
    </>}
    <Accordion disableGutters elevation={0} sx={{ bgcolor: 'action.hover', borderRadius: 'var(--radius-inset)', '&:before': { display: 'none' } }}>
      <AccordionSummary expandIcon={<ExpandMore />}>
        <Typography variant="subtitle2">{uiLabel("提交历史")}{record.submission_history?.length ? ` (${record.submission_history.length})` : ''}</Typography>
      </AccordionSummary>
      <AccordionDetails><Stack spacing={1.25}>
        {record.submission_history?.length ? record.submission_history.map((entry, index) => {
          const snapshot = entry.snapshot && typeof entry.snapshot === 'object' ? entry.snapshot as Record<string, unknown> : {};
          const ref = snapshot.effective_response && typeof snapshot.effective_response === 'object' ? snapshot.effective_response as Record<string, unknown> : {};
          return <Box key={String(entry.submission_id ?? index)} sx={{ borderLeft: 2, borderColor: 'divider', pl: 1.5 }}>
            <Typography variant="body2" fontWeight={600}>{entry.source === 'manual_entry' ? '手工录入' : entry.source === 'external_form' ? '外部表单' : '历史证据快照'} · {valueText(entry.submitted_at)}</Typography>
            <Typography variant="caption" color="text.secondary">{uiLabel("提交编号：")}{valueText(entry.submission_id)} {uiLabel("· 版本：")}{valueText(entry.submitted_version ?? entry.observed_version)}</Typography>
            {snapshot.follow_up_result != null && <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{uiLabel("结果：")}{valueText(snapshot.follow_up_result)}</Typography>}
            {snapshot.notes != null && <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{uiLabel("备注：")}{valueText(snapshot.notes)}</Typography>}
            {ref.response_id != null && <Typography variant="caption" color="text.secondary">{uiLabel("历史答卷引用：")}{valueText(ref.response_id)}</Typography>}
          </Box>;
        }) : <Typography variant="body2" color="text.secondary">{uiLabel("暂无提交历史快照。")}</Typography>}
      </Stack></AccordionDetails>
    </Accordion>
    <Accordion disableGutters elevation={0} sx={{ bgcolor: 'action.hover', borderRadius: 'var(--radius-inset)', '&:before': { display: 'none' } }}>
      <AccordionSummary expandIcon={<ExpandMore />}>
        <Typography variant="subtitle2">{uiLabel("审阅历史")}{Array.isArray(record.review?.history) && record.review.history.length ? ` (${record.review.history.length})` : ''}</Typography>
      </AccordionSummary>
      <AccordionDetails><Stack spacing={1.25}>
        {Array.isArray(record.review?.history) && record.review.history.length ? record.review.history.map((entry: Record<string, unknown>, index: number) =>
          <Box key={String(entry.review_id ?? index)} sx={{ borderLeft: 2, borderColor: 'divider', pl: 1.5 }}>
            <Typography variant="body2" fontWeight={600}>{entry.decision === 'approved' ? uiLabel("通过") : entry.decision === 'returned' ? uiLabel("退回") : valueText(entry.decision)} · {valueText(entry.reviewed_at)}</Typography>
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{valueText(entry.comment)}</Typography>
          </Box>) : <Typography variant="body2" color="text.secondary">{uiLabel("暂无审阅记录。")}</Typography>}
      </Stack></AccordionDetails>
    </Accordion>
  </Stack>;
}

interface Props {
  expectedPatientId?: string;
  followUpId: string | null;
  actor: { id: string; role: string } | null;
  onClose: () => void;
  onReviewed: () => void | Promise<void>;
}

export default function FollowUpReviewDialog({ expectedPatientId, followUpId, actor, onClose, onReviewed }: Props) {
  const { label: uiLabel } = useInterface();
  const [record, setRecord] = useState<FollowUpRecord | null>(null);
  const [task, setTask] = useState<ReviewEvidenceTask | FillTask | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [stale, setStale] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setRecord(null); setTask(null); setError(null); setEvidenceError(null); setComment(''); setStale(false);
    if (!followUpId) return;
    setLoading(true);
    const load = async () => {
      try {
        const { data } = await apiService.getFollowUp(followUpId);
        if (cancelled) return;
        if (data?.id !== followUpId || (expectedPatientId && data.patient_id !== expectedPatientId)) {
          setError('随访与当前患者或记录不符，请返回列表核对。'); return;
        }
        setRecord(data);
        const source = followUpEvidenceSource(data);
        if (source === 'ambiguous' || source === 'unknown') setEvidenceError('当前证据来源存在冲突或尚未确定，请核查后再批准。');
        if (source === 'external_form') {
          const taskId = data.effective_response?.task_id;
          if (typeof taskId !== 'string' || !taskId) {
            setEvidenceError('未提供可核实的答卷任务引用，当前不能批准。');
          } else {
            try {
              const loadedTask = data.provider_handed_off && actor?.id === data.provider_id
                ? (await httpClient.get<ReviewEvidenceTask & { mutationVersion: number }>(
                    `/health-records/followups/${encodeURIComponent(followUpId)}/handoff-review-evidence`)).data
                : await loadFollowUpReviewTask(data, taskId, {
                getFillTask: id => formIntegrationService.getFillTask(id),
                getPatientSelfTask: id => formIntegrationService.getPatientSelfTask(id),
              });
              if (cancelled) return;
              if (('mutationVersion' in loadedTask && loadedTask.mutationVersion !== data.mutation_version)
                  || !verifiedReviewTask(data, loadedTask) || !loadedTask.confirmation?.answers.length) {
                setEvidenceError('无法核实当前答卷内容，或确认快照没有可见回答。请核查源表单，当前不能批准。');
              } else setTask(loadedTask);
            } catch (taskError) {
              if (!cancelled) setEvidenceError(followUpError(taskError, '无法取得获授权的答卷内容，当前不能批准。'));
            }
          }
        }
      } catch (loadError) {
        if (!cancelled) setError(followUpError(loadError, '加载随访详情失败，请重新加载。'));
      } finally { if (!cancelled) setLoading(false); }
    };
    void load();
    return () => { cancelled = true; };
  }, [actor?.id, expectedPatientId, followUpId, reload]);

  const eligible = record && canReviewFollowUp(record, actor);
  const versionReady = record && Number.isInteger(record.mutation_version);
  const approvalReady = record && !record.source_review_required && record.status === 'in_review' && (followUpEvidenceSource(record) === 'manual_entry' ||
    (task && verifiedReviewTask(record, task) && !!task.confirmation?.answers.length));
  const submit = async (decision: 'approved' | 'returned') => {
    if (!record || !eligible || !versionReady || stale || submitting || loading || (decision === 'approved' && (!approvalReady || evidenceError))) return;
    if (decision === 'returned' && !comment.trim()) { setError('退回前请填写原因，便于重新录入或填报。'); return; }
    setSubmitting(true); setError(null);
    try {
      const { data } = await apiService.reviewFollowUp(record.id, buildFollowUpReviewRequest(record, decision, comment));
      if (!matchesFollowupReview(data, record, decision, actor?.id)) {
        setStale(true);
        setError('无法核实审阅回执，请重新加载查看最新结果。');
        return;
      }
      await onReviewed();
    } catch (submitError) {
      const status = (submitError as { response?: { status?: number } })?.response?.status;
      if (status === 409) setStale(true);
      setError(followUpError(submitError, '审阅未成功保存，请核对后重试。'));
    } finally { setSubmitting(false); }
  };

  return <Dialog open={!!followUpId} onClose={submitting ? undefined : onClose} fullWidth maxWidth="md">
    <DialogTitle>{uiLabel("随访审阅")}</DialogTitle>
    <DialogContent dividers>
      <Stack spacing={2}>
        {loading && <CircularProgress aria-label={uiLabel("正在加载随访审阅证据")} size={28} />}
        {error && <Alert severity="error">{error}</Alert>}
        {record && <FollowUpReviewEvidence record={record} task={task} />}
        {record && !eligible && <Alert severity="warning">{uiLabel("当前账号或随访状态不符合复核条件。")}</Alert>}
        {record && !versionReady && <Alert severity="error">{uiLabel("缺少节点版本，无法安全提交审阅，请重新加载。")}</Alert>}
        {record?.source_review_required && <Alert severity="warning">{uiLabel("来源答卷有新修订。原审阅记录将保留，退回后可重新核验或重新分配填报。")}</Alert>}
        {evidenceError && <Alert severity="warning">{evidenceError}</Alert>}
        {stale && <Alert severity="warning">{uiLabel("记录已变化，请重新加载并重新审阅后提交。")}</Alert>}
        {record && <TextField label={uiLabel("审阅意见（退回时必填）")} multiline minRows={3} value={comment} onChange={event => setComment(event.target.value)} disabled={submitting || loading || !eligible || stale} />}
        <Alert severity="info">{uiLabel("通过后完成随访；退回后进入待填写，需要重新录入或新建填报任务。")}</Alert>
      </Stack>
    </DialogContent>
    <DialogActions>
      <Button onClick={() => setReload(value => value + 1)} disabled={submitting || loading}>{uiLabel("重新加载")}</Button>
      <Button onClick={onClose} disabled={submitting}>{uiLabel("关闭")}</Button>
      <Button color="warning" onClick={() => void submit('returned')} disabled={!eligible || !versionReady || submitting || loading || stale}>{uiLabel("退回")}</Button>
      <Button variant="contained" onClick={() => void submit('approved')} disabled={!eligible || !versionReady || submitting || loading || stale || !approvalReady || !!evidenceError}>{uiLabel("审阅通过")}</Button>
    </DialogActions>
  </Dialog>;
}
