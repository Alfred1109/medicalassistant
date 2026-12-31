import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Box, Button, Dialog, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import { Security, SwapHoriz } from '@mui/icons-material';
import { Link, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import PatientSelect from './PatientSelect';
import type { PatientOption } from '../../hooks/usePatientOptions';
import { useInterface } from '../../interface/InterfaceProvider';
import { careDestinations, patientWorkspaceReturn, type CareRouteState } from '../../utils/clinicalNavigation';

type Actor = { role: string; id: string };

export function PatientHeading({
  patient,
  actor,
  onChange,
  asHeading = true,
}: {
  patient: PatientOption;
  actor: Actor;
  onChange: (patient: PatientOption | null) => void;
  asHeading?: boolean;
}) {
  const { text } = useInterface();
  const location = useLocation();
  const [switching, setSwitching] = useState(false);
  const [cleared, setCleared] = useState(false);
  const gender =
    patient.gender === 'male'
      ? text('男', 'Male')
      : patient.gender === 'female'
        ? text('女', 'Female')
        : patient.gender;
  const demographics = [gender, patient.age ? text(patient.age + ' 岁', 'Age ' + patient.age) : '']
    .filter(Boolean)
    .join(' · ');
  const details = [
    demographics,
    text('编号尾号 ', 'ID ending in ') + patient.id.slice(-6),
  ].filter(Boolean);
  const base = actor.role === 'health_manager' ? '/app/health-manager' : '/app/doctor';
  const scopeParams = new URLSearchParams({ patientId: patient.id, tab: 'scope' });
  const inScope = location.pathname === base + '/clinical' && new URLSearchParams(location.search).get('tab') === 'scope';
  return (
    <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1} mb={1} flexWrap="wrap" data-patient-heading="">
      <Stack
        direction="row"
        flexWrap="wrap"
        alignItems="baseline"
        columnGap={1.5}
        rowGap={0.25}
        sx={{ minWidth: 0, overflowWrap: 'anywhere', flex: '1 1 12rem' }}
      >
        <Typography
          component={asHeading ? 'h1' : 'div'}
          variant="h4"
          sx={{ textWrap: 'balance', '@container workspace (max-width: 20rem)': { '&&&': { fontSize: '1.25rem' } } }}
        >
          {patient.name || (asHeading ? text('患者工作区', 'Patient workspace') : text('当前患者', 'Current patient'))}
        </Typography>
        <Stack direction="row" flexWrap="wrap" useFlexGap columnGap={1} rowGap={0.25} alignItems="center">
          {details.map((piece, i) => (
            <Typography
              key={i}
              component="span"
              variant="body2"
              color="text.secondary"
              sx={{
                display: 'inline-block',
                maxWidth: '100%',
                ...(i > 0 && {
                  '@container workspace (min-width: 24rem)': { pl: 1, borderLeft: 1, borderColor: 'divider' },
                }),
              }}
            >
              {piece}
            </Typography>
          ))}
        </Stack>
      </Stack>
      <Stack direction="row" spacing={0.75} alignItems="center" sx={{ flexShrink: 0 }}>
        <Button
          component={Link}
          to={base + '/clinical?' + scopeParams.toString()}
          state={location.state}
          size="small"
          variant={inScope ? 'contained' : 'text'}
          startIcon={<Security fontSize="small" />}
          aria-current={inScope ? 'page' : undefined}
          sx={{ minHeight: 40, color: inScope ? undefined : 'text.secondary' }}
        >
          {text('项目范围', 'Project scope')}
        </Button>
        <Button
          size="small"
          startIcon={<SwapHoriz />}
          sx={{ flexShrink: 0, minHeight: 40 }}
          onClick={() => {
            setCleared(false);
            setSwitching(true);
          }}
        >
          {text('切换患者', 'Switch patient')}
        </Button>
      </Stack>
      <Dialog
        open={switching}
        fullWidth
        maxWidth="xs"
        onClose={() => setSwitching(false)}
        aria-labelledby="switch-patient-title"
        PaperProps={{ sx: { m: 1.5, width: 'calc(100% - 24px)' } }}
      >
        <DialogTitle id="switch-patient-title">{text('切换患者', 'Switch patient')}</DialogTitle>
        <DialogContent dividers sx={{ px: 2 }}>
          <PatientSelect
            showReference
            fullWidth
            role={actor.role}
            actorId={actor.id}
            sx={{ mt: 1 }}
            label={text('选择患者', 'Select a patient')}
            value={cleared ? undefined : patient}
            onChange={(item) => {
              if (!item) {
                setCleared(true);
                return;
              }
              setSwitching(false);
              onChange(item);
            }}
          />
          <Button sx={{ mt: 1 }} onClick={() => setSwitching(false)}>
            {text('取消', 'Cancel')}
          </Button>
        </DialogContent>
      </Dialog>
    </Stack>
  );
}

