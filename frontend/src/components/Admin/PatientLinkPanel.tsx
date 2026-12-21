import { useInterface } from '../../interface/InterfaceProvider';
import { useEffect, useState } from 'react';
import {
  Alert, Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, FormControlLabel, MenuItem, Paper, Table, TableBody, TableCell, TableContainer,
  TableHead, TableRow, TextField, Typography,
} from '@mui/material';
import { formDialogSx } from '../../hooks/useFormExit';
import { type PanelGuard, usePanelGuard } from './useAdminScope';
import { formCatalog, formCatalogError, isStaleReview } from '../../services/formCatalog';
import type { ImportedPerson, CatalogCenter, CatalogProject, CatalogSubject, CreatePatientLink, LocalLinkPatient, PatientLink, PatientLinksResult, PatientReference } from '../../types/formCatalog';
import { matchesReviewedPatient, buildPatientContextReview, buildPatientLinkReview, canAddPatientContext } from '../../utils/patientLinkReview';

export function PatientLinkConfirmation({ localPatientId, localName, project, center, subject, reference }: {
  localPatientId: string; localName: string; project: CatalogProject; center: CatalogCenter; subject: CatalogSubject; reference: PatientReference;
}) {
  const { label: uiLabel } = useInterface();
  return <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 1 }}>
    <Typography>{uiLabel("康复患者：")}{localName}（{localPatientId}）</Typography>
    <Typography>{uiLabel("来源项目：")}{project.name}（#{project.project_id}）</Typography>
    <Typography>{uiLabel("来源中心：")}{center.name || center.center_code}（#{center.center_id}）</Typography>
    <Typography>{uiLabel("受试者：")}{subject.display_name || '姓名待核实'} · {subject.code || '无代码'}（#{subject.subject_id}）</Typography>
    <Typography>{uiLabel("患者档案编号：")}{reference.patient_id}{uiLabel("；机构档案编号：")}{reference.patient_archive_id}</Typography>
    <Alert severity="warning">{uiLabel("请确认已在系统外核实这是同一位患者。关联不会变更现有医护分配或账号权限。")}</Alert>
  </Box>;
}

