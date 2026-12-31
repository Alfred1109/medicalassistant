import { formDialogSx, useFormExit } from "../../hooks/useFormExit";
import { useAdminId } from "./useAdminScope";
import { useInterface } from '../../interface/InterfaceProvider';
import React, { useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField } from '@mui/material';
import apiClient from '../../services/api';

interface AccountCreateDialogProps {
  open: boolean;
  title: string;
  path: string;
  role: 'doctor' | 'patient' | 'health_manager';
  onClose: () => void;
  onCreated: () => void;
}

export default function AccountCreateDialog(props: AccountCreateDialogProps) {
  const actor = useAdminId();
  return actor && props.open ? <AccountForm key={actor} {...props} /> : null;
}

function AccountForm({ title, path, role, onClose, onCreated }: AccountCreateDialogProps) {
  const { label: uiLabel } = useInterface();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const exit = useFormExit(!!(name || email || password), busy, onClose);
  const ready = !!(name.trim() && email.trim() && password.trim());
  const roleName = { doctor: '医生', patient: '患者', health_manager: '康复治疗师' }[role];

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const { data } = await apiClient.post(path, { name: name.trim(), email: email.trim(), password, role });
      if (!data?.id || data.role !== role || data.email?.toLowerCase() !== email.trim().toLowerCase()
          || data.name !== name.trim()) {
        setError('回执与新账号不符，请先核对账号列表，避免重复创建。');
        return;
      }
      exit.markSaved();
      onClose();
      onCreated();
    } catch (failure) {
      const status = (failure as { response?: { status: number } })?.response?.status;
      setError(status && [400, 409, 422].includes(status)
        ? '未能创建，请检查邮箱是否已使用及密码格式。'
        : '无法确认创建结果，请核对账号列表后再试。');
    } finally {
      setBusy(false);
    }
  };

  return <>
    <Dialog open onClose={exit.requestClose} fullWidth maxWidth="sm" sx={formDialogSx}>
      <DialogTitle>{title} · {uiLabel('本地账号')}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Alert severity="info">{uiLabel('角色')}：{uiLabel(roleName)}。
            {uiLabel('使用 MedVault 统一登录时，还需在「接入与绑定」中关联账号。')}</Alert>
          {error && <Alert severity="error">{error}</Alert>}
          <form id="local-account" onSubmit={submit} onChange={() => setError('')}>
            <Stack spacing={2}>
              <TextField autoFocus required disabled={busy} fullWidth label={uiLabel('姓名')} value={name} onChange={event => setName(event.target.value)} />
              <TextField required disabled={busy} type="email" autoComplete="off" fullWidth label={uiLabel('邮箱')} value={email} onChange={event => setEmail(event.target.value)} />
              <TextField required disabled={busy} autoComplete="new-password" fullWidth label={uiLabel('初始密码')} type="password" value={password} onChange={event => setPassword(event.target.value)} />
            </Stack>
          </form>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={exit.requestClose}>{uiLabel('取消')}</Button>
        <Button variant="contained" type="submit" form="local-account" disabled={busy || !ready}>{uiLabel(busy ? '创建中…' : '创建本地账号')}</Button>
      </DialogActions>
    </Dialog>
    {exit.prompt}
  </>;
}
