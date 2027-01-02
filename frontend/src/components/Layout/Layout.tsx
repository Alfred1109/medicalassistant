import contours from '../../shared/contours.svg';
import React, { useState, useEffect, useMemo } from 'react';
import { Link, Outlet, useNavigate, useLocation } from 'react-router-dom';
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
  Settings as SettingsIcon,
  Notifications as NotificationsIcon
} from '@mui/icons-material';
import { getRoleHomePath, ResolvedNavItem } from '../../config/appRoutes';
import { Button } from '@mui/material';
import { NavLink } from 'react-router-dom';
import { Back as ArrowBack } from '../common/LineIcons';
import BrandMark from '../common/BrandMark';
import { Translate, Apps, HelpOutline, HomeOutlined, PeopleOutline, ChatBubbleOutline, MedicalInformationOutlined } from '@mui/icons-material';
import { roleMenu } from './ProfileMenu';
import { AppDispatch, RootState } from '../../store';
import { signOut } from '../../store/slices/authSlice';
import { useDraftExitRequest } from './DraftExitGuard';
import { useWorkspaceHistory, WorkspaceHistory } from './useWorkspaceHistory';
import AdminWorkspaceTabs from './AdminWorkspaceTabs';
import { menuPathFor } from '../../config/appRoutes';
import { patientFileSection } from '../../pages/Patient/patientFile';
import RoleWorkspaceNavigation, { hasWorkspaceTabs, workspaceTabTitle } from './RoleWorkspaceNavigation';
import { showSnackbar } from '../../store/slices/uiSlice';
import NotificationPusher from '../common/NotificationPusher';
import { useInterface } from '../../interface/InterfaceProvider';
import { trainingView } from '../../utils/clinicalNavigation';

function BrandLockup() {
  const { text } = useInterface();
  return (
    <Box sx={{
      display: 'flex', alignItems: 'center', gap: 1, flexShrink: 0,
      '& svg': { width: 32, height: 32, color: 'primary.main' },
      '@container (max-width: 54rem)': { '& span': { display: 'none' } },
      '@container (max-width: 46rem)': { '& .MuiTypography-root': { display: 'none' } },
    }}>
      <BrandMark />
      <Typography noWrap sx={{ fontWeight: 700, fontSize:'1.125rem', letterSpacing: '-.025em' }}>
        RehabAssist
        <Box component="span" sx={{ fontSize:'0.875rem', letterSpacing:0, ml:1.5, pl:1.5, borderLeft:1, borderColor:'divider' }}>
          {text('康复平台', 'Rehab')}
        </Box>
      </Typography>
    </Box>
  );
}

const MENU_TRANSITION_DELAY = 100;

// Routes mount lazily. Only yield the toolbar title to an equivalent, visible
// page heading. A screen-reader-only h1 must never leave the page untitled.
function useVisiblePageTitle(shell: React.RefObject<HTMLDivElement>, title: string, pageKey: string) {
  const [visibleKey, setVisibleKey] = useState<string | null>(null);
  React.useLayoutEffect(() => {
    const main = shell.current?.querySelector('main');
    const header = shell.current?.querySelector('header.MuiAppBar-root');
    if (!title || !main || !header) return;
    let heading: HTMLHeadingElement | null = null;
    let intersection: IntersectionObserver | undefined;
    const observe = () => {
      intersection?.disconnect();
      const top = header.getBoundingClientRect().bottom;
      const bounds = heading?.getBoundingClientRect();
      const matches = heading?.innerText.trim().replace(/\s*\d+\+?$/, '') === title;
      if (!heading || !matches || !bounds || bounds.height <= 4) {
        setVisibleKey(null);
        return;
      }
      setVisibleKey(bounds.bottom > top && bounds.top < window.innerHeight ? pageKey : null);
      intersection = new IntersectionObserver(([entry]) => {
        setVisibleKey(entry.isIntersecting ? pageKey : null);
      }, { rootMargin: `-${top}px 0px 0px` });
      intersection.observe(heading);
    };
    const sizes = new ResizeObserver(observe);
    sizes.observe(header);
    const findHeading = () => {
      const next = main.querySelector('h1');
      if (next === heading) return;
      if (heading) sizes.unobserve(heading);
      heading = next;
      if (heading) sizes.observe(heading);
      observe();
    };
    findHeading();
    const changes = new MutationObserver(findHeading);
    changes.observe(main, { childList: true, subtree: true });
    return () => {
      changes.disconnect();
      sizes.disconnect();
      intersection?.disconnect();
    };
  }, [shell, title, pageKey]);
  return !!title && visibleKey === pageKey;
}

