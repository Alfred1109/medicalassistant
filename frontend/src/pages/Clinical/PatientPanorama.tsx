import React, { useCallback, useState } from 'react';
import { Alert, Box, Button, ButtonBase, Chip, Divider, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { ChevronRight } from '@mui/icons-material';
import { Link } from 'react-router-dom';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import api from '../../services/httpClient';
import { assignedPatientsApi } from '../../services/api';
import { checkedProviderRecord, vitalName, healthDataQualityFlags, healthDataValueText, healthDataVitalDisplay } from '../../utils/healthDataFacts';
import { formatAppDate } from '../../utils/dateTime';
import { careDestinations, type CareRouteState } from '../../utils/clinicalNavigation';
import type { Chart } from '../Doctor/ChartEntry';
import CareJourney from './CareJourney';
import PatientIntakePanel from './PatientIntakePanel';
import Episode, { readEpisode } from '../RehabPlan/Episode';
import { ReviewSteps } from '../RehabPlan/PlanOverview';
import { ReportPeriods } from '../RehabPlan/ReportPeriods';

export function planStageLabel(plan: Plan, text: (zh: string, en: string) => string) {
  switch (plan.care_stage) {
    case 'completed':
      return text('已结束', 'Ended');
    case 'active':
      return text('已发布 · 执行中', 'Published · in progress');
    case 'draft':
      return text('未发布', 'Unpublished');
    case 'unknown':
      return text('状态待核实', 'Check status');
    default:
      return plan.published ? text('已发布', 'Published') : text('未发布', 'Unpublished');
  }
}

export type Plan = {
  care_stage?: 'completed' | 'active' | 'draft' | 'void' | 'unknown';
  id: string;
  name?: string;
  status: string;
  void: boolean;
  published: boolean;
  published_time: string;
};
type RouteState = CareRouteState;
type Point = { at: string; value: number | null };
type Series = { code: string; name: string; source: string; points: Point[] };
type Summary = Pick<Chart, 'patient_id' | 'revision' | 'confirmed_facts' | 'timeline'>;
const section = { p: { xs: 1.5, sm: 2.25 }, minWidth: 0, overflowWrap: 'anywhere', borderRadius: 'var(--radius-panel)' };
const date = (s: string) => formatAppDate(s, 'minute', { assumeUtc: true, invalid: '—' });

function planStageColor(plan: Plan): 'success' | 'info' | 'warning' | 'default' {
  switch (plan.care_stage) {
    case 'active': return 'success';
    case 'completed': return 'info';
    case 'unknown': return 'warning';
    case 'draft': return 'default';
    default: return plan.published ? 'success' : 'default';
  }
}

function ReadState({
  resource,
  label,
}: {
  resource: { loading: boolean; error: unknown; reload: () => void };
  label: string;
}) {
  const { text } = useInterface();
  if (resource.loading)
    return (
      <Typography role="status">
        {text('正在读取', 'Loading ')}
        {label}…
      </Typography>
    );
  return resource.error ? (
    <Alert severity="warning" action={<Button onClick={resource.reload}>{text('重试', 'Retry')}</Button>}>
      {label}
      {text('未加载，请核对访问权限或重试。', ' unavailable. Check access or retry.')}
    </Alert>
  ) : null;
}

type AssessmentReceipt = {
  id: string; purpose: 'initial_assessment' | 'reassessment'; title?: string;
  formId: number; projectId: number; confirmedAt: string; submittedAt?: string; needsReview: boolean;
};

function AssessmentHistory({ patientId }: { patientId: string }) {
  const { text } = useInterface();
  const [open, setOpen] = useState(false);
  const [skip, setSkip] = useState(0);
  const limit = 10;
  const history = useAsyncResource(useCallback(async (signal: AbortSignal) => {
    const { data } = await api.get<{ patientId: string; items: AssessmentReceipt[]; total: number }>(
      '/integrations/forms/fill-tasks', { signal, params: { assessment_history:true, patient_id:patientId, skip, limit } });
    if (data?.patientId !== patientId || !Array.isArray(data.items) || !Number.isSafeInteger(data.total)
      || data.items.some(r => !r.confirmedAt || !['initial_assessment','reassessment'].includes(r.purpose))) {
      throw Error('Invalid assessment receipts');
    }
    return data;
  }, [patientId, skip]), open);
  return <>
    <Button aria-expanded={open} onClick={() => { setOpen(!open); setSkip(0); }}>
      {open ? text('收起评估记录','Hide assessment records') : text('评估记录','Assessment records')}
    </Button>
    {open && <Stack spacing={1}>
      <Typography variant="body2">{text('仅显示我发起且已核实的评估，按核实时间倒序。','My verified assessments, newest confirmations first.')}</Typography>
      <ReadState resource={history} label={text('评估记录','Assessment records')} />
      {history.data?.total === 0 && <Typography>{text('暂无已核实的评估','No verified assessments')}</Typography>}
      {history.data?.items.map(r => <Box key={r.id} sx={{ overflowWrap:'anywhere' }}>
        <Typography fontWeight={600}>{r.title || text('问卷 ', 'Form ') + r.formId} · {r.purpose === 'initial_assessment' ? text('初评','Initial') : text('复评','Reassessment')}</Typography>
        <Typography variant="body2">{text('项目 ', 'Project ')}{r.projectId} · {text('核实时间 ', 'Verified ')}{date(r.confirmedAt)}</Typography>
        {r.submittedAt && <Typography variant="body2">{text('提交时间 ', 'Submitted ')}{date(r.submittedAt)}</Typography>}
        {r.needsReview && <Alert severity="warning">{text('源端记录有变化，需复核','Source changed. Review required.')}</Alert>}
      </Box>)}
      <Stack direction="row">
        {skip > 0 && <Button onClick={() => setSkip(skip - limit)}>{text('上一页','Previous')}</Button>}
        {(history.data?.total ?? 0) > skip + limit && <Button onClick={() => setSkip(skip + limit)}>{text('下一页','Next')}</Button>}
      </Stack>
    </Stack>}
  </>;
}

function HealthSummary({ patientId, role, state }: { patientId: string; role: string; state: RouteState }) {
  const { text, label } = useInterface();
  const result = useAsyncResource(useCallback(async (signal: AbortSignal) => {
    const { data } = await assignedPatientsApi(role).getPatientHealthRecord(patientId, signal);
    // The provider endpoint orders measurements by collection time, newest first.
    const types = new Set<string>();
    return checkedProviderRecord(data, patientId).vitalSigns.filter(row => {
      const { type } = healthDataVitalDisplay(row);
      if (types.has(type)) return false;
      types.add(type);
      return true;
    }).slice(0, 3);
  }, [patientId, role]));
  return <Paper component="section" variant="outlined" sx={section} aria-label={text('健康状况', 'Health status')}>
    <Typography component="h2" variant="h6">{text('健康状况', 'Health status')}</Typography>
    <ReadState resource={result} label={text('生命体征', 'Vital signs')} />
    {result.data?.length === 0 && <Typography variant="body2" color="text.secondary">
      {text('暂无生命体征记录', 'No measurements yet')}
    </Typography>}
    {result.data?.map(row => {
      const { type, value, unit } = healthDataVitalDisplay(row);
      const flags = healthDataQualityFlags(row);
      return <Stack key={type} spacing={0.25} mt={1}>
        <Stack direction="row" justifyContent="space-between" gap={1} flexWrap="wrap">
          <Typography>{label(vitalName(type)) || text('体征记录', 'Measurement')}</Typography>
          <Typography fontWeight={600}>{healthDataValueText(value)} {unit}</Typography>
        </Stack>
        <Typography variant="caption" color="text.secondary">{row.source === 'device' && (row.metadata?.measurement_source === 'veepoo_wechat' ? text('手表 · ', 'Watch · ') : text('设备 · ', 'Device · '))}{text('采集时间 ', 'Collected ')}{date(row.recorded_at || '')}</Typography>
        {flags.length > 0 && <Typography color="warning.main" variant="body2">{text('质量标记 ', 'Quality flags ')}{flags.join('、')}</Typography>}
      </Stack>;
    })}
    {result.data && result.data.length > 0 && <Button component={Link} state={state}
      to={'/app/' + (role === 'doctor' ? 'doctor' : 'health-manager') + '/health-records/' + encodeURIComponent(patientId) + '?entry=vitals'}>
      {text('更多生命体征', 'More vital signs')}
    </Button>}
    <AssessmentHistory key={patientId} patientId={patientId} />
  </Paper>;
}

function FunctionHistory({ patientId, href, state }: { patientId: string; href: string; state: RouteState }) {
  const { text } = useInterface();
  const result = useAsyncResource(
    useCallback(
      async (signal: AbortSignal) => {
        const { data } = await api.get<{ patient_id: string; series: Series[] }>(
          '/icf/patients/' + encodeURIComponent(patientId) + '/qualifier-history',
          { signal },
        );
        if (data.patient_id !== patientId || !Array.isArray(data.series)) throw Error();
        return data.series;
      },
      [patientId],
    ),
  );
  const [all, setAll] = useState(false);
  const comparisons = result.data
    ?.map((row) => {
      const [latest, previous] = row.points;
      const conflict = latest?.value === null || previous?.value === null;
      const comparable = !conflict && previous && latest && Date.parse(latest.at) > Date.parse(previous.at);
      const changed = comparable && latest.value !== previous.value;
      return {
        row,
        priority: conflict ? 0 : changed ? 1 : 2,
        label: conflict
          ? text('需核对', 'Check records')
          : !comparable
            ? text('暂无可比记录', 'No comparison')
            : changed
              ? text('限定值变化', 'Qualifier changed')
              : text('限定值相同', 'Same qualifier'),
      };
    })
    .sort((a, b) => a.priority - b.priority);
  const sources: Record<string, string> = {
    manual: text('手工', 'Manual'),
    followup: text('随访', 'Follow-up'),
    plan: text('方案', 'Plan'),
  };
  return (
    <Paper component="section" variant="outlined" sx={section}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1} mb={1}>
        <Typography component="h2" variant="h6">
          {text('功能变化', 'Function over time')}
        </Typography>
        <Button component={Link} to={href} state={state}>
          {text('查看 ICF 评估', 'Review ICF')}
        </Button>
      </Stack>
      <ReadState resource={result} label={text('功能记录', 'Function history')} />
      {result.data?.length === 0 && (
        <Typography mt={1}>{text('暂无已审核的数值记录。', 'No reviewed numeric records.')}</Typography>
      )}
      {comparisons?.slice(0, all ? undefined : 3).map(({ row, label, priority }) => (
        <Box key={row.code + ':' + row.source} sx={{ mt: 1.25, pt: 1.25, borderTop: 1, borderColor: 'divider' }}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={0.75}>
            <Typography fontWeight={600}>
              {row.name} {row.code !== row.name && row.code} · {sources[row.source] || row.source}
            </Typography>
            <Chip
              size="small"
              label={label}
              color={priority === 0 ? 'warning' : priority === 1 ? 'info' : 'default'}
              sx={{ fontWeight: 500 }}
            />
          </Stack>
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2,minmax(0,1fr))',
              gap: 1.5,
              mt: 0.75,
              p: 1,
              borderRadius: 'var(--radius-control)',
              bgcolor: 'action.hover',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {[row.points[1], row.points[0]].map((point, i) => (
              <Box key={i} sx={i === 1 ? { pl: 1.5, borderLeft: 1, borderColor: 'divider' } : undefined}>
                <Typography variant="caption" color="text.secondary" display="block">
                  {i ? text('最近', 'Latest') : text('前次', 'Previous')} ·{' '}
                  {point ? date(point.at) : text('无记录', 'No record')}
                </Typography>
                <Typography variant="body2" fontWeight={600} sx={{ mt: 0.25 }}>
                  {!point ? '—' : (point.value ?? text('同一时间记录不一致', 'Conflicting entries'))}
                </Typography>
              </Box>
            ))}
          </Box>
        </Box>
      ))}
      {result.data && result.data.length > 3 && (
        <Button aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? text('收起', 'Show less') : text('查看全部', 'Show all')} · {result.data.length}
        </Button>
      )}
    </Paper>
  );
}