type DomainKey = 'portrait' | 'records' | 'assessment' | 'plan' | 'visits' | 'monitoring';

type SubItem = {
  key: string;
  label: string;
  to: string;
  active: boolean;
  replace?: boolean;
  state?: unknown;
};

export function PatientNavigation({
  role,
  patient,
  state,
  tab,
  onSwitchPatient,
  children,
}: {
  role: string;
  patient: PatientOption;
  state: CareRouteState;
  tab: string;
  onSwitchPatient?: (patient: PatientOption | null) => void;
  children?: ReactNode;
}) {
  const { text } = useInterface();
  const location = useLocation();
  const navigate = useNavigate();
  const action = useNavigationType();
  const actorId = useSelector((root: RootState) => root.auth.user?.id) ?? '';
  const container = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const therapist = role === 'health_manager';
  const base = therapist ? '/app/health-manager' : '/app/doctor';
  const handleSwitchPatient = onSwitchPatient ?? ((next: PatientOption | null) => {
    if (!next) return;
    navigate(`${base}/clinical?patientId=${encodeURIComponent(next.id)}`, {
      state: { workspacePatient: next },
    });
  });
  const id = encodeURIComponent(patient.id);
  const query = '?patientId=' + id;
  const to = careDestinations(role, patient.id, state.planContext);
  const workspace = base + '/clinical';
  const local = location.pathname === workspace;
  const searchParams = new URLSearchParams(location.search);

  // Build links targeting sections inside /clinical while preserving workspace params.
  const clinicalHref = (key: string) => {
    const params = new URLSearchParams(
      local ? location.search : patientWorkspaceReturn(role, patient.id, state.returnTo).split('?')[1],
    );
    if (!local && state.planContext) params.set('planId', state.planContext.planId);
    params.delete('reportId');
    params.delete('action');
    if (key === 'portrait') params.delete('tab');
    else params.set('tab', key);
    return workspace + '?' + params;
  };

  const healthRecordPath = base + '/health-records/' + id;
  const documentsPath = base + '/documents' + query;
  const assessmentReportsPath = '/app/rehab-assessment' + query;
  const formFillPath = base + '/form-fill' + query;
  const exerciseRecsPath = '/app/exercise-recommendations' + query;
  const monitoringPath =
    base +
    '/monitoring/' +
    id +
    (state.planContext ? '?planId=' + encodeURIComponent(state.planContext.planId) : '');
  const devicesPath = base + '/devices' + query;
  const timelinePath = base + '/health-data-timeline/' + id;
  const thresholdsPath = base + '/thresholds/' + id;

  // Resolve the active independent clinical domain from either the workbench tab or route path.
  const activeDomain: DomainKey | 'scope' = (() => {
    if (local) {
      if (tab === 'scope') return 'scope';
      if (tab === 'reports' || tab === 'voice' || tab === 'intake') return 'records';
      if (tab === 'outcomes' || tab === 'indicators') return 'assessment';
      if (tab === 'education') return 'plan';
      return 'portrait';
    }
    if (tab === 'chart' || location.pathname === healthRecordPath || location.pathname === base + '/documents') {
      return 'records';
    }
    if (
      tab === 'assessment' ||
      location.pathname === base + '/icf' ||
      location.pathname === '/app/rehab-assessment' ||
      location.pathname === base + '/form-fill'
    ) {
      return 'assessment';
    }
    if (
      tab === 'plan' ||
      tab === 'progress' ||
      location.pathname.startsWith('/app/rehab-plans') ||
      location.pathname.startsWith('/app/rehab-progress') ||
      location.pathname === '/app/exercise-recommendations'
    ) {
      return 'plan';
    }
    if (tab === 'visits' || location.pathname === base + '/follow-ups' || location.pathname.startsWith('/app/follow-ups/')) {
      return 'visits';
    }
    if (
      location.pathname === base + '/monitoring/' + id ||
      location.pathname === base + '/devices' ||
      location.pathname === base + '/health-data-timeline/' + id ||
      location.pathname === base + '/thresholds/' + id
    ) {
      return 'monitoring';
    }
    return 'portrait';
  })();

  const isChartEntry = location.pathname === healthRecordPath && searchParams.get('entry') === 'chart';
  const isHealthArchive = location.pathname === healthRecordPath && !isChartEntry;

  const subItems: Record<DomainKey, SubItem[]> = {
    portrait: [],
    records: [
      { key: 'chart', label: text('接诊病历', 'Chart'), to: to.chart, active: isChartEntry, state },
      { key: 'archive', label: text('健康档案', 'Health record'), to: healthRecordPath, active: isHealthArchive, state },
      {
        key: 'reports',
        label: text('检查报告', 'Test reports'),
        to: clinicalHref('reports'),
        active: local && tab === 'reports',
        replace: local,
        state: local ? location.state : state,
      },
      {
        key: 'voice',
        label: text('语音转写', 'Voice notes'),
        to: clinicalHref('voice'),
        active: local && tab === 'voice',
        replace: local,
        state: local ? location.state : state,
      },
      ...(!therapist
        ? [
            {
              key: 'documents',
              label: text('知情同意与文档', 'Documents and consent'),
              to: documentsPath,
              active: location.pathname === base + '/documents',
              state,
            },
          ]
        : []),
    ],
    assessment: [
      {
        key: 'icf',
        label: text('ICF 评估', 'ICF assessment'),
        to: to.assessment,
        active: location.pathname === base + '/icf',
        state,
      },
      {
        key: 'rehab-assessment',
        label: text('评估报告', 'Assessment reports'),
        to: assessmentReportsPath,
        active: location.pathname === '/app/rehab-assessment',
        state,
      },
      {
        key: 'outcomes',
        label: text('阶段与效果报告', 'Outcome reports'),
        to: clinicalHref('outcomes'),
        active: local && tab === 'outcomes',
        replace: local,
        state: local ? location.state : state,
      },
      {
        key: 'form-fill',
        label: text('问卷填报', 'Questionnaires'),
        to: formFillPath,
        active: location.pathname === base + '/form-fill',
        state,
      },
      {
        key: 'indicators',
        label: text('指标对照', 'Indicators'),
        to: clinicalHref('indicators'),
        active: local && tab === 'indicators',
        replace: local,
        state: local ? location.state : state,
      },
    ],
    plan: [
      {
        key: 'plans',
        label: text('康复方案', 'Plans'),
        to: to.plan,
        active: tab === 'plan' || location.pathname.startsWith('/app/rehab-plans'),
        state,
      },
      {
        key: 'progress',
        label: text('训练进度', 'Training progress'),
        to: to.progress,
        active: tab === 'progress' || location.pathname.startsWith('/app/rehab-progress'),
        state,
      },
      {
        key: 'recommendations',
        label: text('训练推荐', 'Recommendations'),
        to: exerciseRecsPath,
        active: location.pathname === '/app/exercise-recommendations',
        state,
      },
      {
        key: 'education',
        label: text('患者宣教', 'Education'),
        to: clinicalHref('education'),
        active: local && tab === 'education',
        replace: local,
        state: local ? location.state : state,
      },
    ],
    visits: [],
    monitoring: [
      {
        key: 'vitals',
        label: text('体征与趋势', 'Vitals and trends'),
        to: monitoringPath,
        active: location.pathname === base + '/monitoring/' + id,
        state,
      },
      {
        key: 'devices',
        label: text('设备', 'Devices'),
        to: devicesPath,
        active: location.pathname === base + '/devices',
        state,
      },
      ...(therapist
        ? [
            {
              key: 'timeline',
              label: text('时间线', 'Timeline'),
              to: timelinePath,
              active: location.pathname === timelinePath,
              state,
            },
            {
              key: 'thresholds',
              label: text('阈值', 'Thresholds'),
              to: thresholdsPath,
              active: location.pathname === thresholdsPath,
              state,
            },
          ]
        : []),
    ],
  };

  const domains: { key: DomainKey; label: string; short: string; to: string; replace?: boolean; state: unknown }[] = [
    { key: 'portrait', label: text('总览', 'Overview'), short: text('总览', 'Overview'), to: clinicalHref('portrait'), replace: local, state: local ? location.state : state },
    { key: 'records', label: text('病历档案', 'Records'), short: text('病历', 'Records'), to: to.chart, state },
    { key: 'assessment', label: text('评估', 'Assessment'), short: text('评估', 'Assess'), to: to.assessment, state },
    { key: 'plan', label: text('方案与执行', 'Plan'), short: text('方案', 'Plan'), to: to.plan, state },
    { key: 'visits', label: text('随访', 'Follow-ups'), short: text('随访', 'Visits'), to: to.visits, state },
    { key: 'monitoring', label: text('监测', 'Monitoring'), short: text('监测', 'Monitor'), to: monitoringPath, state },
  ];

  const activeSubItems = activeDomain !== 'scope' ? subItems[activeDomain] : [];

  const previousKey = useRef<string>();
  useLayoutEffect(() => {
    const current = patient.id + ':' + activeDomain + ':' + tab;
    const changed = previousKey.current !== current;
    previousKey.current = current;
    if (!changed || action === 'POP') return;
    window.scrollTo(0, 0);
    if (document.activeElement === document.body) {
      strip.current?.querySelector<HTMLElement>('[aria-current]')?.focus({ preventScroll: true });
    }
  }, [action, activeDomain, tab, patient.id]);

  useLayoutEffect(() => {
    const bar = container.current;
    const main = bar?.closest('main');
    if (!bar || !main) return;
    const measure = () => main.style.setProperty('--patient-tabs-height', bar.offsetHeight + 'px');
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    measure();
    return () => {
      observer.disconnect();
      main.style.removeProperty('--patient-tabs-height');
    };
  }, [activeSubItems.length]);

  const handleRovingKeys = (event: React.KeyboardEvent<HTMLElement>) => {
    if (
      !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('a, button'));
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    event.preventDefault();
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  };

  return (
    <>
      <PatientHeading
        patient={patient}
        actor={{ role, id: actorId }}
        onChange={handleSwitchPatient}
        asHeading={local && (tab === 'portrait' || tab === 'scope')}
      />
      <Box component="nav" aria-label={text('患者康复流程', 'Patient care steps')} sx={{ display: 'contents' }}>
      <Box
        ref={container}
        sx={{
          position: 'sticky',
          top: 'var(--top-bar, 0px)',
          zIndex: (theme) => theme.zIndex.appBar - 1,
          mb: 1.25,
          '@media print, (max-height: 30rem)': { position: 'static' },
          bgcolor: 'background.paper',
          border: 1,
          borderColor: 'divider',
          borderRadius: 'var(--radius-panel)',
          boxShadow: '0 2px 10px color-mix(in srgb, var(--rehab-ink) 4%, transparent)',
          overflow: 'hidden',
        }}
      >
        <Box
          ref={strip}
          onKeyDown={handleRovingKeys}
          sx={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            '@container workspace (min-width: 38rem)': { gridTemplateColumns: 'repeat(6, minmax(0, 1fr))' },
            '& > a': {
              typography: 'button',
              textDecoration: 'none',
              textAlign: 'center',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: 0,
              minWidth: 0,
              minHeight: 44,
              color: 'text.primary',
              bgcolor: 'transparent',
              px: 0.75,
              lineHeight: 1.4,
              overflowWrap: 'anywhere',
              '&:hover': { bgcolor: 'action.hover' },
              '&:focus-visible': { outline: '2px solid', outlineOffset: -3, outlineColor: 'primary.main' },
            },
            '& > [aria-current]': {
              bgcolor: 'action.selected',
              color: 'primary.main',
              fontWeight: 700,
              boxShadow: 'inset 0 -3px currentColor',
              '@media (forced-colors: active)': { borderBottom: '3px solid Highlight' },
            },
          }}
        >
          {domains.map((domain) => {
            const isCurrent = activeDomain === domain.key;
            return (
              <Box
                key={domain.key}
                component={Link}
                to={domain.to}
                replace={domain.replace}
                state={domain.state}
                aria-label={domain.label}
                aria-current={isCurrent ? 'page' : undefined}
                onClick={(event) => {
                  if (
                    isCurrent &&
                    activeSubItems.length === 0 &&
                    !event.button &&
                    !event.metaKey &&
                    !event.ctrlKey &&
                    !event.shiftKey &&
                    !event.altKey
                  ) {
                    event.preventDefault();
                    window.scrollTo(0, 0);
                  }
                }}
              >
                <Box component="span" sx={{ '@container workspace (max-width: 24rem)': { display: 'none' } }}>
                  {domain.label}
                </Box>
                <Box
                  component="span"
                  sx={{ display: 'none', '@container workspace (max-width: 24rem)': { display: 'inline' } }}
                >
                  {domain.short}
                </Box>
              </Box>
            );
          })}
        </Box>
        {activeSubItems.length > 0 && (
          <Stack
            component="nav"
            aria-label={text('当前模块子项', 'Section views')}
            direction="row"
            alignItems="center"
            flexWrap="wrap"
            useFlexGap
            gap={0.5}
            onKeyDown={handleRovingKeys}
            sx={{
              px: 1.25,
              py: 0.75,
              borderTop: 1,
              borderColor: 'divider',
              bgcolor: 'color-mix(in srgb, var(--rehab-canvas) 60%, var(--rehab-surface))',
            }}
          >
            {activeSubItems.map((item) => (
              <Box
                key={item.key}
                component={Link}
                to={item.to}
                replace={item.replace}
                state={item.state}
                aria-current={item.active ? 'page' : undefined}
                sx={{
                  minHeight: 36,
                  '@media (pointer: coarse)': { minHeight: 42 },
                  display: 'inline-flex',
                  alignItems: 'center',
                  px: 1.25,
                  borderRadius: 'var(--radius-control)',
                  typography: 'body2',
                  textDecoration: 'none',
                  fontWeight: item.active ? 600 : 400,
                  color: item.active ? 'primary.main' : 'text.secondary',
                  bgcolor: item.active ? 'background.paper' : 'transparent',
                  border: 1,
                  borderColor: item.active ? 'color-mix(in srgb, var(--rehab-accent) 30%, var(--rehab-line))' : 'transparent',
                  '&:hover': { bgcolor: item.active ? 'background.paper' : 'action.hover', color: item.active ? 'primary.main' : 'text.primary' },
                  '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
                }}
              >
                {item.label}
              </Box>
            ))}
          </Stack>
        )}
      </Box>
      {children}
    </Box>
    </>
  );
}
