import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import SectionDisclosure from '../../components/common/SectionDisclosure';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Checkbox, Chip, FormControlLabel, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { useSelector } from 'react-redux';
import { Link, useSearchParams } from 'react-router-dom';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { entitlementLabels, servicePackageError, servicePackages, servicePackageStatus,
  type AdminServicePackageGrant, type Entitlement, type ServiceOrganization, type ServicePackageDefinition } from '../../services/servicePackages';
import type { RootState } from '../../store';
import { formatAppDate } from '../../utils/dateTime';

const entitlementOptions = Object.keys(entitlementLabels) as Entitlement[];

interface RequestAttempt { fingerprint: string; id: string }

function requestId(attempt: { current: RequestAttempt | null }, body: object): string {
  const fingerprint = JSON.stringify(body);
  if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, id: crypto.randomUUID() };
  return attempt.current.id;
}

async function readOrganizations(signal: AbortSignal) {
  const { data } = await servicePackages.organizations(signal);
  return data.items;
}

function DefinitionForm({ orgId, onSaved }: { orgId: string; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [entitlements, setEntitlements] = useState<Entitlement[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef<RequestAttempt | null>(null);
  const approve = async (event: FormEvent) => {
    event.preventDefault();
    const body = { name: name.trim(), description: description.trim(), entitlements };
    if (saving || !body.name || entitlements.length === 0) return;
    setSaving(true); setError('');
    try {
      await servicePackages.approve(orgId, { ...body, request_id: requestId(attempt, body) });
      setName(''); setDescription(''); setEntitlements([]); attempt.current = null; onSaved();
    } catch (failure) {
      setError(servicePackageError(failure, '服务包批准未确认，请保留内容后重试。'));
    } finally { setSaving(false); }
  };
  return <Paper component="form" variant="outlined" onSubmit={event => void approve(event)} sx={{ p: 2 }}>
    <Stack spacing={1.5}>
      <Typography component="h2" variant="h6">批准新的机构服务包</Typography>
      {error && <Alert severity="error">{error}</Alert>}
      <TextField size="small" required label="服务包名称" value={name} onChange={event => setName(event.target.value)} disabled={saving} inputProps={{ maxLength: 120 }} />
      <TextField size="small" multiline label="面向患者的服务说明" value={description} onChange={event => setDescription(event.target.value)} disabled={saving} inputProps={{ maxLength: 600 }} />
      <Stack direction="row" useFlexGap flexWrap="wrap">
        {entitlementOptions.map(code => <FormControlLabel key={code} label={entitlementLabels[code]} control={<Checkbox
          checked={entitlements.includes(code)} disabled={saving} onChange={event => setEntitlements(values => event.target.checked
            ? [...values, code] : values.filter(value => value !== code))} />} />)}
      </Stack>
      <Button type="submit" variant="contained" disabled={saving || !name.trim() || entitlements.length === 0}>批准服务包</Button>
    </Stack>
  </Paper>;
}

function PatientGrants({ organization, patientId, definitions }: {
  organization: ServiceOrganization; patientId: string; definitions: ServicePackageDefinition[];
}) {
  const load = useCallback(async (signal: AbortSignal) => {
    const { data } = await servicePackages.grants(organization.id, patientId, signal);
    return data;
  }, [organization.id, patientId]);
  const grants = useAsyncResource(load);
  const [packageId, setPackageId] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revoking, setRevoking] = useState<AdminServicePackageGrant | null>(null);
  const [reason, setReason] = useState('');
  const attempt = useRef<RequestAttempt | null>(null);

  const assign = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !organization.active || !grants.data?.patient_affiliated || !packageId) return;
    const startsAt = new Date(start);
    const endsAt = new Date(end);
    if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime()) || endsAt <= startsAt) {
      setError('请选择有效的开始及结束时间。'); return;
    }
    const body = { package_id: packageId, patient_id: patientId, starts_at: startsAt.toISOString(), ends_at: endsAt.toISOString() };
    setBusy(true); setError('');
    try {
      await servicePackages.grant(organization.id, { ...body, request_id: requestId(attempt, body) });
      attempt.current = null; setPackageId(''); setStart(''); setEnd('');
    } catch (failure) {
      setError(servicePackageError(failure, '分配未确认，请核对机构和有效期后使用原输入重试。'));
    } finally { grants.reload(); setBusy(false); }
  };

  const revoke = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !revoking || !reason.trim()) return;
    setBusy(true); setError('');
    try {
      await servicePackages.revoke(organization.id, revoking, reason.trim());
      setRevoking(null); setReason('');
    } catch (failure) {
      setError(servicePackageError(failure, '撤销未确认，请核对当前记录再试。'));
    } finally { grants.reload(); setBusy(false); }
  };

  return <Stack spacing={1.5}>
    {grants.loading && <Typography role="status">正在核对机构关系与服务包…</Typography>}
    {!!grants.error && <Alert severity="error" action={<Button onClick={grants.reload}>重试</Button>}>
      {servicePackageError(grants.error, '暂时无法读取分配记录。')}
    </Alert>}
    {error && <Alert severity="error">{error}</Alert>}
    {grants.data && !grants.data.patient_affiliated && <Alert severity="warning">
      患者当前机构关系未核实。机构可查阅或撤销已有分配。
    </Alert>}
    {grants.data && !grants.data.items.length && <Typography color="text.secondary">本机构暂无该患者的分配记录。</Typography>}
    {grants.data?.items.map(item => <Paper key={item.id} variant="outlined" sx={{ p: 1.5 }}>
      <Stack spacing={1}>
        <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" alignItems="center">
          <Typography fontWeight={600}>{item.name}</Typography>
          <Chip size="small" label={servicePackageStatus[item.status]} color={item.usable ? 'success' : 'default'} />
        </Stack>
        <Typography variant="body2">有效期 {formatAppDate(item.starts_at, 'minute')} 至 {formatAppDate(item.ends_at, 'minute')}</Typography>
        <Typography variant="body2">分配时间 {formatAppDate(item.granted_at, 'minute')}</Typography>
        {item.revoked_at && <Typography variant="body2">撤销时间 {formatAppDate(item.revoked_at, 'minute')} · {item.revoke_reason}</Typography>}
        {item.previous_grants.length > 0 && <SectionDisclosure title={`历史分配（${item.previous_grants.length}）`}>
          <Stack spacing={0.75}>
            {item.previous_grants.map(entry => <Typography key={entry.request_id} variant="body2">
              {formatAppDate(entry.granted_at, 'minute')} 分配 · 有效期 {formatAppDate(entry.starts_at, 'minute')} 至 {formatAppDate(entry.ends_at, 'minute')}
              {entry.revoked_at && ` · ${formatAppDate(entry.revoked_at, 'minute')} 撤销 · ${entry.revoke_reason || '未记录原因'}`}
            </Typography>)}
          </Stack>
        </SectionDisclosure>}
        {item.status !== 'revoked' && item.status !== 'expired' && <Button size="small" color="warning" sx={{ alignSelf: 'flex-start' }}
          disabled={busy} onClick={() => { setRevoking(item); setReason(''); }}>
          撤销分配
        </Button>}
        {revoking?.id === item.id && <Stack component="form" onSubmit={event => void revoke(event)} spacing={1}>
          <TextField required size="small" label="撤销原因" value={reason} disabled={busy} onChange={event => setReason(event.target.value)} inputProps={{ maxLength: 500 }} />
          <Stack direction="row" spacing={1}>
            <Button variant="contained" type="submit" color="warning" disabled={busy || !reason.trim()}>确认撤销</Button>
            <Button disabled={busy} onClick={() => { setRevoking(null); setReason(''); }}>取消</Button>
          </Stack>
        </Stack>}
      </Stack>
    </Paper>)}
    {organization.active && grants.data?.patient_affiliated && definitions.length > 0 &&
      <Paper component="form" variant="outlined" sx={{ p: 2 }} onSubmit={event => void assign(event)}>
        <Stack spacing={1.5}>
          <Typography component="h3" fontWeight={600}>分配已批准的服务包</Typography>
          <TextField select required size="small" label="选择服务包" value={packageId} disabled={busy} onChange={event => setPackageId(event.target.value)}>
            {definitions.map(item => <MenuItem key={item.id} value={item.id}>{item.name}</MenuItem>)}
          </TextField>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <TextField required size="small" fullWidth label="开始时间" type="datetime-local" value={start} disabled={busy} InputLabelProps={{ shrink: true }} onChange={event => setStart(event.target.value)} />
            <TextField required size="small" fullWidth label="结束时间" type="datetime-local" value={end} disabled={busy} InputLabelProps={{ shrink: true }} onChange={event => setEnd(event.target.value)} />
          </Stack>
          <Button type="submit" variant="contained" disabled={busy || !packageId || !start || !end}>分配服务包</Button>
        </Stack>
      </Paper>}
  </Stack>;
}

