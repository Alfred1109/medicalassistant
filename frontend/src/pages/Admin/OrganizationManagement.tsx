import DirectoryGroups from '../../components/Admin/DirectoryGroups';
import { formDialogSx, useFormExit } from "../../hooks/useFormExit";
import { useAsyncResource } from "../../hooks/useAsyncResource";
import { useAdminId } from "../../components/Admin/useAdminScope";
import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useInterface } from '../../interface/InterfaceProvider';
import { useState, useCallback } from 'react';
import {
  Box,
  Typography,
  Button,
  Paper,
  TextField,
  InputAdornment,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Alert,
  MenuItem,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import AddIcon from '@mui/icons-material/Add';
import apiClient from '../../services/api';
import { apiErrorMessage } from '../../services/patientErrors';

// 组织机构管理：数据和状态变更来自 /api/admin/organizations。
interface OrganizationRow {
  id?: string;
  name?: string;
  type?: string;
  address?: string;
  contact_person?: string;
  contact_phone?: string;
  status?: string;
}

const types: Record<string, string> = { hospital: '医院', clinic: '诊所', research: '研究机构', other: '其他' };
const empty = { name: '', type: 'hospital', address: '', person: '', phone: '' };

export default function OrganizationManagement() {
  const actor = useAdminId();
  return actor ? <Directory key={actor} /> : null;
}

function Directory() {
  const { label: uiLabel, text } = useInterface();
  const load = useCallback(async (signal: AbortSignal) => {
    const { data } = await apiClient.get<OrganizationRow[]>('/admin/organizations', { signal });
    if (!Array.isArray(data)) throw new Error('机构列表格式无效');
    return data;
  }, []);
  const { data, loading, error, reload } = useAsyncResource(load);
  const [kind, setKind] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState(empty);
  const [target, setTarget] = useState<OrganizationRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [notice, setNotice] = useState('');
  const close = () => { setDraft(empty); setCreating(false); setTarget(null); setFailure(''); };
  const dirty = (Object.keys(empty) as (keyof typeof empty)[]).some(k => draft[k] !== empty[k]);
  const exit = useFormExit(dirty, busy, close);
  const active = target?.status === 'inactive';
  const action = active ? '恢复' : '停用';
  const mayToggle = (row: OrganizationRow) => !!row.id && !!row.name && ['active', 'inactive'].includes(row.status || '');
  const save = async () => {
    if (busy || (creating ? !draft.name.trim() : !target || !mayToggle(target))) return;
    setBusy(true); setFailure('');
    try {
      if (target) {
        const { data: receipt } = await apiClient.put('/admin/organizations/' + target.id + '/active', { active });
        if (receipt?.id !== target.id || receipt.active !== active) throw new Error('回执与目标不符，请刷新机构列表核实。');
        setNotice(target.name + ' 已' + action + '。');
      } else {
        const { data: receipt } = await apiClient.post('/admin/organizations', {
          name: draft.name.trim(), type: draft.type,
          address: draft.address.trim() ? { detail: draft.address.trim() } : {},
          contact_info: { person: draft.person.trim(), phone: draft.phone.trim() },
        });
        if (!receipt?.id || receipt.status !== 'active' || receipt.name !== draft.name.trim()
            || receipt.type !== draft.type) throw new Error('回执与目标不符，请刷新机构列表核实。');
        setNotice(receipt.name + ' 已添加，机构 ID：' + receipt.id);
      }
      close(); reload();
    } catch (cause) {
      setFailure(apiErrorMessage(cause, '无法确认结果。请先核对机构列表，再决定是否重试。'));
    } finally {
      setBusy(false);
    }
  };
  const rows = data?.filter(row => kind === null || (row.type || '') === kind).filter(row => [row.name, row.id, row.address, row.type, types[row.type || ''], row.contact_person, row.contact_phone]
    .some(field => field?.toLowerCase().includes(keyword.trim().toLowerCase())));
  const field = (key: keyof typeof empty, label: string) => <TextField fullWidth autoFocus={key === 'name'}
    required={key === 'name'} disabled={busy} label={uiLabel(label)} value={draft[key]}
    onChange={e => { setFailure(''); setDraft({ ...draft, [key]: e.target.value }); }} />;

  return <Box sx={{ overflowWrap: 'anywhere' }}>
    <WorkspaceHeading title={uiLabel('组织机构管理')}>
      <Button variant="contained" startIcon={<AddIcon />} onClick={() => { setNotice(''); setCreating(true); }}>{uiLabel('添加机构')}</Button>
    </WorkspaceHeading>
    {notice && <Alert severity="success">{notice}</Alert>}
    {data && <DirectoryGroups title={text('机构类型', 'Organization type')} values={data.map(row => row.type)}
      label={value => uiLabel(types[value] || value)} selected={kind} onSelect={setKind} />}
    <TextField fullWidth size="small" margin="normal" label={uiLabel('搜索机构或联系人')} value={keyword} onChange={e => setKeyword(e.target.value)}
      InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon /></InputAdornment> }} />
    {loading && <CircularProgress size={24} />}
    {!!error && <Alert severity="error" action={<Button onClick={reload}>{uiLabel('重试')}</Button>}>{uiLabel('机构列表加载失败。')}</Alert>}
    {rows?.length === 0 && <Typography>{uiLabel(keyword || kind !== null ? '没有符合搜索条件的机构' : '暂无机构')}
      {(keyword || kind !== null) && <Button onClick={() => { setKind(null); setKeyword(''); }}>{text('清除筛选','Clear filters')}</Button>}</Typography>}
    <Paper variant="outlined">
      {rows?.map((row, i) => <Box key={row.id || i} sx={{ p: 2, display: 'grid', gap: 1, alignItems: 'center',
        gridTemplateColumns: { xs: '1fr', md: '2fr 2fr 1fr auto' }, '& + &': { borderTop: 1, borderColor: 'divider' } }}>
        <Box><Typography variant="subtitle1">{row.name || '—'}</Typography><Typography variant="body2" color="text.secondary">{row.id}</Typography></Box>
        <Box>{types[row.type || ''] || row.type || '—'}{row.address && <Typography variant="body2" color="text.secondary">{row.address}</Typography>}</Box>
        <Box>{row.contact_person && <Typography variant="body2">{row.contact_person}</Typography>}{row.contact_phone && <Typography variant="body2" color="text.secondary">{row.contact_phone}</Typography>}</Box>
        <Box>
          <Chip size="small" color={row.status === 'active' ? 'success' : 'default'}
            label={row.status === 'active' ? '正常' : row.status === 'inactive' ? '已停用' : '状态未知'} />
          {mayToggle(row) && <Button onClick={() => { setNotice(''); setTarget(row); }}>{uiLabel(row.status === 'active' ? '停用' : '恢复')}</Button>}
        </Box>
      </Box>)}
    </Paper>
    <Dialog open={creating || !!target} onClose={exit.requestClose} fullWidth maxWidth="sm" sx={formDialogSx}>
      <DialogTitle>{uiLabel(creating ? '添加机构' : action + '机构')}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          {failure && <Alert severity="error">{failure}</Alert>}
          {creating && <>
            {field('name', '机构名称')}
            <TextField fullWidth select label={uiLabel('机构类型')} disabled={busy} value={draft.type}
              onChange={e => setDraft({ ...draft, type: e.target.value })}>
              {Object.entries(types).map(([key, value]) => <MenuItem key={key} value={key}>{uiLabel(value)}</MenuItem>)}
            </TextField>
            {field('address', '地址')}{field('person', '联系人')}{field('phone', '联系电话')}
          </>}
          {target && <>
            <Typography variant="subtitle1">{target.name}</Typography>
            <Typography color="text.secondary">机构 ID：{target.id}</Typography>
            <Alert severity={active ? 'info' : 'warning'}>{active ? '已停用 → 正常' : '正常 → 已停用'}。仅变更机构状态，不修改成员角色。</Alert>
          </>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={exit.requestClose}>{uiLabel('取消')}</Button>
        <Button variant="contained" color={target && !active ? 'error' : 'primary'} disabled={busy || (creating && !draft.name.trim())}
          onClick={save}>{uiLabel(busy ? '保存中…' : creating ? '保存' : '确认' + action)}</Button>
      </DialogActions>
    </Dialog>
    {exit.prompt}
  </Box>;
}
