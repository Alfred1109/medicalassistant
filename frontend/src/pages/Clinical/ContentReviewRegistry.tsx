import { useCallback, useState } from 'react';
import { useSelector } from 'react-redux';
import { Alert, Autocomplete, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle,
  MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import httpClient from '../../services/httpClient';
import type { RootState } from '../../store';
import { formatAppDate } from '../../utils/dateTime';

const PATH = '/clinical/content-register';
const PAGE_SIZE = 20;
const KINDS = {
  exercise: ['康复动作', 'Rehabilitation exercise'],
  form: ['量表或问卷', 'Questionnaire'],
  education: ['宣教材料', 'Education material'],
  guideline: ['指南或规范', 'Guideline'],
} as const;
const STATUS = {
  draft: ['草稿', 'Draft'],
  pending: ['待医生审核', 'Awaiting medical review'],
  returned: ['已退回', 'Returned'],
  approved: ['审核通过', 'Approved'],
  archived: ['已归档', 'Archived'],
} as const;
const ACTIONS = {
  draft_created: ['新建草稿', 'Draft created'],
  draft_updated: ['更新草稿', 'Draft updated'],
  submitted: ['指定医生并提交', 'Assigned and submitted'],
  approved: ['审核通过', 'Approved'],
  returned: ['退回', 'Returned'],
  archived: ['归档', 'Archived'],
} as const;
type ReferenceStatus = keyof typeof STATUS;
type Metadata = {
  kind: keyof typeof KINDS; title: string; source_reference: string; version_reference: string; rights_note: string;
};
type Doctor = { id: string; name: string };
type Event = {
  action: keyof typeof ACTIONS; revision: number; actor_id: string; at: string; note?: string; metadata?: Metadata;
  reviewer?: Doctor | null;
};
type Entry = {
  id: string; revision: number; reviewer: Doctor | null; status: ReferenceStatus; metadata: Metadata; history?: Event[];
};
const EMPTY: Metadata = { kind: 'exercise', title: '', source_reference: '', version_reference: '', rights_note: '' };

export default function ContentReviewRegistry() {
  const actor = useSelector((state: RootState) => state.auth.user);
  if (!actor || !['admin', 'doctor'].includes(actor.role)) return null;
  return <Registry key={actor.role + ':' + actor.id} admin={actor.role === 'admin'} />;
}

function Registry({ admin }: { admin: boolean }) {
  const { text } = useInterface();
  const [page, setPage] = useState(0);
  const [status, setStatus] = useState<ReferenceStatus | ''>(admin ? '' : 'pending');
  const [selected, setSelected] = useState('');
  const [receipt, setReceipt] = useState('');
  const list = useAsyncResource(useCallback(async signal => {
    const { data } = await httpClient.get<{items: Entry[]; total: number}>(PATH, {
      signal, params: { skip: page * PAGE_SIZE, limit: PAGE_SIZE, status: status || undefined },
    });
    if (!Array.isArray(data?.items) || !Number.isInteger(data.total)) throw new Error('Invalid content registry');
    return data;
  }, [page, status]));
  return <Stack spacing={2} sx={{ maxWidth: 1000 }}>
    <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1}>
      <Typography variant="h5" component="h1">{text('医学内容审核登记', 'Clinical content review register')}</Typography>
      {admin && <Button variant="contained" onClick={() => setSelected('new')}>{text('新建登记', 'New entry')}</Button>}
    </Stack>
    <Typography variant="body2" color="text.secondary">
      {text('登记材料的来源、版本、使用权限和审核意见。审核结果仅在登记册中生效。', 'Record references, versions, usage rights and review decisions. Decisions apply within this register.')}
    </Typography>
    <Stack direction="row" spacing={1}>
      <TextField size="small" select label={text('状态', 'Status')} value={status} sx={{ minWidth: 180 }}
        onChange={event => { setStatus(event.target.value as typeof status); setPage(0); }}>
        <MenuItem value="">{text('全部状态', 'All statuses')}</MenuItem>
        {Object.entries(STATUS).filter(([key]) => admin || key !== 'draft').map(([key, [zh, en]]) =>
          <MenuItem key={key} value={key}>{text(zh, en)}</MenuItem>)}
      </TextField>
      <Button disabled={list.loading} onClick={list.reload}>{text('刷新', 'Refresh')}</Button>
    </Stack>
    {receipt && <Alert severity="success" onClose={() => setReceipt('')}>{receipt}</Alert>}
    {list.loading && <Typography role="status">{text('正在读取登记…', 'Loading register…')}</Typography>}
    {Boolean(list.error) && <Alert severity="warning">{text('登记列表暂时不可用。', 'Could not load the register.')}</Alert>}
    {list.data?.items.length === 0 && <Typography color="text.secondary">{text('所选状态暂无登记。', 'No entries for this status.')}</Typography>}
    {list.data?.items.map(entry => <Paper variant="outlined" key={entry.id} sx={{ p: 1.5 }}>
      <Stack direction="row" spacing={1} justifyContent="space-between" alignItems="center">
        <Stack spacing={0.5} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <Typography fontWeight={650}>{entry.metadata.title}</Typography>
          <Typography variant="body2" color="text.secondary">
            {text(KINDS[entry.metadata.kind][0], KINDS[entry.metadata.kind][1])} · {entry.metadata.version_reference}
            {entry.reviewer && ' · ' + entry.reviewer.name}
          </Typography>
        </Stack>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems="center">
          <Chip size="small" label={text(STATUS[entry.status][0], STATUS[entry.status][1])} />
          <Button onClick={() => setSelected(entry.id)}>{text('查看登记', 'Open entry')}</Button>
        </Stack>
      </Stack>
    </Paper>)}
    {(page > 0 || ((list.data?.total ?? 0) > (page + 1) * PAGE_SIZE)) && <Stack direction="row" spacing={1}>
      <Button disabled={!page || list.loading} onClick={() => setPage(page - 1)}>{text('上一页', 'Previous')}</Button>
      <Button disabled={list.loading || (list.data?.total ?? 0) <= (page + 1) * PAGE_SIZE} onClick={() => setPage(page + 1)}>
        {text('下一页', 'Next')}
      </Button>
    </Stack>}
    {selected && <EntryDialog key={selected} entryId={selected} admin={admin} close={() => setSelected('')}
      onSaved={entry => {
        setSelected('');
        setStatus(entry.status);
        setPage(0);
        setReceipt(text('已保存登记。', 'Entry saved.'));
        list.reload();
      }} />}
  </Stack>;
}