function InstitutionWorkspace({ organization, patientId, onPatient }: {
  organization: ServiceOrganization; patientId: string; onPatient: (id: string) => void;
}) {
  const [input, setInput] = useState(patientId);
  useEffect(() => { setInput(patientId); }, [patientId]);
  const load = useCallback(async (signal: AbortSignal) => {
    const { data } = await servicePackages.definitions(organization.id, signal);
    return data.items;
  }, [organization.id]);
  const definitions = useAsyncResource(load);
  return <Stack spacing={2}>
    {!organization.active && <Alert severity="warning">机构已停用。仍可查阅及撤销已有分配。</Alert>}
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Stack spacing={1}>
        <Typography component="h2" variant="h6">患者服务包</Typography>
        <Stack component="form" direction={{ xs: 'column', sm: 'row' }} spacing={1}
          onSubmit={event => { event.preventDefault(); onPatient(input.trim()); }}>
          <TextField size="small" fullWidth required label="患者档案编号" value={input} onChange={event => setInput(event.target.value)} inputProps={{ maxLength: 128 }} />
          <Button type="submit" variant="outlined" disabled={!input.trim()} sx={{ flexShrink: 0 }}>核对并加载</Button>
        </Stack>
      </Stack>
    </Paper>
    {patientId && input.trim() === patientId && <PatientGrants key={patientId}
      organization={organization} patientId={patientId} definitions={definitions.data ?? []} />}
    <Typography component="h2" variant="h6">已批准的服务包</Typography>
    {definitions.loading && <Typography role="status">正在读取服务包目录…</Typography>}
    {!!definitions.error && <Alert severity="error" action={<Button onClick={definitions.reload}>重试</Button>}>无法读取服务包目录。</Alert>}
    {definitions.data?.length === 0 && <Typography color="text.secondary">该机构暂无已批准的服务包。</Typography>}
    {definitions.data?.map(item => <Paper key={item.id} variant="outlined" sx={{ p: 1.5 }}>
      <Typography fontWeight={600}>{item.name}</Typography>
      <Typography variant="body2">{item.entitlements.map(code => entitlementLabels[code]).join('、')}</Typography>
      <Typography variant="body2" color="text.secondary">批准时间 {formatAppDate(item.approved_at, 'minute')}</Typography>
    </Paper>)}
    {organization.active && <DefinitionForm orgId={organization.id} onSaved={definitions.reload} />}
  </Stack>;
}

