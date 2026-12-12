import { formDialogSx, useFormExit } from '../../hooks/useFormExit';
import { useSearchParams } from 'react-router-dom';
import { contentRegisterPath as PATH, contentStatuses as STATUS, listReferences, type ReferenceStatus } from '../../services/contentRegister';
import { useCallback, useState } from 'react';
import { useSelector } from 'react-redux';
import { Alert, Autocomplete, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle,
  MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import httpClient from '../../services/httpClient';
import type { RootState } from '../../store';
import { formatAppDate } from '../../utils/dateTime';

const PAGE_SIZE = 20;
const KINDS = {
  exercise: ['康复动作', 'Rehabilitation exercise'],
  form: ['量表或问卷', 'Questionnaire'],
  education: ['宣教材料', 'Education material'],
  guideline: ['指南或规范', 'Guideline'],
} as const;
const ACTIONS = {
  draft_created: ['新建草稿', 'Draft created'],
  draft_updated: ['更新草稿', 'Draft updated'],
  submitted: ['指定医生并提交', 'Assigned and submitted'],
  approved: ['审核通过', 'Approved'],
  returned: ['退回', 'Returned'],
  archived: ['归档', 'Archived'],
} as const;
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
  const [params, setParams] = useSearchParams();
  const requested = params.get('status');
  const status: ReferenceStatus | '' = requested === 'all' ? '' :
    requested && Object.prototype.hasOwnProperty.call(STATUS, requested) && (admin || requested !== 'draft')
      ? requested as ReferenceStatus : admin ? '' : 'pending';
  const requestedPage = Number(params.get('page'));
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 && Number.isSafeInteger(requestedPage * PAGE_SIZE)
    ? requestedPage - 1 : 0;
  const changeList = (filter: ReferenceStatus | '', index = 0) => {
    setParams({ status: filter || 'all', ...(index ? { page: String(index + 1) } : {}) }, { replace: true });
    setReceipt('');
  };
  const [selected, setSelected] = useState('');
  const [receipt, setReceipt] = useState('');
  const list = useAsyncResource(useCallback((signal: AbortSignal) =>
    listReferences<Entry>(status, page * PAGE_SIZE, PAGE_SIZE, signal), [page, status]));
  return <Stack spacing={2} sx={{ maxWidth: 1000 }}>
    <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1}>
      <Typography variant="h5" component="h1">{text('医学内容审核登记', 'Clinical content review register')}</Typography>
      {admin && <Button variant="contained" onClick={() => setSelected('new')}>{text('新建登记', 'New entry')}</Button>}
    </Stack>
    <Typography variant="body2" color="text.secondary">
      {text('登记材料的来源、版本、使用权限和审核意见。审核结果仅在登记册中生效。', 'Record references, versions, usage rights and review decisions. Decisions apply within this register.')}
    </Typography>
    <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
      <TextField size="small" select label={text('状态', 'Status')} value={status} sx={{ minWidth: 180 }}
        onChange={event => { changeList(event.target.value as ReferenceStatus | ''); }}>
        <MenuItem value="">{text('全部状态', 'All statuses')}</MenuItem>
        {Object.entries(STATUS).filter(([key]) => admin || key !== 'draft').map(([key, [zh, en]]) =>
          <MenuItem key={key} value={key}>{text(zh, en)}</MenuItem>)}
      </TextField>
      <Button disabled={list.loading} onClick={() => { setReceipt(''); list.reload(); }}>{text('刷新', 'Refresh')}</Button>
    </Stack>
    {receipt && <Alert sx={{ overflowWrap: "anywhere" }} severity="success" onClose={() => setReceipt('')}>{receipt}</Alert>}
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
      <Button disabled={!page || list.loading} onClick={() => changeList(status, page - 1)}>{text('上一页', 'Previous')}</Button>
      <Button disabled={list.loading || (list.data?.total ?? 0) <= (page + 1) * PAGE_SIZE} onClick={() => changeList(status, page + 1)}>
        {text('下一页', 'Next')}
      </Button>
    </Stack>}
    {selected && <EntryDialog key={selected} entryId={selected} admin={admin} close={() => setSelected('')}
      onSaved={entry => {
        setSelected('');
        changeList(entry.status);
        setReceipt(entry.metadata.title + ' · ' + text(STATUS[entry.status][0], STATUS[entry.status][1]) + ' · ' + text('登记版本 ', 'Revision ') + entry.revision);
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
  const returnNote = entry?.status === 'returned'
    ? [...(entry.history ?? [])].reverse().find(event => event.action === 'returned')?.note : null;
  const editable = admin && !!entry && ['draft', 'returned'].includes(entry.status);
  const reviewers = useAsyncResource(useCallback(async signal => {
    const { data } = await httpClient.get<Doctor[]>(PATH + '/reviewers', { signal, params: { q: reviewerQuery || undefined } });
    if (!Array.isArray(data)) throw new Error('Invalid reviewers');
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

  const changed = editing && (Object.keys(EMPTY) as (keyof Metadata)[]).some(key => draft[key] !== (entry?.metadata ?? EMPTY)[key]);
  const exit = useFormExit(changed || !!note || !!reviewer, saving, close);
  const save = async (method: 'put' | 'post', suffix: string, data: object, expected: ReferenceStatus) => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const { data: receipt } = await httpClient[method]<Entry>(url + suffix, data);
      if (!receipt.id || !receipt.metadata?.title || receipt.status !== expected || receipt.revision !== (entry?.revision ?? 0) + 1 ||
          (entry && receipt.id !== entry.id)) throw new Error('Unconfirmed receipt');
      exit.markSaved();
      onSaved(receipt);
    } catch (failure) {
      const detail = (failure as { response?: { data?: { detail?: { message?: string } } } }).response?.data?.detail;
      setError(detail?.message || text('结果未确认，请重新打开登记核对后再试。', 'The change is unconfirmed. Reopen the entry and verify before retrying.'));
    } finally { setSaving(false); }
  };
  const version = { expected_revision: entry?.revision };
  const notePayload = { ...version, note: note.trim() };
  return <Dialog open onClose={exit.requestClose} fullWidth maxWidth="sm" sx={formDialogSx}>
    {exit.prompt}
    <DialogTitle>{isNew ? text('新建医学内容登记', 'New clinical content entry') : (metadata?.title || text('登记详情', 'Entry details'))}</DialogTitle>
    <DialogContent dividers><Stack spacing={2} sx={{ pt: 1 }}>
      {item.loading && <Typography role="status">{text('正在读取登记…', 'Loading entry…')}</Typography>}
      {Boolean(item.error) && <Alert severity="warning" action={<Button onClick={item.reload}>{text('重试', 'Retry')}</Button>}>
        {text('无法读取登记。', 'Could not load the entry.')}
      </Alert>}
      {entry && <Typography fontWeight={600}>{text(STATUS[entry.status][0], STATUS[entry.status][1])} · {text('登记版本', 'Registry revision')} {entry.revision}</Typography>}
      {returnNote && <Alert severity="info">{text('上次退回意见：', 'Latest return note: ')}{returnNote}</Alert>}
      {editing && <TextField select label={text('材料类型', 'Material type')} value={draft.kind} disabled={saving}
        onChange={event => setDraft({ ...draft, kind: event.target.value as Metadata['kind'] })}>
        {Object.entries(KINDS).map(([key, [zh, en]]) => <MenuItem key={key} value={key}>{text(zh, en)}</MenuItem>)}
      </TextField>}
      {metadata && fields.map(({ key, label, maxLength }) => editing
        ? <TextField multiline={maxLength > 160} minRows={maxLength > 160 ? 2 : undefined} key={key} label={label} value={metadata[key]} required disabled={saving} inputProps={{ maxLength }}
          onChange={event => setDraft({ ...draft, [key]: event.target.value })} />
        : <Typography key={key} variant="body2" sx={{ overflowWrap: 'anywhere' }}>{label} · {metadata[key]}</Typography>)}
      {entry?.reviewer && <Typography variant="body2">{text('审核医生', 'Assigned doctor')} · {entry.reviewer.name}</Typography>}
      {editable && !editing && <>
        <Autocomplete options={reviewers.data || []} value={reviewer} loading={reviewers.loading} disabled={saving}
          getOptionLabel={doctor => doctor.name + ' · ' + doctor.id} isOptionEqualToValue={(a, b) => a.id === b.id}
          filterOptions={options => options}
          onInputChange={(_, value, reason) => { if (reason === 'input' || reason === 'clear') { setReviewer(null); setReviewerQuery(value); setError(''); } }}
          onChange={(_, value) => setReviewer(value)}
          renderInput={params => <TextField {...params} label={text('选择启用中的医生', 'Select an active doctor')}
            inputProps={{ ...params.inputProps, maxLength: 128 }}
            error={Boolean(reviewers.error)} helperText={reviewers.error ? text('医生名单读取失败。', 'Could not load doctors.') : text('可按姓名或账号编号搜索。', 'Search by name or account ID.')} />} />
        {reviewer && <Typography variant="body2">{text('将提交给：', 'Send to: ')}{reviewer.name} · {reviewer.id}</Typography>}
        {!!reviewers.error && <Button onClick={reviewers.reload}>{text('重试读取医生', 'Retry loading doctors')}</Button>}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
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
    </Stack></DialogContent>
    {error && <Alert severity="warning">{error}</Alert>}
    <DialogActions>
      <Button disabled={saving} onClick={exit.requestClose}>{text('关闭', 'Close')}</Button>
      {editing && <Button variant="contained" disabled={saving || !ready}
        onClick={() => void save(isNew ? 'post' : 'put', '', isNew ? draft : { ...draft, ...version }, 'draft')}>
        {text('保存草稿', 'Save draft')}
      </Button>}
    </DialogActions>
  </Dialog>;
}
