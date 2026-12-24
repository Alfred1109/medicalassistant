import contours from '../../shared/contours.svg';
import React, { useState, useEffect, useMemo } from 'react';
import { Link, Outlet, useNavigate, useLocation, useNavigationType } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import {
  Box,
  AppBar,
  Toolbar,
  Typography,
  ListItemIcon,
  IconButton,
  Divider,
  Avatar,
  Menu,
  MenuItem,
  useMediaQuery,
  useTheme,
  Tooltip,
  alpha,
  Chip,
  Breadcrumbs,
  Link as MuiLink,
} from '@mui/material';
import {
  Person as PersonIcon,
  Logout as LogoutIcon,
  AdminPanelSettings as AdminIcon,
  LocalHospital as DoctorIcon,
  HealthAndSafety as HealthManagerIcon,
  PersonOutline as PatientIcon,
  MonitorHeart as MonitorHeartIcon,
  Settings as SettingsIcon,
  Notifications as NotificationsIcon
} from '@mui/icons-material';
import { getRoleHomePath, ResolvedNavItem } from '../../config/appRoutes';
import { Button } from '@mui/material';
import { NavLink } from 'react-router-dom';
import { Apps, HomeOutlined, PeopleOutline, ChatBubbleOutline, MedicalInformationOutlined } from '@mui/icons-material';
import { roleMenu } from './ProfileMenu';
import { AppDispatch, RootState } from '../../store';
import { signOut } from '../../store/slices/authSlice';
import { useDraftExitRequest } from './DraftExitGuard';
import AdminWorkspaceTabs from './AdminWorkspaceTabs';
import { menuPathFor } from '../../config/appRoutes';
import RoleWorkspaceNavigation, { hasWorkspaceTabs, workspaceTabTitle } from './RoleWorkspaceNavigation';
import { showSnackbar } from '../../store/slices/uiSlice';
import NotificationPusher from '../common/NotificationPusher';
import { useInterface } from '../../interface/InterfaceProvider';
import LanguageSwitch from '../../interface/LanguageSwitch';

function BrandLockup({ component = 'div' }: { component?: React.ElementType }) {
  const { text } = useInterface();
  const theme = useTheme();
  return (
    <Box component={component} sx={{ display: 'flex', alignItems: 'center', gap: 1.25, m: 0, minWidth: 0, color: 'text.primary', font: 'inherit' }}>
      <Box sx={{
        width: 32, height: 32, borderRadius: '10px', flex: '0 0 32px', display: 'grid', placeItems: 'center',
        color: 'primary.main', bgcolor: alpha(theme.palette.primary.main, 0.12),
      }}>
        <MonitorHeartIcon aria-hidden sx={{ fontSize: 20 }} />
      </Box>
      <Typography noWrap sx={{ fontWeight: 700, fontSize:'0.9375rem', letterSpacing: '-0.2px', color: 'text.primary' }}>
        RehabAssist · {text('康复平台', 'Rehab')}
      </Typography>
    </Box>
  );
}

