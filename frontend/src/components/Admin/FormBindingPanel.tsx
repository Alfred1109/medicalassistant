import { useInterface } from '../../interface/InterfaceProvider';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Alert, Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, FormControlLabel, MenuItem, Paper, Stack, Table, TableBody, TableCell, TableContainer,
  TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import { formDialogSx } from '../../hooks/useFormExit';
import { type PanelGuard, usePanelGuard } from './useAdminScope';
import { formCatalog, formCatalogError, isStaleReview } from '../../services/formCatalog';
import { useFormCatalog } from '../../hooks/useFormCatalog';
import type { CatalogForm, CatalogProject, CreateFormBinding, FormBinding, FormBindingsResult, FormPurpose, SyncedFormItem } from '../../types/formCatalog';
import { formatAppDate } from '../../utils/dateTime';
import { buildFormBindingReview, FORM_PURPOSE_LABELS } from '../../utils/patientLinkReview';
import CatalogPageState from './CatalogPageState';

export function FormBindingConfirmation({ project, form, purpose }: { project: CatalogProject; form: CatalogForm; purpose: FormPurpose }) {
  const { label: uiLabel } = useInterface();
  return <Box sx={{ display: 'grid', gap: 1 }}>
    <Typography>{uiLabel("项目：")}{project.name}（#{project.project_id}）</Typography>
    <Typography>{uiLabel("问卷：")}{form.title}（#{form.form_id}）</Typography>
    <Typography>{uiLabel("正式版本：")}{form.current_version?.version}</Typography>
    <Typography>{uiLabel("用途：")}{FORM_PURPOSE_LABELS[purpose]}</Typography>
    <Typography color="text.secondary">{uiLabel("仍需核验中心、患者及操作者授权")}</Typography>
  </Box>;
}

