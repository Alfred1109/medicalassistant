import { Box, ButtonBase } from '@mui/material';
import { Contact, Discover, Tasks, Rehab, Patients, Profile } from '../common/LineIcons';
import { Link, useLocation } from 'react-router-dom';
import { CLINICAL_SECTIONS, menuPathFor, PATIENT_PROFILE_SECTIONS } from '../../config/appRoutes';
import { useInterface } from '../../interface/InterfaceProvider';

const profile = { id: 'profile', cn: '我的', en: 'Profile', icon: Profile };
function clinicalTabs(base: string) {
  return [
    { id: base + '.index', cn: '工作台', en: 'Workspace', icon: Tasks },
    { id: base + '.patients', cn: '患者', en: 'Patients', icon: Patients },
    { id: base + '.discover', cn: '发现', en: 'Discover', icon: Discover },
    profile,
  ];
}

const roleTabs = {
  patient: [
    { id: 'patient.main-dashboard', cn: '康复', en: 'Rehab', icon: Rehab },
    { id: 'patient.communications', cn: '联系', en: 'Contact', icon: Contact },
    { id: 'patient.discover', cn: '发现', en: 'Discover', icon: Discover },
    profile,
  ],
  doctor: clinicalTabs('doctor'),
  health_manager: clinicalTabs('health-manager'),
};

export function hasWorkspaceTabs(role: string): role is keyof typeof roleTabs {
  return Object.prototype.hasOwnProperty.call(roleTabs, role);
}

const personalPaths = [
  ...PATIENT_PROFILE_SECTIONS.flatMap(group => group.children!.map(entry => menuPathFor(entry.routeId!))),
  menuPathFor('patient.clinical'), menuPathFor('rehab-assessment'), menuPathFor('notifications'), '/app/follow-ups',
];
function clinicalPaths(role: keyof typeof CLINICAL_SECTIONS) {
  const { patients, discover, profile } = CLINICAL_SECTIONS[role];
  return [patients, discover, profile].map(groups =>
    groups.flatMap(group => group.children!.map(entry => menuPathFor(entry.routeId!))));
}
const clinicalOwners = { doctor: clinicalPaths('doctor'), health_manager: clinicalPaths('health_manager') };

export function workspaceTabTitle(role: keyof typeof roleTabs, pathname: string, returnTo?: unknown, search = '') {
  const tabs = roleTabs[role];
  if (role !== 'patient' && pathname === menuPathFor(tabs[0].id) && new URLSearchParams(search).get('view') === 'tools') return tabs[2];
  const exact = tabs.find(({ id }) => {
    const path = menuPathFor(id);
    return path === pathname || (!id.endsWith('.index') && pathname.startsWith(path + '/'));
  });
  if (exact) return exact;
  if (pathname === '/app/settings') return profile;
  if (role === 'patient') {
    if (['patient.assistant', 'patient.contact-doctor', 'exercise-recommendations'].some(id => pathname === menuPathFor(id))) return tabs[1];
    if (returnTo === menuPathFor('patient.todos') || returnTo === menuPathFor('patient.main-dashboard')) return tabs[0];
    if (pathname.startsWith('/app/rehab-plans/') && typeof returnTo === 'string' &&
        /^\/app\/(rehab-plans|rehab-progress|patient\/statistics)(\?|$)/.test(returnTo)) return profile;
    if (pathname === menuPathFor('patient.todos') || pathname.startsWith('/app/rehab-plans/')) return tabs[0];
    if (personalPaths.some(path => pathname === path || pathname.startsWith(path + '/'))) return profile;
    return tabs[2];
  }
  const base = menuPathFor(tabs[0].id);
  const params = new URLSearchParams(search);
  if (pathname === base + '/follow-ups' && !params.has('patientId') &&
      (params.has('status') || params.has('start') || params.has('end'))) return tabs[0];
  if (pathname.startsWith('/app/follow-ups/') || pathname === base + '/informed-consent') return tabs[1];
  const owner = clinicalOwners[role].findIndex(paths => paths.some(path => pathname === path || pathname.startsWith(path + '/')));
  return owner < 0 ? tabs[0] : tabs[owner + 1];
}

export default function RoleWorkspaceNavigation({ role, mobile }: { role: keyof typeof roleTabs; mobile: boolean }) {
  const { text, preferences } = useInterface();
  const { pathname, state, search } = useLocation();
  return (
    <Box component="nav" data-role-dock={mobile || undefined} aria-label={text('角色导航', 'Role navigation')} sx={mobile ? {
      position: 'fixed', bottom: 0, insetInline: 0, zIndex: theme => theme.zIndex.appBar,
      display: 'flex', containerType: 'inline-size', flexWrap: 'wrap', bgcolor: 'background.paper', borderTop: 1, borderColor: 'divider',
      pt:'4px', pb:'max(4px, env(safe-area-inset-bottom))', px:'4px',
    } : { display: 'flex', gap: 0.5, ml: 2, minWidth: 0 }}>
      {roleTabs[role].map(({ id, cn, en, icon: Icon }) => (
        <ButtonBase key={id} component={Link} state={{ rootTab: true }}
          to={menuPathFor(id)} aria-current={workspaceTabTitle(role, pathname, state?.returnTo, search)?.id === id ? 'page' : undefined}
          sx={{
            flexDirection: mobile ? 'column' : 'row', gap: mobile ? 0.25 : 0.75,
            flex: mobile ? '1 1 0' : undefined, maxWidth:'100%', minHeight: mobile ? 50 : 44, minWidth: 0,
            px: mobile ? 0 : 1.25, borderRadius: 'var(--radius-panel)',
            color: 'text.secondary', fontSize: mobile ? 'var(--rehab-nav-size)' : '0.875rem', lineHeight: 1.3,
            textAlign: 'center', overflowWrap:'anywhere', textWrap:'balance', py: 0.5,
            // At large text sizes keep whole English labels in two rows.
            ...(mobile && preferences.language === 'en-US' && {
              '@container (max-width: 19rem)': { flexBasis: '50%', flexDirection: 'row', gap: 0.75 },
              '@container (max-width: 12rem)': { '& svg': { display: 'none' }, minHeight: 44 },
            }),
            '@media (hover:hover)': { '&:hover': { bgcolor:'action.hover' } },
            '&[aria-current="page"]': { color:'var(--rehab-nav-ink)', fontWeight:600, bgcolor:'var(--rehab-nav-bg)',
              '& svg path': { strokeWidth: 2 },
              '@media (forced-colors:active)': { outline:'2px solid Highlight', outlineOffset:-3 } },
            '&:focus-visible': { outline: '2px solid', outlineOffset: -2 },
          }}>
          <Icon sx={{ fontSize: 24 }} />
          <Box component="span" sx={{ display:'block', maxWidth:'100%', overflowWrap:'anywhere' }}>{text(cn, en)}</Box>
        </ButtonBase>
      ))}
    </Box>
  );
}
