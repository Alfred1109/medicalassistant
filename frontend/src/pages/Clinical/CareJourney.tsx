import DemoForms from '../Patient/DemoForms';
import { useCallback, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import { careDestinations, planReturn, preparationAction, type CareRouteState } from '../../utils/clinicalNavigation';
import { rehabReports } from '../../services/rehabReports';

type Props = { priorityVisit: boolean; patientId: string; planId?: string; role: string; state: CareRouteState };

export default function CareJourney({ priorityVisit, patientId, planId, role, state }: Props) {
  const { text } = useInterface();
  const {
    data: facts,
    loading,
    error,
    reload,
  } = useAsyncResource(
    useCallback(
      async (signal: AbortSignal) => (await rehabReports.journey(patientId, planId, signal)).data,
      [patientId, planId],
    ),
  );
  useEffect(() => {
    window.addEventListener('focus', reload);
    window.addEventListener('intake-updated', reload);
    return () => {
      window.removeEventListener('focus', reload);
      window.removeEventListener('intake-updated', reload);
    };
  }, [reload]);
  if (error)
    return (
      <Alert severity="warning" action={<Button onClick={reload}>{text('重试', 'Retry')}</Button>}>
        {text('无法核对流程，请刷新。', 'Could not check progress.')}
      </Alert>
    );
  if (loading || !facts) return <Typography role="status">{text('正在核对康复记录…', 'Checking records…')}</Typography>;
  const to = careDestinations(role, patientId, state.planContext);
  const params = new URLSearchParams({ patientId, tab: 'outcomes' });
  if (planId) params.set('planId', planId);
  const reports = '?' + params;
  const completion = planId && planReturn(patientId, { patientId, planId, stage: 'completion' });
  const checked = facts.icf || facts.initial;
  const needsCycle = facts.open_cycles || (facts.exercise && !facts.accepted);
  const steps = [
    [text('来源', 'Source'), facts.linked ? text('已关联', 'Linked') : text('未关联', 'Not linked')],
    [text('建档', 'Chart'), facts.chart ? text('有病历', 'Recorded') : text('未录入', 'No entry')],
    [text('评估', 'Assessment'), checked ? text('有记录', 'Recorded') : text('待初评', 'Initial due')],
    [
      text('方案', 'Plan'),
      facts.published ? text('已发布', 'Published') : planId ? text('草稿', 'Draft') : text('未创建', 'None'),
    ],
    [
      text('执行', 'Activity'),
      facts.pending_review ? text('待核验', 'Review') : facts.execution ? text('有反馈', 'Logged') : '—',
    ],
    [
      text('周期', 'Cycles'),
      facts.open_cycles
        ? text(`${facts.open_cycles} 未验收`, `${facts.open_cycles} open`)
        : facts.accepted
          ? text(`${facts.accepted} 已验收`, `${facts.accepted} accepted`)
          : '—',
    ],
    [
      text('复评随访', 'Review'),
      facts.reassessed ? text('已审阅', 'Reviewed') : facts.published ? text('待核对', 'Check') : '—',
    ],
    [text('效果报告', 'Outcome'), facts.outcome ? text('已发布', 'Published') : text('未发布', 'Unpublished')],
    [text('方案结案', 'Closure'), facts.completed ? text('已结案', 'Closed') : '—'],
  ];
  const nextStep = (): [number, string, string] => {
    if (facts.completed) return [8, text('查看报告', 'View reports'), reports];
    if (!facts.chart) return [1, ...preparationAction('chart', to, text)];
    if (!checked && !facts.published) return [2, ...preparationAction('assess', to, text)];
    if (!facts.published) return [3, ...preparationAction(planId ? 'draft' : 'create', to, text)];
    if (facts.pending_review) return [4, text('核验训练反馈', 'Review activity'), to.progress];
    if (needsCycle) return [5, text('查看训练周期', 'Check cycles'), to.progress];
    if (!facts.reassessed) return [6, text('核对复评随访', 'Check reassessment'), to.visits];
    if (!facts.outcome) return [7, text('核对报告资料', 'Check evidence'), reports];
    return [
      8,
      role === 'doctor' ? text('复核结案条件', 'Check closure') : text('查看方案', 'View plan'),
      (role === 'doctor' && completion) || to.plan,
    ];
  };
  const [index, label, href] = nextStep();
  const reviewFirst =
    role === 'doctor' && facts.intake === 'pending' && !facts.chart && !facts.published && !facts.completed;
  const intakeLabel =
    facts.intake === 'approved'
      ? text('入组资料已核对', 'Intake reviewed')
      : facts.intake === 'pending'
        ? text('入组资料待核对', 'Review intake')
        : facts.intake === 'returned'
          ? text('待患者补充资料', 'Intake returned')
          : text('入组资料未提交', 'No intake');
  const emphasis = priorityVisit ? 'outlined' : 'contained';
  return (
    <Box component="section" sx={{ borderTop: 1, borderColor: 'divider', pt: 1, overflowWrap: 'anywhere' }}>
      <Stack direction="row" flexWrap="wrap" alignItems="center" justifyContent="space-between" gap={0.5}>
        <Typography variant="body2" color="text.secondary">
          {facts.completed ? text('方案已结案', 'Plan closed') : reviewFirst ? intakeLabel : steps[index].join(' · ')}
        </Typography>
        {reviewFirst ? (
          <Button
            size="small"
            variant={emphasis}
            sx={{ minHeight: 44, alignSelf: { xs: 'flex-start', sm: 'center' } }}
            onClick={() => {
              const section = document.getElementById('patient-intake');
              section?.focus();
              section?.scrollIntoView({ block: 'center' });
            }}
          >
            {preparationAction('intake', to, text)[0]}
          </Button>
        ) : (
          <Button
            variant={emphasis}
            component={Link}
            to={href}
            state={state}
            sx={{ minHeight: 44, alignSelf: { xs: 'flex-start', sm: 'center' } }}
          >
            {label}
          </Button>
        )}
      </Stack>
      <Stack direction="row" flexWrap="wrap" alignItems="center" gap={0.5} sx={{ mt: 0.5 }}>
        {!reviewFirst && facts.intake && (
          <Button
            size="small"
            sx={{ minHeight: 44 }}
            onClick={() => {
              const section = document.getElementById('patient-intake');
              section?.focus();
              section?.scrollIntoView({ block: 'center' });
            }}
          >
            {intakeLabel}
          </Button>
        )}
        {reviewFirst && (
          <Button component={Link} to={href} state={state} size="small" sx={{ minHeight: 44 }}>
            {label}
          </Button>
        )}
      </Stack>
      <Box component="details" key={planId}>
        <Box component="summary" sx={{ cursor: 'pointer', color: 'primary.main', typography: 'body2', py: 1 }}>
          {text('查看全部流程环节', 'All care steps')}
        </Box>
        <Box
          component="dl"
          sx={{ m: 0, display: 'grid', gap: 0.5, gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,7rem),1fr))' }}
        >
          {steps.map(([step, status], i) => {
            const current = index === i && !reviewFirst;
            return (
              <Box
                key={step}
                aria-current={current ? 'step' : undefined}
                sx={{
                  p: 1,
                  borderRadius: 'var(--radius-control)',
                  border: 1,
                  borderColor: current ? 'primary.main' : 'transparent',
                  bgcolor: current ? 'action.selected' : 'action.hover',
                }}
              >
                <Typography variant="body2" component="dt" fontWeight={600}>
                  {step}
                </Typography>
                <Typography variant="caption" component="dd" color="text.secondary" sx={{ m: 0 }}>
                  {status}
                </Typography>
              </Box>
            );
          })}
        </Box>
      </Box>
      {import.meta.env.DEV && import.meta.env.VITE_DEMO_JOURNEY === 'true' && (
        <Box component="details">
          <Box component="summary" sx={{ cursor: 'pointer', py: 1.5, color: 'primary.main' }}>
            演练问卷 · 仅本地可见
          </Box>
          <DemoForms patientId={patientId} />
        </Box>
      )}
    </Box>
  );
}
