import apiClient from '../../services/api';
import { formDialogSx } from "../../hooks/useFormExit";
import { useAsyncResource } from "../../hooks/useAsyncResource";
import { type PanelGuard, usePanelGuard } from "./useAdminScope";
import { useInterface } from '../../interface/InterfaceProvider';
import CatalogPageState, { type CatalogPageStateProps } from './CatalogPageState';
import PatientLinkPanel from './PatientLinkPanel';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Drawer, Chip, Pagination, Alert, Box, Button, MenuItem, Paper, Dialog, DialogActions, DialogTitle, DialogContent, CircularProgress, Stack, TextField, Typography,
} from '@mui/material';
import DialogSummaryCard from '../common/DialogSummaryCard';
import { type StaffPreview, formCatalog, formCatalogError } from '../../services/formCatalog';
import type { CatalogCenter, CatalogProject, ImportedPerson, ImportedRole } from '../../types/formCatalog';

const ROLE_LABELS: Record<ImportedRole, string> = {
  unassigned: '未指定',
  patient: '患者',
  doctor: '医生',
  health_manager: '康复治疗师',
};

type Change = { kind: 'staff'; person: ImportedPerson } | { kind: 'import' }
  | { kind: 'role'; person: ImportedPerson; role: ImportedRole }
  | { kind: 'care'; person: ImportedPerson; clinician: ImportedPerson; assigned: boolean };

const responsible = (person: ImportedPerson) => [...person.practitioners, ...person.health_managers];

const sourceRoles: Record<string, string> = {
  health_manager: '康复治疗师', doctor: '医生', patient: '患者',
  project_manager: '项目经理', test_user: '测试用户', cra: '临床监查员（CRA）', crc: '研究协调员（CRC）',
};
const groups: Record<string,string> = { all: '全部', subject: '受试者', member: '工作人员', pending: '待关联', linked: '已关联', unassigned: '未分配负责人', incomplete: '资料待补' };
const initial = { progress: '', search: '', kind: '', role: '', center: '', order: 'name', page: 1 };
const size = 20;

