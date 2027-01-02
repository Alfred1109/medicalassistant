import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import SectionDisclosure from '../../components/common/SectionDisclosure';
import PatientSelect from '../../components/common/PatientSelect';
import { useScopedPatientOption, type PatientOption } from '../../hooks/usePatientOptions';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  Paper,
  Stack,
  Tab,
  Tabs,
  TextField,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import AddIcon from '@mui/icons-material/Add';
import { useSelector } from 'react-redux';
import { Link, useSearchParams } from 'react-router-dom';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import {
  entitlementLabels,
  servicePackageError,
  servicePackages,
  servicePackageStatus,
  type AdminServicePackageGrant,
  type Entitlement,
  type ServiceOrganization,
  type ServicePackageDefinition,
} from '../../services/servicePackages';
import type { RootState } from '../../store';
import { formatAppDate } from '../../utils/dateTime';
import apiClient from '../../services/api';

const DURATION_PRESETS = [
  { value: '', label: '不限 / 分配时手填' },
  { value: '30', label: '30 天（1 个月）' },
  { value: '90', label: '90 天（1 季度）' },
  { value: '180', label: '180 天（半年）' },
  { value: '365', label: '365 天（1 年）' },
];

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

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

function DefinitionDialog({
  open,
  orgId,
  tagOptions,
  onClose,
  onSaved,
}: {
  open: boolean;
  orgId: string;
  tagOptions: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const isMobile = useMediaQuery(useTheme().breakpoints.down('md'));
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [serviceNotes, setServiceNotes] = useState('');
  const [durationDays, setDurationDays] = useState('');
  const [targetTags, setTargetTags] = useState<string[]>([]);
  const [entitlements, setEntitlements] = useState<Entitlement[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef<RequestAttempt | null>(null);

  const handleClose = () => {
    if (saving) return;
    setError('');
    onClose();
  };

  const approve = async (event: FormEvent) => {
    event.preventDefault();
    const body = {
      name: name.trim(),
      description: description.trim(),
      entitlements,
      duration_days: durationDays ? Number(durationDays) : null,
      target_tags: targetTags,
      service_notes: serviceNotes.trim(),
    };
    if (saving || !body.name || entitlements.length === 0) return;
    setSaving(true);
    setError('');
    try {
      await servicePackages.approve(orgId, { ...body, request_id: requestId(attempt, body) });
      setName('');
      setDescription('');
      setServiceNotes('');
      setDurationDays('');
      setTargetTags([]);
      setEntitlements([]);
      attempt.current = null;
      onSaved();
      onClose();
    } catch (failure) {
      setError(servicePackageError(failure, '服务包批准未确认，请保留内容后重试。'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={handleClose} fullScreen={isMobile} maxWidth="sm" fullWidth>
      <Box component="form" onSubmit={event => void approve(event)} sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <DialogTitle>批准新的机构服务包</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2} sx={{ pt: 0.5 }}>
            {error && <Alert severity="error">{error}</Alert>}
            <TextField
              size="small"
              required
              autoFocus
              fullWidth
              label="服务包名称"
              placeholder="例如：术后康复 90 天服务包"
              value={name}
              onChange={event => setName(event.target.value)}
              disabled={saving}
              inputProps={{ maxLength: 120 }}
            />
            <TextField
              select
              size="small"
              fullWidth
              label="默认服务周期"
              value={durationDays}
              onChange={event => setDurationDays(event.target.value)}
              disabled={saving}
              helperText="分配给患者时自动计算结束时间"
            >
              {DURATION_PRESETS.map(option => (
                <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
              ))}
            </TextField>
            <Autocomplete
              multiple
              freeSolo
              size="small"
              options={tagOptions}
              value={targetTags}
              disabled={saving}
              onChange={(_, value) => setTargetTags(value.slice(0, 10))}
              renderTags={(value, getTagProps) =>
                value.map((option, index) => (
                  <Chip {...getTagProps({ index })} key={option} size="small" label={option} />
                ))
              }
              renderInput={params => (
                <TextField {...params} label="适用分层标签（选填）" placeholder="例如：脑卒中康复、高跌倒风险" />
              )}
            />
            <TextField
              size="small"
              fullWidth
              label="服务频次与额度说明（选填）"
              placeholder="例如：阶段复评 2 次，AI 助手不限次，工作日 24 小时内回复"
              value={serviceNotes}
              onChange={event => setServiceNotes(event.target.value)}
              disabled={saving}
              inputProps={{ maxLength: 300 }}
            />
            <TextField
              size="small"
              multiline
              minRows={2}
              fullWidth
              label="面向患者的服务说明"
              value={description}
              onChange={event => setDescription(event.target.value)}
              disabled={saving}
              inputProps={{ maxLength: 600 }}
            />
            <Box>
              <Typography variant="caption" color="text.secondary" display="block" mb={0.5}>
                包含权益（至少选择 1 项，已选 {entitlements.length} 项）
              </Typography>
              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' } }}>
                {entitlementOptions.map(code => (
                  <FormControlLabel
                    key={code}
                    label={entitlementLabels[code]}
                    control={
                      <Checkbox
                        size="small"
                        checked={entitlements.includes(code)}
                        disabled={saving}
                        onChange={event =>
                          setEntitlements(values =>
                            event.target.checked ? [...values, code] : values.filter(value => value !== code),
                          )
                        }
                      />
                    }
                  />
                ))}
              </Box>
            </Box>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={handleClose} disabled={saving}>取消</Button>
          <Button type="submit" variant="contained" disabled={saving || !name.trim() || entitlements.length === 0}>
            {saving ? '提交中…' : '批准服务包'}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

function AssignGrantDialog({
  open,
  orgId,
  patientId,
  definitions,
  onClose,
  onAssigned,
}: {
  open: boolean;
  orgId: string;
  patientId: string;
  definitions: ServicePackageDefinition[];
  onClose: () => void;
  onAssigned: () => void;
}) {
  const isMobile = useMediaQuery(useTheme().breakpoints.down('md'));
  const [packageId, setPackageId] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef<RequestAttempt | null>(null);

  const assign = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !packageId) return;
    const startsAt = new Date(start);
    const endsAt = new Date(end);
    if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime()) || endsAt <= startsAt) {
      setError('请选择有效的开始及结束时间。');
      return;
    }
    const body = { package_id: packageId, patient_id: patientId, starts_at: startsAt.toISOString(), ends_at: endsAt.toISOString() };
    setBusy(true);
    setError('');
    try {
      await servicePackages.grant(orgId, { ...body, request_id: requestId(attempt, body) });
      attempt.current = null;
      setPackageId('');
      setStart('');
      setEnd('');
      onAssigned();
      onClose();
    } catch (failure) {
      setError(servicePackageError(failure, '分配未确认，请核对机构和有效期后使用原输入重试。'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={() => !busy && onClose()} fullScreen={isMobile} maxWidth="xs" fullWidth>
      <Box component="form" onSubmit={event => void assign(event)} sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <DialogTitle>分配已批准的服务包</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2} sx={{ pt: 0.5 }}>
            {error && <Alert severity="error">{error}</Alert>}
            <TextField
              select
              required
              size="small"
              fullWidth
              label="选择服务包"
              value={packageId}
              disabled={busy}
              onChange={event => {
                const nextId = event.target.value;
                setPackageId(nextId);
                const chosen = definitions.find(item => item.id === nextId);
                if (chosen?.duration_days) {
                  const base = start ? new Date(start) : new Date();
                  if (!start) setStart(toLocalDateTimeInput(base));
                  if (Number.isFinite(base.getTime())) {
                    const computedEnd = new Date(base.getTime() + chosen.duration_days * 86400000);
                    setEnd(toLocalDateTimeInput(computedEnd));
                  }
                }
              }}
            >
              {definitions.map(item => (
                <MenuItem key={item.id} value={item.id}>
                  {item.name}{item.duration_days ? `（${item.duration_days} 天）` : ''}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              required
              size="small"
              fullWidth
              label="开始时间"
              type="datetime-local"
              value={start}
              disabled={busy}
              InputLabelProps={{ shrink: true }}
              onChange={event => setStart(event.target.value)}
            />
            <TextField
              required
              size="small"
              fullWidth
              label="结束时间"
              type="datetime-local"
              value={end}
              disabled={busy}
              InputLabelProps={{ shrink: true }}
              onChange={event => setEnd(event.target.value)}
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>取消</Button>
          <Button type="submit" variant="contained" disabled={busy || !packageId || !start || !end}>
            {busy ? '分配中…' : '确认分配'}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

function PatientGrants({
  organization,
  patientId,
  definitions,
}: {
  organization: ServiceOrganization;
  patientId: string;
  definitions: ServicePackageDefinition[];
}) {
  const load = useCallback(async (signal: AbortSignal) => {
    const { data } = await servicePackages.grants(organization.id, patientId, signal);
    return data;
  }, [organization.id, patientId]);
  const grants = useAsyncResource(load);
  const [assignOpen, setAssignOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revoking, setRevoking] = useState<AdminServicePackageGrant | null>(null);
  const [reason, setReason] = useState('');

  const revoke = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !revoking || !reason.trim()) return;
    setBusy(true);
    setError('');
    try {
      await servicePackages.revoke(organization.id, revoking, reason.trim());
      setRevoking(null);
      setReason('');
    } catch (failure) {
      setError(servicePackageError(failure, '撤销未确认，请核对当前记录再试。'));
    } finally {
      grants.reload();
      setBusy(false);
    }
  };

  const canAssign = organization.active && Boolean(grants.data?.patient_affiliated) && definitions.length > 0;

  return (
    <Stack spacing={1.5}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1} flexWrap="wrap" useFlexGap>
        <Typography variant="subtitle1" fontWeight={700}>该患者的服务包记录</Typography>
        <Stack direction="row" spacing={1}>
          <Button size="small" variant="outlined" onClick={grants.reload} disabled={grants.loading}>刷新</Button>
          {canAssign && (
            <Button size="small" variant="contained" startIcon={<AddIcon />} onClick={() => setAssignOpen(true)}>
              分配服务包
            </Button>
          )}
        </Stack>
      </Stack>

      {grants.loading && <Typography role="status" color="text.secondary">正在核对机构关系与服务包…</Typography>}
      {!!grants.error && (
        <Alert severity="error" action={<Button onClick={grants.reload}>重试</Button>}>
          {servicePackageError(grants.error, '暂时无法读取分配记录。')}
        </Alert>
      )}
      {error && <Alert severity="error">{error}</Alert>}
      {grants.data && !grants.data.patient_affiliated && (
        <Alert severity="warning">患者当前机构关系未核实。机构可查阅或撤销已有分配，但不能新增分配。</Alert>
      )}
      {grants.data && organization.active && grants.data.patient_affiliated && definitions.length === 0 && (
        <Alert severity="info">本机构暂无已批准的服务包，请先在「服务包目录」中批准服务包。</Alert>
      )}
      {grants.data && !grants.data.items.length && (
        <Box sx={{ p: 3, textAlign: 'center', borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }}>
          <Typography color="text.secondary">本机构暂无该患者的分配记录。</Typography>
        </Box>
      )}

      {grants.data?.items.map(item => (
        <Paper key={item.id} variant="outlined" sx={{ p: 2 }}>
          <Stack spacing={1}>
            <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" alignItems="center" justifyContent="space-between">
              <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
                <Typography fontWeight={700}>{item.name}</Typography>
                <Chip size="small" label={servicePackageStatus[item.status]} color={item.usable ? 'success' : 'default'} />
              </Stack>
              {item.status !== 'revoked' && item.status !== 'expired' && (
                <Button size="small" color="warning" disabled={busy} onClick={() => { setRevoking(item); setReason(''); }}>
                  撤销分配
                </Button>
              )}
            </Stack>
            <Typography variant="body2" color="text.secondary">
              有效期 {formatAppDate(item.starts_at, 'minute')} 至 {formatAppDate(item.ends_at, 'minute')}
              {' · '}分配时间 {formatAppDate(item.granted_at, 'minute')}
            </Typography>
            {item.revoked_at && (
              <Typography variant="body2" color="warning.main">
                撤销时间 {formatAppDate(item.revoked_at, 'minute')} · {item.revoke_reason}
              </Typography>
            )}
            {item.previous_grants.length > 0 && (
              <SectionDisclosure title={`历史分配（${item.previous_grants.length}）`}>
                <Stack spacing={0.75}>
                  {item.previous_grants.map(entry => (
                    <Typography key={entry.request_id} variant="body2">
                      {formatAppDate(entry.granted_at, 'minute')} 分配 · 有效期 {formatAppDate(entry.starts_at, 'minute')} 至 {formatAppDate(entry.ends_at, 'minute')}
                      {entry.revoked_at && ` · ${formatAppDate(entry.revoked_at, 'minute')} 撤销 · ${entry.revoke_reason || '未记录原因'}`}
                    </Typography>
                  ))}
                </Stack>
              </SectionDisclosure>
            )}
            {revoking?.id === item.id && (
              <Stack component="form" onSubmit={event => void revoke(event)} spacing={1} sx={{ pt: 1, borderTop: 1, borderColor: 'divider' }}>
                <TextField required size="small" label="撤销原因" value={reason} disabled={busy} onChange={event => setReason(event.target.value)} inputProps={{ maxLength: 500 }} />
                <Stack direction="row" spacing={1}>
                  <Button variant="contained" size="small" type="submit" color="warning" disabled={busy || !reason.trim()}>确认撤销</Button>
                  <Button size="small" disabled={busy} onClick={() => { setRevoking(null); setReason(''); }}>取消</Button>
                </Stack>
              </Stack>
            )}
          </Stack>
        </Paper>
      ))}

      <AssignGrantDialog
        open={assignOpen}
        orgId={organization.id}
        patientId={patientId}
        definitions={definitions}
        onClose={() => setAssignOpen(false)}
        onAssigned={grants.reload}
      />
    </Stack>
  );
}

function InstitutionWorkspace({
  actorId,
  organization,
  patientId,
  onPatient,
}: {
  actorId: string;
  organization: ServiceOrganization;
  patientId: string;
  onPatient: (id: string) => void;
}) {
  const [tab, setTab] = useState<'catalog' | 'grants'>(patientId ? 'grants' : 'catalog');
  const [createOpen, setCreateOpen] = useState(false);
  const [tagOptions, setTagOptions] = useState<string[]>([]);
  const [picked, setPicked] = useState<PatientOption | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiClient.get('/admin/tags')
      .then(res => {
        if (!cancelled && Array.isArray(res.data)) {
          setTagOptions(Array.from(new Set(res.data.map((item: { name?: string }) => item.name).filter((n): n is string => Boolean(n)))));
        }
      })
      .catch(() => { /* 标签字典不可用时不阻断服务包管理 */ });
    return () => { cancelled = true; };
  }, []);
  const scoped = useScopedPatientOption('admin', actorId, picked?.id === patientId ? '' : patientId);
  const resolvedPatient = picked?.id === patientId ? picked : scoped.data?.id === patientId ? scoped.data : undefined;

  const load = useCallback(async (signal: AbortSignal) => {
    const { data } = await servicePackages.definitions(organization.id, signal);
    return data.items;
  }, [organization.id]);
  const definitions = useAsyncResource(load);

  useEffect(() => {
    if (patientId) setTab('grants');
  }, [patientId]);

  return (
    <Stack spacing={2}>
      {!organization.active && <Alert severity="warning">机构已停用。仍可查阅及撤销已有分配。</Alert>}

      <Tabs value={tab} onChange={(_, next: 'catalog' | 'grants') => setTab(next)} sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Tab value="catalog" label={`服务包目录 (${definitions.data?.length ?? 0})`} />
        <Tab value="grants" label="患者分配" />
      </Tabs>

      {tab === 'catalog' && (
        <Stack spacing={1.5}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1} flexWrap="wrap" useFlexGap>
            <Typography variant="body2" color="text.secondary">
              用于定义本机构向患者开通的服务范围与权益说明（当前仅作台账与患者端展示，不强制拦截临床功能）。
            </Typography>
            {organization.active && (
              <Button size="small" variant="contained" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>
                批准新服务包
              </Button>
            )}
          </Stack>

          {definitions.loading && <Typography role="status" color="text.secondary">正在读取服务包目录…</Typography>}
          {!!definitions.error && (
            <Alert severity="error" action={<Button onClick={definitions.reload}>重试</Button>}>无法读取服务包目录。</Alert>
          )}
          {definitions.data?.length === 0 && (
            <Box sx={{ p: 3, textAlign: 'center', borderRadius: 'var(--radius-inset)', bgcolor: 'action.hover' }}>
              <Typography color="text.secondary">该机构暂无已批准的服务包。</Typography>
            </Box>
          )}

          <Box sx={{ display: 'grid', gap: 1.5, gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' } }}>
            {definitions.data?.map(item => (
              <Paper key={item.id} variant="outlined" sx={{ p: 2 }}>
                <Stack spacing={1}>
                  <Stack direction="row" spacing={1} alignItems="center" justifyContent="space-between" flexWrap="wrap" useFlexGap>
                    <Typography fontWeight={700}>{item.name}</Typography>
                    {item.duration_days && (
                      <Chip size="small" variant="outlined" label={`${item.duration_days} 天周期`} />
                    )}
                  </Stack>
                  {item.service_notes && (
                    <Typography variant="body2" color="text.primary" sx={{ overflowWrap: 'anywhere' }}>
                      {item.service_notes}
                    </Typography>
                  )}
                  {item.description && (
                    <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                      {item.description}
                    </Typography>
                  )}
                  <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
                    {item.entitlements.map(code => (
                      <Chip key={code} size="small" color="primary" variant="outlined" label={entitlementLabels[code]} />
                    ))}
                  </Stack>
                  {Boolean(item.target_tags?.length) && (
                    <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap alignItems="center">
                      <Typography variant="caption" color="text.secondary">适用：</Typography>
                      {(item.target_tags || []).map(tag => (
                        <Chip key={tag} size="small" label={tag} />
                      ))}
                    </Stack>
                  )}
                  <Typography variant="caption" color="text.secondary">
                    批准时间 {formatAppDate(item.approved_at, 'minute')}
                  </Typography>
                </Stack>
              </Paper>
            ))}
          </Box>

          <DefinitionDialog
            open={createOpen}
            orgId={organization.id}
            tagOptions={tagOptions}
            onClose={() => setCreateOpen(false)}
            onSaved={definitions.reload}
          />
        </Stack>
      )}

      {tab === 'grants' && (
        <Stack spacing={2}>
          <Paper variant="outlined" sx={{ p: 2 }}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems={{ xs: 'stretch', sm: 'center' }}>
              <PatientSelect
                role="admin"
                actorId={actorId}
                showReference
                size="small"
                sx={{ flex: 1, minWidth: 220 }}
                label="搜索并选择患者"
                value={patientId ? resolvedPatient ?? (scoped.loading ? undefined : { id: patientId, name: patientId }) : undefined}
                onChange={patient => {
                  setPicked(patient);
                  onPatient(patient?.id || '');
                }}
              />
              {patientId && (
                <Button size="small" variant="outlined" onClick={() => { setPicked(null); onPatient(''); }}>
                  清除选择
                </Button>
              )}
            </Stack>
          </Paper>

          {patientId ? (
            <PatientGrants key={patientId} organization={organization} patientId={patientId} definitions={definitions.data ?? []} />
          ) : (
            <Paper variant="outlined" sx={{ p: 3, textAlign: 'center' }}>
              <Typography color="text.secondary">请先选择一位患者，查看或分配机构服务包。</Typography>
            </Paper>
          )}
        </Stack>
      )}
    </Stack>
  );
}

function ServicePackageWorkspace({ actorId }: { actorId: string }) {
  const organizations = useAsyncResource(readOrganizations);
  const [query, setQuery] = useSearchParams();
  const [orgId, setOrgId] = useState('');
  const requestedPatient = query.get('patientId')?.trim() || '';

  // 默认自动选中第一个可用机构，避免进来是一片空白下拉框
  useEffect(() => {
    if (orgId || !organizations.data?.length) return;
    const preferred = organizations.data.find(item => item.active) || organizations.data[0];
    if (preferred) setOrgId(preferred.id);
  }, [organizations.data, orgId]);

  const organization = organizations.data?.find(item => item.id === orgId);

  const setPatient = (id: string) => {
    const next = new URLSearchParams(query);
    if (id) next.set('patientId', id);
    else next.delete('patientId');
    setQuery(next, { replace: true });
  };

  return (
    <Stack spacing={2}>
      <WorkspaceHeading mb={0} title="机构服务包管理">
        {requestedPatient && requestedPatient.length <= 128 && (
          <Button size="small" variant="outlined" component={Link} to={'/app/admin/clinical?' + new URLSearchParams({ patientId: requestedPatient })}>
            返回患者记录
          </Button>
        )}
      </WorkspaceHeading>

      {organizations.loading && <Typography role="status" color="text.secondary">正在读取已授权机构…</Typography>}
      {!!organizations.error && (
        <Alert severity="error" action={<Button onClick={organizations.reload}>重试</Button>}>
          {servicePackageError(organizations.error, '无法读取已授权机构。')}
        </Alert>
      )}
      {organizations.data?.length === 0 && (
        <Alert severity="info">当前账号没有服务包管理机构。请联系平台主管核对机构管理员授权。</Alert>
      )}

      {!!organizations.data?.length && (
        <Box sx={{ p: 1.5, borderRadius: 'var(--radius-panel)', bgcolor: 'background.paper' }}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems={{ xs: 'stretch', sm: 'center' }}>
            <TextField
              select
              size="small"
              label="当前管理机构"
              value={orgId}
              onChange={event => setOrgId(event.target.value)}
              sx={{ minWidth: { xs: 0, sm: 280 } }}
            >
              {organizations.data.map(item => (
                <MenuItem key={item.id} value={item.id}>
                  {item.name}{item.active ? '' : '（已停用）'}
                </MenuItem>
              ))}
            </TextField>
            {organization && (
              <Chip
                size="small"
                color={organization.active ? 'success' : 'default'}
                variant="outlined"
                label={organization.active ? '运行中' : '已停用'}
              />
            )}
          </Stack>
        </Box>
      )}

      {organization && (
        <InstitutionWorkspace
          key={organization.id}
          actorId={actorId}
          organization={organization}
          patientId={requestedPatient.length <= 128 ? requestedPatient : ''}
          onPatient={setPatient}
        />
      )}
    </Stack>
  );
}

export default function AdminServicePackages() {
  const actor = useSelector((state: RootState) => state.auth.user);
  return actor?.role === 'admin' ? <ServicePackageWorkspace key={actor.id} actorId={actor.id} /> : null;
}
