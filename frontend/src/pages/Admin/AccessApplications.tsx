import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Box, Button, Card, CardContent, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import httpClient from '../../services/httpClient';
import { useInterface } from '../../interface/InterfaceProvider';

interface AccessApplication {
  id: string;
  requested_role: string;
  note: string;
  status: string;
  local_user_id?: string | null;
  reason?: string | null;
}

const ROLE_LABEL: Record<string, string> = {
  patient: '患者',
  doctor: '医生',
  health_manager: '健管师',
};
const ROLE_LABEL_EN: Record<string, string> = { patient: 'Patient', doctor: 'Doctor', health_manager: 'Care manager' };

const AccessApplications: React.FC = () => {
  const { text } = useInterface();
  const [rows, setRows] = useState<AccessApplication[]>([]);
  const [error, setError] = useState('');
  const [localUserId, setLocalUserId] = useState<Record<string, string>>({});
  const [evidence, setEvidence] = useState<Record<string, string>>({});
  const [reason, setReason] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const { data } = await httpClient.get('/auth/access-applications', { params: { status: 'pending' } });
    setRows(data.applications || []);
  }, []);

  useEffect(() => {
    load().catch(() => setError(text('暂时无法读取接入申请。', 'Access applications could not be loaded.')));
  }, [load]);

  const decide = async (row: AccessApplication, approved: boolean) => {
    setError('');
    try {
      await httpClient.post(`/auth/access-applications/${row.id}/decision`, {
        approved,
        local_user_id: approved ? (localUserId[row.id] || '').trim() : '',
        evidence_reference: approved ? (evidence[row.id] || '').trim() : '',
        reason: approved ? '' : (reason[row.id] || '').trim(),
      });
      await load();
    } catch {
      setError(approved
        ? text('未能通过。请确认本地人员已经存在，角色与申请一致，并且填写了核实依据。', 'Could not approve. Confirm the local person exists, their role matches the request, and verification evidence is provided.')
        : text('未能拒绝。请填写拒绝原因。', 'Could not reject. Provide a reason.'));
    }
  };

  return <Box>
    <Typography variant="h5" gutterBottom>{text('接入申请', 'Access applications')}</Typography>
    <Alert severity="info" sx={{ mb: 2 }}>
      {text('申请人已经用问卷系统账号完成登录。通过后，这个登录会关联到一名已有本地人员，角色以该人员当前角色为准。未指定角色的导入人员需要先在「患者与问卷来源」里指定角色。', 'Applicants have signed in with their questionnaire-system account. Approval links that login to an existing local person and uses that person’s current role. Imported people without a role must be assigned one under Patient and Questionnaire Sources first.')}
    </Alert>
    {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
    <Stack spacing={1.5} sx={{ display: { xs: 'flex', md: 'none' } }}>
      {rows.length === 0 ? <Paper variant="outlined" sx={{ p: 2 }}>{text('目前没有待审核的接入申请。', 'There are no access applications awaiting review.')}</Paper> : rows.map(row => (
        <Card key={row.id} variant="outlined">
          <CardContent>
            <Typography variant="subtitle1" fontWeight={600}>{text(ROLE_LABEL[row.requested_role] || row.requested_role, ROLE_LABEL_EN[row.requested_role] || row.requested_role)}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ my: 1, overflowWrap: 'anywhere' }}>{row.note || '—'}</Typography>
            <Stack spacing={1}>
              <TextField size="small" fullWidth label={text('本地人员编号', 'Local person ID')} placeholder={text('从项目人员表复制', 'Copy from the project people table')} value={localUserId[row.id] || ''}
                onChange={event => setLocalUserId(current => ({ ...current, [row.id]: event.target.value }))} />
              <TextField size="small" fullWidth label={text('通过时的核实依据', 'Verification evidence for approval')} value={evidence[row.id] || ''}
                onChange={event => setEvidence(current => ({ ...current, [row.id]: event.target.value }))} />
              <TextField size="small" fullWidth label={text('拒绝原因', 'Reason for rejection')} value={reason[row.id] || ''}
                onChange={event => setReason(current => ({ ...current, [row.id]: event.target.value }))} />
              <Stack direction="row" spacing={1}>
                <Button fullWidth size="small" variant="contained" onClick={() => decide(row, true)}>{text('通过', 'Approve')}</Button>
                <Button fullWidth size="small" color="warning" onClick={() => decide(row, false)}>{text('拒绝', 'Reject')}</Button>
              </Stack>
            </Stack>
          </CardContent>
        </Card>
      ))}
    </Stack>
    <TableContainer component={Paper} sx={{ display: { xs: 'none', md: 'block' } }}>
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>{text('申请角色', 'Requested role')}</TableCell>
            <TableCell>{text('说明', 'Description')}</TableCell>
            <TableCell>{text('本地人员编号', 'Local person ID')}</TableCell>
            <TableCell>{text('核实依据或拒绝原因', 'Verification evidence or rejection reason')}</TableCell>
            <TableCell>{text('处理', 'Actions')}</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map(row => <TableRow key={row.id}>
            <TableCell>{text(ROLE_LABEL[row.requested_role] || row.requested_role, ROLE_LABEL_EN[row.requested_role] || row.requested_role)}</TableCell>
            <TableCell>{row.note || '—'}</TableCell>
            <TableCell>
              <TextField size="small" value={localUserId[row.id] || ''} placeholder={text('从项目人员表复制', 'Copy from the project people table')}
                onChange={event => setLocalUserId(current => ({ ...current, [row.id]: event.target.value }))} />
            </TableCell>
            <TableCell>
              <TextField size="small" sx={{ mr: 1 }} value={evidence[row.id] || ''} placeholder={text('通过时的核实依据', 'Verification evidence for approval')}
                onChange={event => setEvidence(current => ({ ...current, [row.id]: event.target.value }))} />
              <TextField size="small" value={reason[row.id] || ''} placeholder={text('拒绝原因', 'Reason for rejection')}
                onChange={event => setReason(current => ({ ...current, [row.id]: event.target.value }))} />
            </TableCell>
            <TableCell>
              <Button size="small" variant="contained" onClick={() => decide(row, true)}>{text('通过', 'Approve')}</Button>
              <Button size="small" color="warning" onClick={() => decide(row, false)}>{text('拒绝', 'Reject')}</Button>
            </TableCell>
          </TableRow>)}
          {rows.length === 0 && <TableRow><TableCell colSpan={5}>{text('目前没有待审核的接入申请。', 'There are no access applications awaiting review.')}</TableCell></TableRow>}
        </TableBody>
      </Table>
    </TableContainer>
  </Box>;
};

export default AccessApplications;