const Layout: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const location = useLocation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));

  const { user } = useSelector((state: RootState) => state.auth);
  const { label, text, preferences, ready, saving, save } = useInterface();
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
  const currentTab = workspaceRole && workspaceTabTitle(workspaceRole, location.pathname, location.state?.returnTo, location.search);

  useEffect(() => { setAnchorEl(null); }, [isMobile, location.key]);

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
  const pathSegments = location.pathname.split('/').filter(Boolean);
  const queryPatientId = new URLSearchParams(location.search).get('patientId');
  const routePatientId = ['health-records', 'monitoring', 'health-data-timeline', 'thresholds'].includes(section)
    ? pathSegments[3] || null
    : null;
  const isPatientSubPage = (userRole === 'doctor' || userRole === 'health_manager') && (
    (location.pathname.startsWith(roleHome + '/') && (
      Boolean(routePatientId) ||
      (['documents', 'icf', 'form-fill', 'follow-ups', 'devices'].includes(section) && Boolean(queryPatientId))
    )) ||
    (['/app/rehab-plans', '/app/rehab-progress', '/app/rehab-assessment', '/app/exercise-recommendations']
      .some(prefix => location.pathname === prefix || location.pathname.startsWith(prefix + '/')) && Boolean(queryPatientId))
  );
  const patientNav = (userRole === 'doctor' || userRole === 'health_manager') && (
    (location.pathname.startsWith(roleHome + '/') && ['patients', 'communications', 'clinical'].includes(section)) ||
    isPatientSubPage
  );
  const patientId = section === 'clinical' || isPatientSubPage ? (routePatientId || queryPatientId) : null;
  const activePatientNav = isPatientSubPage ? 'clinical' : section;
  const directory = location.state?.patientDirectory;
  const listState = patientId && directory?.actorId === user?.id && directory?.role === userRole && directory?.patientId === patientId
    ? { patientDirectory: directory } : undefined;
  const contactPath = section === 'communications' && location.state?.actorId === user?.id
    ? location.state?.contactPatient
    : patientId;

  const activeItem = navigationLinks.reduce<ResolvedNavItem | undefined>((best, item) => {
    if (item.path === roleHome) return best;
    const matches = location.pathname === item.path || location.pathname.startsWith(item.path + '/');
    return matches && (!best || item.path.length > best.path.length) ? item : best;
  }, undefined);
  const tabPath = currentTab ? menuPathFor(currentTab.id) : roleHome;
  const params = new URLSearchParams(location.search);
  const fileSection = patientFileSection(params.get('tab'));
  const activeNavigation = userRole === 'patient' && activeItem?.path === menuPathFor('patient.clinical')
    ? { ...activeItem, name: text(fileSection.zh,fileSection.en) }
    : activeItem && section === 'health-records' && params.get('entry') === 'chart'
      ? { ...activeItem, name: '病历录入与查阅' } : activeItem;
  const view = params.get('view');
  const profile = location.pathname === '/app/profile';
  const profileView = profile && view;
  const tools = location.pathname === roleHome && view === 'tools';
  const discover = userRole === 'patient' ? menuPathFor('patient.discover') : roleHome + '/discover';
  // Both the fixed toolbar and main keep their full-width background. Their
  // content shares one frame across roles, even before a lazy route finishes loading.
  const contentWidth = 1280;
  const gutter = (units: number) => `max(${theme.spacing(units)}, calc(50% - ${contentWidth / 2}px))`;
  const workspaceFrame = { width: '100%', minWidth: 0, px: { xs: gutter(2), md: gutter(3) } };
  const launcher = location.pathname === roleHome || location.pathname === discover ||
    (userRole === 'patient' && ['patient.health-records','patient.todos','patient.health-status','patient.service-packages']
      .some(id => location.pathname === menuPathFor(id))) ||
    (profile && !profileView) || (patientNav && (section === 'clinical' || section === 'patients'));
  const history = useWorkspaceHistory(userRole + ':' + user?.id, launcher);
  const profileHeader = Boolean(isMobile && currentTab && (profileView === 'account' || profileView === 'help'));
  const thread = (location.pathname === menuPathFor('patient.communications') ||
    (patientNav && location.pathname === roleHome + '/communications')) &&
    (params.has('conversation') || params.get('channel') === 'assistant');
  const innerPage = tools || thread || profileView || (location.pathname !== tabPath && !(profile && !currentTab));
  // A tab opened as a tool (patients, contacts, discover) has a source too.
  // Tapping the role navigation itself still opens a top-level destination.
  const showBack = innerPage || (history.previous?.shortcut && !location.state?.rootTab);
  const clinicalRole = userRole === 'doctor' || userRole === 'health_manager';
  const training = clinicalRole && location.pathname === menuPathFor('rehab-progress') && trainingView(params);
  const mobileTitle = profileView === 'account' ? text('个人资料', 'Profile')
    : profileView === 'help' ? text('使用帮助', 'Help')
    : tools ? text('发现', 'Discover')
    : location.pathname === '/app/settings' ? text('设置', 'Settings')
    : location.pathname === '/app/notifications' ? text('通知中心', 'Notifications')
    : training === 'review' ? text('训练核验', 'Training review')
    : training === 'guidance' ? text('指导训练', 'Guide training')
    : innerPage && activeNavigation ? label(activeNavigation.name)
    : currentTab && text(currentTab.cn, currentTab.en);
  const duplicateCommunicationTitle = isMobile && clinicalRole && section === 'communications' &&
    activeNavigation?.name === '医患沟通';
  const duplicateReportTitle = isMobile && clinicalRole && location.pathname === menuPathFor('rehab-progress') &&
    activeNavigation?.name === '康复报告';
  const visuallyHiddenTitle = {
    position: 'absolute', width: '1px', height: '1px', padding: 0, margin: '-1px',
    overflow: 'hidden', clip: 'rect(0, 0, 0, 0)', whiteSpace: 'nowrap', border: 0,
  };
  const returnTo = (location.state as { returnTo?: unknown } | null)?.returnTo;
  const parentPath = activeNavigation?.path;
  const parentDestination = parentPath && typeof returnTo === 'string' && returnTo.startsWith(parentPath + '?')
    ? returnTo : parentPath;
  const fallback = tools ? roleHome : profileView ? '/app/profile'
    : thread ? location.pathname
    : userRole === 'patient' && location.pathname === menuPathFor('patient.clinical')
      ? menuPathFor(fileSection.tab === 'scope' ? 'patient.service-packages'
        : fileSection.tab === 'indicators' ? 'patient.health-status' : 'patient.health-records')
    : parentDestination && parentPath !== location.pathname ? parentDestination
    : location.pathname === tabPath ? roleHome : tabPath;
  const fromHome = tools && (!history.previous || history.previous.path === roleHome);
  const backLabel = fromHome ? text('返回工作台', 'Back to workspace') : text('返回上一页', 'Go back');
  const largeTitleVisible = useVisiblePageTitle(shell,
    isMobile && workspaceRole && showBack && !profileHeader && mobileTitle ? mobileTitle : '', location.key);
  const backIcon = <>
    <ArrowBack />
    {largeTitleVisible && <Box component="span" aria-hidden sx={{
      position: 'absolute', left: '100%', whiteSpace: 'nowrap', fontSize: '1rem',
    }}>{text('返回', 'Back')}</Box>}
  </>;
  const goBack = () => history.back(fallback);
  const source = history.previous?.path;
  const sourceLabel = source === roleHome + '?view=tools' ? text('发现', 'Discover')
    : source === discover ? text('发现', 'Discover')
    : source === '/app/profile' ? text('我的', 'Profile')
    : source === roleHome + '/patients' ? text('患者列表', 'Patient list')
    : source?.split('?')[0] === roleHome + '/clinical' ? text('患者工作区', 'Patient workspace')
    : null;
  const desktopBack = !isMobile && showBack ? (fromHome ? (
    <Button data-navigation variant="text" component={Link} to={roleHome} aria-label={backLabel}
      startIcon={<ArrowBack />} size="small"
      sx={{ minHeight: 32, pl: 0, pr: 0.75, minWidth: 0, flexShrink: 0, color: 'text.secondary', '&:hover': { color: 'primary.main' } }}
      onClick={event => {
        if (event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        goBack();
      }}>
      {text('返回', 'Back')}
    </Button>
  ) : (
    <Button data-navigation variant="text" aria-label={backLabel} onClick={goBack}
      startIcon={<ArrowBack />} size="small"
      sx={{ minHeight: 32, pl: 0, pr: 0.75, minWidth: 0, flexShrink: 0, color: 'text.secondary', '&:hover': { color: 'primary.main' } }}>
      {text('返回', 'Back')}
    </Button>
  )) : null;
  const showBreadcrumbs = (!isMobile ? userRole !== 'admin' : !workspaceRole && (!!sourceLabel || location.pathname !== activeNavigation?.path)) &&
    !patientNav && activeNavigation && !(currentTab && location.pathname === menuPathFor(currentTab.id));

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
        <Toolbar disableGutters sx={{
          ...workspaceFrame,
          gap: { xs: 0.5, md: 1 }, py: 0.5, containerType: 'inline-size',
          '& .MuiIconButton-root': { minWidth: 44, minHeight: 44 },
          '& .MuiIconButton-root svg': { fontSize: 24 },
        }}>
          {isMobile && showBack && (fromHome ? (
            <IconButton component={Link} to={roleHome} aria-label={backLabel} sx={{ ml: -1 }}
              onClick={event => {
                if (event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                event.preventDefault();
                goBack();
              }}>
              {backIcon}
            </IconButton>
          ) : (
            <IconButton aria-label={backLabel} color={largeTitleVisible ? 'primary' : 'default'}
              sx={{ ml: -1 }} onClick={goBack}>{backIcon}</IconButton>
          ))}
          {!isMobile && <BrandLockup />}
          {!workspaceRole ? (
            <Box component="nav" aria-label={text('主导航', 'Main navigation')} sx={{
              display: 'flex', gap: 0.5, minWidth: 0, ml: { md: 2 },
              '& .MuiButton-root': { minWidth: 0, px: 1, minHeight: 44, gap: 0.5, color: 'text.secondary', overflowWrap:'anywhere' },
              '@container (max-width: 19rem)': { '& svg': { display: 'none' } },
              '& .MuiButton-root.active': { color:'var(--rehab-nav-ink)', bgcolor:'var(--rehab-nav-bg)', fontWeight:600 },
            }}>
              <Button data-navigation="" variant="text" component={NavLink} end state={{rootTab:true}} to={roleHome}><HomeOutlined fontSize="small" />{text('首页','Home')}</Button>
              <Button data-navigation="" variant="text" component={Link} state={{rootTab:true}} to="/app/profile"
                className={profile && profileView !== 'help' ? 'active' : undefined}
                aria-current={profile && profileView !== 'help' ? 'page' : undefined}><Apps fontSize="small" />{text('我的','Profile')}</Button>
              <Button data-navigation="" variant="text" component={Link} state={{rootTab:true}} to="/app/profile?view=help"
                className={profileView === 'help' ? 'active' : undefined}
                aria-current={profileView === 'help' ? 'page' : undefined}><HelpOutline fontSize="small" />{text('使用帮助','Help')}</Button>
            </Box>
          ) : isMobile ? (
            <>
              <Typography component={profileHeader ? 'h1' : 'span'} fontWeight={700}
                id={profileHeader && profileView === 'account' ? 'profile-details' : undefined}
                aria-hidden={largeTitleVisible || undefined}
                tabIndex={profileHeader ? -1 : undefined} sx={{
                  minWidth: 0, overflowWrap: 'anywhere', lineHeight: 1.4,
                  // Reserving the compact title's height avoids scroll jumps at high zoom.
                  visibility: largeTitleVisible ? 'hidden' : 'visible',
                  '@container (max-width: 16rem)': { fontSize: '0.875rem' },
                }}>
                {mobileTitle}
              </Typography>
            </>
          ) : <RoleWorkspaceNavigation role={workspaceRole} mobile={false} />}
          <Box sx={{ ml: 'auto', flexShrink: 0, display: 'flex', alignItems: 'center', gap: 1 }}>
            <NotificationPusher onNotificationClick={() => navigate('/app/notifications')} />
            {!isMobile && <Tooltip title={text('个人中心', 'Account menu')}>
              <IconButton onClick={handleMenuOpen} size="small" sx={{ p: 0.5 }}
                aria-controls="account-menu" aria-haspopup="menu" aria-expanded={Boolean(anchorEl)}>
                <Avatar sx={{ width: 34, height: 34, fontSize:18, bgcolor: 'primary.main', color: 'primary.contrastText' }}>
                  {user?.name?.charAt(0).toUpperCase() || <PersonIcon />}
                </Avatar>
              </IconButton>
            </Tooltip>}
          </Box>
          <Menu
            id="account-menu"
            anchorEl={anchorEl}
            open={Boolean(anchorEl)}
            onClose={handleMenuClose}
            transformOrigin={{ horizontal: 'right', vertical: 'top' }}
            anchorOrigin={{ horizontal: 'right', vertical: 'bottom' }}
            PaperProps={{
              elevation: 2,
              sx: {
                minWidth: 200,
                overflowY: 'auto', overflowWrap: 'anywhere',
                filter: 'drop-shadow(0px 2px 8px rgba(0,0,0,0.08))',
                mt: 1.5,
                '& .MuiMenuItem-root': {
                  px: 2,
                  py: 1, minHeight: 44, whiteSpace: 'normal',
                },
              },
            }}
            TransitionProps={{
              // 为菜单添加过渡动画
              timeout: MENU_TRANSITION_DELAY
            }}
          >
            <Box role="presentation" sx={{ px: 2, py: 1.5 }}>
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
            <MenuItem disabled={!ready || saving} onClick={() => {
              handleMenuClose();
              void save({ language: preferences.language === 'en-US' ? 'zh-CN' : 'en-US' }).catch(() =>
                dispatch(showSnackbar({ message: text('语言切换未保存，请重试。', 'Could not save the language preference. Try again.'), severity: 'error' })));
            }}>
              <ListItemIcon><Translate fontSize="small" /></ListItemIcon>
              {text('切换至英文 · English', 'Switch to Chinese · 简体中文')}
            </MenuItem>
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
        onClickCapture={history.rememberShortcut}
        sx={{
          flexGrow: 1,
          ...workspaceFrame,
          ...(duplicateCommunicationTitle && { '& [data-communication-title]': visuallyHiddenTitle }),
          ...(duplicateReportTitle && {
            '& > :is(.MuiContainer-root, .MuiBox-root) > .MuiStack-root:not([data-patient-heading]) > h1:first-child, & > :is(.MuiContainer-root, .MuiBox-root) > .MuiStack-root:not([data-patient-heading]) > .MuiStack-root:first-child > h1:first-child': visuallyHiddenTitle,
          }),
          // Only route-level containers inherit the frame. Keep inner forms and dialogs independent.
          '& > .MuiContainer-root, & > [data-role-outlet] > .MuiContainer-root': {
            padding: 0, marginBlock: 0, maxWidth: '100%',
          },
          position: 'relative',
          backgroundImage: `radial-gradient(ellipse 90% 340px at 82% var(--top-bar, 64px), ${alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? .14 : .085)}, transparent 72%), linear-gradient(to bottom, ${alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? .07 : .045)}, transparent 240px)`,
          backgroundRepeat: 'no-repeat',
          '&::before': {
            content: '""',
            position: 'fixed',
            top: 'var(--top-bar, 64px)',
            right: 0,
            width: 'min(42vw, 480px)',
            height: 200,
            pointerEvents: 'none',
            zIndex: 0,
            backgroundColor: theme.palette.primary.main,
            opacity: theme.palette.mode === 'dark' ? 0.16 : 0.11,
            WebkitMaskImage: `url("${contours}")`,
            maskImage: `url("${contours}")`,
            WebkitMaskSize: 'contain',
            maskSize: 'contain',
            WebkitMaskRepeat: 'no-repeat',
            maskRepeat: 'no-repeat',
            WebkitMaskPosition: 'right top',
            maskPosition: 'right top',
          },
          '& > *': { position: 'relative', zIndex: 1 },
          '@media print, (forced-colors: active)': { backgroundImage: 'none', '&::before': { display: 'none' } },
          pt:'calc(var(--top-bar, 64px) + 16px)',
          // Keep the last control above the fixed workspace tabs at every mobile width.
          pb: 'calc(var(--bottom-bar, 0px) + 24px)',
        }}
      >
        {userRole === 'admin' && !isMobile && <AdminWorkspaceTabs key={user?.id} home={roleHome} active={activeNavigation} />}
        {showBreadcrumbs ? (
          <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 1, rowGap: 0.5, mb: 2, minWidth: 0 }}>
            {userRole !== 'patient' && desktopBack}
            {userRole !== 'patient' && desktopBack && <Box aria-hidden sx={{ width: '1px', height: '1em', bgcolor: 'divider', flexShrink: 0 }} />}
            <Breadcrumbs aria-label={text('当前位置', 'Current location')} sx={{
              minWidth: 0,
              ...(isMobile && { '& .MuiLink-root': { display: 'inline-flex', alignItems: 'center', minWidth: 44, minHeight: 44 } }),
            }}
              separator="›">
              {sourceLabel ? (
                <MuiLink component="button" type="button" onClick={goBack} underline="hover" color="text.secondary" variant="body2">
                  {sourceLabel}
                </MuiLink>
              ) : (
                <MuiLink component={Link} to={tabPath} state={{rootTab:true}} underline="hover" color="text.secondary" variant="body2">
                  {currentTab ? text(currentTab.cn, currentTab.en) : text('工作台', 'Workspace')}
                </MuiLink>
              )}
              {location.pathname === activeNavigation.path
                ? <Typography variant="body2" color="text.primary" aria-current="page">{label(activeNavigation.name)}</Typography>
                : <MuiLink component={Link} to={parentDestination || activeNavigation.path} underline="hover" color="text.secondary" variant="body2">
                  {label(activeNavigation.name)}
                </MuiLink>}
            </Breadcrumbs>
            {userRole === 'patient' && desktopBack}
          </Box>
        ) : patientNav ? (
          <Box component="nav" aria-label={text('患者导航', 'Patient navigation')}
            sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 1, rowGap: 0.75, mb: 1.5, minWidth: 0 }}>
            {desktopBack}
            {desktopBack && <Box aria-hidden sx={{ width: '1px', height: '1em', bgcolor: 'divider', flexShrink: 0 }} />}
            <Box sx={{
              display:'flex', gap:0.5, p:0.5, flexWrap:'wrap', width:'fit-content', maxWidth:'100%',
              borderRadius:'var(--radius-pill)', bgcolor:'var(--rehab-surface-container)',
              '@container workspace (max-width: 34rem)': { width:'100%' },
            }}>
            {[
              ['patients', text('患者列表', 'Patient list'), ''],
              ['communications', text('医患沟通', 'Messages'), patientId ? '/' + encodeURIComponent(patientId) : ''],
              ['clinical', text('患者工作区', 'Patient workspace'), contactPath ? '?patientId=' + encodeURIComponent(contactPath) : ''],
            ].map(([key, title, suffix]) => (
              <Button data-navigation="" key={key} component={Link} to={section === key && !isPatientSubPage ? location : roleHome + '/' + key + suffix}
                state={key === 'patients' ? listState : undefined}
                onClick={event => { if (section === key && !isPatientSubPage) event.preventDefault(); }}
                startIcon={key === 'patients' ? <PeopleOutline /> : key === 'communications' ? <ChatBubbleOutline /> : <MedicalInformationOutlined />}
                aria-current={activePatientNav === key ? 'page' : undefined}
                variant="text"
                sx={{ minHeight:40, minWidth:0, px:1.5, color:'text.secondary', textWrap:'balance',
                  borderRadius:'var(--radius-pill)',
                  '&[aria-current]': { bgcolor:'var(--rehab-accent-soft)',
                    color:'primary.main', fontWeight:600 },
                  '@container workspace (max-width: 34rem)': { flex:'1 1 0', px:0.25, fontSize:'0.875rem',
                    '& .MuiButton-startIcon':{display:'none'} },
                  '@container workspace (max-width: 16rem)': { flexBasis:'100%' },
                }}>{title}</Button>
            ))}
            </Box>
          </Box>
        ) : desktopBack ? (
          <Box sx={{ mb: 1.25 }}>{desktopBack}</Box>
        ) : null}
        <WorkspaceHistory.Provider value={history}>
          <Outlet context={{ recentPaths, clearRecentPaths: () => setRecentPaths([]), onLogout: handleLogout, profileHeader }} />
        </WorkspaceHistory.Provider>
      </Box>
      {workspaceRole && isMobile && <RoleWorkspaceNavigation role={workspaceRole} mobile />}
    </Box>
  );
};

export default Layout;
