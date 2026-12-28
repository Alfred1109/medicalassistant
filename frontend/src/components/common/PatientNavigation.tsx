import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Box, Button, Dialog, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import { ExpandLess, ExpandMore, SwapHoriz } from '@mui/icons-material';
import { Link, useLocation, useNavigationType } from 'react-router-dom';
import { WorkspaceHistory } from '../Layout/useWorkspaceHistory';
import PatientSelect from './PatientSelect';
import type { PatientOption } from '../../hooks/usePatientOptions';
import { useInterface } from '../../interface/InterfaceProvider';
import { careDestinations, patientWorkspaceReturn, type CareRouteState } from '../../utils/clinicalNavigation';

type Actor = { role: string; id: string };

export function PatientHeading({
  patient,
  actor,
  onChange,
}: {
  patient: PatientOption;
  actor: Actor;
  onChange: (patient: PatientOption | null) => void;
}) {
  const { text } = useInterface();
  const [switching, setSwitching] = useState(false);
  const [cleared, setCleared] = useState(false);
  const gender =
    patient.gender === 'male'
      ? text('男', 'Male')
      : patient.gender === 'female'
        ? text('女', 'Female')
        : patient.gender;
  const details = [
    gender,
    patient.age ? text(patient.age + ' 岁', 'Age ' + patient.age) : '',
    text('编号尾号 ', 'ID ending in ') + patient.id.slice(-6),
  ].filter(Boolean);
  return (
    <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1} mb={1.5}>
      <Stack
        direction="row"
        flexWrap="wrap"
        alignItems="baseline"
        columnGap={2}
        rowGap={0.25}
        sx={{ minWidth: 0, overflowWrap: 'anywhere' }}
      >
        <Typography
          component="h1"
          variant="h4"
          sx={{ textWrap: 'balance', '@container workspace (max-width: 20rem)': { '&&&': { fontSize: '1.25rem' } } }}
        >
          {patient.name || text('患者工作区', 'Patient workspace')}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {details.map((piece, i) => (
            <Box key={i} component="span" sx={{ display: 'inline-block', maxWidth: '100%', mr: 0.5 }}>
              {i ? ' · ' : ''}
              {piece}
            </Box>
          ))}
        </Typography>
      </Stack>
      <Button
        size="small"
        startIcon={<SwapHoriz />}
        sx={{ flexShrink: 0, minHeight: 44 }}
        onClick={() => {
          setCleared(false);
          setSwitching(true);
        }}
      >
        {text('切换患者', 'Switch patient')}
      </Button>
      <Dialog
        open={switching}
        fullWidth
        maxWidth="xs"
        onClose={() => setSwitching(false)}
        aria-labelledby="switch-patient-title"
        PaperProps={{ sx: { m: 1.5, width: 'calc(100% - 24px)' } }}
      >
        <DialogTitle id="switch-patient-title">{text('切换患者', 'Switch patient')}</DialogTitle>
        <DialogContent sx={{ px: 2 }}>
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

export function PatientNavigation({
  role,
  patient,
  state,
  tab,
  children,
}: {
  role: string;
  patient: PatientOption;
  state: CareRouteState;
  tab: string;
  children?: ReactNode;
}) {
  const { text } = useInterface();
  const location = useLocation();
  const action = useNavigationType();
  const visit = useContext(WorkspaceHistory)?.current;
  const [openFor, setOpenFor] = useState(visit?.expandedToolsFor);
  const expanded = openFor === patient.id;
  const onExpand = (open: boolean) => {
    const value = open ? patient.id : undefined;
    setOpenFor(value);
    if (visit) visit.expandedToolsFor = value;
  };
  const toggle = useRef<HTMLButtonElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const therapist = role === 'health_manager';
  const base = therapist ? '/app/health-manager' : '/app/doctor';
  const id = encodeURIComponent(patient.id);
  const query = '?patientId=' + id;
  const to = careDestinations(role, patient.id, state.planContext);
  const workspace = base + '/clinical';
  const local = location.pathname === workspace;

  // Keep real links for deep links, Back and the router's unsaved-form guards.
  // Only workspace parameters belong on a record tab, never visit filters or a chart revision.
  const section = (key: string) => {
    // A visit may carry only a return destination, without a plan association.
    const params = new URLSearchParams(
      local ? location.search : patientWorkspaceReturn(role, patient.id, state.returnTo).split('?')[1],
    );
    if (!local && state.planContext) params.set('planId', state.planContext.planId);
    params.delete('reportId');
    params.delete('action');
    if (key === 'portrait') params.delete('tab');
    else params.set('tab', key);
    return {
      to: workspace + '?' + params,
      replace: local,
      state: local ? location.state : state,
      onClick: (event: React.MouseEvent) => {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (local) {
          onExpand(false);
          if (key !== 'portrait' && key !== 'reports') toggle.current?.focus();
        }
      },
      'aria-current': tab === key ? ('page' as const) : undefined,
    };
  };

  const previousTab = useRef<string>();
  useLayoutEffect(() => {
    const current = patient.id + ':' + tab;
    const changed = previousTab.current !== current;
    previousTab.current = current;
    if (!changed || action === 'POP') return;
    // A switch from a long page must not open the next section halfway down.
    window.scrollTo(0, 0);
    if (document.activeElement === document.body) {
      strip.current?.querySelector<HTMLElement>('[aria-current]')?.focus({ preventScroll: true });
    }
  }, [action, tab, patient.id]);

  useLayoutEffect(() => {
    const bar = strip.current;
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
  }, []);
  // Expanded tools belong in the document flow so Tab can reach content below them.
  useLayoutEffect(() => {
    if (expanded && document.activeElement === toggle.current) {
      strip.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [expanded]);

  const otherSections: Record<string, string> = {
    education: text('宣教', 'Education'),
    voice: text('语音', 'Voice'),
    scope: text('项目范围', 'Project scope'),
    indicators: text('指标', 'Indicators'),
  };
  const links = [
    [text('病历', 'Chart'), text('病历', 'Chart'), 'chart', to.chart],
    [text('ICF 评估', 'ICF'), text('评估', 'ICF'), 'assessment', to.assessment],
    [text('康复方案', 'Plans'), text('方案', 'Plans'), 'plan', to.plan],
    [text('训练进度', 'Training'), text('训练', 'Training'), 'progress', to.progress],
    [text('患者随访', 'Follow-ups'), text('随访', 'Visits'), 'visits', to.visits],
  ];
  const tools = [
    {
      title: text('病历与档案', 'Records'),
      items: [
        [text('健康档案', 'Health record'), base + '/health-records/' + id],
        [otherSections.voice, 'voice'],
        [otherSections.scope, 'scope'],
        ...(!therapist ? [[text('文档与知情同意', 'Documents and consent'), base + '/documents' + query]] : []),
      ],
    },
    {
      title: text('评估与干预', 'Care'),
      items: [
        ...(tab === 'reports' ? [] : [[text('康复评估报告', 'Assessment reports'), '/app/rehab-assessment' + query]]),
        [text('问卷填报', 'Questionnaire tasks'), base + '/form-fill' + query],
        [text('训练推荐', 'Exercise recommendations'), '/app/exercise-recommendations' + query],
        [otherSections.education, 'education'],
      ],
    },
    {
      title: text('数据与设备', 'Monitoring and devices'),
      items: [
        [
          text('数据监测', 'Monitoring'),
          base +
            '/monitoring/' +
            id +
            (state.planContext ? '?planId=' + encodeURIComponent(state.planContext.planId) : ''),
        ],
        [otherSections.indicators, 'indicators'],
        [text('患者设备', 'Patient devices'), base + '/devices' + query],
        ...(therapist
          ? [
              [text('健康数据时间线', 'Health timeline'), base + '/health-data-timeline/' + id],
              [text('健康数据阈值', 'Health thresholds'), base + '/thresholds/' + id],
            ]
          : []),
      ],
    },
  ];
  return (
    <Box component="nav" aria-label={text('患者康复流程', 'Patient care steps')} sx={{ display: 'contents' }}>
      <Box
        sx={{
          position: expanded ? 'static' : 'sticky',
          top: 'var(--top-bar, 0px)',
          zIndex: (theme) => theme.zIndex.appBar - 1,
          mb: 1.5,
          '@media print, (max-height: 30rem)': { position: 'static' },
          bgcolor: 'background.paper',
          border: 1,
          borderColor: 'divider',
          borderRadius: 'var(--radius-panel)',
          overflow: 'hidden',
        }}
        onKeyDown={(event) => {
          if (expanded && event.key === 'Escape') {
            onExpand(false);
            toggle.current?.focus();
          }
        }}
      >
        <Box
          ref={strip}
          onKeyDown={(event) => {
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
          }}
          sx={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4,minmax(0,1fr))',
            '@container workspace (min-width: 46rem)': { gridTemplateColumns: 'repeat(8, minmax(0,1fr))' },
            '& > a, & > button': {
              typography: 'button',
              textDecoration: 'none',
              textAlign: 'center',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: 0,
              minWidth: 0,
              borderRadius: 0,
              minHeight: 44,
              color: 'text.primary',
              bgcolor: 'transparent',
              px: 0.5,
              lineHeight: 1.4,
              overflowWrap: 'anywhere',
              '&:hover': { bgcolor: 'action.hover' },
              '&:focus-visible': { outline: '2px solid', outlineOffset: -3, outlineColor: 'primary.main' },
            },
            '& .MuiButton-root[aria-expanded=true]': { bgcolor: 'action.hover' },
            '& > [aria-current]': {
              bgcolor: 'action.selected',
              color: 'primary.main',
              fontWeight: 700,
              boxShadow: 'inset 0 -3px currentColor',
              '@media (forced-colors: active)': { borderBottom: '3px solid Highlight' },
            },
          }}
        >
          <Box component={Link} {...section('portrait')}>
            {text('总览', 'Overview')}
          </Box>
          {links.map(([label, short, key, target]) => (
            <Box
              key={key}
              component={Link}
              aria-label={label}
              aria-current={tab === key ? 'page' : undefined}
              state={tab === key ? location.state : state}
              to={tab === key ? location : target}
              onClick={(event) => {
                if (
                  tab === key &&
                  !event.button &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.shiftKey &&
                  !event.altKey
                ) {
                  event.preventDefault();
                  onExpand(false);
                  window.scrollTo(0, 0);
                }
              }}
            >
              <Box component="span" sx={{ '@container workspace (max-width: 19rem)': { display: 'none' } }}>
                {label}
              </Box>
              <Box
                component="span"
                sx={{ display: 'none', '@container workspace (max-width: 19rem)': { display: 'inline' } }}
              >
                {short}
              </Box>
            </Box>
          ))}
          <Box component={Link} {...section('reports')}>
            {text('报告', 'Reports')}
          </Box>
          <Button
            ref={toggle}
            aria-expanded={expanded}
            aria-controls="patient-tools"
            aria-label={
              (otherSections[tab] ? otherSections[tab] + ' · ' : '') +
              (expanded ? text('收起工具', 'Hide tools') : text('更多患者工具', 'More patient tools'))
            }
            aria-current={otherSections[tab] || tab === 'tools' ? 'page' : undefined}
            onClick={() => onExpand(!expanded)}
          >
            {otherSections[tab] || text('更多', 'More')}
            <Box
              component="span"
              sx={{ display: 'inline-flex', '@container workspace (max-width: 16rem)': { display: 'none' } }}
            >
              {expanded ? <ExpandLess fontSize="small" /> : <ExpandMore fontSize="small" />}
            </Box>
          </Button>
        </Box>
        <Box
          id="patient-tools"
          component="nav"
          aria-label={text('患者相关工具', 'Patient tools')}
          hidden={!expanded}
          sx={{ borderTop: 1, borderColor: 'divider', p: 1.5, overflowWrap: 'anywhere' }}
        >
          {expanded && (
            <>
              <Typography variant="body2" fontWeight={600}>
                {patient.name && patient.name + ' · '}
                {text('编号尾号 ', 'ID ending in ')}
                {patient.id.slice(-6)}
              </Typography>
              {tools.map((group) => (
                <Stack key={group.title} direction={{ xs: 'column', sm: 'row' }} mt={1} gap={0.5}>
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ flexShrink: 0, minWidth: '7em', pt: { sm: 1.5 } }}
                  >
                    {group.title}
                  </Typography>
                  <Stack direction="row" gap={0.75} flexWrap="wrap">
                    {group.items.map(([label, target]) => (
                      <Box
                        component={Link}
                        key={target}
                        {...(otherSections[target] ? section(target) : { to: target, state })}
                        sx={{
                          minHeight: 44,
                          display: 'inline-flex',
                          alignItems: 'center',
                          px: 1.25,
                          typography: 'body2',
                          color: 'primary.main',
                          border: 1,
                          borderColor: 'divider',
                          borderRadius: 'var(--radius-control)',
                          textDecoration: 'none',
                          '&:hover': { bgcolor: 'action.hover' },
                          '&:focus-visible': { outline: '2px solid' },
                        }}
                      >
                        {label}
                      </Box>
                    ))}
                  </Stack>
                </Stack>
              ))}
            </>
          )}
        </Box>
      </Box>
      {children}
    </Box>
  );
}