const MENU_TRANSITION_DELAY = 100;
const Layout: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const previousPath = React.useRef(location.pathname);
  const previousTools = React.useRef(false);
  React.useLayoutEffect(() => {
    const from = previousPath.current;
    previousPath.current = location.pathname;
    const leavingTools = previousTools.current;
    previousTools.current = location.search === '?view=tools';
    // Only reset after a committed menu navigation, not on Back or a cancelled draft exit.
    if (navigationType !== "POP" && !location.hash && (leavingTools || previousTools.current ||
      [from, location.pathname].some(path => path === "/app/profile" || path === menuPathFor("patient.discover")))) {
      window.scrollTo(0, 0);
    }
  }, [location, navigationType]);
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));
  
  const { user } = useSelector((state: RootState) => state.auth);
  const { label, text } = useInterface();
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
  const userRole = user?.role || '';
  const workspaceRole = hasWorkspaceTabs(userRole) ? userRole : null;
  // Fixed bars can grow as soon as text settings or language change.
  const shell = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const host = shell.current;
    if (!host) return;
    const header = host.querySelector('header.MuiAppBar-root');
    const dock = host.querySelector('[data-role-dock]');
    const measure = () => {
      host.style.setProperty('--top-bar', (header?.clientHeight ?? 64) + 'px');
      host.style.setProperty('--bottom-bar', (dock?.clientHeight ?? 0) + 'px');
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (header) observer.observe(header);
    if (dock) observer.observe(dock);
    return () => observer.disconnect();
  }, [isMobile, workspaceRole]);
  const currentTab = workspaceRole && workspaceTabTitle(workspaceRole, location.pathname);
  
  const [recentPaths, setRecentPaths] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem('recentPages') || '[]');
      if (!Array.isArray(saved)) return [];
      return saved.map(item => typeof item === 'string' ? item : item?.path)
        .filter((path): path is string => typeof path === 'string').slice(0, 5);
    } catch {
      return [];
    }
  });

  const { navigationLinks } = useMemo(() => roleMenu(userRole), [userRole]);
  const roleHome = getRoleHomePath(userRole);
  const section = location.pathname.slice(roleHome.length + 1).split('/')[0];
  const patientNav = (userRole === 'doctor' || userRole === 'health_manager') &&
    location.pathname.startsWith(roleHome + '/') && ['patients', 'communications', 'clinical'].includes(section);
  const patientId = section === 'clinical' ? new URLSearchParams(location.search).get('patientId') : null;
  const contactPath = section === 'communications' && location.state?.actorId === user?.id
    ? location.state?.contactPatient : null;

  const activeNavigation = navigationLinks.reduce<ResolvedNavItem | undefined>((best, item) => {
    if (item.path === roleHome) return best;
    const matches = location.pathname === item.path || location.pathname.startsWith(item.path + '/');
    return matches && (!best || item.path.length > best.path.length) ? item : best;
  }, undefined);
  const returnTo = (location.state as { returnTo?: unknown } | null)?.returnTo;
  const parentPath = activeNavigation?.path;
  const parentDestination = parentPath && typeof returnTo === 'string' && returnTo.startsWith(parentPath + '?')
    ? returnTo : parentPath;

  useEffect(() => {
    const path = location.pathname;
    if (!navigationLinks.some(item => item.path === path)) return;
    setRecentPaths(current => current[0] === path ? current : [path, ...current.filter(item => item !== path)].slice(0, 5));
  }, [location.pathname, navigationLinks]);

  useEffect(() => {
    if (!recentPaths.length) return;
    try { localStorage.setItem('recentPages', JSON.stringify(recentPaths)); } catch { /* Optional cache. */ }
  }, [recentPaths]);

  const handleMenuOpen = (event: React.MouseEvent<HTMLElement>) => {
    setAnchorEl(event.currentTarget);
  };
  
  const handleMenuClose = () => {
    setAnchorEl(null);
  };
  
  const requestDraftExit = useDraftExitRequest();
  const signOutCurrentAccount = async () => {
    try {
      await dispatch(signOut()).unwrap();
      navigate('/auth');
    } catch {
      dispatch(showSnackbar({ message: text('退出失败，请重试。', 'Could not sign out. Try again.'), severity: 'error' }));
    }
  };
  const handleLogout = () => {
    handleMenuClose();
    if (requestDraftExit) requestDraftExit(signOutCurrentAccount);
    else void signOutCurrentAccount();
  };
  
  // 新增：角色个性化配置
  const roleConfig = {
    admin: {
      icon: <AdminIcon />,
      label: '系统管理员'
    },
    doctor: {
      icon: <DoctorIcon />,
      label: '医生'
    },
    patient: {
      icon: <PatientIcon />,
      label: '患者'
    },
    health_manager: {
      icon: <HealthManagerIcon />,
      label: '康复治疗师'
    }
  };
  
  // 获取当前用户角色配置
  const currentRoleConfig = userRole ? roleConfig[userRole as keyof typeof roleConfig] : null;
  
  return (
    <Box ref={shell} sx={{ display: 'flex', minHeight: '100vh', bgcolor: 'background.default' }}>
      <AppBar 
        position="fixed" 
        elevation={0}
        sx={{ 
          borderBottom: `1px solid ${theme.palette.divider}`,
          backgroundColor: 'background.paper',
          color: 'text.primary',
        }}
      >
        <Toolbar sx={{ flexWrap:"wrap", rowGap:0.5, py:0.5, containerType:"inline-size", "& .MuiIconButton-root svg":{fontSize:24} }}>
          {!workspaceRole && (
            <Box component="nav" aria-label={text('主导航', 'Main navigation')} sx={{ display:'flex', gap:0.5, mr:1,
              '& .MuiButton-root': { minWidth:0, px:1, minHeight:44, gap:0.5, color:'text.secondary' },
              '@media(max-width:359px)': { '& svg':{ display:'none' } },
              '& .MuiButton-root.active': { color:'var(--rehab-nav-ink)', bgcolor:'var(--rehab-nav-bg)' } }}>
              <Button component={NavLink} end to={roleHome}><HomeOutlined fontSize="small" />{text('首页','Home')}</Button>
              <Button component={NavLink} to="/app/profile"><Apps fontSize="small" />{text('我的','Profile')}</Button>
            </Box>
          )}
          <Box sx={{ display: { xs: 'none', sm: 'block' }, order: -1, mr: 2 }}>
            <BrandLockup />
          </Box>
          
          {isMobile && currentTab && <Typography fontWeight={600} sx={{ display: { sm: 'none' } }}>
            {text(currentTab.cn, currentTab.en)}
          </Typography>}
          {workspaceRole && !isMobile && <RoleWorkspaceNavigation role={workspaceRole} mobile={false} />}
          <Box sx={{ flexGrow: 1 }} />
          
          {/* 角色指示器 */}
          {currentRoleConfig && (
            <Chip
              icon={React.cloneElement(currentRoleConfig.icon as React.ReactElement, { 
                style: { color: 'inherit' },
                fontSize: "small"
              })}
              label={label(currentRoleConfig.label)}
              size="small"
              sx={{ 
                mr: 2, 
                bgcolor: alpha(theme.palette.primary.main, 0.1),
                color: theme.palette.primary.main,
                borderColor: alpha(theme.palette.primary.main, 0.3),
                '& .MuiChip-icon': { color: theme.palette.primary.main },
                display: { xs: 'none', sm: 'flex' }
              }}
              variant="outlined"
            />
          )}
          
          <Box sx={{ display: 'flex', alignItems: 'center' }}>
            <LanguageSwitch />
            {/* 全局通知 WS 推送：内部带 token 判空（未登录不渲染）与断连静默降级，
                未读数来自后端真实接口 + /ws/notifications 的 notification_count 推送 */}
            <Tooltip title={label('通知中心')}>
              <Box sx={{ mr: 1 }}>
                <NotificationPusher onNotificationClick={() => navigate('/app/notifications')} />
              </Box>
            </Tooltip>
            
            <Tooltip title={text('个人中心', 'Account menu')}>
              <IconButton
                onClick={handleMenuOpen}
                size="small"
                sx={{ 
                  ml: {xs:0,sm:1},
                  border: currentRoleConfig ? 
                    `1px solid ${alpha(theme.palette.primary.main, 0.5)}` :
                    `1px solid ${theme.palette.divider}`,
                  p: 0.5
                }}
                aria-controls="account-menu"
                aria-haspopup="true"
              >
                <Avatar 
                  sx={{ 
                    width: 32,
                    height: 32, fontSize:18,
                    bgcolor: 'primary.main',
                    color: 'primary.contrastText'
                  }}
                >
                  {user?.name?.charAt(0).toUpperCase() || <PersonIcon />}
                </Avatar>
              </IconButton>
            </Tooltip>
          </Box>
          
          <Menu
            id="account-menu"
            anchorEl={anchorEl}
            keepMounted
            open={Boolean(anchorEl)}
            onClose={handleMenuClose}
            transformOrigin={{ horizontal: 'right', vertical: 'top' }}
            anchorOrigin={{ horizontal: 'right', vertical: 'bottom' }}
            PaperProps={{
              elevation: 2,
              sx: {
                minWidth: 200,
                overflow: 'visible',
                filter: 'drop-shadow(0px 2px 8px rgba(0,0,0,0.08))',
                mt: 1.5,
                '& .MuiMenuItem-root': {
                  px: 2,
                  py: 1,
                },
              },
            }}
            TransitionProps={{
              // 为菜单添加过渡动画
              timeout: MENU_TRANSITION_DELAY
            }}
          >
            <Box sx={{ px: 2, py: 1.5 }}>
              <Typography variant="subtitle1" sx={{ fontWeight: 'medium' }}>
                {user?.name || text('用户', 'User')}
              </Typography>
              <Typography 
                variant="body2" 
                sx={{ 
                  color: currentRoleConfig ? 'primary.main' : 'text.secondary',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 0.5
                }}
              >
                {currentRoleConfig?.icon}
                {currentRoleConfig ? label(currentRoleConfig.label) : text('用户', 'User')}
              </Typography>
            </Box>
            <Divider />
            <MenuItem onClick={() => { handleMenuClose(); navigate('/app/profile?view=account'); }}>
              <ListItemIcon>
                <PersonIcon fontSize="small" />
              </ListItemIcon>
              {text('个人资料', 'Profile')}
            </MenuItem>
            <MenuItem onClick={() => { handleMenuClose(); navigate('/app/notifications'); }}>
              <ListItemIcon>
                <NotificationsIcon fontSize="small" />
              </ListItemIcon>
              {text('通知中心', 'Notifications')}
            </MenuItem>
            <MenuItem onClick={() => { handleMenuClose(); navigate('/app/settings'); }}>
              <ListItemIcon>
                <SettingsIcon fontSize="small" />
              </ListItemIcon>
              {text('设置', 'Settings')}
            </MenuItem>
            <Divider />
            <MenuItem onClick={handleLogout}>
              <ListItemIcon>
                <LogoutIcon fontSize="small" />
              </ListItemIcon>
              {text('退出登录', 'Sign out')}
            </MenuItem>
          </Menu>
        </Toolbar>
      </AppBar>
      
      <Box
        component="main"
        sx={{
          flexGrow: 1,
          px: { xs: 2, md: 3 },
          '& > .MuiBreadcrumbs-root': { maxWidth: 1440, mx: 'auto' },
          backgroundImage: `url("${contours}"), linear-gradient(to bottom, ${alpha(theme.palette.primary.main, .05)}, transparent)`,
          backgroundPosition:'right var(--top-bar, 64px), top left',
          backgroundSize:'min(55%, 620px) auto, 100% 22rem',
          backgroundRepeat:'no-repeat',
          '@media print, (forced-colors: active)': { backgroundImage:'none' },
          pt:'calc(var(--top-bar, 64px) + 16px)',
          // Keep the last control above the fixed workspace tabs at every mobile width.
          pb: 'calc(var(--bottom-bar, 0px) + 24px)',
          width:'100%', minWidth:0,
        }}
      >
        {userRole === 'admin' && !isMobile && <AdminWorkspaceTabs key={user?.id} home={roleHome} active={activeNavigation} />}
        {(userRole !== 'admin' || isMobile) && !patientNav && activeNavigation && !(currentTab && location.pathname === menuPathFor(currentTab.id)) && (
          <Breadcrumbs aria-label={text('当前位置', 'Current location')} sx={{ mb: 2, minWidth: 0 }}
            separator="›">
            <MuiLink component={Link} to={roleHome} underline="hover" color="text.secondary" variant="body2">
              {userRole === 'patient' ? text('康复', 'Rehab') : text('工作台', 'Workspace')}
            </MuiLink>
            {location.pathname === activeNavigation.path
              ? <Typography variant="body2" color="text.primary" aria-current="page">{label(activeNavigation.name)}</Typography>
              : <MuiLink component={Link} to={parentDestination || activeNavigation.path} underline="hover" color="text.secondary" variant="body2">
                {label(activeNavigation.name)}
              </MuiLink>}
          </Breadcrumbs>
        )}
        {patientNav && <Box component="nav" aria-label={text('患者导航', 'Patient navigation')}
          sx={{ display: 'flex', gap: 0.5, mb: 2, mx: 'auto', maxWidth: 1180, flexWrap: 'wrap' }}>
          {[
            ['patients', text('患者列表', 'Patient list'), ''],
            ['communications', text('消息', 'Messages'), patientId ? '/' + encodeURIComponent(patientId) : ''],
            ['clinical', text('患者操作台', 'Patient workspace'), contactPath ? '?patientId=' + encodeURIComponent(contactPath) : ''],
          ].map(([key, title, suffix]) => (
            <Button key={key} component={Link} to={section === key ? location : roleHome + '/' + key + suffix}
              onClick={event => { if (section === key) event.preventDefault(); }}
              startIcon={key === 'patients' ? <PeopleOutline /> : key === 'communications' ? <ChatBubbleOutline /> : <MedicalInformationOutlined />}
              aria-current={section === key ? 'page' : undefined}
              variant={section === key ? 'contained' : 'text'}
              sx={{ minHeight: 48, flex: { xs: '1 1 0', sm: 'none' }, px: 1, flexDirection:{xs:'column',sm:'row'}, '& .MuiButton-startIcon':{mx:{xs:0,sm:0.75}}, overflowWrap:'anywhere' }}>{title}</Button>
          ))}
        </Box>}
        <Outlet context={{ recentPaths }} />
      </Box>
      {workspaceRole && isMobile && <RoleWorkspaceNavigation role={workspaceRole} mobile />}
    </Box>
  );
};

export default Layout;