export default function PatientLinkPanel({ requestChange, onGuard, project, center, subject, suggested, onChanged }: PanelGuard & {
  onChanged?: () => void;
  suggested?: ImportedPerson | null; project: CatalogProject | null; center: CatalogCenter | null; subject: CatalogSubject | null;
}) {
  const { label: uiLabel } = useInterface();
  const [reference, setReference] = useState<PatientReference | null>(null);
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const [referenceLoading, setReferenceLoading] = useState(false);
  const [referenceRevision, setReferenceRevision] = useState(0);
  const [patients, setPatients] = useState<LocalLinkPatient[]>([]);
  const [patientOffset, setPatientOffset] = useState(0);
  const [picked, setPicked] = useState<LocalLinkPatient>();
  const [patientsMore, setPatientsMore] = useState(false);
  const [patientsLoading, setPatientsLoading] = useState(false);
  const [patientsError, setPatientsError] = useState<string | null>(null);
  const [patientRevision, setPatientRevision] = useState(0);
  const [localPatientId, setLocalPatientId] = useState('');
  const candidate = suggested?.role === 'patient' && suggested.role_mutable && reference && suggested.source_person_ref === 'patient:' + reference.patient_id
    ? suggested : undefined;
  const choices = picked && !patients.some(p => p.id === picked.id) ? [picked, ...patients] : patients;
  const choose = (person?: LocalLinkPatient) => requestChange(() => {
    setPicked(person); setLocalPatientId(person?.id || ''); setVerified(false); setEvidence(''); clearFeedback();
  });
  const [evidence, setEvidence] = useState('');
  const [verified, setVerified] = useState(false);
  const [review, setReview] = useState<CreatePatientLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [links, setLinks] = useState<PatientLinksResult | null>(null);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [linksLoading, setLinksLoading] = useState(false);
  const [revoking, setRevoking] = useState<PatientLink | null>(null);
  const [reason, setReason] = useState('');
  const [contextLink, setContextLink] = useState<PatientLink | null>(null);
  const [contextEvidence, setContextEvidence] = useState('');
  const [contextVerified, setContextVerified] = useState(false);

  usePanelGuard(onGuard, Boolean(evidence || verified || (contextLink && (contextEvidence || contextVerified)) || (revoking && reason)), busy);
  const clearFeedback = () => { setError(null); setNotice(null); };
  const cancelRevoke = () => requestChange(() => {
    setRevoking(null); setReason(''); clearFeedback();
  }, !!reason);
  const cancelContext = () => requestChange(() => {
    setContextLink(null); setContextEvidence(''); setContextVerified(false); clearFeedback();
  }, !!contextEvidence || contextVerified);
  const refreshReference = () => {
    setReview(null); setContextLink(null); setVerified(false); setEvidence('');
    setContextEvidence(''); setContextVerified(false); setReferenceRevision(v => v + 1);
  };
  useEffect(() => {
    if (!project || !center || !subject) return;
    const controller = new AbortController(); setReferenceLoading(true); setReference(null); setReferenceError(null);
    formCatalog.patientReference(project.project_id, center.center_id, subject.subject_id, controller.signal)
      .then(({ data }) => { if (!controller.signal.aborted) setReference(data); })
      .catch(cause => { if (!controller.signal.aborted) setReferenceError(formCatalogError(cause, '来源患者档案核验失败。')); })
      .finally(() => { if (!controller.signal.aborted) setReferenceLoading(false); });
    return () => controller.abort();
  }, [project, center, subject, referenceRevision]);

  useEffect(() => {
    const controller = new AbortController(); setPatientsLoading(true); setPatientsError(null);
    formCatalog.localPatients(patientOffset, 20, controller.signal).then(({ data, headers }) => {
      if (!Array.isArray(data) || data.some(item => typeof item.id !== 'string')) throw new Error('Invalid local patients');
      if (!controller.signal.aborted) { setPatients(data); setPatientsMore(headers['x-total-count'] != null ? patientOffset + data.length < Number(headers['x-total-count']) : data.length === 20); }
    }).catch(cause => { if (!controller.signal.aborted) setPatientsError(formCatalogError(cause, '康复患者列表加载失败。')); })
      .finally(() => { if (!controller.signal.aborted) setPatientsLoading(false); });
    return () => controller.abort();
  }, [patientOffset, patientRevision]);

  useEffect(() => {
    const controller = new AbortController(); setLinksLoading(true); setLinksError(null); setLinks(null);
    formCatalog.links(page * 20, 20, controller.signal).then(({ data }) => {
      if (!Array.isArray(data.items) || typeof data.total !== 'number') throw new Error('Invalid links page');
      if (!controller.signal.aborted) setLinks(data);
    }).catch(cause => { if (!controller.signal.aborted) setLinksError(formCatalogError(cause, '患者关联列表加载失败。')); })
      .finally(() => { if (!controller.signal.aborted) setLinksLoading(false); });
    return () => controller.abort();
  }, [page, revision]);

  const prepareReview = () => {
    setError(null); setNotice(null);
    try { setReview(buildPatientLinkReview({ localPatientId, project, center, subject, reference, evidenceReference: evidence, identityVerified: verified })); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '请检查关联资料。'); }
  };
  const save = async () => {
    if (!review || busy) return;
    setBusy(true); setError(null);
    try {
      const { data } = await formCatalog.createLink(review);
      if (!matchesReviewedPatient(data, review) || data.local_patient_id !== review.local_patient_id) {
        setError('关联回执不符，请先刷新列表核实。'); return;
      }
      setReview(null); setEvidence(''); setVerified(false);
      setNotice('患者关联已保存。'); setPage(0); setRevision(value => value + 1); onChanged?.();
    } catch (cause) {
      if (isStaleReview(cause)) {
        refreshReference();
        setError('来源已变化，已重新请求资料。请重新核实后提交。');
      } else setError(formCatalogError(cause, '暂时无法确认保存结果，请先核对记录。'));
    }
    finally { setBusy(false); }
  };
  const revoke = async () => {
    if (busy || !revoking || !reason.trim()) return;
    setBusy(true); setError(null);
    try {
      const { data } = await formCatalog.revokeLink(revoking.id, reason.trim());
      if (data?.id !== revoking.id || data.status !== 'revoked') {
        setError('撤销回执不符，请先刷新列表核实。'); return;
      }
      setRevoking(null); setReason('');
      setNotice('患者关联已撤销，历史记录保留。'); setRevision(value => value + 1); onChanged?.();
    } catch (cause) { setError(formCatalogError(cause, '撤销失败，请刷新后重试。')); }
    finally { setBusy(false); }
  };
  const addContext = async () => {
    if (!contextLink || busy) return;
    setBusy(true); setError(null);
    try {
      const body = buildPatientContextReview(contextLink, { localPatientId: contextLink.local_patient_id,
        project, center, subject, reference, evidenceReference: contextEvidence, identityVerified: contextVerified });
      const { data } = await formCatalog.addLinkContext(contextLink.id, body);
      if (!matchesReviewedPatient(data, body) || data.id !== contextLink.id) {
        setError('追加回执不符，请先刷新列表核实。'); return;
      }
      setContextEvidence(''); setContextVerified(false); setContextLink(null);
      setNotice('已追加项目患者引用，原关联和历史记录保留。'); setRevision(value => value + 1); onChanged?.();
    } catch (cause) {
      if (isStaleReview(cause)) refreshReference();
      setError(formCatalogError(cause, '追加结果待核实，请刷新后检查。'));
    }
    finally { setBusy(false); }
  };

  return <>
    {notice && <Alert severity="success" sx={{ mb: 2 }}>{notice}</Alert>}
    {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
    <Paper variant="outlined" sx={{ p: { xs: 2, md: 3 }, mb: 3 }}>
      <Typography variant="h6" gutterBottom>{uiLabel("核实并关联现有康复患者")}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{uiLabel("每位患者保留一个主关联。患者已有主关联时，请在下方记录中追加同一患者的新项目引用。")}</Typography>
      {!subject && <Typography color="text.secondary" sx={{ mb: 2 }}>{uiLabel("请先选择来源项目、中心和受试者代码。")}</Typography>}
      {referenceLoading && <CircularProgress size={20} />}
      {referenceError && <Alert severity="error" action={<Button onClick={() => setReferenceRevision(value => value + 1)}>{uiLabel("重试")}</Button>} sx={{ mb: 2 }}>{referenceError}</Alert>}
      {reference && <Alert severity="info" sx={{ mb: 2 }}>{uiLabel("来源患者编号")}{' '}{reference.patient_id}{uiLabel("，机构档案编号")}{' '}{reference.patient_archive_id}{uiLabel("。请依据正式核验记录确认与下方患者的对应关系。")}</Alert>}
      {candidate && !localPatientId && <Button onClick={() => choose(candidate)}>选择同一来源的患者：{candidate.name}</Button>}
      <TextField select fullWidth label={uiLabel("已有康复患者")} value={localPatientId} disabled={patientsLoading || busy} onChange={event => { const next = event.target.value;
        choose(choices.find(p => p.id === next)); }}>
        <MenuItem value="" disabled>{uiLabel("请选择已建档患者")}</MenuItem>
        {choices.map(patient => <MenuItem sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }} disabled={patient.status === '停用'} key={patient.id} value={patient.id}>{patient.name || '未命名患者'} · 尾号 {patient.id.slice(-6)}{patient.status ? ` · ${patient.status}` : ''}</MenuItem>)}
      </TextField>
      {patientsError && <Alert severity="error" sx={{ mt: 1 }} action={<Button onClick={() => setPatientRevision(value => value + 1)}>{uiLabel("重试")}</Button>}>{patientsError}</Alert>}
      {(patientsMore || patientOffset > 0) && <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Button disabled={!patientOffset || patientsLoading} onClick={() => setPatientOffset(patientOffset - 20)}>上一页</Button>
        <Typography variant="body2">第 {patientOffset / 20 + 1} 页</Typography>
        <Button disabled={!patientsMore || patientsLoading} onClick={() => setPatientOffset(patientOffset + 20)}>下一页</Button>
      </Box>}
      {!patientsLoading && !patientsError && patients.length === 0 && <Typography variant="body2" sx={{ mt: 1 }}>{uiLabel("暂无已建档康复患者，需先完成患者建档。")}</Typography>}
      <TextField fullWidth sx={{ mt: 2 }} label={uiLabel("核实依据引用")} value={evidence} inputProps={{ maxLength: 256 }} disabled={busy} onChange={event => { setEvidence(event.target.value); setVerified(false); clearFeedback(); }} helperText={uiLabel("填写审批单或核验记录编号；不要粘贴证件号码、病历或影像资料。")} />
      <FormControlLabel sx={{ mt: 1 }} control={<Checkbox checked={verified} disabled={busy} onChange={event => setVerified(event.target.checked)} />} label={uiLabel("我已核实来源档案和所选康复记录属于同一位患者")} />
      <Box sx={{ mt: 1 }}><Button variant="contained" disabled={busy || !reference || referenceLoading || !localPatientId || !verified || !evidence.trim()} onClick={prepareReview}>{uiLabel("核对关联信息")}</Button></Box>
    </Paper>
    <Paper variant="outlined" sx={{ p: { xs: 2, md: 3 } }}>
      <Typography variant="h6" gutterBottom>{uiLabel("全部项目 · 已记录的患者关联")}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{uiLabel("此处保留人工核实记录；实际使用前仍需重新核验来源授权和患者项目上下文。")}</Typography>
      {linksLoading && <CircularProgress size={22} />}
      {linksError && <Alert severity="error" action={<Button onClick={() => setRevision(value => value + 1)}>{uiLabel("重试")}</Button>}>{linksError}</Alert>}
      {links && <><TableContainer sx={{ containerType: 'inline-size' }}><Table size="small" sx={{
        '@container (max-width: 660px)': {
          '&, & tbody': { display: 'block' }, '& thead': { position:'absolute', width:'1px', height:'1px', clipPath:'inset(50%)', overflow:'hidden' },
          '& tr': { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', py: 1.5, borderBottom: 1, borderColor: 'divider' },
          '& td': { display: 'block', border: 0, p: 0.5, overflowWrap: 'anywhere' },
          '& td:nth-of-type(3)': { gridArea: '1 / 2' },
          '& td:nth-of-type(2), & td:last-child': { gridColumn: '1/-1' },
        }
      }}><TableHead><TableRow><TableCell>{uiLabel("康复患者编号")}</TableCell><TableCell>{uiLabel("来源档案")}</TableCell><TableCell>{uiLabel("状态")}</TableCell><TableCell>{uiLabel("操作")}</TableCell></TableRow></TableHead>
        <TableBody>{links.items.map(link => <TableRow key={link.id}>
          <TableCell sx={{ overflowWrap: 'anywhere' }}>{link.local_patient_name || '姓名待核实'}<Typography variant="body2">尾号 {link.local_patient_id.slice(-6)}</Typography></TableCell>
          <TableCell>{uiLabel("来源患者")}{' '}{link.reference.patient_id}{(link.references || [link.reference]).map(item => <Typography key={`${item.project_id}:${item.center_id}:${item.subject_id}`} variant="body2">{uiLabel("项目")}{' '}{item.project_id} {uiLabel("/ 中心")}{' '}{item.center_id} {uiLabel("/ 受试者")}{' '}{item.subject_id}</Typography>)}</TableCell>
          <TableCell><Chip size="small" label={link.status === 'verified' ? '已核实记录' : link.status === 'revoked' ? '已撤销' : link.status} color={link.status === 'verified' ? 'success' : 'default'} /></TableCell>
          <TableCell><Button size="small" disabled={busy || !canAddPatientContext(link, reference)} onClick={() => { clearFeedback(); setContextLink(link); setContextEvidence(''); setContextVerified(false); setError(null); }}>{uiLabel("追加当前项目引用")}</Button><Button size="small" color="error" disabled={busy || link.status !== 'verified'} onClick={() => { clearFeedback(); setRevoking(link); setReason(''); }}>{uiLabel("撤销")}</Button></TableCell>
        </TableRow>)}</TableBody></Table></TableContainer>
        {links.items.length === 0 && <Typography sx={{ py: 2 }} color="text.secondary">{uiLabel("暂无患者关联记录。")}</Typography>}
        <Box sx={{ mt: 2, display: 'flex', gap: 1, alignItems: 'center' }}><Button disabled={page === 0 || linksLoading} onClick={() => setPage(value => value - 1)}>{uiLabel("上一页")}</Button><Typography variant="body2">第 {page + 1} 页，共 {links.total} 条</Typography><Button disabled={(page + 1) * 20 >= links.total || linksLoading} onClick={() => setPage(value => value + 1)}>{uiLabel("下一页")}</Button></Box></>}
    </Paper>
    <Dialog sx={formDialogSx} open={Boolean(review)} onClose={() => { if (!busy) setReview(null); }} fullWidth maxWidth="sm">
      <DialogTitle>{uiLabel("确认患者对应关系")}</DialogTitle><DialogContent>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {project && center && subject && reference && review && <PatientLinkConfirmation localPatientId={review.local_patient_id} localName={choices.find(patient => patient.id === review.local_patient_id)?.name || '未命名患者'} project={project} center={center} subject={subject} reference={reference} />}
        {review && <Typography variant="body2" sx={{ mt: 2, overflowWrap: 'anywhere' }}>{uiLabel("核实依据：")}{review.evidence_reference}</Typography>}
      </DialogContent><DialogActions><Button disabled={busy} onClick={() => setReview(null)}>{uiLabel("返回核对")}</Button><Button variant="contained" disabled={busy} onClick={() => void save()}>{busy ? '保存中…' : '确认关联'}</Button></DialogActions>
    </Dialog>
    <Dialog sx={formDialogSx} open={Boolean(revoking)} onClose={cancelRevoke} fullWidth maxWidth="sm"><DialogTitle>{uiLabel("撤销患者关联")}</DialogTitle><DialogContent>{error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}{revoking && <Box sx={{ mb: 2 }}>
        <Typography>康复患者：{revoking.local_patient_name || '姓名待核实'} · {revoking.local_patient_id}</Typography>
        <Typography>来源患者：#{revoking.reference.patient_id} · {revoking.reference.source.environment}</Typography>
        <Typography color="error">将撤销整条关联，涉及以下所有项目引用：</Typography>
        {(revoking.references || [revoking.reference]).map(ref =>
          <Typography key={[ref.project_id, ref.center_id, ref.subject_id].join(':')}>
            项目 #{ref.project_id} / 中心 #{ref.center_id} / 受试者 #{ref.subject_id} / 档案 #{ref.patient_archive_id}
          </Typography>)}
      </Box>}
      <Typography sx={{ mb: 2 }}>{uiLabel("撤销后保留历史记录。请填写具体原因，账号及医护分配不会因此改变。")}</Typography><TextField autoFocus fullWidth label={uiLabel("撤销原因")} disabled={busy} value={reason} inputProps={{ maxLength: 256 }} onChange={event => setReason(event.target.value)} /></DialogContent><DialogActions><Button disabled={busy} onClick={cancelRevoke}>{uiLabel("取消")}</Button><Button color="error" disabled={busy || !reason.trim()} onClick={() => void revoke()}>{uiLabel("确认撤销")}</Button></DialogActions></Dialog>
    <Dialog sx={formDialogSx} open={Boolean(contextLink)} onClose={cancelContext} fullWidth maxWidth="sm"><DialogTitle>{uiLabel("核实并追加项目引用")}</DialogTitle><DialogContent>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {contextLink && project && center && subject && reference && <PatientLinkConfirmation localPatientId={contextLink.local_patient_id} localName={contextLink.local_patient_name || '已关联患者'} project={project} center={center} subject={subject} reference={reference} />}
      <TextField fullWidth sx={{ mt: 2 }} label={uiLabel("追加引用的核实依据")} disabled={busy} value={contextEvidence} inputProps={{ maxLength: 256 }} onChange={event => { setContextEvidence(event.target.value); setContextVerified(false); }} helperText={uiLabel("仅填写核验记录编号，不粘贴个人敏感资料。")} />
      <FormControlLabel control={<Checkbox disabled={busy} checked={contextVerified} onChange={event => setContextVerified(event.target.checked)} />} label={uiLabel("我已核实本次项目受试者仍对应同一位患者")} />
    </DialogContent><DialogActions><Button disabled={busy} onClick={cancelContext}>{uiLabel("取消")}</Button><Button variant="contained" disabled={busy || !contextVerified || !contextEvidence.trim() || !contextLink || !canAddPatientContext(contextLink, reference)} onClick={() => void addContext()}>{uiLabel("确认追加")}</Button></DialogActions></Dialog>
  </>;
}
