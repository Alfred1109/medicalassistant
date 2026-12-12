import { useEffect, useState } from 'react';
import {
  Alert, Button, Divider, FormControlLabel, MenuItem, Paper, Stack, Switch, TextField, Typography,
} from '@mui/material';
import api from '../../services/httpClient';
import { qualityFilters, qualityOperationId, qualityTime } from '../../utils/quality';

const ROOT = '/quality-monitoring/clinical';
const statuses: Record<string, string> = {
  draft: '待签认', signed: '已签认', retired: '已停用', pending_comparison: '待人工复算',
  discrepancy: '复算有差异', reconciled: '复算一致', within_threshold: '符合签认阈值',
  breach: '超出签认阈值', insufficient_data: '资料不足',
};
const validId = (value: string) => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
const ids = (value: string) => {
  const values = value.trim().split(/[,，\s]+/);
  if (!values.every(validId) || new Set(values).size !== values.length) throw new Error('请输入不重复的中心编号。');
  return values.map(Number);
};
const numeric = (value: string, low: number, high: number, integer = false) => {
  const number = Number(value);
  if (!value.trim() || !Number.isFinite(number) || number < low || number > high || (integer && !Number.isInteger(number))) {
    throw new Error(`请输入 ${low} 到 ${high} 之间的${integer ? '整数' : '数值'}。`);
  }
  return number;
};
const errorMessage = (error: unknown) => {
  const response = (error as { response?: { data?: { detail?: { message?: string }; message?: string } } })?.response;
  return response?.data?.detail?.message || response?.data?.message
    || (error instanceof Error && !response ? error.message : '操作未完成，请核对输入后重试。');
};

interface Scope { project_id: number; center_ids: number[]; start: string; end: string; patient_id?: string }
interface Grant { id: string; account_id: string; center_id: number; active: boolean; evidence_reference: string }
interface Rule {
  id: string; title: string; status: string; project_id: number; center_ids: number[]; created_by: string;
  evidence_reference: string;
  signatures: Array<{ center_id: number; signed_by: string; signed_at: string; note: string }>;
  icf: { codes: string[]; attainment_qualifier: number; attainment_rate: number; improvement_points: number; improvement_rate: number } | null;
  followup: { completion_rate: number; overdue_rate: number; lost_rate: number } | null;
}
interface ReportHeader { id: string; rule: { title: string }; status: string; scope: Scope; generated_at: string }
interface Metric {
  metric: string; label: string; numerator: number; denominator: number; missing: number;
  state: string; value: number | null; threshold: number; comparison: string;
}
interface Report extends ReportHeader {
  rule: Rule;
  metrics: Metric[];
  patient_count: number;
  date_quality?: Record<string, { missing: number; invalid: number }>;
  alert_dispatch?: { actor_id: string; at: string; note: string; triggered: Array<{ metric_key: string }>; notified_count: number };
  centers: Array<{ center_id: number; patient_count: number; metrics: Metric[] }>;
  comparison_history: Array<{ actor_id: string; at: string; reference: string; matched: boolean }>;
}

function Text({ label, value, onChange, date = false }: {
  label: string; value: string; onChange: (value: string) => void; date?: boolean;
}) {
  return <TextField label={label} size="small" value={value} onChange={event => onChange(event.target.value)}
    type={date ? 'date' : 'text'} InputLabelProps={date ? { shrink: true } : undefined} />;
}

