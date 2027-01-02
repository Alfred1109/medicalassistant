import { useInterface } from '../../interface/InterfaceProvider';
import { useEffect, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from '@mui/material';
import { apiService } from '../../services/api';
import type { FollowUpRecord, FollowUpSummaryPayload } from '../../types/followup';
import { canReEvaluateFollowUp, followUpError } from '../../utils/followupReview';
import { getFollowUpStatusBadge, getFollowUpTypeLabel, getFollowUpSummaryRows, getOverdueMarker, getLostMarker } from '../../constants/followup';
import FollowUpVisitLinks from './FollowUpVisitLinks';
import { FollowUpReviewEvidence } from './FollowUpReviewDialog';
import FollowUpReminderPanel from './FollowUpReminderPanel';
import FollowUpHandoffDialog, { canHandoffFollowUp } from './FollowUpHandoffDialog';
import { formatAppDate } from '../../utils/dateTime';

type Props = {
  expectedPatientId?: string;
  followUpId: string | null; actor: { id: string; role: string } | null;
  onClose: () => void; onOpen: (id: string) => void; onReEvaluate: (id: string) => void;
  onHandoff?: () => void;
};

export default function FollowUpDetailsDialog(props: Props) {
  return <FollowUpDetailsContent key={`${props.actor?.id}:${props.actor?.role}:${props.followUpId}`} {...props} />;
}

// T73 随访小结编辑（待审阅/已完成节点；重复提交覆盖，后端审计留痕）
function FollowUpSummaryEditor({ record, actor, onSaved }: {
  record: FollowUpRecord; actor: { id: string; role: string } | null; onSaved: () => void;
}) {
  const { label: uiLabel } = useInterface();
  const summary = record.followup_summary;
  const [open, setOpen] = useState(false);
  const [conclusion, setConclusion] = useState(summary?.conclusion ?? '');
  const [nextPlan, setNextPlan] = useState(summary?.next_plan_suggestion ?? '');
  const [abnormal, setAbnormal] = useState(summary?.abnormal_findings ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!actor || !['doctor', 'health_manager', 'admin'].includes(actor.role)
      || !['in_review', 'completed'].includes(record.status)) return null;
  const save = async () => {
    if (!conclusion.trim()) { setError('请填写随访结论'); return; }
    try {
      setSaving(true); setError(null);
      const payload: FollowUpSummaryPayload = {
        conclusion: conclusion.trim(),
        next_plan_suggestion: nextPlan.trim() || undefined,
        abnormal_findings: abnormal.trim() || undefined,
      };
      await apiService.setFollowUpSummary(record.id, payload);
      setOpen(false);
      onSaved();
    } catch (err) {
      setError(followUpError(err, '随访小结保存失败，请重试。'));
    } finally { setSaving(false); }
  };
  return open ? (
    <Box sx={{ p: 2, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }}>
      <Stack spacing={1.5}>
        <Typography variant="subtitle2" fontWeight={700}>{uiLabel("随访小结")}</Typography>
        <TextField fullWidth required multiline rows={3} label={uiLabel("结论")}
          value={conclusion} onChange={event => setConclusion(event.target.value)} />
        <TextField fullWidth multiline rows={2} label={uiLabel("下次计划建议（可选）")}
          value={nextPlan} onChange={event => setNextPlan(event.target.value)} />
        <TextField fullWidth multiline rows={2} label={uiLabel("异常记录（可选）")}
          value={abnormal} onChange={event => setAbnormal(event.target.value)} />
        {error && <Alert severity="error">{error}</Alert>}
        <Stack direction="row" spacing={1} justifyContent="flex-end">
          <Button onClick={() => setOpen(false)}>{uiLabel("取消")}</Button>
          <Button variant="contained" disabled={saving} onClick={save}>{uiLabel("保存")}</Button>
        </Stack>
      </Stack>
    </Box>
  ) : (
    <Box>
      <Button size="small" variant="outlined" onClick={() => setOpen(true)}>
        {summary ? '修改随访小结' : '填写随访小结'}
      </Button>
    </Box>
  );
}

function FollowUpDetailsContent({ expectedPatientId, followUpId, actor, onClose, onOpen, onReEvaluate, onHandoff }: Props) {
  const { label: uiLabel, text } = useInterface();
  const [record, setRecord] = useState<FollowUpRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const [handoffNotice, setHandoffNotice] = useState('');
  useEffect(() => {
    let cancelled = false;
    setRecord(null); setError(null);
    if (!followUpId) return;
    setLoading(true);
    apiService.getFollowUp(followUpId).then(({ data }) => {
      if (cancelled) return;
      if (data?.id !== followUpId || (expectedPatientId && data.patient_id !== expectedPatientId)) {
        setError('随访与当前患者或记录不符，请返回列表核对。'); return;
      }
      setRecord(data);
    })
      .catch(loadError => { if (!cancelled) setError(followUpError(loadError, '无法读取该访视，可能已无访问权限。')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [expectedPatientId, followUpId, reload]);
  const summaryRows = record ? getFollowUpSummaryRows(record.followup_summary) : [];
  return <Dialog open={!!followUpId} onClose={onClose} fullWidth maxWidth="md">
    <DialogTitle>{uiLabel("随访详情")}</DialogTitle>
    <DialogContent dividers><Stack spacing={2}>
      {loading && <CircularProgress size={24} />}
      {error && <Alert severity="error">{error}</Alert>}
      {record && <>
        <Box sx={{ p: 2, borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover', display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 1 }}>
          <Typography variant="body2"><strong>{uiLabel("患者：")}</strong>{record.patient_name || record.patient_id}</Typography>
          <Typography variant="body2"><strong>{uiLabel("状态：")}</strong>{getFollowUpStatusBadge(record).label}</Typography>
          <Typography variant="body2"><strong>{uiLabel("类型：")}</strong>{getFollowUpTypeLabel(record.follow_up_type)}</Typography>
          <Typography variant="body2"><strong>{text('责任医护', 'Responsible clinician')}：</strong>{record.provider_name || text('姓名不可用', 'Name unavailable')}</Typography>
          <Typography variant="body2" sx={{ gridColumn: { sm: '1 / -1' } }}><strong>{uiLabel("计划日期：")}</strong>{formatAppDate(record.scheduled_date, 'minuteZh', { assumeUtc: true, invalid: '时间不可用' })}</Typography>
          <Typography variant="body2" sx={{ gridColumn: { sm: '1 / -1' }, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><strong>{uiLabel("说明：")}</strong>{record.description || uiLabel("未提供")}</Typography>
        </Box>
        {handoffNotice && <Alert severity="success">{handoffNotice}</Alert>}
        {record.source_alert_id && <Typography variant="body2" color="text.secondary">
          {uiLabel("来源预警")} · {record.source_alert_id}
        </Typography>}
        {record.status === 'overdue' && (() => {
          const marker = getOverdueMarker(record.metadata);
          if (marker?.source === 'automated') return <Typography variant="body2" color="text.secondary">{uiLabel("逾期来源：系统按当前规则自动标记（计划时间过后 1 天）。")}</Typography>;
          if (marker?.operator_id) return <Typography variant="body2" color="text.secondary">{uiLabel("逾期来源：医护手工标记")}</Typography>;
          return null;
        })()}
        {record.status === 'lost' && (() => {
          const marker = getLostMarker(record.metadata);
          if (marker?.restored_at) return <Typography variant="body2" color="text.secondary">{uiLabel("该随访曾被人工恢复（恢复人")}{' '}{marker.restored_by ?? uiLabel("未知")}）</Typography>;
          return null;
        })()}
        {summaryRows.length > 0 && (
          <Box>
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>{uiLabel("随访小结")}</Typography>
            {summaryRows.map(row => (
              <Typography key={row.label} variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>
                {row.label}：{row.value}
              </Typography>
            ))}
            {record.followup_summary?.recorded_at && (
              <Typography variant="caption" color="text.secondary">
                {uiLabel("记录于")}{' '}{formatAppDate(record.followup_summary.recorded_at, 'minuteZh', { assumeUtc: true, invalid: '时间不可用' })}
                {record.followup_summary.recorded_by ? ` · 记录人 ${record.followup_summary.recorded_by}` : ''}
              </Typography>
            )}
          </Box>
        )}
        <FollowUpVisitLinks record={record} onOpen={onOpen} />
        {(record.status === 'completed' || record.status === 'in_review') && <FollowUpReviewEvidence record={record} task={null} />}
        {record && ['doctor', 'health_manager', 'admin'].includes(actor?.role ?? '') && (
          <FollowUpSummaryEditor record={record} actor={actor} onSaved={() => setReload(value => value + 1)} />
        )}
        {actor && ['doctor', 'health_manager', 'admin'].includes(actor.role) && <FollowUpReminderPanel key={`${actor.id}:${record.id}`} followUpId={record.id} actor={actor} />}
      </>}
    </Stack></DialogContent>
    <DialogActions>
      <Button onClick={() => setReload(value => value + 1)} disabled={loading}>{uiLabel("重新加载")}</Button>
      <Button onClick={onClose}>{uiLabel("关闭")}</Button>
      {record && canHandoffFollowUp(record, actor) && <FollowUpHandoffDialog key={record.mutation_version} record={record}
        onRefresh={() => setReload(value => value + 1)} onSaved={(updated, name) => {
          setRecord(updated);
          setHandoffNotice(text(`已移交给 ${name}。`, `Handed off to ${name}.`));
          onHandoff?.();
        }} />}
      {record && canReEvaluateFollowUp(record, actor) && <Button variant="contained" onClick={() => onReEvaluate(record.id)}>{uiLabel("发起复评")}</Button>}
    </DialogActions>
  </Dialog>;
}