function PlanContext({
  patientId,
  plan,
  doctor,
  state,
  patientName,
  priorityVisit,
}: {
  priorityVisit: boolean;
  patientId: string;
  plan: Plan;
  doctor: boolean;
  state: RouteState;
  patientName: string;
}) {
  const { text } = useInterface();
  const episode = useAsyncResource(
    useCallback((signal: AbortSignal) => readEpisode(plan.id, patientId, 0, signal), [plan.id, patientId]),
  );
  const data = episode.data;
  const role = doctor ? 'doctor' : 'health_manager';
  const goal = data?.assignment?.goal;
  const closure = data?.course?.closure;
  return (
    <Stack spacing={1.5}>
      <ReadState resource={episode} label={text('疗程', 'Episode')} />
      {data && (
        <>
          {goal ? (
            <>
              <Box>
                <Typography variant="body2" color="text.secondary">
                  {text('康复目标', 'Goal')}
                </Typography>
                <Typography variant="subtitle1" fontWeight={700}>
                  {goal.target}
                </Typography>
                <Typography variant="body2">{goal.measure}</Typography>
                <Typography variant="body2" mt={1}>
                  {text('复核日期', 'Review due')} · {goal.due}
                </Typography>
              </Box>
              {data.facts?.stale && (
                <Alert severity="warning">
                  {text('评估依据已变化，请重新核对。', 'Assessment evidence changed. Review again.')}
                </Alert>
              )}
              {data.facts && (
                <Typography variant="body2">
                  {text('训练自报', 'Reports')} {data.facts.reports} · {text('已核验', 'Verified')}{' '}
                  {data.facts.verified} ·{' '}
                  <Box component="span" sx={{ whiteSpace: 'nowrap' }}>
                    {text('到期待验收周期', 'Cycles due')} {data.facts.expired_cycles}
                  </Box>
                </Typography>
              )}
            </>
          ) : (
            <Typography>{text('此方案尚未关联疗程。', 'No episode linked to this plan.')}</Typography>
          )}
        </>
      )}
      <CareJourney patientId={patientId} role={role} planId={plan.id} state={state} priorityVisit={priorityVisit} />
      {data && (
        <>
          {goal && (
            <>
              {data.overview && (
                <>
                  <ReportPeriods periods={data.overview.periods} />
                  {!data.closed && !closure && (
                    <ReviewSteps steps={data.overview.steps} patientId={patientId} planId={plan.id} state={state} />
                  )}
                </>
              )}
              {closure ? (
                <Alert severity="info">
                  {text('疗程已结案', 'Episode concluded')} · {date(closure.at)}
                  <br />
                  {closure.conclusion}
                </Alert>
              ) : (
                data.closed && (
                  <Typography>
                    {data.course?.ready
                      ? text(
                          '各方案已结束，医生可在下方疗程中核对复评与结案依据。',
                          'Plans ended. The doctor can check reassessment and closure evidence below.',
                        )
                      : text('方案已结束，疗程尚未结案。', 'Plan ended. Episode not concluded.')}
                  </Typography>
                )
              )}
            </>
          )}
          <Divider />
          <Typography variant="body2" color="text.secondary">
            {!data.overview &&
              data.facts?.pending_review &&
              text('本方案有训练反馈待核验。', 'Training feedback needs review. ')}
            {text(
              '可按当前方案分析病历、评估、执行与随访依据。建议需人工核对，不会自动发布。',
              'Analyze the chart, assessment, training and follow-up evidence for this plan. Review suggestions before use; nothing is published automatically.',
            )}
          </Typography>
        </>
      )}
      <Episode
        patientId={patientId}
        planId={plan.id}
        doctor={doctor}
        disabled={!data}
        onSaved={episode.reload}
        contextLabel={patientName + ' · ' + (plan.name || plan.id)}
      />
    </Stack>
  );
}

