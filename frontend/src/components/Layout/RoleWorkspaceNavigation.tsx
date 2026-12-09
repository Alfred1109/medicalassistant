import { Box, ButtonBase } from '@mui/material';
import {
  AssignmentOutlined, AutoAwesomeOutlined, CalendarMonthOutlined, ChatBubbleOutline,
  DashboardOutlined, FitnessCenterOutlined, HomeOutlined, MenuBookOutlined, PeopleOutline, PersonOutline,
} from '@mui/icons-material';
import { NavLink } from 'react-router-dom';
import { menuPathFor } from '../../config/appRoutes';
import { useInterface } from '../../interface/InterfaceProvider';

const profile = { id: 'profile', cn: '我的', en: 'Profile', icon: PersonOutline };
const roleTabs = {
  patient: [
    { id: 'patient.main-dashboard', cn: '首页', en: 'Home', icon: HomeOutlined },
    { id: 'patient.todos', cn: '待办', en: 'Tasks', icon: AssignmentOutlined },
    { id: 'rehab-plans', cn: '方案', en: 'Plans', icon: FitnessCenterOutlined },
    { id: 'patient.communications', cn: '消息', en: 'Messages', icon: ChatBubbleOutline },
    profile,
  ],
  doctor: [
    { id: 'doctor.index', cn: '工作台', en: 'Workspace', icon: DashboardOutlined },
    { id: 'doctor.patients', cn: '患者', en: 'Patients', icon: PeopleOutline },
    { id: 'agents', cn: 'AI 助手', en: 'AI Assistant', icon: AutoAwesomeOutlined },
    { id: 'doctor.knowledge', cn: '知识中心', en: 'Knowledge', icon: MenuBookOutlined },
    profile,
  ],
  health_manager: [
    { id: 'health-manager.index', cn: '工作台', en: 'Workspace', icon: DashboardOutlined },
    { id: 'health-manager.patients', cn: '患者', en: 'Patients', icon: PeopleOutline },
    { id: 'health-manager.follow-ups', cn: '随访', en: 'Follow-ups', icon: CalendarMonthOutlined },
    { id: 'health-manager.communications', cn: '消息', en: 'Messages', icon: ChatBubbleOutline },
    profile,
  ],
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
  return (
    <Box component="nav" aria-label={text('角色导航', 'Role navigation')} sx={mobile ? {
      position: 'fixed', bottom: 0, insetInline: 0, zIndex: theme => theme.zIndex.appBar,
      display: 'flex', bgcolor: 'background.paper', borderTop: 1, borderColor: 'divider',
      pb: 'env(safe-area-inset-bottom)',
    } : { display: 'flex', gap: 0.5, ml: 3 }}>
      {roleTabs[role].map(({ id, cn, en, icon: Icon }) => (
        <ButtonBase key={id} component={NavLink}
          to={menuPathFor(id)} end={id.endsWith('.index')}
          sx={{
            flexDirection: mobile ? 'column' : 'row', gap: mobile ? 0.25 : 0.75,
            flex: mobile ? 1 : undefined, minHeight: mobile ? 58 : 40, minWidth: 0,
            px: mobile ? 0.25 : 1.25, borderRadius: mobile ? 0 : 1.5,
            color: 'text.secondary', fontSize: mobile ? 12 : 14, lineHeight: 1.25,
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
