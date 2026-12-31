import { useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import DialogSummaryCard from '../common/DialogSummaryCard';
import { formDialogSx, useFormExit } from '../../hooks/useFormExit';
import { useInterface } from '../../interface/InterfaceProvider';
import apiClient from '../../services/api';
import { useAdminId } from './useAdminScope';

const roles = { patient: '患者', doctor: '医生', health_manager: '康复治疗师' };
type Account = { id?: string; name?: string; status?: string; is_active?: boolean };
type Target = { id: string; name: string; role: keyof typeof roles; active: boolean; actor: string };

export default function AccountStatusButton({ account, role, onUpdated }: {
  account: Account; role: Target['role']; onUpdated: () => void;
}) {
  const actor = useAdminId();
  const { text } = useInterface();
  const [target, setTarget] = useState<Target | null>(null);
  // Doctor status is employment, not login state. Other directories return explicit account labels.
  const active = role === 'doctor' ? account.is_active
    : account.status === '停用' ? false : account.status === (role === 'patient' ? '正常' : '在职') ? true : undefined;
  const { id, name } = account;
  if (!actor || !id || typeof active !== 'boolean') return <Typography variant="caption">{text('账号状态待核实', 'Account state unknown')}</Typography>;
  return <>
    <Button size="small"
      onClick={() => setTarget({ id, name: name || '—', role, active, actor })}>
      {active ? text('停用账号', 'Deactivate account') : text('恢复账号', 'Restore account')}
    </Button>
    {target?.actor === actor && target.id === id && <StatusDialog target={target} close={() => setTarget(null)} onUpdated={onUpdated} />}
  </>;
}

function StatusDialog({ target, close, onUpdated }: { target: Target; close: () => void; onUpdated: () => void }) {
  const { label } = useInterface();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const exit = useFormExit(false, busy, close);
  const { active, role, id, name } = target;
  const submit = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const { data } = await apiClient.put('/admin/accounts/' + id + '/active', { active: !active, expected_role: role });
      if (data?.id !== id || data.is_active !== !active) {
        setError('回执与目标账号或状态不符，请刷新列表核实。'); return;
      }
      close(); onUpdated();
    } catch {
      setError('无法确认账号状态，请刷新列表核对账号和角色。');
    } finally {
      setBusy(false);
    }
  };
  return <Dialog open fullWidth maxWidth="sm" sx={formDialogSx} onClose={exit.requestClose}>
    <DialogTitle>{label(active ? '停用账号' : '恢复账号')}</DialogTitle>
    <DialogContent dividers>
      <Stack spacing={2}>
        {error && <Alert severity="error">{error}</Alert>}
        <DialogSummaryCard
          title={label('目标账号')}
          rows={[
            { label: label('角色'), value: label(roles[role]) },
            { label: label('姓名'), value: name },
            { label: label('账号 ID'), value: id },
          ]}
        />
        <Alert severity={active ? 'warning' : 'info'}>{active
          ? '将停用登录并撤销当前会话，不删除临床记录。'
          : '将恢复账号登录资格，不修改角色、患者绑定或 MedVault 关联。'}</Alert>
      </Stack>
    </DialogContent>
    <DialogActions>
      <Button disabled={busy} onClick={close}>{label('取消')}</Button>
      <Button variant="contained" disabled={busy} color={active ? 'error' : 'primary'} onClick={submit}>
        {label(busy ? '提交中…' : active ? '确认停用' : '确认恢复')}
      </Button>
    </DialogActions>
  </Dialog>;
}