export default function PatientPanorama({
  patientId,
  patientName,
  base,
  doctor,
  state,
  plans,
  priorityVisit,
  timeline,
  labels,
  selected,
  onSelect,
}: {
  patientId: string;
  patientName: string;
  base: string;
  doctor: boolean;
  state: RouteState;
  plans: Plan[];
  priorityVisit: boolean;
  timeline: { kind: string; id: string; state: string; created_at?: string }[];
  labels: Record<string, string>;
  selected: string;
  onSelect: (id: string) => void;
}) {
  const { text } = useInterface();
  const id = encodeURIComponent(patientId);
  const chart = useAsyncResource(
    useCallback(
      async (signal: AbortSignal) => {
        const { data } = await api.get<Summary>('/clinical/patients/' + id + '/chart', {
          signal,
          params: { summary: true },
        });
        if (data.patient_id !== patientId || !Array.isArray(data.timeline)) throw Error();
        return data;
      },
      [id, patientId],
    ),
  );
  const [expanded, setExpanded] = useState(false);
  const facts = chart.data?.confirmed_facts;
  const visits = chart.data?.timeline;
  const role = doctor ? 'doctor' : 'health_manager';
  const to = careDestinations(role, patientId, state.planContext);
  // Visit dates are local calendar days. Other entries describe when records were added.
  const events = [
    ...(visits ?? []).map((visit) => ({
      key: 'visit-' + visit.encounter,
      day: formatAppDate(visit.date, 'day', { parse: 'iso' }),
      body: (
        <>
          <Typography variant="body2">
            {text('就诊', 'Visit')} · {visit.author}
          </Typography>
          <Typography>{visit.complaint}</Typography>
          {visit.revisions.map((n) => (
            <Button
              component={Link}
              state={state}
              size="small"
              key={n}
              to={to.chart + '&revision=' + n}
              sx={{ mr: 0.5, mt: 0.5 }}
            >
              {text('病历', 'Chart')} v{n}
            </Button>
          ))}
        </>
      ),
    })),
    ...timeline.map((item) => ({
      key: item.kind + '-' + item.id,
      day: formatAppDate(item.created_at, 'day', { assumeUtc: true }),
      body: (
        <Typography>
          {labels[item.kind] || item.kind}
          {text('录入', ' added')} · {labels[item.state] || item.state}
        </Typography>
      ),
    })),
  ].sort((a, b) => b.day.localeCompare(a.day));
  const plan = plans.find((p) => p.id === selected);
  const chartPath = to.chart;
  const empty = text('未列出', 'Not listed');
  const careHistoryPanel = (
    <Paper component="section" variant="outlined" sx={section}>
      <Typography component="h2" variant="h6" mb={0.5}>
        {text('诊疗记录', 'Care history')}
      </Typography>
      {visits && !visits.length && <Typography variant="body2" color="text.secondary">{text('暂无就诊记录。', 'No encounters.')}</Typography>}
      {events.slice(0, expanded ? undefined : 3).map((event) => (
        <Box
          key={event.key}
          sx={{
            mt: 1.25,
            pt: 1.25,
            borderTop: 1,
            borderColor: 'divider',
            display: 'grid',
            gridTemplateColumns: { xs: '1fr', sm: '6.75rem minmax(0,1fr)' },
            gap: 0.75,
            alignItems: 'start',
          }}
        >
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ fontVariantNumeric: 'tabular-nums', pt: { sm: 0.25 } }}
          >
            {event.day || text('时间未记录', 'Date not recorded')}
          </Typography>
          <Box sx={{ minWidth: 0 }}>{event.body}</Box>
        </Box>
      ))}
      {events.length > 3 && (
        <Button size="small" aria-expanded={expanded} sx={{ mt: 1 }} onClick={() => setExpanded(!expanded)}>
          {expanded ? text('收起', 'Show less') : text('全部记录', 'All records')} · {events.length}
        </Button>
      )}
    </Paper>
  );
  return (
    <Box
      sx={{
        display: 'grid',
        gap: 2,
        gridTemplateColumns: { xs: 'minmax(0,1fr)', md: 'minmax(0,1.15fr) minmax(0,1fr)' },
        alignItems: 'start',
      }}
    >
      <Stack spacing={2} sx={{ minWidth: 0 }}>
        <HealthSummary patientId={patientId} role={role} state={state} />
        <Paper component="section" variant="outlined" sx={section}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1} mb={1}>
            <Typography component="h2" variant="h6">
              {text('病历摘要', 'Clinical summary')}
            </Typography>
            <Button component={Link} size="small" to={chartPath} state={state}>
              {doctor ? text('核对病历', 'Check chart') : text('查看病历', 'View chart')}
            </Button>
          </Stack>
          <ReadState resource={chart} label={text('病历', 'Chart')} />
          {chart.data &&
            (facts ? (
              <Stack spacing={1.25}>
                <Typography variant="body2" color="text.secondary">
                  {facts.author_name} · {text('医生确认', 'Doctor confirmed')} v{facts.version} ·{' '}
                  {text('依据病历', 'Chart')} v{facts.revision}
                </Typography>
                {facts.revision !== chart.data.revision && (
                  <Alert severity="warning">
                    {text(
                      '病历已更新，原确认仍有效，请医生复核。',
                      'Chart updated. Prior facts still apply pending review.',
                    )}
                  </Alert>
                )}
                <Box
                  component="dl"
                  sx={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(4.5rem, auto) minmax(0,1fr)',
                    m: 0,
                    borderTop: 1,
                    borderColor: 'divider',
                    '& dt, & dd': { m: 0, py: 0.9, borderBottom: 1, borderColor: 'divider' },
                    '& dt': { pr: 1.5 },
                  }}
                >
                  {(
                    [
                      [text('诊断', 'Diagnoses'), facts.diagnoses],
                      [text('过敏原', 'Allergens'), facts.allergens],
                      [text('禁用关键词', 'Restrictions'), facts.prohibited],
                    ] as const
                  ).map(([label, values]) => (
                    <React.Fragment key={String(label)}>
                      <Typography component="dt" variant="body2" color="text.secondary">
                        {label}
                      </Typography>
                      <Typography component="dd" variant="body2" fontWeight={600}>
                        {values.join('、') || empty}
                      </Typography>
                    </React.Fragment>
                  ))}
                </Box>
              </Stack>
            ) : (
              <Typography color="warning.dark">
                {text(
                  '尚无医生确认的事实，不能据此排除过敏或禁忌。',
                  'Not confirmed. Allergies and restrictions cannot be ruled out.',
                )}
              </Typography>
            ))}
        </Paper>
        <FunctionHistory patientId={patientId} href={base + '/icf?patientId=' + id} state={state} />
        {plan && careHistoryPanel}
      </Stack>
      <Stack spacing={2} sx={{ minWidth: 0 }}>
        <Paper
          id="episode-assistance"
          tabIndex={-1}
          component="aside"
          variant="outlined"
          aria-label={text('当前疗程', 'Episode')}
          sx={section}
        >
          <Stack spacing={1.5}>
            <Typography component="h2" variant="h6">
              {text('康复目标与方案', 'Goals and plan')}
            </Typography>
            {plans.length > 1 || (plans.length === 1 && !plan) ? (
              <>
                <TextField
                  select
                  fullWidth
                  size="small"
                  SelectProps={{
                    sx: {
                      '&& .MuiSelect-select.MuiSelect-outlined': {
                        whiteSpace: 'normal',
                        overflowWrap: 'anywhere',
                        height: 'auto',
                      },
                    },
                  }}
                  label={text('选择康复方案', 'Select plan')}
                  value={plan?.id || ''}
                  onChange={(e) => onSelect(e.target.value)}
                  helperText={
                    !plan && text('选择后查看该方案的目标和训练情况。', 'Choose a plan to see goals and activity.')
                  }
                >
                  {plans.map((p) => (
                    <MenuItem key={p.id} value={p.id} sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                      {p.name || text('未命名方案', 'Untitled plan')} · {planStageLabel(p, text)} · {p.id.slice(-6)}
                    </MenuItem>
                  ))}
                </TextField>
                {!plan && (
                  <Stack
                    spacing={0}
                    sx={{
                      border: 1,
                      borderColor: 'divider',
                      borderRadius: 'var(--radius-control)',
                      overflow: 'hidden',
                    }}
                  >
                    {plans.map((p, index) => (
                      <ButtonBase
                        key={p.id}
                        onClick={() => onSelect(p.id)}
                        sx={{
                          width: '100%',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          textAlign: 'left',
                          gap: 1,
                          px: 1.5,
                          py: 1.25,
                          borderTop: index > 0 ? 1 : 0,
                          borderColor: 'divider',
                          '&:hover': { bgcolor: 'action.hover' },
                          '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
                        }}
                      >
                        <Box sx={{ minWidth: 0, flex: 1 }}>
                          <Typography variant="body2" fontWeight={600} sx={{ overflowWrap: 'anywhere' }}>
                            {p.name || text('未命名方案', 'Untitled plan')}
                          </Typography>
                          <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap" sx={{ mt: 0.5 }}>
                            <Chip size="small" color={planStageColor(p)} label={planStageLabel(p, text)} />
                            <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                              #{p.id.slice(-6)}
                            </Typography>
                          </Stack>
                        </Box>
                        <ChevronRight color="action" fontSize="small" />
                      </ButtonBase>
                    ))}
                  </Stack>
                )}
              </>
            ) : plan ? (
              <Stack direction="row" alignItems="center" flexWrap="wrap" gap={0.75}>
                <Typography fontWeight={600}>
                  {plan.name || text('未命名方案', 'Untitled plan')}
                </Typography>
                <Chip size="small" color={planStageColor(plan)} label={planStageLabel(plan, text)} />
              </Stack>
            ) : (
              <>
                <Typography variant="body2" color="text.secondary">{text('暂无可用方案', 'No available plan')}</Typography>
                <CareJourney patientId={patientId} role={role} state={state} priorityVisit={priorityVisit} />
              </>
            )}
            {plan && (
              <PlanContext
                key={plan.id}
                priorityVisit={priorityVisit}
                plan={plan}
                patientId={patientId}
                patientName={patientName}
                doctor={doctor}
                state={state}
              />
            )}
          </Stack>
        </Paper>
        {!plan && careHistoryPanel}
        <PatientIntakePanel patientId={patientId} role={role} />
      </Stack>
    </Box>
  );
}