function EntryDialog({ entryId, admin, close, onSaved }: { entryId: string; admin: boolean; close: () => void; onSaved: (entry: Entry) => void }) {
  const { text } = useInterface();
  const isNew = entryId === 'new';
  const [draft, setDraft] = useState(EMPTY);
  const [editing, setEditing] = useState(isNew);
  const [reviewer, setReviewer] = useState<Doctor | null>(null);
  const [reviewerQuery, setReviewerQuery] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const url = PATH + (isNew ? '' : '/' + encodeURIComponent(entryId));
  const item = useAsyncResource(useCallback(async signal => {
    const { data } = await httpClient.get<Entry>(url, { signal });
    if (data.id !== entryId || !Array.isArray(data.history) || !data.metadata) throw new Error('Invalid entry');
    return data;
  }, [url, entryId]), !isNew);
  const entry = item.data;
  const editable = admin && !!entry && ['draft', 'returned'].includes(entry.status);
  const reviewers = useAsyncResource(useCallback(async signal => {
    const { data } = await httpClient.get<Doctor[]>(PATH + '/reviewers', { signal, params: { q: reviewerQuery || undefined } });
    return data;
  }, [reviewerQuery]), editable && !editing);
  const metadata = editing ? draft : entry?.metadata;
  const ready = Object.values(draft).every(value => value.trim());
  const fields = [
    { key: 'title', label: text('名称', 'Name'), maxLength: 160 },
    { key: 'source_reference', label: text('出处或资源编号', 'Source or resource reference'), maxLength: 500 },
    { key: 'version_reference', label: text('资料版本', 'Material version'), maxLength: 120 },
    { key: 'rights_note', label: text('使用权限与授权证据', 'Usage rights and evidence'), maxLength: 500 },
  ] as const;

  const save = async (method: 'put' | 'post', suffix: string, data: object, expected: ReferenceStatus) => {
    setSaving(true);
    setError('');
    try {
      const { data: receipt } = await httpClient[method]<Entry>(url + suffix, data);
      if (receipt.status !== expected || receipt.revision !== (entry?.revision ?? 0) + 1 ||
          (entry && receipt.id !== entry.id)) throw new Error('Unconfirmed receipt');
      onSaved(receipt);
    } catch (failure) {
      const detail = (failure as { response?: { data?: { detail?: { message?: string } } } }).response?.data?.detail;
      setError(detail?.message || text('结果未确认，请重新打开登记核对后再试。', 'The change is unconfirmed. Reopen the entry and verify before retrying.'));
    } finally { setSaving(false); }
  };
  const version = { expected_revision: entry?.revision };
  const notePayload = { ...version, note: note.trim() };
  return <Dialog open onClose={() => { if (!saving) close(); }} fullWidth maxWidth="sm">
    <DialogTitle>{isNew ? text('新建医学内容登记', 'New clinical content entry') : (metadata?.title || text('登记详情', 'Entry details'))}</DialogTitle>
    <DialogContent><Stack spacing={2} sx={{ pt: 1 }}>
      {item.loading && <Typography role="status">{text('正在读取登记…', 'Loading entry…')}</Typography>}
      {Boolean(item.error) && <Alert severity="warning" action={<Button onClick={item.reload}>{text('重试', 'Retry')}</Button>}>
        {text('无法读取登记。', 'Could not load the entry.')}
      </Alert>}
      {entry && <Typography fontWeight={600}>{text(STATUS[entry.status][0], STATUS[entry.status][1])} · {text('登记版本', 'Registry revision')} {entry.revision}</Typography>}
      {editing && <TextField select label={text('材料类型', 'Material type')} value={draft.kind} disabled={saving}
        onChange={event => setDraft({ ...draft, kind: event.target.value as Metadata['kind'] })}>
        {Object.entries(KINDS).map(([key, [zh, en]]) => <MenuItem key={key} value={key}>{text(zh, en)}</MenuItem>)}
      </TextField>}
      {metadata && fields.map(({ key, label, maxLength }) => editing
        ? <TextField key={key} label={label} value={metadata[key]} required disabled={saving} inputProps={{ maxLength }}
          onChange={event => setDraft({ ...draft, [key]: event.target.value })} />
        : <Typography key={key} variant="body2" sx={{ overflowWrap: 'anywhere' }}>{label} · {metadata[key]}</Typography>)}
      {entry?.reviewer && <Typography variant="body2">{text('审核医生', 'Assigned doctor')} · {entry.reviewer.name}</Typography>}
      {editable && !editing && <>
        <Autocomplete options={reviewers.data || []} value={reviewer} loading={reviewers.loading} disabled={saving}
          getOptionLabel={doctor => doctor.name + ' · ' + doctor.id} isOptionEqualToValue={(a, b) => a.id === b.id}
          filterOptions={options => options}
          onInputChange={(_, value, reason) => { if (reason === 'input' || reason === 'clear') setReviewerQuery(value); }}
          onChange={(_, value) => setReviewer(value)}
          renderInput={params => <TextField {...params} label={text('选择启用中的医生', 'Select an active doctor')}
            inputProps={{ ...params.inputProps, maxLength: 128 }}
            error={Boolean(reviewers.error)} helperText={reviewers.error ? text('医生名单读取失败。', 'Could not load doctors.') : text('可按姓名或账号编号搜索。', 'Search by name or account ID.')} />} />
        <Stack direction="row" spacing={1}>
          <Button disabled={saving} onClick={() => { if (entry) setDraft(entry.metadata); setEditing(true); }}>{text('编辑草稿', 'Edit draft')}</Button>
          <Button variant="contained" disabled={saving || !reviewer}
            onClick={() => void save('post', '/submit', { ...version, reviewer_id: reviewer?.id }, 'pending')}>
            {text('提交指定医生审核', 'Submit to assigned doctor')}
          </Button>
        </Stack>
      </>}
      {entry && ((!admin && entry.status === 'pending') || (admin && entry.status === 'approved')) && <>
        <TextField label={admin ? text('归档理由', 'Archive reason') : text('审核意见', 'Review note')} required multiline value={note}
          inputProps={{ maxLength: 1000 }} disabled={saving} onChange={event => setNote(event.target.value)} />
        <Stack direction="row" spacing={1}>
          {admin ? <Button disabled={saving || !note.trim()} onClick={() => void save('post', '/archive', notePayload, 'archived')}>
            {text('归档登记', 'Archive entry')}
          </Button> : <>
            <Button variant="contained" disabled={saving || !note.trim()} onClick={() => void save('post', '/review', { ...notePayload, decision: 'approved' }, 'approved')}>
              {text('通过审核', 'Approve')}
            </Button>
            <Button disabled={saving || !note.trim()} onClick={() => void save('post', '/review', { ...notePayload, decision: 'returned' }, 'returned')}>
              {text('退回补充', 'Return for updates')}
            </Button>
          </>}
        </Stack>
      </>}
      {!!entry?.history?.length && <Stack spacing={0.5}>
        <Typography fontWeight={650}>{text('历史记录', 'History')}</Typography>
        {entry.history.map(event => <Stack spacing={0.5} key={event.revision} sx={{ overflowWrap: 'anywhere' }}>
          <Typography variant="body2">
            {formatAppDate(event.at, 'minute', { assumeUtc: true })} · {text(ACTIONS[event.action][0], ACTIONS[event.action][1])}
            {' · '}{event.actor_id}{event.reviewer && ' → ' + event.reviewer.name}
            {event.note && ' · ' + event.note}
          </Typography>
          {event.metadata && <details>
            <summary>{text('查看这一版材料信息', 'View material details for this version')}</summary>
            {fields.map(({ key, label }) => <Typography key={key} variant="body2">{label} · {event.metadata?.[key]}</Typography>)}
          </details>}
        </Stack>)}
      </Stack>}
      {error && <Alert severity="warning">{error}</Alert>}
    </Stack></DialogContent>
    <DialogActions>
      <Button disabled={saving} onClick={close}>{text('关闭', 'Close')}</Button>
      {editing && <Button variant="contained" disabled={saving || !ready}
        onClick={() => void save(isNew ? 'post' : 'put', '', isNew ? draft : { ...draft, ...version }, 'draft')}>
        {text('保存草稿', 'Save draft')}
      </Button>}
    </DialogActions>
  </Dialog>;
}