export default function ProjectPeoplePanel({ project, centers, centerState, revision, onImported, onGuard, requestChange }: PanelGuard & {
  project: CatalogProject | null; centers: CatalogCenter[]; centerState: CatalogPageStateProps; revision: number; onImported: () => void;
}) {
  const [review, setReview] = useState<ImportedPerson | null>(null);
  const closeReview = () => requestChange(() => {
    setReview(null);
    onGuard({dirty: false, busy: false});
  });
  const [manage, setManage] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [filters, setFilters] = useState(initial);
  const filter = (key: Exclude<keyof typeof initial, 'page'>, value: string) => setFilters(prev => ({ ...prev, page: 1, [key]: value }));
  const { progress, search, kind, role, center, order, page } = filters;
  const { label: uiLabel } = useInterface();
  const [change, setChange] = useState<Change | null>(null);
  const [evidence, setEvidence] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [email, setEmail] = useState('');
  const [preview, setPreview] = useState<StaffPreview | null>(null);
  const [sourceEmail, setSourceEmail] = useState('');
  const [canCreate, setCanCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [staffName, setStaffName] = useState('');
  const [staffRole, setStaffRole] = useState('');
  const [password, setPassword] = useState('');
  const checking = change?.kind === 'staff' && !preview;
  usePanelGuard(onGuard, !!evidence || email !== sourceEmail || creating, busy);

  const centerName = (id?: number | null) => id ? centers.find(c => c.center_id === id)?.name || '中心 #' + id : '未提供中心';
  const projectId = project?.project_id;
  const load = useCallback(async (signal: AbortSignal) => {
    if (!projectId) return null;
    const { data } = await formCatalog.importedPeople(projectId, signal, {
      progress, search, kind, role, order, center_id: Number(center) || undefined, skip: (page - 1) * size, limit: size,
    });
    if (!Array.isArray(data.people) || [...data.people, ...(data.clinicians || []), ...(data.next_pending ? [data.next_pending.person] : [])].some(person => person.source_project_id !== projectId)) {
      throw new Error('项目人员与当前项目不符');
    }
    return data;
  }, [projectId, filters, revision]);
  const roster = useAsyncResource(load, !!project);
  const people = roster.data?.people || [];
  const total = roster.data?.total ?? people.length;
  const counts = roster.data?.counts;
  const activeGroup = progress || kind || 'all';
  const reviewSubject = useMemo(() => review?.subject_id && review.center_id ? {
    subject_id: review.subject_id, project_id: review.source_project_id, center_id: review.center_id,
    display_name: review.name, code: review.subject_code || '', status: '导入记录',
  } : null, [review]);
  const reviewCenter = centers.find(c => c.center_id === review?.center_id && c.project_id === projectId);
  const drawer = useRef<HTMLDivElement>(null);
  const reviewIndex = useRef(0);
  const openReview = (person: ImportedPerson, targetPage = page) => {
    anchor.current = person.id;
    reviewIndex.current = Math.max(0, people.findIndex(p => p.id === person.id));
    if (targetPage !== page) setFilters(prev => ({ ...prev, page: targetPage }));
    setReview(person);
    drawer.current?.scrollTo(0, 0);
  };
  const position = people.findIndex(p => p.id === review?.id);
  const nearby = people.slice(position < 0 ? reviewIndex.current : position + 1)
    .find(p => p.link_state === 'pending');
  const next = nearby ? { person: nearby, page } : roster.data?.next_pending;
  const anchor = useRef('');
  useEffect(() => {
    if (!roster.data) return;
    if (page > 1 && (page - 1) * size >= total) {
      setFilters(f => ({ ...f, page: Math.max(1, Math.ceil(total / size)) }));
      return;
    }
    if (!anchor.current || review) return;
    const row = document.getElementById('person-' + anchor.current);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest' });
    anchor.current = '';
  }, [roster.data, review, page, total]);
  const clinicians = roster.data?.clinicians ?? people.filter(p => p.role === 'doctor' || p.role === 'health_manager');
  const propose = (next: Change | null) => {
    setSourceEmail(''); setCanCreate(false); setCreating(false);
    setStaffName(''); setStaffRole(''); setPassword('');
    setChange(next); setEmail(''); setPreview(null); setError(''); setNotice(''); setEvidence('');
  };
  const cancel = () => requestChange(() => propose(null));
  const checkStaff = async (member: ImportedPerson, manual?: string, createdId?: string) => {
    const { data } = await formCatalog.previewStaff(member.source_project_id, member.source_person_ref, manual);
    if (data?.member_ref !== member.source_person_ref || data.project_id !== member.source_project_id
        || data.member_name !== member.name || (!manual && !data.email)) {
      setError('账号或项目人员信息不符，请刷新名册。'); return;
    }
    if (!manual && data.email) {
      setEmail(data.email);
      setSourceEmail(data.email);
    }
    if ('can_create' in data) {
      if (createdId) { setError('账号已创建，请重新核对后关联。'); return; }
      setCanCreate(true);
      setStaffName(member.name === '姓名待核实' ? '' : member.name);
      return;
    }
    const {email: _, ...candidate} = data;
    if (!candidate.account_id || !candidate.revision || (createdId && createdId !== candidate.account_id)
        || !['doctor','health_manager','unassigned'].includes(candidate.role)) {
      setError('账号信息不符，请重新核对。'); return;
    }
    setCanCreate(false);
    setPreview(candidate);
  };
  const openStaff = async (person: ImportedPerson) => {
    propose({kind:'staff',person});
    setBusy(true);
    try { await checkStaff(person); }
    catch (cause) {
      setError(formCatalogError(cause,'未能自动匹配，请手动核对康复账号。'));
    } finally { setBusy(false); }
  };
  const submit = async () => {
    const ref = evidence.trim();
    if (!project || !change || busy || (checking ? !email.trim() : change.kind !== 'import' && !ref)) return;
    setBusy(true); setError('');
    try {
      let message: string;
      if (change.kind === 'staff') {
        const member = change.person;
        const manual = sourceEmail && email.trim() === sourceEmail ? undefined : email.trim();
        if (!preview) {
          let createdId: string | undefined;
          if (creating) {
            if (!staffRole || !staffName.trim() || !password.trim()) return;
            const path = staffRole === 'doctor' ? '/admin/doctors' : '/admin/health-managers';
            try {
              const {data} = await apiClient.post(path, {name:staffName.trim(),email:email.trim(),password,role:staffRole});
              if (!data?.id || data.role !== staffRole || data.name !== staffName.trim()
                  || data.email?.toLowerCase() !== email.trim().toLowerCase()) {
                setError('创建回执不符，请先核对账号，勿重复创建。'); return;
              }
              createdId = data.id;
              setNotice('康复账号已创建，尚未关联。请核对后确认。');
            } catch {
              setError('无法确认创建结果，请先核对账号，勿重复创建。'); return;
            } finally {
              setPassword(''); setCreating(false); setCanCreate(false);
            }
          }
          await checkStaff(member, manual, createdId);
          return;
        }
        const { data } = await formCatalog.linkStaff(project.project_id, member.source_person_ref, manual, preview, ref);
        if (data?.id !== preview.account_id || data.source_project_id !== projectId || !data.staff_local_link
            || data.source_person_ref !== member.source_person_ref || data.role !== preview.role) {
          setError('关联回执不符，请刷新名册核实。'); return;
        }
        message = member.name + ' 已关联 ' + data.name + '，角色：' + ROLE_LABELS[data.role] + '。可在管理中更改角色。';
        anchor.current = data.id;
        setManage(data.id);
      } else if (change.kind === 'import') {
        const { data } = await formCatalog.importPeople(project.project_id);
        if (!Number.isInteger(data?.created) || !Number.isInteger(data.existing) || !Array.isArray(data.people)
            || data.people.some(p => p.source_project_id !== projectId)) {
          setError('导入回执不符，请先核对项目人员。'); return;
        }
        onImported();
        message = '新导入 ' + data.created + ' 人，已存在 ' + data.existing + ' 人。';
      } else {
        const { person } = change;
        const { data } = change.kind === 'role'
          ? await formCatalog.assignImportedRole(person.id, change.role, ref, person.role, project.project_id)
          : await formCatalog.setImportedCare(person.id, change.clinician.id, change.assigned, ref);
        if (data?.id !== person.id || data.source_project_id !== projectId
            || (change.kind === 'role' ? data.role !== change.role
              : data.role !== 'patient' || responsible(data).includes(change.clinician.id) !== change.assigned)) {
          setError('变更回执不符，请刷新人员列表核实。'); return;
        }
        message = person.name + (change.kind === 'role' ? ' 的角色已更新为' + ROLE_LABELS[change.role]
          : change.assigned ? ' 已指定负责人' : ' 已取消负责关系') + '。';
      }
      if (change.kind !== 'import' && change.kind !== 'staff') anchor.current = change.person.id;
      propose(null);
      setNotice(message);
      roster.reload();
    } catch (cause) {
      if (change.kind === 'import') onImported();
      setError(formCatalogError(cause, '无法确认结果，请先刷新人员列表核实。'));
    } finally {
      setBusy(false);
    }
  };

  if (!project) return <Alert severity="info">{uiLabel('先选择一个已授权的来源项目。')}</Alert>;
  const action = change?.kind === 'staff' ? '关联账号' : change?.kind === 'role' ? '更改角色' : change?.kind === 'care'
    ? change.assigned ? '指定负责人' : '取消负责关系' : '导入项目人员';
  return <Box sx={{ overflowWrap: 'anywhere' }}>
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5, mb: 1 }}>
      <Typography variant="h6" component="h2" id="roster-start" tabIndex={-1} sx={{ mr: 'auto', fontSize: { xs: '1rem', sm: '1.2rem' } }} aria-live="polite">已导入{roster.data && ` · ${counts?.all ?? total} 人`}</Typography>
      <Button size="small" aria-label="导入本项目人员" variant={counts?.all ? "outlined" : "contained"} onClick={() => propose({ kind: 'import' })} disabled={busy || roster.loading}><Box component="span" sx={{ display: {xs:'none',sm:'inline'} }}>导入本项目人员</Box><Box component="span" sx={{display:{xs:'inline',sm:'none'}}}>导入人员</Box></Button>
      <Button size="small" sx={{ minWidth: 40 }} aria-label="刷新人员" onClick={roster.reload} disabled={busy || roster.loading}>{uiLabel('刷新')}</Button>
    </Box>
    <Box aria-label="项目进度" role="group" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mb: 1.5 }}>
      {Object.entries(groups).map(([key,label]) => key === 'incomplete' && !counts?.incomplete && activeGroup !== key ? null :
        <Chip key={key} color={activeGroup === key ? 'primary' : 'default'} aria-pressed={activeGroup === key}
          label={label + ' ' + (counts?.[key] ?? '—')} onClick={() => {
            const byKind = key === 'subject' || key === 'member';
            setFilters({ ...initial, kind: byKind ? key : '', progress: byKind || key === 'all' ? '' : key });
          }} />)}
    </Box>
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr) auto', sm: 'repeat(2,minmax(0,1fr))', lg: '2fr 1fr 1.5fr 1fr 1fr' }, gap: 1.5, mb: 2 }}>
      <TextField size="small" label="姓名、编号或职务代码" type="search" value={search}
        inputProps={{ maxLength: 100 }} onChange={e => filter('search', e.target.value)}
        sx={{ gridColumn: { xs: 'auto', sm: '1/-1', lg: 'auto' } }} />
      <Button aria-label={expanded ? '收起筛选' : '筛选与排序'} aria-expanded={expanded} aria-controls="people-filters" sx={{ display: { xs: 'inline-flex', sm: 'none' }, minWidth: 52, px: 0 }}
        onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '筛选'}{!expanded && (kind || role || center || order !== 'name') ? ' •' : ''}</Button>
      <Box id="people-filters" sx={{ display: { xs: expanded ? 'grid' : 'none', sm: 'contents' }, gridColumn: '1/-1', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 1.5 }}>
      <TextField size="small" select label="人员类型" value={kind || 'all'} onChange={e => setFilters({ ...filters, page: 1, progress: '', kind: e.target.value === 'all' ? '' : e.target.value })}>
        <MenuItem value="all">全部人员</MenuItem><MenuItem value="member">工作人员</MenuItem><MenuItem value="subject">受试者</MenuItem>
      </TextField>
      <TextField size="small" select label="所属中心" value={center || 'all'} onChange={e => filter('center', e.target.value === 'all' ? '' : e.target.value)}>
        <MenuItem value="all">全部中心</MenuItem>
        {centers.map(c => <MenuItem key={c.center_id} value={c.center_id}>{c.name || c.center_code}</MenuItem>)}
      </TextField>
      <TextField size="small" select label="康复身份" value={role || 'all'} onChange={e => filter('role', e.target.value === 'all' ? '' : e.target.value)}>
        <MenuItem value="all">全部身份</MenuItem>
        {Object.entries(ROLE_LABELS).map(([k,v]) => <MenuItem key={k} value={k}>{v}</MenuItem>)}
      </TextField>
      <TextField size="small" select label="排序" value={order} onChange={e => filter('order', e.target.value)}>
        <MenuItem value="name">姓名</MenuItem><MenuItem value="center">中心</MenuItem><MenuItem value="kind">人员类型</MenuItem><MenuItem value="role">康复身份</MenuItem>
      </TextField>
      </Box>
    </Box>
    {roster.data?.staff_count === 0 && (total > 0 || kind === 'member') && <Typography variant="body2" sx={{ mb: 1 }}>尚未导入工作人员。请核对来源名册与中心授权，原项目职务不会自动授予康复权限。</Typography>}
    {counts?.incomplete ? <Alert severity="info">部分旧档案缺少来源标识，请重新导入项目人员补齐，再核实关联。</Alert> : null}
    {notice && !change && <Alert severity="success">{notice}</Alert>}
    {roster.loading && <CircularProgress size={22} />}
    {!!roster.error && <Alert severity="error">{formCatalogError(roster.error, '无法读取本项目人员，请刷新人员列表。')}</Alert>}
    {roster.data && !people.length && (progress || search || kind || center || role || page > 1
      ? <Typography>当前条件下没有人员。<Button onClick={() => setFilters(initial)}>重置筛选</Button></Typography>
      : <Typography>{uiLabel('这个项目还没有导入人员。')}</Typography>)}
    <Paper variant="outlined" role="table" aria-label="项目人员名册">
      {!!people.length && <Box role="row" sx={{ display: 'grid', position: {xs:'absolute', md:'static'},
        clipPath: {xs:'inset(50%)', md:'none'}, width: {xs:'1px', md:'auto'}, height: {xs:'1px', md:'auto'}, overflow:'hidden',
        gridTemplateColumns: '1.2fr 1.4fr 1.3fr 1fr 1.3fr', gap: 1, px: 2, py: 1.5, bgcolor: 'action.hover', typography: 'subtitle2' }}>
        {['姓名 / 受试者编号','原项目身份 / 中心','康复角色 / 负责人','关联状态','操作'].map(label =>
          <span role="columnheader" key={label}>{label}</span>)}
      </Box>}
      {people.map(person => <Fragment key={person.id}><Box role="row" id={'person-' + person.id} tabIndex={-1} sx={{ px: 2, py: 1.25, display: 'grid', gap: 1, alignItems: 'center',
        gridTemplateColumns: { xs: 'minmax(0, 1fr) minmax(0, 1fr)', md: '1.2fr 1.4fr 1.3fr 1fr 1.3fr' }, borderTop: 1, borderColor: 'divider' }}>
        <Box role="cell">
          <Typography variant="subtitle1">{person.name || '未命名人员'}</Typography>
          <Typography variant="body2" color="text.secondary">
            {person.member_name ? '项目姓名：' + person.member_name : person.subject_code || (person.source_kind === 'member' ? '项目成员' : '暂无编号')}
          </Typography>

        </Box>
        <Box role="cell">
          {person.source_memberships?.length ? person.source_memberships.map(m =>
            <Box key={m.role + ':' + m.center_id}>
              <Typography variant="body2">{sourceRoles[m.role] || m.role}</Typography>
              <Typography variant="body2" color="text.secondary">{m.center_id === null ? '项目级' : centerName(m.center_id)}</Typography>
            </Box>) : <>
          <Typography variant="body2">{person.source_kind === 'subject' ? '受试者' :
            person.source_roles?.map(r => sourceRoles[r] || r).join('、') || '职务待核实'}</Typography>
          <Typography variant="body2" color="text.secondary">
            {centerName(person.center_id)}
          </Typography></>}
          {person.source_kind === 'member' && person.source_account_active != null &&
            <Typography variant="body2" color="text.secondary">{person.source_account_active ? '来源账号已启用' : '来源账号已停用'}</Typography>}
        </Box>
        <Box role="cell">
          <Typography variant="body2">{ROLE_LABELS[person.role]}{!person.role_mutable && ' · 仅档案'}</Typography>
          {person.role === 'patient' && <Typography variant="body2" color="text.secondary">负责人：{responsible(person).map(id =>
            clinicians.find(item => item.id === id)?.name || '待核实人员').join('、') || '未指定'}</Typography>}
        </Box>
        <Box role="cell">{person.source_kind === 'subject' ? <Chip size="small"
          color={person.link_state === 'linked' ? 'success' : 'default'}
          label={groups[person.link_state || 'incomplete']} /> : person.staff_local_link ? (person.account_active === false ? "康复账号已停用" : "已关联康复账号") : person.role_mutable ? '已有账号' : '待关联账号'}</Box>
        <Box role="cell" sx={{ gridColumn: { xs: '1/-1', md: 'auto' } }}>
          {person.source_kind === 'member' && !person.role_mutable &&
            <Button size="small" variant="outlined" onClick={() => void openStaff(person)}>关联账号</Button>}
          {person.subject_id && person.center_id && <Button size="small" onClick={() => { openReview(person); }}>核实关联</Button>}
          {(person.role_mutable || person.role === 'patient') && <Button size="small" aria-expanded={manage === person.id}
            onClick={() => setManage(manage === person.id ? '' : person.id)}>{manage === person.id ? '收起' : '管理'}</Button>}
        </Box>
      </Box>
      {manage === person.id && <Box role="row" sx={{px:2, bgcolor:'action.hover'}}>
        <Box role="cell" aria-colspan={5} aria-label={person.name + '的人员管理'} sx={{ gridColumn: '1/-1', display: 'grid', gap: 2, py: 1, gridTemplateColumns: { sm: '1fr 2fr' } }}>
        {person.role_mutable ? <TextField select size="small" label={uiLabel('角色')} value={person.role} disabled={busy || person.account_active === false}
          onChange={event => propose({ kind: 'role', person, role: event.target.value as ImportedRole })}>
          {(Object.keys(ROLE_LABELS) as ImportedRole[]).filter(role => !person.staff_local_link || role !== 'patient').map(role =>
            <MenuItem key={role} disabled={person.role === role} value={role}>{uiLabel(ROLE_LABELS[role])}</MenuItem>)}
        </TextField> : null}
        {person.role === 'patient' && <Box>
          <Typography variant="body2" fontWeight={650} color="primary" sx={{ mb: .75 }}>
            {person.link_state !== "linked" ? "下一步 · 核实来源档案" : !responsible(person).length ? "下一步 · 指定负责人" : "已分配 · 由负责医护接续建档"}
          </Typography>
          <Typography variant="body2" sx={{ mb: 1 }}>负责人：{responsible(person).map(id =>
            clinicians.find(item => item.id === id)?.name || '待核实人员').join('、') || '未指定'}</Typography>
          <TextField fullWidth select size="small" label={uiLabel('调整负责人')} value="" disabled={busy || !clinicians.length}
            onChange={event => {
              const clinician = clinicians.find(item => item.id === event.target.value);
              if (clinician) propose({ kind: 'care', person, clinician, assigned: !responsible(person).includes(clinician.id) });
            }}>
            {clinicians.map(item => <MenuItem key={item.id} value={item.id} disabled={item.account_active === false && !responsible(person).includes(item.id)} sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
              {responsible(person).includes(item.id) ? '取消' : '指定'} · {item.name} · {ROLE_LABELS[item.role]} · 尾号 {item.id.slice(-4)}{item.account_active === false && " · 已停用"}
            </MenuItem>)}
          </TextField>
        </Box>}

        </Box>
      </Box>}
      </Fragment>)}
    </Paper>
    {total > size && <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1, mt: 2 }}>
      <Typography variant="body2">第 {(page - 1) * size + 1}–{Math.min(page * size,total)} 人，共 {total} 人</Typography>
      <Pagination size="small" siblingCount={0} count={Math.ceil(total / size)} page={page}
        getItemAriaLabel={(type, n) => type === 'page' ? `第 ${n} 页` : type === 'next' ? '下一页' : '上一页'}
        onChange={(_, next) => { setFilters({ ...filters, page: next }); document.getElementById('roster-start')?.focus(); }} />
    </Box>}
    <Drawer anchor="right" open={!!review} onClose={closeReview}
      PaperProps={{ ref: drawer, role: 'dialog', 'aria-label': '核实患者关联', sx: { width: { xs: '100%', sm: 580 }, maxWidth: '100%', overflowWrap: 'anywhere' } }}>
      <Box sx={{ p: 2, position: 'sticky', top: 0, zIndex: 2, bgcolor: 'background.paper', borderBottom: 1, borderColor: 'divider' }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
          <Button onClick={closeReview}>返回名册</Button>
          <Button disabled={!next} onClick={() => next && requestChange(() => { openReview(next.person, next.page); })}>下一位待关联</Button>
        </Box>
        <Typography variant="subtitle1">{review?.name} · {review?.subject_code}</Typography>
        <Typography variant="body2">{project.name} · {centerName(review?.center_id)}</Typography>
      </Box>
      {review && reviewSubject && reviewCenter ? <Box key={review.id} sx={{ p: 1.5 }}>
        <PatientLinkPanel project={project} center={reviewCenter} subject={reviewSubject} suggested={review}
          requestChange={requestChange} onGuard={onGuard} onChanged={roster.reload} />
      </Box> : review && <Box sx={{p: 2}}>
        <Typography>请加载受试者所属中心，或核对来源授权。</Typography>
        <CatalogPageState {...centerState} />
      </Box>}
    </Drawer>
    <Dialog open={!!change} onClose={cancel} fullWidth maxWidth="sm" sx={formDialogSx}>
      <DialogTitle>{uiLabel(action)}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          {error && <Alert severity="error">{error}</Alert>}
          <DialogSummaryCard
            title="项目信息"
            rows={[
              { label: '来源项目', value: `${project.name}（#${projectId}）` },
              ...(change?.kind === 'staff' ? [{ label: '工作人员', value: `${change.person.name} · ${change.person.source_person_ref}` }] : []),
              ...(change && change.kind !== 'import' && change.kind !== 'staff' ? [{ label: '目标人员', value: `${change.person.name} · ${change.person.id}` }] : []),
              ...(change?.kind === 'role' ? [{ label: '角色变更', value: `${ROLE_LABELS[change.person.role]} → ${ROLE_LABELS[change.role]}` }] : []),
              ...(change?.kind === 'care' ? [{ label: '负责医护', value: `${change.clinician.name}（${ROLE_LABELS[change.clinician.role]}）` }] : []),
            ]}
          />
          {change?.kind === 'import' && <Alert severity="info">本次导入授权项目人员。来源账号已停用的工作人员仅同步名册，不开通登录或授予角色。同名人员不会自动合并，不会发起填报。</Alert>}
          {change?.kind === 'staff' && <>
            <Typography variant="body2" color="text.secondary">仅关联独立的康复账号，不启用来源登录，不自动改变角色或分配患者。</Typography>
            {busy && !email && <Typography role="status">正在核对项目邮箱与康复账号…</Typography>}
            <TextField fullWidth required type="email" label="康复账号邮箱" disabled={busy || creating}
              helperText={sourceEmail && email === sourceEmail ? '已从来源项目带入。如需关联其他账号，可修改。' : '请填写要关联的康复账号邮箱。'}
              value={email} onChange={e=>{setEmail(e.target.value);setPreview(null);setCanCreate(false);setEvidence('');setError('');}} />
            {canCreate && !creating && <Alert severity="info" action={<Button size="small" onClick={()=>setCreating(true)}>创建康复账号</Button>}>未找到此邮箱的康复账号。可修改邮箱或新建。</Alert>}
            {creating && <>
              <Alert severity="warning">创建后账号立即生效，仍需单独确认项目关联。使用 MedVault 登录还需完成接入绑定。</Alert>
              <TextField fullWidth required label="姓名" value={staffName} disabled={busy} onChange={e=>setStaffName(e.target.value)} />
              <TextField fullWidth required select label="康复角色" value={staffRole} disabled={busy} onChange={e=>setStaffRole(e.target.value)}>
                <MenuItem value="doctor">医生</MenuItem><MenuItem value="health_manager">康复治疗师</MenuItem>
              </TextField>
              <TextField fullWidth required type="password" autoComplete="new-password" label="初始密码" value={password}
                disabled={busy} onChange={e=>setPassword(e.target.value)} />
              <Button sx={{ alignSelf: 'start' }} disabled={busy} onClick={()=>{setCreating(false);setPassword('');}}>返回核对</Button>
            </>}
            {notice && <Alert severity="success">{notice}</Alert>}
            {preview && <Alert severity="info" sx={{overflowWrap:'anywhere'}}>请确认是同一人：{preview.name} · {ROLE_LABELS[preview.role]} · 账号尾号 {preview.account_id.slice(-6)}</Alert>}
          </>}
          {change?.kind === 'role' && <Alert severity="warning">角色对整个账号生效。更改后将使用新角色的默认权限，清空各项目的原负责关系，已绑定登录需重新确认。</Alert>}
          {change && change.kind !== 'import' && !checking && (
            <TextField required fullWidth label={uiLabel('变更核实依据')} disabled={busy} value={evidence}
              inputProps={{ maxLength: 256 }} onChange={e => { setEvidence(e.target.value); setError(''); }} />
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={cancel} disabled={busy}>{uiLabel('取消')}</Button>
        <Button variant="contained" onClick={submit} disabled={busy || (creating && (!staffName.trim() || !staffRole || !password.trim())) || (checking ? !email.trim() : change?.kind !== 'import' && !evidence.trim())}>
          {uiLabel(busy ? '提交中…' : creating ? '确认创建账号' : checking ? '核对账号' : '确认' + action)}
        </Button>
      </DialogActions>
    </Dialog>
  </Box>;
}
