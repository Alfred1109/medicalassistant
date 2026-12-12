import { Box, ButtonBase } from '@mui/material';
import {
  AssignmentOutlined, ChatBubbleOutline,
  DashboardOutlined, FitnessCenterOutlined, HomeOutlined, PeopleOutline, PersonOutline,
} from '@mui/icons-material';
import { NavLink, useLocation } from 'react-router-dom';
import { menuPathFor } from '../../config/appRoutes';
import { useInterface } from '../../interface/InterfaceProvider';

const profile = { id: 'profile', cn: '我的', en: 'Profile', icon: PersonOutline };
function clinicalTabs(base: string) {
  return [
    { id: base + '.index', cn: '工作台', en: 'Workspace', icon: DashboardOutlined },
    { id: base + '.patients', cn: '患者', en: 'Patients', icon: PeopleOutline },
    { id: base + '.tasks', cn: '任务', en: 'Tasks', icon: AssignmentOutlined },
    { id: 'rehab-plans', cn: '康复', en: 'Rehab', icon: FitnessCenterOutlined },
    profile,
  ];
}

const roleTabs = {
  patient: [
    { id: 'patient.main-dashboard', cn: '首页', en: 'Home', icon: HomeOutlined },
    { id: 'patient.todos', cn: '待办', en: 'Tasks', icon: AssignmentOutlined },
    { id: 'rehab-plans', cn: '方案', en: 'Plans', icon: FitnessCenterOutlined },
    { id: 'patient.communications', cn: '消息', en: 'Messages', icon: ChatBubbleOutline },
    profile,
  ],
  doctor: clinicalTabs('doctor'),
  health_manager: clinicalTabs('health-manager'),
};

export function hasWorkspaceTabs(role: string): role is keyof typeof roleTabs {
  return Object.prototype.hasOwnProperty.call(roleTabs, role);
}

export function workspaceTabTitle(role: keyof typeof roleTabs, pathname: string) {
  return roleTabs[role].find(({ id }) => {
    const path = menuPathFor(id);
    return path === pathname || (!id.endsWith('.index') && pathname.startsWith(path + '/'));
  });
}

export default function RoleWorkspaceNavigation({ role, mobile }: { role: keyof typeof roleTabs; mobile: boolean }) {
  const { text } = useInterface();
  const { pathname, search } = useLocation();
  // Carry only the explicitly selected patient, never a previous plan or an action.
  const patient = role !== 'patient' && pathname === menuPathFor(roleTabs[role][0].id) + '/clinical'
    ? new URLSearchParams(search).get('patientId') : null;
  const rehabSearch = patient ? '?' + new URLSearchParams({patientId:patient}) : '';
  return (
    <Box component="nav" data-role-dock={mobile || undefined} aria-label={text('角色导航', 'Role navigation')} sx={mobile ? {
      position: 'fixed', bottom: 0, insetInline: 0, zIndex: theme => theme.zIndex.appBar,
      display: 'flex', flexWrap:'wrap', bgcolor: 'background.paper', borderTop: 1, borderColor: 'divider',
      pb: 'env(safe-area-inset-bottom)',
    } : { display: 'flex', gap: 0.5, ml: 3 }}>
      {roleTabs[role].map(({ id, cn, en, icon: Icon }) => (
        <ButtonBase key={id} component={NavLink}
          to={menuPathFor(id) + (id === 'rehab-plans' ? rehabSearch : '')} end={id.endsWith('.index')}
          sx={{
            flexDirection: mobile ? 'column' : 'row', gap: mobile ? 0.25 : 0.75,
            flex: mobile ? '1 0 auto' : undefined, maxWidth:'100%', minHeight: mobile ? 58 : 40, minWidth: 0,
            px: mobile ? 0.25 : 1.25, borderRadius: mobile ? 0 : 1.5,
            color: 'text.secondary', fontSize: mobile ? 'var(--rehab-nav-size)' : '0.875rem', lineHeight: 1.3,
            textAlign: 'center', overflowWrap:'anywhere', textWrap:'balance', py: 0.5,
            '&[aria-current="page"]': { color: 'primary.main', fontWeight: 700, bgcolor: mobile ? undefined : 'action.selected' },
            '&:focus-visible': { outline: '2px solid', outlineOffset: -2 },
          }}>
          <Icon sx={{ fontSize: mobile ? 22 : 19 }} />
          {text(cn, en)}
        </ButtonBase>
      ))}
    </Box>
  );
}