export default function FormBindingPanel({ requestChange, onGuard, project, syncRevision = 0 }: PanelGuard & { project: CatalogProject | null; syncRevision?: number }) {
  const { label: uiLabel, text } = useInterface();
  const [syncedForms, setSyncedForms] = useState<SyncedFormItem[]>([]);
  const [syncedLoading, setSyncedLoading] = useState(false);
  const loader = useCallback((cursor: string | undefined, signal: AbortSignal) => formCatalog.forms(project?.project_id || 0, { cursor }, signal), [project?.project_id]);
  const forms = useFormCatalog<CatalogForm>(`forms:${project?.project_id || 0}`, project ? loader : null);
  const [formId, setFormId] = useState(0);
  const [verifiedForm, setVerifiedForm] = useState<CatalogForm | null>(null);
  const [versionLoading, setVersionLoading] = useState(false);
  const [versionError, setVersionError] = useState<string | null>(null);
  const [versionRevision, setVersionRevision] = useState(0);
  const [purpose, setPurpose] = useState<FormPurpose | ''>('');
  const [evidence, setEvidence] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [review, setReview] = useState<CreateFormBinding | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [bindings, setBindings] = useState<FormBindingsResult | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [revoking, setRevoking] = useState<FormBinding | null>(null);
  const [reason, setReason] = useState('');

  usePanelGuard(onGuard, Boolean(evidence || confirmed || (revoking && reason)), busy);
  const clearFeedback = () => { setError(null); setNotice(null); };
  const cancelRevoke = () => requestChange(() => {
    setRevoking(null); setReason(''); clearFeedback();
  }, !!reason);

  useEffect(() => {
    setVerifiedForm(null); setVersionError(null); setConfirmed(false);
    if (!project || !formId) return;
    const controller = new AbortController(); setVersionLoading(true);
    formCatalog.formVersion(project.project_id, formId, controller.signal).then(({ data }) => {
      if (data.source?.system !== project.source.system || data.source.environment !== project.source.environment
          || data.form.project_id !== project.project_id || data.form.form_id !== formId || data.version.form_id !== formId) throw new Error('Changed form version');
      if (!controller.signal.aborted) setVerifiedForm({ ...data.form, current_version: data.version });
    }).catch(cause => { if (!controller.signal.aborted) setVersionError(formCatalogError(cause, '问卷正式版本核验失败，请重新选择。')); })
      .finally(() => { if (!controller.signal.aborted) setVersionLoading(false); });
    return () => controller.abort();
  }, [project, formId, versionRevision]);

  useEffect(() => {
    if (!project) { setSyncedForms([]); return; }
    const controller = new AbortController();
    setSyncedLoading(true);
    formCatalog.syncedForms(project.project_id, controller.signal)
      .then(({ data }) => { if (!controller.signal.aborted) setSyncedForms(data.items || []); })
      .catch(() => { /* optional synced snapshot card */ })
      .finally(() => { if (!controller.signal.aborted) setSyncedLoading(false); });
    return () => controller.abort();
  }, [project, syncRevision, revision]);

  useEffect(() => {
    const controller = new AbortController(); setListLoading(true); setListError(null); setBindings(null);
    formCatalog.formBindings(page * 20, 20, controller.signal).then(({ data }) => {
      if (!Array.isArray(data.items) || typeof data.total !== 'number') throw new Error('Invalid bindings page');
      if (!controller.signal.aborted) setBindings(data);
    }).catch(cause => { if (!controller.signal.aborted) setListError(formCatalogError(cause, '问卷用途列表加载失败。')); })
      .finally(() => { if (!controller.signal.aborted) setListLoading(false); });
    return () => controller.abort();
  }, [page, revision]);

  const prepareReview = () => {
    setError(null); setNotice(null);
    try { setReview(buildFormBindingReview({ project, form: verifiedForm, purpose, evidenceReference: evidence, confirmed })); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '请检查问卷用途信息。'); }
  };
  const save = async () => {
    if (!review || busy) return;
    setBusy(true); setError(null);
    try {
      const { data } = await formCatalog.createFormBinding(review);
      if (!data?.id || data.status !== 'active' || data.project_id !== review.project_id
          || data.form_id !== review.form_id || data.version !== review.version || data.purpose !== review.purpose
          || data.version_ref?.definition_sha256?.toLowerCase() !== review.expected_definition_sha256.toLowerCase()) {
        setError('问卷回执不符，请先刷新列表核实。'); return;
      }
      setReview(null); setEvidence(''); setConfirmed(false);
      setNotice('问卷用途已保存。'); setPage(0); setRevision(value => value + 1);
    } catch (cause) {
      if (isStaleReview(cause)) {
        setReview(null); setEvidence(''); setConfirmed(false); setVersionRevision(v => v + 1);
        setError('来源已变化，已重新请求资料。请重新核实后提交。');
      } else setError(formCatalogError(cause, '暂时无法确认保存结果，请先核对记录。'));
    }
    finally { setBusy(false); }
  };
  const revoke = async () => {
    if (busy || !revoking || !reason.trim()) return;
    setBusy(true); setError(null);
    try {
      const { data } = await formCatalog.revokeFormBinding(revoking.id, reason.trim());
      if (data?.id !== revoking.id || data.status !== 'revoked') {
        setError('撤销回执不符，请先刷新列表核实。'); return;
      }
      setRevoking(null); setReason('');
      setNotice('问卷用途已撤销，历史记录保留。'); setRevision(value => value + 1);
    } catch (cause) { setError(formCatalogError(cause, '撤销失败，请刷新后重试。')); }
    finally { setBusy(false); }
  };

  return <>
    {notice && <Alert severity="success" sx={{ mb: 2 }}>{notice}</Alert>}
    {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
    {project && <Paper variant="outlined" sx={{ p: { xs: 2, md: 3 }, mb: 3 }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1} sx={{ mb: 1 }}>
        <Box>
          <Typography variant="h6">{text('已同步的项目问卷清单', 'Synced project questionnaires')}</Typography>
          <Typography variant="body2" color="text.secondary">
            {text('展示已同步到本系统的问卷及用途绑定状态；谁填哪张、什么时候填在「问卷填报任务」中安排。',
              'Shows questionnaires synced to this system and their binding status. Assign fill tasks in Fill tasks.')}
          </Typography>
        </Box>
        <Button size="small" variant="outlined" component={Link} to="/app/admin/form-fill">{text('前往问卷填报任务', 'Open fill tasks')}</Button>
      </Stack>
      {syncedLoading && <CircularProgress size={20} sx={{ my: 1 }} />}
      {!syncedLoading && syncedForms.length === 0 && <Typography variant="body2" color="text.secondary">
        {text('尚未同步该项目问卷，请点击上方「立即同步（人员+问卷）」。', 'No synced questionnaires yet. Click "Sync people & forms" above.')}
      </Typography>}
      {syncedForms.length > 0 && <TableContainer sx={{ overflowX: 'auto' }}><Table size="small" sx={{ minWidth: 620 }}>
        <TableHead><TableRow>
          <TableCell>{text('问卷', 'Questionnaire')}</TableCell>
          <TableCell>{text('当前正式版本', 'Current version')}</TableCell>
          <TableCell>{text('绑定状态', 'Binding status')}</TableCell>
          <TableCell>{text('同步时间', 'Synced at')}</TableCell>
          <TableCell></TableCell>
        </TableRow></TableHead>
        <TableBody>{syncedForms.map(item => <TableRow key={item.form_id}>
          <TableCell>{item.title}<br /><Typography variant="caption" color="text.secondary">#{item.form_id}</Typography></TableCell>
          <TableCell>{item.current_version ? `v${item.current_version.version}` : text('无正式版本', 'No published version')}</TableCell>
          <TableCell><Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
            {item.bindings.length > 0
              ? item.bindings.map(b => <Chip key={b.id} size="small" color="success" label={`${FORM_PURPOSE_LABELS[b.purpose] || b.purpose} (v${b.version})`} />)
              : <Chip size="small" label={text('未绑定用途', 'Unbound')} />}
            {item.has_newer_version && <Chip size="small" color="warning" label={text('有新版本', 'Newer version')} />}
            {item.source_closed && <Chip size="small" color="error" variant="outlined" label={text('来源已关闭', 'Closed at source')} />}
          </Stack></TableCell>
          <TableCell>{item.synced_at ? formatAppDate(item.synced_at, 'minute') : '—'}</TableCell>
          <TableCell>
            {!item.source_closed && item.current_version && <Button size="small" onClick={() => requestChange(() => {
              setFormId(item.form_id); setPurpose(''); setEvidence(''); setConfirmed(false); clearFeedback();
            })}>{text('选择绑定', 'Select')}</Button>}
          </TableCell>
        </TableRow>)}</TableBody>
      </Table></TableContainer>}
    </Paper>}
    <Paper variant="outlined" sx={{ p: { xs: 2, md: 3 }, mb: 3 }}>
      <Typography variant="h6" gutterBottom>{uiLabel("选择正式问卷及用途")}</Typography>
      {!project && <Typography color="text.secondary" sx={{ mb: 2 }}>{uiLabel("请先选择来源项目。")}</Typography>}
      <TextField select fullWidth label={uiLabel("项目问卷")} value={formId || ''} disabled={!project || forms.loading || busy} onChange={event => { const next = Number(event.target.value);
        requestChange(() => { setFormId(next); setPurpose(''); setEvidence(''); setConfirmed(false); clearFeedback(); }); }}>
        <MenuItem value="" disabled>{uiLabel("请选择问卷")}</MenuItem>
        {forms.items.map(form => <MenuItem sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }} key={form.form_id} value={form.form_id}>{form.title} {uiLabel("· 问卷 #")}{form.form_id}{form.current_version ? ` · 版本 ${form.current_version.version}` : ' · 暂无正式版本'}</MenuItem>)}
      </TextField><CatalogPageState {...forms} />
      {project && !forms.loading && !forms.error && forms.items.length === 0 && <Typography variant="body2" sx={{ mt: 1 }}>{uiLabel("该项目没有获授权的有效问卷。")}</Typography>}
      {versionLoading && <CircularProgress size={20} sx={{ mt: 2 }} />}
      {versionError && <Alert severity="error" sx={{ mt: 2 }} action={<Button onClick={() => setVersionRevision(value => value + 1)}>{uiLabel("重试")}</Button>}>{versionError}</Alert>}
      {verifiedForm && <Alert severity="info" sx={{ mt: 2 }}>{uiLabel("已核实问卷 #")}{verifiedForm.form_id} {uiLabel("的版本")}{' '}{verifiedForm.current_version?.version}。</Alert>}
      <TextField select fullWidth sx={{ mt: 2 }} label={uiLabel("业务用途")} value={purpose} disabled={busy} onChange={event => { const next = event.target.value as FormPurpose;
        requestChange(() => { setPurpose(next); setEvidence(''); setConfirmed(false); clearFeedback(); }); }}>
        <MenuItem value="" disabled>{uiLabel("请明确选择用途")}</MenuItem>
        {(Object.keys(FORM_PURPOSE_LABELS) as FormPurpose[]).map(value => <MenuItem key={value} value={value}>{FORM_PURPOSE_LABELS[value]}</MenuItem>)}
      </TextField>
      <TextField fullWidth sx={{ mt: 2 }} label={uiLabel("用途核实依据引用")} value={evidence} inputProps={{ maxLength: 256 }} disabled={busy} onChange={event => { setEvidence(event.target.value); setConfirmed(false); clearFeedback(); }} helperText={uiLabel("填写正式表单选择依据或审批记录编号，不粘贴患者资料。")} />
      <FormControlLabel sx={{ mt: 1 }} control={<Checkbox checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />} label={uiLabel("我已核实该问卷版本适用于所选用途")} />
      <Box sx={{ mt: 1 }}><Button variant="contained" disabled={busy || !verifiedForm || versionLoading || !purpose || !confirmed || !evidence.trim()} onClick={prepareReview}>{uiLabel("核对问卷用途")}</Button></Box>
    </Paper>
    <Paper variant="outlined" sx={{ p: { xs: 2, md: 3 } }}>
      <Typography variant="h6" gutterBottom>{uiLabel("全部项目 · 已记录的问卷用途")}</Typography>
      {listLoading && <CircularProgress size={22} />}
      {listError && <Alert severity="error" action={<Button onClick={() => setRevision(value => value + 1)}>{uiLabel("重试")}</Button>}>{listError}</Alert>}
      {bindings && <><TableContainer sx={{ overflowX: 'auto' }}><Table size="small" sx={{ minWidth: 620 }}><TableHead><TableRow><TableCell>{uiLabel("项目 / 问卷")}</TableCell><TableCell>{uiLabel("版本 / 用途")}</TableCell><TableCell>{uiLabel("状态")}</TableCell><TableCell>{uiLabel("操作")}</TableCell></TableRow></TableHead><TableBody>{bindings.items.map(binding => <TableRow key={binding.id}>
        <TableCell>{binding.title}<br /><Typography variant="caption">{uiLabel("项目")}{' '}{binding.project_id} {uiLabel("/ 问卷")}{' '}{binding.form_id}</Typography></TableCell>
        <TableCell>{uiLabel("版本")}{' '}{binding.version}<br />{FORM_PURPOSE_LABELS[binding.purpose] || binding.purpose}</TableCell>
        <TableCell><Chip size="small" label={binding.status === 'active' ? '已记录' : binding.status === 'revoked' ? '已撤销' : binding.status} color={binding.status === 'active' ? 'success' : 'default'} /></TableCell>
        <TableCell><Button size="small" color="error" disabled={busy || binding.status !== 'active'} onClick={() => { clearFeedback(); setRevoking(binding); setReason(''); }}>{uiLabel("撤销")}</Button></TableCell>
      </TableRow>)}</TableBody></Table></TableContainer>
      {bindings.items.length === 0 && <Typography sx={{ py: 2 }} color="text.secondary">{uiLabel("暂无问卷用途记录。")}</Typography>}
      <Box sx={{ mt: 2, display: 'flex', gap: 1, alignItems: 'center' }}><Button disabled={page === 0 || listLoading} onClick={() => setPage(value => value - 1)}>{uiLabel("上一页")}</Button><Typography variant="body2">第 {page + 1} 页，共 {bindings.total} 条</Typography><Button disabled={(page + 1) * 20 >= bindings.total || listLoading} onClick={() => setPage(value => value + 1)}>{uiLabel("下一页")}</Button></Box></>}
    </Paper>
    <Dialog sx={formDialogSx} open={Boolean(review)} onClose={() => { if (!busy) setReview(null); }} fullWidth maxWidth="sm"><DialogTitle>{uiLabel("确认问卷用途")}</DialogTitle><DialogContent>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {review && project && verifiedForm && <FormBindingConfirmation project={project} form={verifiedForm} purpose={review.purpose} />}
      {review && <Typography variant="body2" sx={{ mt: 2, overflowWrap: 'anywhere' }}>{uiLabel("核实依据：")}{review.evidence_reference}</Typography>}
    </DialogContent><DialogActions><Button disabled={busy} onClick={() => setReview(null)}>{uiLabel("返回核对")}</Button><Button variant="contained" disabled={busy} onClick={() => void save()}>{busy ? '保存中…' : '确认用途'}</Button></DialogActions></Dialog>
    <Dialog sx={formDialogSx} open={Boolean(revoking)} onClose={cancelRevoke} fullWidth maxWidth="sm"><DialogTitle>{uiLabel("撤销问卷用途")}</DialogTitle><DialogContent>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {revoking && <Box sx={{ mb: 2 }}>
        <Typography>{revoking.title}</Typography>
        <Typography>项目 #{revoking.project_id} / 问卷 #{revoking.form_id}</Typography>
        <Typography>版本 {revoking.version} · {FORM_PURPOSE_LABELS[revoking.purpose] || revoking.purpose}</Typography>
      </Box>}
      <Typography sx={{ mb: 2 }}>{uiLabel("撤销后保留历史记录。请填写原因。")}</Typography><TextField autoFocus fullWidth label={uiLabel("撤销原因")} disabled={busy} value={reason} inputProps={{ maxLength: 256 }} onChange={event => setReason(event.target.value)} />
    </DialogContent><DialogActions><Button variant="contained" disabled={busy} onClick={cancelRevoke}>{uiLabel("取消")}</Button><Button variant="contained" color="error" disabled={busy || !reason.trim()} onClick={() => void revoke()}>{uiLabel("确认撤销")}</Button></DialogActions></Dialog>
  </>;
}
