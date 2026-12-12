import { formDialogSx } from "../../hooks/useFormExit";
import { useAsyncResource } from "../../hooks/useAsyncResource";
import { type PanelGuard, usePanelGuard } from "./useAdminScope";
import { useInterface } from '../../interface/InterfaceProvider';
import React, { useCallback, useState } from 'react';
import {
  Alert, Box, Button, MenuItem, Paper, Dialog, DialogActions, DialogTitle, DialogContent, CircularProgress, TextField, Typography,
} from '@mui/material';
import { formCatalog, formCatalogError } from '../../services/formCatalog';
import type { CatalogProject, ImportedPerson, ImportedRole } from '../../types/formCatalog';

const ROLE_LABELS: Record<ImportedRole, string> = {
  unassigned: '未指定',
  patient: '患者',
  doctor: '医生',
  health_manager: '健康管理师',
};

type Change = { kind: 'import' }
  | { kind: 'role'; person: ImportedPerson; role: ImportedRole }
  | { kind: 'care'; person: ImportedPerson; clinician: ImportedPerson; assigned: boolean };

const responsible = (person: ImportedPerson) => [...person.practitioners, ...person.health_managers];

export default function ProjectPeoplePanel({ project, onGuard, requestChange }: PanelGuard & { project: CatalogProject | null }) {
  const { label: uiLabel } = useInterface();
  const [change, setChange] = useState<Change | null>(null);
  const [evidence, setEvidence] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  usePanelGuard(onGuard, !!evidence, busy);

  const projectId = project?.project_id;
  const load = useCallback(async (signal: AbortSignal) => {
    if (!projectId) return [];
    const { data } = await formCatalog.importedPeople(projectId, signal);
    if (!Array.isArray(data.people) || data.people.some(person => person.source_project_id !== projectId)) {
      throw new Error('项目人员与当前项目不符');
    }
    return data.people;
  }, [projectId]);
  const roster = useAsyncResource(load, !!project);
  const people = roster.data || [];
  const clinicians = people.filter(p => p.role === 'doctor' || p.role === 'health_manager');
  const propose = (next: Change | null) => {
    setChange(next); setError(''); setNotice(''); setEvidence('');
  };
  const cancel = () => requestChange(() => propose(null));
  const submit = async () => {
    const ref = evidence.trim();
    if (!project || !change || busy || (change.kind !== 'import' && !ref)) return;
    setBusy(true); setError('');
    try {
      let message: string;
      if (change.kind === 'import') {
        const { data } = await formCatalog.importPeople(project.project_id);
        if (!Number.isInteger(data?.created) || !Number.isInteger(data.existing) || !Array.isArray(data.people)
            || data.people.some(p => p.source_project_id !== projectId)) {
          setError('导入回执不符，请先核对项目人员。'); return;
        }
        message = '新导入 ' + data.created + ' 人，已存在 ' + data.existing + ' 人。';
      } else {
        const { person } = change;
        const { data } = change.kind === 'role'
          ? await formCatalog.assignImportedRole(person.id, change.role, ref, person.role)
          : await formCatalog.setImportedCare(person.id, change.clinician.id, change.assigned, ref);
        if (data?.id !== person.id || data.source_project_id !== projectId
            || (change.kind === 'role' ? data.role !== change.role
              : data.role !== 'patient' || responsible(data).includes(change.clinician.id) !== change.assigned)) {
          setError('变更回执不符，请刷新人员列表核实。'); return;
        }
        message = person.name + (change.kind === 'role' ? ' 的角色已更新为' + ROLE_LABELS[change.role]
          : change.assigned ? ' 已指定负责人' : ' 已取消负责关系') + '。';
      }
      propose(null);
      setNotice(message);
      roster.reload();
    } catch (cause) {
      setError(formCatalogError(cause, '无法确认结果，请先刷新人员列表核实。'));
    } finally {
      setBusy(false);
    }
  };

  if (!project) return <Alert severity="info">{uiLabel('先选择一个已授权的来源项目。')}</Alert>;
  const action = change?.kind === 'role' ? '更改角色' : change?.kind === 'care'
    ? change.assigned ? '指定负责人' : '取消负责关系' : '导入项目人员';
  return <Box sx={{ overflowWrap: 'anywhere' }}>
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 2 }}>
      <Button variant="contained" onClick={() => propose({ kind: 'import' })} disabled={busy || roster.loading}>{uiLabel('导入本项目人员')}</Button>
      <Button onClick={roster.reload} disabled={busy || roster.loading}>{uiLabel('刷新人员')}</Button>
    </Box>
    {notice && <Alert severity="success">{notice}</Alert>}
    {roster.loading && <CircularProgress size={22} />}
    {!!roster.error && <Alert severity="error">{formCatalogError(roster.error, '无法读取本项目人员，请刷新人员列表。')}</Alert>}
    {roster.data && people.length === 0 && <Typography>{uiLabel('这个项目还没有导入人员。')}</Typography>}
    <Paper variant="outlined">
      {people.map(person => <Box key={person.id} sx={{ p: 2, display: 'grid', gap: 2, alignItems: 'center',
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: '2fr 1fr 2fr' }, '& + &': { borderTop: 1, borderColor: 'divider' } }}>
        <Box>
          <Typography variant="subtitle1">{person.name || '未命名人员'}</Typography>
          <Typography variant="body2" color="text.secondary">
            {person.source_kind === 'subject' ? '受试者 ' + (person.subject_code || '') : '项目成员'} · {person.id}
          </Typography>
        </Box>
        {person.role_mutable ? <TextField select size="small" label={uiLabel('角色')} value={person.role} disabled={busy}
          onChange={event => propose({ kind: 'role', person, role: event.target.value as ImportedRole })}>
          {(Object.keys(ROLE_LABELS) as ImportedRole[]).map(role =>
            <MenuItem key={role} disabled={person.role === role} value={role}>{uiLabel(ROLE_LABELS[role])}</MenuItem>)}
        </TextField> : <Typography>{ROLE_LABELS[person.role]} · 仅档案</Typography>}
        {person.role === 'patient' && <Box>
          <Typography variant="body2" sx={{ mb: 1 }}>负责人：{responsible(person).map(id =>
            clinicians.find(item => item.id === id)?.name || id).join('、') || '未指定'}</Typography>
          <TextField fullWidth select size="small" label={uiLabel('调整负责人')} value="" disabled={busy || !clinicians.length}
            onChange={event => {
              const clinician = clinicians.find(item => item.id === event.target.value);
              if (clinician) propose({ kind: 'care', person, clinician, assigned: !responsible(person).includes(clinician.id) });
            }}>
            {clinicians.map(item => <MenuItem key={item.id} value={item.id} sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
              {responsible(person).includes(item.id) ? '取消' : '指定'} · {item.name} · {ROLE_LABELS[item.role]} · {item.id}
            </MenuItem>)}
          </TextField>
        </Box>}
      </Box>)}
    </Paper>
    <Dialog open={!!change} onClose={cancel} fullWidth maxWidth="sm" sx={formDialogSx}>
      <DialogTitle>{uiLabel(action)}</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error">{error}</Alert>}
        <Typography color="text.secondary">{project.name} · 项目 #{projectId}</Typography>
        {change?.kind === 'import' && <Alert severity="info">本次导入授权项目人员。同名人员不会自动合并，不会发起填报。</Alert>}
        {change && change.kind !== 'import' && <>
          <Typography sx={{ my: 1 }}>{change.person.name} · {change.person.id}</Typography>
          {change.kind === 'role' ? <>
            <Typography>{ROLE_LABELS[change.person.role]} → {ROLE_LABELS[change.role]}</Typography>
            <Alert severity="warning">更改角色将清空原负责关系，已绑定登录需重新确认。</Alert>
          </> : <Typography>负责人：{change.clinician.name}（{ROLE_LABELS[change.clinician.role]}）· {change.clinician.id}</Typography>}
          <TextField required fullWidth sx={{ mt: 2 }} label={uiLabel('变更核实依据')} disabled={busy} value={evidence}
            inputProps={{ maxLength: 256 }} onChange={e => { setEvidence(e.target.value); setError(''); }} />
        </>}
      </DialogContent>
      <DialogActions>
        <Button onClick={cancel} disabled={busy}>{uiLabel('取消')}</Button>
        <Button variant="contained" onClick={submit} disabled={busy || (change?.kind !== 'import' && !evidence.trim())}>
          {uiLabel(busy ? '提交中…' : '确认' + action)}
        </Button>
      </DialogActions>
    </Dialog>
  </Box>;
}