export default function ClinicalQualityPanel({ actor }: { actor: { id: string; role: string } }) {
  const [query, setQuery] = useState('');
  const [project, setProject] = useState(0);
  const [rules, setRules] = useState<Rule[]>([]);
  const [reports, setReports] = useState<ReportHeader[]>([]);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [ruleId, setRuleId] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [operation, setOperation] = useState(() => qualityOperationId());
  const [ruleCenter, setRuleCenter] = useState('');
  const [ruleNote, setRuleNote] = useState('');
  const [generation, setGeneration] = useState({ centers: '', start: '', end: '', patient: '' });
  const [reference, setReference] = useState('');
  const [alertNote, setAlertNote] = useState('');
  const [counts, setCounts] = useState<Record<string, { numerator: string; denominator: string }>>({});
  const [draft, setDraft] = useState({
    visible: false, title: '', centers: '', evidence: '', icf: false, followup: false,
    codes: '', qualifier: '', attainment: '', points: '', improvement: '', completion: '', overdue: '', lost: '',
  });
  const [grant, setGrant] = useState({ account: '', center: '', reference: '', active: true });
  const admin = actor.role === 'admin';
  const canDraft = admin || actor.role === 'doctor';
  const rule = rules.find(row => row.id === ruleId);
  const signatureCenters = rule?.center_ids.filter(id => grants.some(g => g.active && g.center_id === id)
    && !rule.signatures.some(entry => entry.center_id === id)) || [];

  useEffect(() => {
    if (!project) return;
    const controller = new AbortController();
    const options = { params: { project_id: project }, signal: controller.signal };
    void Promise.all([api.get<Rule[]>(`${ROOT}/rules`, options),
      api.get<Grant[]>(`${ROOT}/authorizations`, options), api.get<ReportHeader[]>(`${ROOT}/reports`, options)])
      .then(([nextRules, nextGrants, nextReports]) => {
        if (controller.signal.aborted) return;
        setRules(nextRules.data); setGrants(nextGrants.data); setReports(nextReports.data);
      }).catch(failure => { if (!controller.signal.aborted) setError(errorMessage(failure)); });
    return () => controller.abort();
  }, [project, revision]);

  const changeProject = () => {
    if (!validId(query)) { setError('请输入有效的来源项目编号。'); return; }
    setError(''); setProject(Number(query)); setRules([]); setGrants([]); setReports([]);
    setRuleId(''); setReport(null); setRuleCenter(''); setRuleNote('');
    setDraft(current => ({ ...current, visible: false })); setRevision(value => value + 1);
  };

  const action = async (execute: () => Promise<void>) => {
    if (busy) return;
    setError(''); setBusy(true);
    try {
      await execute();
      setRevision(value => value + 1);
      setOperation(qualityOperationId());
    } catch (failure) {
      setError(errorMessage(failure));
      if (failure instanceof Error && (failure as { response?: { status?: number } }).response?.status === 409) {
        setOperation(qualityOperationId());
      }
    } finally { setBusy(false); }
  };

  const putDraft = <K extends keyof typeof draft>(key: K, value: (typeof draft)[K]) =>
    setDraft(current => ({ ...current, [key]: value }));
  const draftField = (field: keyof typeof draft, title: string) =>
    <Text key={field} label={title} value={String(draft[field])} onChange={value => putDraft(field, value)} />;

  const openReport = (result: Report) => {
    setReference(''); setAlertNote(''); setCounts({}); setReport(result);
  };
  const download = async (id: string, excel: boolean) => {
    const response = await api.get<Blob>(`${ROOT}/reports/${id}/report.csv`, { responseType: 'blob' });
    let file = response.data;
    if (excel) {
      const { processReportExcel, XLSX_MEDIA_TYPE } = await import('./processReportExcel');
      file = new Blob([processReportExcel(await file.text(), '临床质控报告')], { type: XLSX_MEDIA_TYPE });
    }
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url; link.download = `clinical-quality-report.${excel ? 'xlsx' : 'csv'}`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const printReport = (id: string) => {
    const preview = window.open('about:blank', '_blank');
    if (!preview) { setError('浏览器拦截了报告窗口，请允许此站点打开弹窗。'); return; }
    preview.opener = null;
    void action(async () => {
      try {
        const { data } = await api.get<Blob>(`${ROOT}/reports/${id}/print`, { responseType: 'blob' });
        const url = URL.createObjectURL(data);
        preview.location.replace(url);
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } catch (failure) {
        preview.close();
        throw failure;
      }
    });
  };

  return <Stack spacing={2}>
    {error && <Alert severity="error">{error}</Alert>}
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Stack spacing={2}>
        <Typography variant="h6">正式质控报告</Typography>
        <Typography color="text.secondary">选择来源项目。项目和中心编号与问卷台账一致。报告按签认口径统计，可按档案编号追溯。</Typography>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <Text label="来源项目编号" value={query} onChange={setQuery} />
          <Button onClick={changeProject} disabled={busy} variant="contained">查询项目</Button>
        </Stack>
      </Stack>
    </Paper>
    {project > 0 && <>
      <Paper variant="outlined" sx={{ p: 2 }}><Stack spacing={2}>
        <Typography variant="h6">中心权限</Typography>
        {grants.length ? grants.map(item => <Typography key={item.id} variant="body2">
          中心 {item.center_id} · {item.account_id} · {item.active ? '有效' : '已撤销'} · {item.evidence_reference}
        </Typography>) : <Alert severity="info">当前项目尚无可见的中心授权记录。</Alert>}
        {admin && <>
          <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
            <Text label="中心编号" value={grant.center} onChange={center => setGrant({ ...grant, center })} />
            <Text label="医护账号编号" value={grant.account} onChange={account => setGrant({ ...grant, account })} />
            <Text label="机构授权依据编号" value={grant.reference} onChange={value => setGrant({ ...grant, reference: value })} />
            <FormControlLabel label="授予权限" control={<Switch checked={grant.active} onChange={(_, active) => setGrant({ ...grant, active })} />} />
          </Stack>
          <Button disabled={busy || !grant.account.trim() || !grant.reference.trim()} onClick={() => void action(async () => {
            if (!validId(grant.center)) throw new Error('请输入有效中心编号。');
            await api.post(`${ROOT}/authorizations`, { project_id: project, center_id: Number(grant.center),
              account_id: grant.account, evidence_reference: grant.reference, active: grant.active, operation_id: operation });
            setGrant({ account: '', center: '', reference: '', active: true });
          })}>{grant.active ? '登记授权' : '撤销授权'}</Button>
        </>}
      </Stack></Paper>
      <Paper variant="outlined" sx={{ p: 2 }}><Stack spacing={2}>
        <Typography variant="h6">版本与签认</Typography>
        {rules.length ? <TextField select label="规则版本" value={rule ? ruleId : ''} onChange={event => {
          setRuleId(event.target.value); setRuleCenter(''); setRuleNote('');
          const selected = rules.find(row => row.id === event.target.value);
          setGeneration(current => ({ ...current, centers: selected?.center_ids.join(', ') || '' }));
        }} size="small">
          {rules.map(row => <MenuItem key={row.id} value={row.id}>{row.title} · {statuses[row.status]} · {row.id}</MenuItem>)}
        </TextField> : <Alert severity="info">当前项目没有可见的正式规则版本。</Alert>}
        {rule && <>
          <Typography variant="body2">项目 {rule.project_id} · 中心 {rule.center_ids.join('、')} · 依据 {rule.evidence_reference}</Typography>
          {rule.icf && <Typography variant="body2">ICF {rule.icf.codes.join('、')}。末次审核限定值 ≤ {rule.icf.attainment_qualifier} 为达标，达标率下限 {rule.icf.attainment_rate}。首末次差值 ≥ {rule.icf.improvement_points} 为改善达标，改善率下限 {rule.icf.improvement_rate}。</Typography>}
          {rule.followup && <Typography variant="body2">随访完成率下限 {rule.followup.completion_rate}，逾期率上限 {rule.followup.overdue_rate}，失访率上限 {rule.followup.lost_rate}。</Typography>}
          <Typography variant="body2">{rule.signatures.length ? rule.signatures.map(item => `中心 ${item.center_id} ${qualityTime(item.signed_at)} ${item.note}`).join(' · ') : '尚无医生签认。'}</Typography>
          {actor.role === 'doctor' && actor.id !== rule.created_by && rule.status === 'draft' && signatureCenters.length > 0 &&
            <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
              <TextField size="small" select label="签认中心" value={ruleCenter} onChange={event => setRuleCenter(event.target.value)} sx={{ minWidth: 145 }}>
                {signatureCenters.map(id => <MenuItem key={id} value={String(id)}>中心 {id}</MenuItem>)}
              </TextField>
              <Text label="签认依据或备注" value={ruleNote} onChange={setRuleNote} />
              <Button disabled={busy || !ruleCenter || !ruleNote.trim()} onClick={() => void action(async () => {
                await api.post(`${ROOT}/rules/${rule.id}/sign/${ruleCenter}`, { note: ruleNote, confirm: true }); setRuleNote(''); setRuleCenter('');
              })}>签认该中心口径</Button>
            </Stack>}
          {admin && rule.status !== 'retired' && <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <Text label="停用原因" value={ruleNote} onChange={setRuleNote} />
            <Button color="warning" disabled={busy || !ruleNote.trim()} onClick={() => void action(async () => {
              await api.post(`${ROOT}/rules/${rule.id}/retire`, { note: ruleNote, confirm: true }); setRuleNote('');
            })}>停用版本</Button>
          </Stack>}
        </>}
        {canDraft && <Button onClick={() => putDraft('visible', !draft.visible)}>{draft.visible ? '收起规则草案' : '建立规则草案'}</Button>}
        {draft.visible && <>
          <Divider />
          <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
            {draftField('title', '规则名称')}{draftField('centers', '适用中心编号')}{draftField('evidence', '已签发临床依据编号')}
          </Stack>
          <FormControlLabel label="ICF 达标与改善" control={<Switch checked={draft.icf} onChange={(_, value) => putDraft('icf', value)} />} />
          {draft.icf && <Stack spacing={1}>
            {draftField('codes', 'ICF 类目编码（以逗号隔开）')}
            <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
              {draftField('qualifier', '达标限定值（0–4）')}{draftField('attainment', '达标率下限（0–1）')}
              {draftField('points', '改善最低点数（−4 至 4）')}{draftField('improvement', '改善率下限（0–1）')}
            </Stack>
            <Typography variant="caption" color="text.secondary">按同一患者和类目计算。评估缺失、非数字、时间无法区分时计入缺失项，改善按首次减末次。</Typography>
          </Stack>}
          <FormControlLabel label="随访完成、逾期和失访" control={<Switch checked={draft.followup} onChange={(_, value) => putDraft('followup', value)} />} />
          {draft.followup && <>
            <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
              {draftField('completion', '完成率下限（0–1）')}{draftField('overdue', '逾期率上限（0–1）')}{draftField('lost', '失访率上限（0–1）')}
            </Stack>
            <Typography variant="caption" color="text.secondary">按计划时间选定随访。作废及无法识别状态不计入分母，软删除记录排除。统计采用报告截取时的节点状态。</Typography>
          </>}
          <Button variant="contained" disabled={busy || !draft.title.trim() || !draft.evidence.trim() || !(draft.icf || draft.followup)} onClick={() => void action(async () => {
            const { data } = await api.post<Rule>(`${ROOT}/rules`, {
              title: draft.title, center_ids: ids(draft.centers), project_id: project, evidence_reference: draft.evidence, operation_id: operation,
              icf: draft.icf ? {
                codes: draft.codes.trim().split(/[,，\s]+/), attainment_qualifier: numeric(draft.qualifier, 0, 4, true),
                attainment_rate: numeric(draft.attainment, 0, 1), improvement_points: numeric(draft.points, -4, 4, true),
                improvement_rate: numeric(draft.improvement, 0, 1),
              } : null,
              followup: draft.followup ? { completion_rate: numeric(draft.completion, 0, 1), overdue_rate: numeric(draft.overdue, 0, 1),
                lost_rate: numeric(draft.lost, 0, 1) } : null,
            });
            setRuleId(data.id); putDraft('visible', false);
            setGeneration(current => ({ ...current, centers: data.center_ids.join(', ') }));
          })}>保存待签认版本</Button>
        </>}
      </Stack></Paper>
      <Paper variant="outlined" sx={{ p: 2 }}><Stack spacing={2}>
        <Typography variant="h6">报告与人工复算</Typography>
        {rule?.status === 'signed' ? <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
          <Text label="报告覆盖中心" value={generation.centers} onChange={centers => setGeneration({ ...generation, centers })} />
          <Text label="单患者编号（选填）" value={generation.patient} onChange={patient => setGeneration({ ...generation, patient })} />
          <Text label="报告开始日" value={generation.start} onChange={start => setGeneration({ ...generation, start })} date />
          <Text label="报告结束日" value={generation.end} onChange={end => setGeneration({ ...generation, end })} date />
          <Button disabled={busy || !generation.start || !generation.end} onClick={() => void action(async () => {
            const dates = qualityFilters('', generation.start, generation.end);
            const { data } = await api.post<Report>(`${ROOT}/reports`, { rule_id: rule.id,
              center_ids: ids(generation.centers), start: dates.start_date, end: dates.end_date, patient_id: generation.patient.trim() || null, operation_id: operation });
            openReport(data);
          })}>生成待复算报告</Button>
        </Stack> : <Alert severity="info">选择已签认的有效版本后可生成报告。</Alert>}
        {reports.map(item => <Button key={item.id} disabled={busy} sx={{ justifyContent: 'flex-start' }} onClick={() => void action(async () => {
          setReport(null);
          openReport((await api.get<Report>(`${ROOT}/reports/${item.id}`)).data);
        })}>{item.rule.title} · 中心 {item.scope.center_ids.join('、')} · {qualityTime(item.generated_at)} · {statuses[item.status]}</Button>)}
        {report && <>
          <Divider />
          <Typography variant="subtitle1">{report.rule.title} · {statuses[report.status]}</Typography>
          <Typography variant="body2">项目 {report.scope.project_id} · 中心 {report.scope.center_ids.join('、')} · {report.patient_count} 名可核验患者{report.scope.patient_id && ` · 患者编号 ${report.scope.patient_id}`}</Typography>
          <Typography variant="body2">{qualityTime(report.scope.start)} 至 {qualityTime(report.scope.end)}（不含终点）</Typography>
          {Object.entries(report.date_quality || {}).map(([source, counts]) => <Typography key={source} variant="body2">
            {source === 'icf_assessments' ? '已审核 ICF' : '未删除随访'}全量日期质量 · 缺失 {counts.missing} · 无效 {counts.invalid}
          </Typography>)}
          {report.metrics.map(metric => <Stack key={metric.metric} direction={{ xs: 'column', md: 'row' }} spacing={1}>
            <Typography sx={{ flex: 1 }}>{metric.label}&emsp;{metric.numerator}/{metric.denominator} · 缺失 {metric.missing} · {statuses[metric.state]}</Typography>
            {actor.role === 'doctor' && report.status !== 'reconciled' && (['numerator', 'denominator'] as const).map((field, index) =>
              <Text key={field} label={`${metric.label}复算${index ? '分母' : '分子'}`} value={counts[metric.metric]?.[field] || ''} onChange={value => setCounts(current => ({
                ...current, [metric.metric]: { ...(current[metric.metric] || { numerator: '', denominator: '' }), [field]: value },
              }))} />)}
          </Stack>)}
          {report.centers.length > 1 && report.centers.map(center => <Stack key={center.center_id}>
            <Typography variant="subtitle2">中心 {center.center_id} · {center.patient_count} 名可核验患者</Typography>
            {center.metrics.map(metric => <Typography variant="body2" key={metric.metric}>
              {metric.label}&emsp;{metric.numerator}/{metric.denominator} · 缺失 {metric.missing} · {statuses[metric.state]}
            </Typography>)}
          </Stack>)}
          {report.alert_dispatch ? <Alert severity="info">质控预警已处理，新增 {report.alert_dispatch.triggered.length} 条预警，
            医护收件箱新增 {report.alert_dispatch.notified_count} 条通知。{report.alert_dispatch.note}</Alert>
            : actor.role === 'doctor' && report.scope.patient_id && report.status === 'reconciled' &&
              report.metrics.some(item => item.state === 'breach') && <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
                <Text label="确认发出患者质控预警的备注" value={alertNote} onChange={setAlertNote} />
                <Button color="warning" disabled={busy || !alertNote.trim()} onClick={() => void action(async () => {
                  const { data } = await api.post<Report['alert_dispatch']>(`${ROOT}/reports/${report.id}/notify`,
                    { note: alertNote, confirm: true });
                  setReport({ ...report, alert_dispatch: data });
                })}>提醒责任医护</Button>
              </Stack>}
          {report.comparison_history.map(item => <Typography key={`${item.actor_id}:${item.at}`} variant="body2">
            {qualityTime(item.at)}&emsp;{item.matched ? '复算一致' : '复算有差异'}&emsp;{item.reference}
          </Typography>)}
          {report.status === 'reconciled' ? <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <Button disabled={busy} onClick={() => void action(() => download(report.id, true))}>导出正式 Excel</Button>
            <Button disabled={busy} onClick={() => void action(() => download(report.id, false))}>导出正式 CSV</Button>
            <Button disabled={busy} onClick={() => printReport(report.id)}>打印或另存 PDF</Button>
          </Stack> : actor.role === 'doctor' && <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <Text label="人工复算底稿编号" value={reference} onChange={setReference} />
            <Button disabled={busy || !reference.trim()} onClick={() => void action(async () => {
              const { data } = await api.post<Report>(`${ROOT}/reports/${report.id}/compare`, {
                evidence_reference: reference, operation_id: operation,
                counts: report.metrics.map(item => ({ metric: item.metric,
                  numerator: numeric(counts[item.metric]?.numerator || '', 0, 100_000, true),
                  denominator: numeric(counts[item.metric]?.denominator || '', 0, 100_000, true) })),
              });
              openReport(data);
            })}>提交人工对照</Button>
          </Stack>}
        </>}
      </Stack></Paper>
    </>}
  </Stack>;
}