function ServicePackageWorkspace() {
  const organizations = useAsyncResource(readOrganizations);
  const [query, setQuery] = useSearchParams();
  const [orgId, setOrgId] = useState('');
  const organization = organizations.data?.find(item => item.id === orgId);
  const requestedPatient = query.get('patientId')?.trim() || '';
  const setPatient = (id: string) => {
    const next = new URLSearchParams(query);
    if (id) next.set('patientId', id);
    else next.delete('patientId');
    setQuery(next, { replace: true });
  };
  return <Stack spacing={2}>
    <WorkspaceHeading mb={0} title="机构服务包管理">
      {requestedPatient && requestedPatient.length <= 128 &&
        <Button component={Link} to={'/app/admin/clinical?' + new URLSearchParams({patientId:requestedPatient})}>
          返回患者记录
        </Button>}
    </WorkspaceHeading>
    {organizations.loading && <Typography role="status">正在读取已授权机构…</Typography>}
    {!!organizations.error && <Alert severity="error" action={<Button onClick={organizations.reload}>重试</Button>}>
      {servicePackageError(organizations.error, '无法读取已授权机构。')}
    </Alert>}
    {organizations.data?.length === 0 && <Alert severity="info">当前账号没有服务包管理机构。请联系平台主管核对机构管理员授权。</Alert>}
    {!!organizations.data?.length && !organization && <Typography variant="body2" color="text.secondary">选择管理机构后，可查看已批准的服务包并为患者分配。</Typography>}
    {!!organizations.data?.length && <TextField select size="small" label="管理机构" value={orgId} onChange={event => setOrgId(event.target.value)}>
      {organizations.data.map(item => <MenuItem key={item.id} value={item.id}>{item.name}{item.active ? '' : '（已停用）'}</MenuItem>)}
    </TextField>}
    {organization && <InstitutionWorkspace key={organization.id} organization={organization}
      patientId={requestedPatient.length <= 128 ? requestedPatient : ''} onPatient={setPatient} />}
  </Stack>;
}

export default function AdminServicePackages() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor?.role === 'admin' ? <ServicePackageWorkspace key={actor.id} /> : null;
}
