import { useCallback, useEffect, useState } from 'react';
import {
  Alert, Autocomplete, Box, Button, Chip, CircularProgress, Dialog, DialogActions,
  DialogContent, DialogTitle, Paper, Stack, Table, TableBody, TableCell, TableContainer,
  TableHead, TableRow, TextField, Typography, useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { formDialogSx, useFormExit } from '../../hooks/useFormExit';
import DialogSummaryCard, { dialogActionsSx, dialogContentSx } from '../../components/common/DialogSummaryCard';
import { useAdminId } from '../../components/Admin/useAdminScope';
import { useInterface } from '../../interface/InterfaceProvider';
import { formatAppDate } from '../../utils/dateTime';
import {
  AccountBinding,
  AccountBindingOptions,
  AutoLinkResult,
  accountBindingErrorCopy,
  patientAccountBindingService,
} from '../../services/patientAccountBindings';

const dateText = (value?: string | null) =>
  formatAppDate(value, 'minute', { empty: '—' });

export default function AccountBindings({ embedded = false }: { embedded?: boolean } = {}) {
  const actor = useAdminId();
  return actor ? <BindingWorkspace key={actor} embedded={embedded} /> : null;
}

function BindingWorkspace({ embedded = false }: { embedded?: boolean }) {
  const isMobile = useMediaQuery(useTheme().breakpoints.down('md'));
  const { text, label: uiLabel } = useInterface();
  const [items, setItems] = useState<AccountBinding[]>([]);
  const [total, setTotal] = useState(0);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Create dialog
  const [creating, setCreating] = useState(false);
  const [options, setOptions] = useState<AccountBindingOptions>({ patients: [], accounts: [] });
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [selectedPatient, setSelectedPatient] = useState<AccountBindingOptions['patients'][number] | null>(null);
  const [selectedAccount, setSelectedAccount] = useState<AccountBindingOptions['accounts'][number] | null>(null);

  // Disable dialog
  const [disabling, setDisabling] = useState<AccountBinding | null>(null);

  // Auto-link dialog
  const [autoOpen, setAutoOpen] = useState(false);
  const [autoPreview, setAutoPreview] = useState<AutoLinkResult | null>(null);
  const [autoLoading, setAutoLoading] = useState(false);

  // Shared audit fields
  const [reviewer, setReviewer] = useState('');
  const [evidence, setEvidence] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState('');

  const exit = useFormExit(Boolean((creating && (selectedPatient || selectedAccount || reviewer || evidence)) || (disabling && (reviewer || evidence))), busy, () => {});

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await patientAccountBindingService.listBindings({
        limit: 100,
        status: statusFilter || undefined,
      });
      setItems(data.items || []);
      setTotal(data.total ?? 0);
    } catch (cause) {
      setError(accountBindingErrorCopy(cause));
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => { void load(); }, [load]);

  const openCreate = async () => {
    setDialogError('');
    setSelectedPatient(null);
    setSelectedAccount(null);
    setReviewer('');
    setEvidence('');
    setCreating(true);
    setOptionsLoading(true);
    try {
      const data = await patientAccountBindingService.getOptions();
      setOptions(data);
    } catch (cause) {
      setDialogError(accountBindingErrorCopy(cause));
    } finally {
      setOptionsLoading(false);
    }
  };

  const closeCreate = () => exit.requestChange(() => {
    setCreating(false);
    setSelectedPatient(null);
    setSelectedAccount(null);
    setReviewer('');
    setEvidence('');
    setDialogError('');
  }, Boolean(selectedPatient || selectedAccount || reviewer || evidence));

  const openDisable = (row: AccountBinding) => {
    setDialogError('');
    setReviewer('');
    setEvidence('');
    setDisabling(row);
  };

  const closeDisable = () => exit.requestChange(() => {
    setDisabling(null);
    setReviewer('');
    setEvidence('');
    setDialogError('');
  }, Boolean(reviewer || evidence));

  const openAutoLink = async () => {
    setDialogError('');
    setAutoPreview(null);
    setReviewer('');
    setEvidence('auto-link-batch');
    setAutoOpen(true);
    setAutoLoading(true);
    try {
      const data = await patientAccountBindingService.autoLink({
        reviewer: 'preview',
        evidence_reference: 'auto-link-preview',
        dry_run: true,
      });
      setAutoPreview(data);
    } catch (cause) {
      setDialogError(accountBindingErrorCopy(cause));
    } finally {
      setAutoLoading(false);
    }
  };

  const submitAutoLink = async () => {
    if (!autoPreview || autoPreview.matched.length === 0 || !reviewer.trim() || !evidence.trim() || busy) return;
    setBusy(true);
    setDialogError('');
    try {
      const res = await patientAccountBindingService.autoLink({
        reviewer: reviewer.trim(),
        evidence_reference: evidence.trim(),
        dry_run: false,
      });
      setAutoOpen(false);
      setNotice(text(
        `自动关联完成：成功 ${res.linked} 组` +
        (res.failed.length ? `，失败 ${res.failed.length} 组` : '') +
        (res.ambiguous.length ? `；跳过重名异常 ${res.ambiguous.length} 人（请手工处理）` : ''),
        `Auto-linked ${res.linked} pairs.`,
      ));
      await load();
    } catch (cause) {
      setDialogError(accountBindingErrorCopy(cause));
    } finally {
      setBusy(false);
    }
  };

  const submitCreate = async () => {
    if (!selectedPatient || !selectedAccount || !reviewer.trim() || !evidence.trim() || busy) return;
    setBusy(true);
    setDialogError('');
    try {
      await patientAccountBindingService.createBinding({
        patient_id: selectedPatient.id,
        account_id: selectedAccount.id,
        reviewer: reviewer.trim(),
        evidence_reference: evidence.trim(),
      });
      setCreating(false);
      setNotice(text(`已完成绑定：${selectedPatient.name} ↔ ${selectedAccount.name}`, `Bound ${selectedPatient.name} ↔ ${selectedAccount.name}`));
      await load();
    } catch (cause) {
      setDialogError(accountBindingErrorCopy(cause));
    } finally {
      setBusy(false);
    }
  };

  const submitDisable = async () => {
    if (!disabling || !reviewer.trim() || !evidence.trim() || busy) return;
    setBusy(true);
    setDialogError('');
    try {
      await patientAccountBindingService.disableBinding(disabling.patient_id, {
        reviewer: reviewer.trim(),
        evidence_reference: evidence.trim(),
      });
      setDisabling(null);
      setNotice(text(`已停用绑定：${disabling.patient_name || disabling.patient_id}`, `Disabled binding for ${disabling.patient_name || disabling.patient_id}`));
      await load();
    } catch (cause) {
      setDialogError(accountBindingErrorCopy(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box sx={{ overflowWrap: 'anywhere' }}>
      {exit.prompt}
      {!embedded && <WorkspaceHeading title={uiLabel('账号绑定管理')} />}

      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>{error}</Alert>}
      {notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice('')}>{notice}</Alert>}

      <Paper variant="outlined" sx={{ p: 2 }}>
        <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1} sx={{ mb: 1.5 }}>
          <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
            <Chip size="small" label={text(`全部 (${total})`, `All (${total})`)} color={statusFilter === '' ? 'primary' : 'default'} onClick={() => setStatusFilter('')} />
            <Chip size="small" label={text('已绑定', 'Verified')} color={statusFilter === 'verified' ? 'success' : 'default'} onClick={() => setStatusFilter('verified')} />
            <Chip size="small" label={text('已停用', 'Disabled')} color={statusFilter === 'disabled' ? 'default' : 'default'} variant={statusFilter === 'disabled' ? 'filled' : 'outlined'} onClick={() => setStatusFilter('disabled')} />
          </Stack>
          <Stack direction="row" spacing={1}>
            <Button size="small" disabled={loading} onClick={() => void load()}>{text('刷新', 'Refresh')}</Button>
            <Button size="small" variant="outlined" onClick={() => void openAutoLink()}>{text('自动关联', 'Auto-link')}</Button>
            <Button size="small" variant="contained" onClick={() => void openCreate()}>{text('新建绑定', 'New binding')}</Button>
          </Stack>
        </Stack>

        {loading && <CircularProgress size={20} sx={{ my: 1 }} />}
        {!loading && items.length === 0 && (
          <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
            {text('暂无账号绑定记录。可点击右上角「新建绑定」选择临床患者与登录账号。', 'No account bindings yet. Click New binding to create one.')}
          </Typography>
        )}

        {items.length > 0 && (
          <TableContainer sx={{ overflowX: 'auto' }}>
            <Table size="small" sx={{ minWidth: 660 }}>
              <TableHead><TableRow>
                <TableCell>{text('临床患者', 'Clinical patient')}</TableCell>
                <TableCell>{text('登录账号', 'Login account')}</TableCell>
                <TableCell>{text('状态', 'Status')}</TableCell>
                <TableCell>{text('绑定时间', 'Bound at')}</TableCell>
                <TableCell>{text('审核人 / 依据', 'Reviewer / Evidence')}</TableCell>
                <TableCell align="right">{text('操作', 'Action')}</TableCell>
              </TableRow></TableHead>
              <TableBody>
                {items.map(row => (
                  <TableRow key={`${row.patient_id}:${row.account_id}`}>
                    <TableCell>
                      <Typography fontWeight={600}>{row.patient_name || text('未命名患者', 'Unnamed patient')}</Typography>
                      <Typography variant="caption" color="text.secondary">{row.patient_id}</Typography>
                    </TableCell>
                    <TableCell>
                      <Typography fontWeight={600}>{row.account_name || text('未命名账号', 'Unnamed account')}</Typography>
                      <Typography variant="caption" color="text.secondary">{row.account_email || row.account_id}</Typography>
                    </TableCell>
                    <TableCell>
                      <Chip size="small"
                        color={row.status === 'verified' ? 'success' : 'default'}
                        label={row.status === 'verified' ? text('已绑定', 'Verified') : text('已停用', 'Disabled')} />
                    </TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>{dateText(row.bound_at)}</TableCell>
                    <TableCell>
                      <Typography variant="body2">{row.reviewer || '—'}</Typography>
                      <Typography variant="caption" color="text.secondary">{row.evidence_reference || '—'}</Typography>
                    </TableCell>
                    <TableCell align="right">
                      {row.status === 'verified' && (
                        <Button size="small" color="error" onClick={() => openDisable(row)}>
                          {text('停用绑定', 'Disable')}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </Paper>

      <Dialog sx={formDialogSx} open={creating} onClose={closeCreate} fullWidth maxWidth="sm">
        <DialogTitle>{text('新建患者账号绑定', 'Create account binding')}</DialogTitle>
        <DialogContent dividers sx={dialogContentSx}>
          <Stack spacing={2}>
            {dialogError && <Alert severity="error">{dialogError}</Alert>}
            {optionsLoading && <CircularProgress size={20} />}
            <Autocomplete
              options={options.patients}
              value={selectedPatient}
              onChange={(_, val) => setSelectedPatient(val)}
              getOptionLabel={item => `${item.name} · ${item.id.slice(-8)}`}
              isOptionEqualToValue={(a, b) => a.id === b.id}
              renderInput={params => <TextField {...params} required label={text('选择临床患者', 'Select clinical patient')} />}
            />
            <Autocomplete
              options={options.accounts}
              value={selectedAccount}
              onChange={(_, val) => setSelectedAccount(val)}
              getOptionLabel={item => `${item.name}${item.email ? ` (${item.email})` : ''} · ${item.id.slice(-6)}`}
              isOptionEqualToValue={(a, b) => a.id === b.id}
              renderInput={params => <TextField {...params} required label={text('选择患者登录账号', 'Select login account')} />}
            />
            <TextField required label={uiLabel('审核人')} value={reviewer} disabled={busy}
              inputProps={{ maxLength: 200 }} onChange={e => setReviewer(e.target.value)} />
            <TextField required label={uiLabel('凭证引用')} value={evidence} disabled={busy}
              inputProps={{ maxLength: 1024 }} onChange={e => setEvidence(e.target.value)}
              helperText={text('填写人工核实单号或对账依据，勿粘贴证件号。', 'Enter a verification reference ID.')} />
          </Stack>
        </DialogContent>
        <DialogActions sx={dialogActionsSx}>
          <Button onClick={closeCreate} disabled={busy}>{uiLabel('取消')}</Button>
          <Button variant="contained" disabled={busy || !selectedPatient || !selectedAccount || !reviewer.trim() || !evidence.trim()}
            onClick={() => void submitCreate()}>
            {busy ? text('提交中…', 'Saving…') : text('确认绑定', 'Confirm binding')}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog sx={formDialogSx} open={autoOpen} onClose={() => { if (!busy) setAutoOpen(false); }} fullScreen={isMobile} fullWidth maxWidth="md">
        <DialogTitle>{text('自动关联预览', 'Auto-link preview')}</DialogTitle>
        <DialogContent dividers sx={dialogContentSx}>
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary">
              {text(
                '系统仅自动匹配「上游来源 ID 一致」或「双方姓名均唯一」的未绑定患者；重名、冲突与未匹配人员一律跳过，留给你手工处理。',
                'Only unambiguous source-ID or globally unique name matches are linked automatically. Conflicts and homonyms are skipped.',
              )}
            </Typography>
            {dialogError && <Alert severity="error">{dialogError}</Alert>}
            {autoLoading && <CircularProgress size={20} />}
            {autoPreview && (
              <>
                <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                  <Chip size="small" color="success" label={text(`可自动关联 ${autoPreview.matched.length} 组`, `${autoPreview.matched.length} ready`)} />
                  <Chip size="small" color={autoPreview.ambiguous.length > 0 ? 'warning' : 'default'} label={text(`重名/冲突需人工 ${autoPreview.ambiguous.length} 人`, `${autoPreview.ambiguous.length} ambiguous`)} />
                  <Chip size="small" variant="outlined" label={text(`暂未匹配 ${autoPreview.unmatched_count} 人`, `${autoPreview.unmatched_count} unmatched`)} />
                </Stack>

                {autoPreview.matched.length > 0 ? (
                  <TableContainer sx={{ maxHeight: 240, bgcolor: 'var(--rehab-surface-container)', borderRadius: 'var(--radius-control)' }}>
                    <Table size="small" stickyHeader>
                      <TableHead><TableRow>
                        <TableCell>{text('临床患者', 'Patient')}</TableCell>
                        <TableCell>{text('匹配账号', 'Account')}</TableCell>
                        <TableCell>{text('匹配依据', 'Rule')}</TableCell>
                      </TableRow></TableHead>
                      <TableBody>
                        {autoPreview.matched.map(pair => (
                          <TableRow key={`${pair.patient_id}:${pair.account_id}`}>
                            <TableCell>{pair.patient_name}</TableCell>
                            <TableCell>{pair.account_name}{pair.account_email ? ` (${pair.account_email})` : ''}</TableCell>
                            <TableCell>
                              <Chip size="small" variant="outlined"
                                label={pair.match_reason === 'source_id' ? text('来源 ID 精确匹配', 'Source ID') : text('双方姓名唯一', 'Unique name')} />
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </TableContainer>
                ) : (
                  <Alert severity="info">{text('当前没有可直接自动关联的唯一匹配项。', 'No unambiguous pairs ready to auto-link.')}</Alert>
                )}

                {autoPreview.ambiguous.length > 0 && (
                  <Alert severity="warning">
                    <Typography variant="subtitle2" fontWeight={600}>{text('以下异常需手工处理（已自动跳过）：', 'Skipped for manual review:')}</Typography>
                    <Typography variant="body2">
                      {autoPreview.ambiguous.map(item => `${item.patient_name || item.patient_id}（${item.reason}）`).join('、')}
                    </Typography>
                  </Alert>
                )}

                {autoPreview.matched.length > 0 && (
                  <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                    <TextField fullWidth required label={uiLabel('审核人')} value={reviewer} disabled={busy}
                      inputProps={{ maxLength: 200 }} onChange={e => setReviewer(e.target.value)} />
                    <TextField fullWidth required label={uiLabel('批次依据引用')} value={evidence} disabled={busy}
                      inputProps={{ maxLength: 1024 }} onChange={e => setEvidence(e.target.value)} />
                  </Stack>
                )}
              </>
            )}
          </Stack>
        </DialogContent>
        <DialogActions sx={dialogActionsSx}>
          <Button onClick={() => setAutoOpen(false)} disabled={busy}>{uiLabel('取消')}</Button>
          <Button variant="contained"
            disabled={busy || autoLoading || !autoPreview || autoPreview.matched.length === 0 || !reviewer.trim() || !evidence.trim()}
            onClick={() => void submitAutoLink()}>
            {busy ? text('关联中…', 'Linking…') : text(`确认关联 ${autoPreview?.matched.length ?? 0} 组`, `Confirm (${autoPreview?.matched.length ?? 0})`)}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog sx={formDialogSx} open={Boolean(disabling)} onClose={closeDisable} fullWidth maxWidth="sm">
        <DialogTitle>{text('停用患者账号绑定', 'Disable account binding')}</DialogTitle>
        <DialogContent dividers sx={dialogContentSx}>
          <Stack spacing={2}>
            {dialogError && <Alert severity="error">{dialogError}</Alert>}
            {disabling && (
              <DialogSummaryCard
                title={text('目标绑定关系', 'Target binding')}
                rows={[
                  { label: text('临床患者', 'Patient'), value: `${disabling.patient_name || '未命名'}（${disabling.patient_id}）` },
                  { label: text('登录账号', 'Account'), value: `${disabling.account_name || '未命名'}${disabling.account_email ? ` (${disabling.account_email})` : ''}` },
                ]}
              />
            )}
            <Alert severity="warning">
              {text('停用后该账号将无法继续自助访问该临床档案；历史记录保留且不可直接复活。', 'Disabling revokes access and cannot be undone.')}
            </Alert>
            <TextField required label={uiLabel('审核人')} value={reviewer} disabled={busy}
              inputProps={{ maxLength: 200 }} onChange={e => setReviewer(e.target.value)} />
            <TextField required label={uiLabel('停用依据引用')} value={evidence} disabled={busy}
              inputProps={{ maxLength: 1024 }} onChange={e => setEvidence(e.target.value)} />
          </Stack>
        </DialogContent>
        <DialogActions sx={dialogActionsSx}>
          <Button onClick={closeDisable} disabled={busy}>{uiLabel('取消')}</Button>
          <Button variant="contained" color="error" disabled={busy || !reviewer.trim() || !evidence.trim()}
            onClick={() => void submitDisable()}>
            {busy ? text('提交中…', 'Saving…') : text('确认停用', 'Confirm disable')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
