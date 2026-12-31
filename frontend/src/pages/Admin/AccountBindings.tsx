import WorkspaceHeading from "../../components/common/WorkspaceHeading";
import { formDialogSx, useFormExit } from "../../hooks/useFormExit";
import { useAdminId } from "../../components/Admin/useAdminScope";
import { useInterface } from '../../interface/InterfaceProvider';
import { formatAppDate } from '../../utils/dateTime';
import { useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog, DialogActions, DialogTitle, DialogContent, Tab, Tabs,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import {
  AccountBinding,
  accountBindingErrorCopy,
  patientAccountBindingService,
} from '../../services/patientAccountBindings';

// T77 显式账号绑定管理（admin-only）。
// 消费后端 T64 端点（POST /api/patients/account-bindings 与
// POST /api/patients/account-bindings/{patient_id}/disable）。
// 探查结论：后端只有创建/停用两个写端点，没有列表/查询端点——链接状态
// 只能在操作后由响应回显；因此本页不做“按患者/账号查询”的检索面板，
// 如实告知能力边界，避免硬造假查询。
// 与「患者与问卷来源」（/app/admin/patient-links，113.44 外部问卷关联）
// 语义不同：本页管理的是临床患者 ↔ 登录账号的显式绑定。

const dateText = (value?: string | null) => {
  return formatAppDate(value, 'localeZh24', { empty: '—', invalid: String(value) });
};

const STATUS_COLOR = (status?: string): 'success' | 'default' =>
  status === 'verified' ? 'success' : 'default';

function BindingResultCard({ result, title }: { result: AccountBinding | null; title: string }) {
  const { label: uiLabel } = useInterface();
  if (!result) return null;
  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Typography variant="subtitle2" gutterBottom>
        {title}{uiLabel("结果（后端响应回显）")}
      </Typography>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
        <Chip size="small" color={STATUS_COLOR(result.status)} label={result.status || '未知状态'} />
        <Typography variant="caption" color="text.secondary">origin：{result.source}</Typography>
      </Stack>
      <Typography variant="body2">{uiLabel("患者：")}{result.patient_id}</Typography>
      <Typography variant="body2">{uiLabel("账号：")}{result.account_id}</Typography>
      <Typography variant="body2">{uiLabel("审核人：")}{result.reviewer || '—'} {uiLabel("· 凭证：")}{result.evidence_reference || '—'}</Typography>
      <Typography variant="body2">{uiLabel("绑定时间：")}{dateText(result.bound_at)} {uiLabel("· 停用时间：")}{dateText(result.disabled_at)}</Typography>
    </Paper>
  );
}

export default function AccountBindings({ embedded = false }: { embedded?: boolean } = {}) {
  const actor = useAdminId();
  return actor ? <BindingWorkspace key={actor} embedded={embedded} /> : null;
}

