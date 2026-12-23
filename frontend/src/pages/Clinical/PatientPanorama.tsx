import React, { useCallback, useState } from 'react';
import { Alert, Box, Button, Divider, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { Link } from 'react-router-dom';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import api from '../../services/httpClient';
import { formatAppDate } from '../../utils/dateTime';
import { careDestinations, type CareRouteState } from '../../utils/clinicalNavigation';
import type { Chart } from '../Doctor/ChartEntry';
import PatientIntakePanel from './PatientIntakePanel';
import Episode, { readEpisode } from '../RehabPlan/Episode';
import { ReviewSteps } from '../RehabPlan/PlanOverview';
import { ReportPeriods } from '../RehabPlan/ReportPeriods';

export function planStageLabel(plan: Plan, text: (zh: string, en: string) => string) {
  switch (plan.care_stage) {
    case 'completed': return text('已结束', 'Ended');
    case 'active': return text('已发布 · 执行中', 'Published · in progress');
    case 'draft': return text('未发布', 'Unpublished');
    case 'unknown': return text('状态待核实', 'Check status');
    default: return plan.published ? text('已发布', 'Published') : text('未发布', 'Unpublished');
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
const section = { p: { xs: 1.5, sm: 2.5 }, minWidth: 0, overflowWrap: 'anywhere' };
const date = (s: string) => formatAppDate(s, 'minute', { assumeUtc: true, invalid: '—' });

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
  const comparisons = result.data?.map(row => {
    const [latest, previous] = row.points;
    const conflict = latest?.value === null || previous?.value === null;
    const comparable = !conflict && previous && latest && Date.parse(latest.at) > Date.parse(previous.at);
    const changed = comparable && latest.value !== previous.value;
    return { row, priority: conflict ? 0 : changed ? 1 : 2,
      label: conflict ? text('需核对', 'Check records') : !comparable ? text('暂无可比记录', 'No comparison')
        : changed ? text('限定值变化', 'Qualifier changed') : text('限定值相同', 'Same qualifier') };
  }).sort((a, b) => a.priority - b.priority);
  const sources: Record<string, string> = {
    manual: text('手工', 'Manual'),
    followup: text('随访', 'Follow-up'),
    plan: text('方案', 'Plan'),
  };
  return (
    <Paper component="section" variant="outlined" sx={section}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap">
        <Typography component="h2" variant="h6">
          {text('功能变化', 'Function over time')}
        </Typography>
        <Button component={Link} to={href} state={state}>
          {text('查看 ICF 评估', 'Review ICF')}
        </Button>
      </Stack>
      <Typography variant="body2" color="text.secondary">
        {text(
          '按类目与来源对照最近两次已审核的数值限定值，不代表疗效。',
          'Latest two reviewed numeric qualifiers by code and source. Not an outcome.',
        )}
      </Typography>
      <ReadState resource={result} label={text('功能记录', 'Function history')} />
      {result.data?.length === 0 && (
        <Typography mt={1}>{text('暂无已审核的数值记录。', 'No reviewed numeric records.')}</Typography>
      )}
      {comparisons?.slice(0, all ? undefined : 3).map(({row, label, priority}) => (
        <Box key={row.code + ':' + row.source} sx={{ mt: 1.5, pt: 1.5, borderTop: 1, borderColor: 'divider' }}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap">
          <Typography fontWeight={600}>
            {row.name} {row.code !== row.name && row.code} · {sources[row.source] || row.source}
          </Typography>
          <Typography variant="body2" color={priority === 0 ? 'warning.dark' : 'text.secondary'}>{label}</Typography>
          </Stack>
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2,minmax(0,1fr))',
              gap: 1,
              mt: 0.75,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {[row.points[1], row.points[0]].map((point, i) => (
              <Box key={i}>
                <Typography variant="body2" color="text.secondary">
                  {i ? text('最近', 'Latest') : text('前次', 'Previous')} ·{' '}
                  {point ? date(point.at) : text('无记录', 'No record')}
                </Typography>
                <Typography fontWeight={600}>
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
}: {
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
  const to = careDestinations(doctor ? 'doctor' : 'health_manager', patientId, state.planContext);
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
                  {data.facts.verified} · <Box component="span" sx={{whiteSpace:'nowrap'}}>{text('到期待验收周期', 'Cycles due')} {data.facts.expired_cycles}</Box>
                </Typography>
              )}
              {data.overview && <>
                <ReportPeriods periods={data.overview.periods} />
                {!data.closed && !closure && <ReviewSteps steps={data.overview.steps} patientId={patientId} planId={plan.id} state={state} />}
              </>}
              {closure ? (
                <Alert severity="info">
                  {text('疗程已结案', 'Episode concluded')} · {date(closure.at)}
                  <br />
                  {closure.conclusion}
                </Alert>
              ) : (
                data.closed && (
                  <Typography>{data.course?.ready
                    ? text('各方案已结束，医生可在下方疗程中核对复评与结案依据。', 'Plans ended. The doctor can check reassessment and closure evidence below.')
                    : text('方案已结束，疗程尚未结案。', 'Plan ended. Episode not concluded.')}</Typography>
                )
              )}
            </>
          ) : (
            <Typography>{text('此方案尚未关联疗程。', 'No episode linked to this plan.')}</Typography>
          )}
          <Stack direction="row" gap={1} flexWrap="wrap">
            <Button component={Link} to={to.plan} state={state} variant="contained">
              {text('打开方案', 'Open plan')}
            </Button>
            <Button component={Link} to={to.progress} state={state}>
              {text('执行与核验', 'Execution')}
            </Button>
          </Stack>
          <Divider />
          <Typography component="h3" variant="subtitle1" fontWeight={700}>
            {text('全程协作助手', 'Care assistant')}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {!data.overview && data.facts?.pending_review && text('本方案有训练反馈待核验。', 'Training feedback needs review. ')}
            {text('可按当前方案分析病历、评估、执行与随访依据。建议需人工核对，不会自动发布。',
              'Analyze the chart, assessment, training and follow-up evidence for this plan. Review suggestions before use; nothing is published automatically.')}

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
  selected,
  onSelect,
}: {
  patientId: string;
  patientName: string;
  base: string;
  doctor: boolean;
  state: RouteState;
  plans: Plan[];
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
  const plan = plans.find((p) => p.id === selected);
  const chartPath = base + '/health-records/' + id + '?entry=chart';
  const empty = text('未列出', 'Not listed');
  return (
    <Box
      sx={{
        display: 'grid',
        gap: 2,
        gridTemplateColumns: { xs: 'minmax(0,1fr)', md: 'minmax(0,1.5fr) minmax(0,1fr)' },
        alignItems: 'start',
      }}
    >
      <Paper component="section" variant="outlined" sx={section}>
        <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap">
          <Typography component="h2" variant="h6">
            {text('临床事实', 'Clinical facts')}
          </Typography>
          <Button component={Link} to={chartPath} state={state}>
            {text('核对病历', 'Check chart')}
          </Button>
        </Stack>
        <ReadState resource={chart} label={text('病历', 'Chart')} />
        {chart.data &&
          (facts ? (
            <Stack spacing={1}>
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
              <Box component="dl" sx={{ display: 'grid', gridTemplateColumns: 'auto minmax(0,1fr)', gap: 1.25 }}>
                {(
                  [
                    [text('诊断', 'Diagnoses'), facts.diagnoses],
                    [text('过敏原', 'Allergens'), facts.allergens],
                    [text('禁用关键词', 'Restrictions'), facts.prohibited],
                  ] as const
                ).map(([label, values]) => (
                  <React.Fragment key={String(label)}>
                    <Typography component="dt" color="text.secondary">
                      {label}
                    </Typography>
                    <Typography component="dd" fontWeight={600}>
                      {values.join('、') || empty}
                    </Typography>
                  </React.Fragment>
                ))}
              </Box>
            </Stack>
          ) : (
            <Typography>
              {text(
                '尚无医生确认的事实，不能据此排除过敏或禁忌。',
                'Not confirmed. Allergies and restrictions cannot be ruled out.',
              )}
            </Typography>
          ))}
      </Paper>
      <Stack spacing={2} sx={{ minWidth: 0, gridColumn: { md: 2 }, gridRow: { md: '1 / span 2' } }}>
        <Paper id="episode-assistance" tabIndex={-1} component="aside" variant="outlined" aria-label={text('当前疗程', 'Episode')} sx={section}>
          <Stack spacing={2}>
            <Typography component="h2" variant="h6">
              {text('方案与疗程', 'Plan and episode')}
            </Typography>
            {plans.length > 0 ? (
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
                  !plan
                    ? text('选择方案后查看目标和协作建议。', 'Select a plan to see goals and assistance.')
                    : undefined
                }
              >
                {plans.map((p) => (
                  <MenuItem key={p.id} value={p.id} sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                    {p.name || text('未命名方案', 'Untitled plan')} ·{' '}
                    {planStageLabel(p, text)}{' '}
                    · {p.id.slice(-6)}
                  </MenuItem>
                ))}
              </TextField>
            ) : (
              <Button component={Link} to={'/app/rehab-plans?patientId=' + id} state={state}>
                {text('暂无可用方案，打开方案工作台', 'No plan. Open plan workspace')}
              </Button>
            )}
            {plan && (
              <PlanContext
                key={plan.id}
                plan={plan}
                patientId={patientId}
                patientName={patientName}
                doctor={doctor}
                state={state}
              />
            )}
          </Stack>
        </Paper>
        <PatientIntakePanel patientId={patientId} role={doctor ? 'doctor' : 'health_manager'} />
      </Stack>
      <Stack spacing={2} sx={{ minWidth: 0 }}>
        <FunctionHistory patientId={patientId} href={base + '/icf?patientId=' + id} state={state} />
        {visits && (
          <Paper component="section" variant="outlined" sx={section}>
            <Typography component="h2" variant="h6">
              {text('就诊时间轴', 'Encounters')} · {visits.length}
            </Typography>
            {!visits.length && <Typography>{text('暂无就诊记录。', 'No encounters.')}</Typography>}
            {visits.slice(0, expanded ? undefined : 3).map((v) => (
              <Box key={v.encounter} sx={{ mt: 1.5, pl: 1.5, borderLeft: 2, borderColor: 'divider' }}>
                <Typography variant="body2" color="text.secondary">
                  {v.date} · {v.author}
                </Typography>
                <Typography>{v.complaint}</Typography>
                {v.revisions.map((n) => (
                  <Button key={n} size="small" component={Link} to={chartPath + '&revision=' + n} state={state}>
                    {text('病历', 'Chart')} v{n}
                  </Button>
                ))}
              </Box>
            ))}
            {visits.length > 3 && (
              <Button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {expanded ? text('收起', 'Show less') : text('全部就诊', 'All encounters')}
              </Button>
            )}
          </Paper>
        )}
      </Stack>
    </Box>
  );
}