function BindingWorkspace({ embedded = false }: { embedded?: boolean }) {
  const { label: uiLabel } = useInterface();
  const [disable, setDisable] = useState(false);
  const [patient, setPatient] = useState('');
  const [account, setAccount] = useState('');
  const [reviewer, setReviewer] = useState('');
  const [evidence, setEvidence] = useState('');
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<AccountBinding | null>(null);
  const reset = () => {
    setPatient(''); setAccount(''); setReviewer(''); setEvidence('');
    setError(''); setReview(false); setResult(null);
  };
  const exit = useFormExit(!!(patient || account || reviewer || evidence), busy, reset);
  const validAccount = /^[a-f\d]{24}$/i.test(account.trim());
  const validPatient = !!patient.trim() && patient.trim().length <= 64;
  const ready = validPatient && (disable || validAccount) && !!reviewer.trim() && !!evidence.trim();
  const action = disable ? '停用绑定' : '创建绑定';
  const editTarget = (change: () => void) => {
    change();
    setEvidence(''); setError(''); setResult(null);
  };
  const submit = async () => {
    if (busy || !ready || !review) return;
    const audit = { reviewer: reviewer.trim(), evidence_reference: evidence.trim() };
    const patientId = patient.trim();
    setBusy(true); setError('');
    try {
      const receipt = disable
        ? await patientAccountBindingService.disableBinding(patientId, audit)
        : await patientAccountBindingService.createBinding({ ...audit, patient_id: patientId, account_id: account.trim() });
      if (receipt?.patient_id !== patientId || !receipt.account_id
          || (!disable && receipt.account_id.toLowerCase() !== account.trim().toLowerCase())
          || receipt.status !== (disable ? 'disabled' : 'verified')
          || receipt.reviewer !== audit.reviewer || receipt.evidence_reference !== audit.evidence_reference) {
        setError('回执与本次核对不符，结果待确认。请先人工对账，勿重复提交。');
        return;
      }
      reset();
      setResult(receipt);
    } catch (failure) {
      setError(accountBindingErrorCopy(failure));
    } finally {
      setBusy(false);
    }
  };
  return <Box sx={{ overflowWrap: 'anywhere' }}>
    {!embedded && <WorkspaceHeading title={uiLabel('账号绑定管理')} />}
    <Tabs value={Number(disable)} onChange={(_, next) => exit.requestChange(() => { reset(); setDisable(!!next); })}>
      <Tab label={uiLabel('创建绑定')} /><Tab label={uiLabel('停用绑定')} />
    </Tabs>
    <Stack spacing={2} sx={{ mt: 2, maxWidth: 760 }}>
      <BindingResultCard result={result} title={uiLabel(disable ? '停用' : '创建')} />
      <Alert severity={disable ? 'warning' : 'info'}>{uiLabel(disable
        ? '按患者 ID 停用其显式绑定。无法预查账号，停用后保留历史，不能恢复或直接重绑。'
        : '仅为已核实的无账号临床患者绑定。任一方已有绑定（含已停用）均不能替换。')}</Alert>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
      <TextField fullWidth required disabled={busy} label={uiLabel('临床患者 ID')} value={patient}
        error={!!patient && !validPatient} helperText={uiLabel('请使用临床患者编号，最多 64 字，不是受试者代码。')}
        onChange={e => editTarget(() => setPatient(e.target.value))} />
      {!disable && <TextField fullWidth required disabled={busy} label={uiLabel('登录账号 ID')} value={account}
        error={!!account && !validAccount} helperText={uiLabel('24 位十六进制账号编号，不是邮箱。')}
        onChange={e => editTarget(() => setAccount(e.target.value))} />}
      </Stack>
      <Box component="section" aria-label={uiLabel('审核凭证')}>
        <Typography variant="subtitle1" sx={{ mb: 1 }}>{uiLabel('审核凭证')}</Typography>
        <Stack spacing={2}>
      <TextField required disabled={busy} label={uiLabel('审核人')} value={reviewer} inputProps={{ maxLength: 200 }}
        onChange={e => { setReviewer(e.target.value); setResult(null); }} />
      <TextField required disabled={busy} label={uiLabel('凭证引用')} value={evidence} inputProps={{ maxLength: 1024 }}
        helperText={uiLabel('填写核实材料编号。更改患者或账号后需重填。')}
        onChange={e => { setEvidence(e.target.value); setResult(null); }} />
        </Stack>
      </Box>
      <Box><Button variant="contained" color={disable ? 'error' : 'primary'} disabled={!ready || busy}
        onClick={() => { setError(''); setReview(true); }}>{uiLabel(action)}</Button></Box>
    </Stack>
    <Dialog open={review} fullWidth maxWidth="sm" sx={formDialogSx} onClose={() => !busy && setReview(false)}>
      <DialogTitle>{uiLabel('核对')}{uiLabel(action)}</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error">{error}</Alert>}
        <Typography>临床患者 ID：{patient.trim()}</Typography>
        {disable ? <Alert severity="warning">停用此患者的显式账号绑定，不可恢复。</Alert>
          : <Typography>登录账号 ID：{account.trim()}</Typography>}
        <Typography>审核人：{reviewer.trim()}</Typography>
        <Typography>凭证引用：{evidence.trim()}</Typography>
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={() => setReview(false)}>{uiLabel('返回核对')}</Button>
        <Button variant="contained" color={disable ? 'error' : 'primary'} disabled={busy} onClick={submit}>
          {uiLabel(busy ? '提交中…' : disable ? '确认停用' : '确认绑定')}
        </Button>
      </DialogActions>
    </Dialog>
    {exit.prompt}
  </Box>;
}
