import contours from '../../shared/contours.svg';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Link, Outlet, useNavigate, useLocation } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import {
  Box,
  Drawer,
  AppBar,
  Toolbar,
  Typography,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  IconButton,
  Divider,
  Avatar,
  Menu,
  MenuItem,
  useMediaQuery,
  useTheme,
  Collapse,
  Tooltip,
  alpha,
  Badge,
  Chip,
  TextField,
  InputAdornment,
  Breadcrumbs,
  Link as MuiLink,
} from '@mui/material';
import {
  Menu as MenuIcon,
  Dashboard as DashboardIcon,
  FitnessCenter as FitnessCenterIcon,
  Psychology as PsychologyIcon,
  Person as PersonIcon,
  Logout as LogoutIcon,
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
  ExpandLess,
  ExpandMore,
  AdminPanelSettings as AdminIcon,
  LocalHospital as DoctorIcon,
  HealthAndSafety as HealthManagerIcon,
  PersonOutline as PatientIcon,
  Home as HomeIcon,
  Business as BusinessIcon,
  Folder as FolderIcon,
  MonitorHeart as MonitorHeartIcon,
  MenuBook as MenuBookIcon,
  EventNote as EventNoteIcon,
  QueryStats as QueryStatsIcon,
  Chat as ChatIcon,
  Timeline as TimelineIcon,
  Tune as TuneIcon,
  Label as LabelIcon,
  Devices as DevicesIcon,
  Insights as InsightsIcon,
  Description as DescriptionIcon,
  Assessment as AssessmentIcon,
  Star as StarIcon,
  History as HistoryIcon,
  Settings as SettingsIcon,
  Accessibility as AccessibilityIcon,
  DirectionsRun as DirectionsRunIcon,
  Favorite as FavoriteIcon,
  TrendingUp as TrendingUpIcon,
  Assignment as AssignmentIcon,
  Link as LinkIcon,
  Search as SearchIcon,
  Notifications as NotificationsIcon
} from '@mui/icons-material';
import { MenuIconKey, NAV_BASE, NAV_SECTIONS, ResolvedNavItem, getRoleHomePath, resolveNavEntry } from '../../config/appRoutes';
import { AppDispatch, RootState } from '../../store';
import { signOut } from '../../store/slices/authSlice';
import { useDraftExitRequest } from './DraftExitGuard';
import AdminWorkspaceTabs from './AdminWorkspaceTabs';
import RoleWorkspaceNavigation, { hasWorkspaceTabs, workspaceTabTitle } from './RoleWorkspaceNavigation';
import { showSnackbar } from '../../store/slices/uiSlice';
import NotificationPusher from '../common/NotificationPusher';
import { useInterface } from '../../interface/InterfaceProvider';
import LanguageSwitch from '../../interface/LanguageSwitch';

const MENU_ICONS: Record<MenuIconKey, React.ReactElement> = {
  home: <HomeIcon />,
  accessibility: <AccessibilityIcon />,
  psychology: <PsychologyIcon />,
  fitnessCenter: <FitnessCenterIcon />,
  assessment: <AssessmentIcon />,
  trendingUp: <TrendingUpIcon />,
  directionsRun: <DirectionsRunIcon />,
  star: <StarIcon />,
  favorite: <FavoriteIcon />,
  admin: <AdminIcon />,
  doctor: <DoctorIcon />,
  patient: <PatientIcon />,
  healthManager: <HealthManagerIcon />,
  folder: <FolderIcon />,
  eventNote: <EventNoteIcon />,
  assignment: <AssignmentIcon />,
  monitorHeart: <MonitorHeartIcon />,
  chat: <ChatIcon />,
  queryStats: <QueryStatsIcon />,
  description: <DescriptionIcon />,
  devices: <DevicesIcon />,
  insights: <InsightsIcon />,
  history: <HistoryIcon />,
  link: <LinkIcon />,
  business: <BusinessIcon />,
  label: <LabelIcon />,
  menuBook: <MenuBookIcon />,
  tune: <TuneIcon />,
  timeline: <TimelineIcon />,
  dashboard: <DashboardIcon />,
};

function toMenuItem(item: ResolvedNavItem): MenuItem {
  return {
    name: item.name,
    path: item.path,
    icon: MENU_ICONS[item.icon],
    roles: item.roles,
    chip: item.chip,
    children: item.children?.map(toMenuItem),
  };
}

// 菜单内容只来自 config/appRoutes.ts（与路由表同一份声明）
const BASE_MENU_ITEMS: MenuItem[] = NAV_BASE.map(entry => toMenuItem(resolveNavEntry(entry)));
const ROLE_MENU_ITEMS: MenuItem[] = NAV_SECTIONS.map(entry => toMenuItem(resolveNavEntry(entry)));

// Drawer width for desktop
const DRAWER_WIDTH = 260;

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

// 移动端抽屉与菜单过渡延迟时间
const MENU_TRANSITION_DELAY = 100;

// 菜单项接口
interface MenuItem {
  name: string;
  path: string;
  icon: React.ReactNode;
  roles?: string[];
  children?: MenuItem[];
  badge?: string | number;
  exact?: boolean;
  chip?: {
    text: string;
    color: 'default' | 'primary' | 'secondary' | 'error' | 'info' | 'success' | 'warning';
  };
}

// 性能优化：将MenuItem渲染逻辑提取为单独组件
const MenuItemComponent: React.FC<{
  item: MenuItem;
  isNested?: boolean;
  onNavigate: (path: string) => void;
}> = React.memo(({ item, isNested = false, onNavigate }) => {
  const location = useLocation();
  const theme = useTheme();
  const { label } = useInterface();
  
  const isSelected = location.pathname === item.path || 
                     (!item.exact && item.path !== '/app' && location.pathname.startsWith(item.path + '/'));
  
  return (
    <ListItem disablePadding>
      <ListItemButton
        selected={isSelected}
        aria-current={isSelected ? (location.pathname === item.path ? 'page' : 'location') : undefined}
        onClick={() => onNavigate(item.path)}
        sx={{
          pl: isNested ? 4 : 2,
          minHeight: isNested ? 40 : 48,
          '&.Mui-selected': {
            backgroundColor: alpha(theme.palette.primary.main, 0.1),
            '&:hover': {
              backgroundColor: alpha(theme.palette.primary.main, 0.2),
            }
          }
        }}
      >
        <ListItemIcon sx={{ 
          color: isSelected ? 'primary.main' : 'inherit',
          minWidth: isNested ? 36 : 40 
        }}>
          {item.badge ? (
            <Badge badgeContent={item.badge} color="error">
              {item.icon}
            </Badge>
          ) : (
            item.icon
          )}
        </ListItemIcon>
        <ListItemText 
          primary={label(item.name)}
          primaryTypographyProps={{
            fontSize: isNested ? '0.875rem' : 'inherit',
            fontWeight: isSelected ? 500 : 400
          }}
        />
        {item.chip && (
          <Chip 
            label={label(item.chip.text)}
            color={item.chip.color} 
            size="small" 
            sx={{ 
              minHeight: 20,
              fontSize: 'var(--rehab-caption)',
              ml: 0.5
            }}
          />
        )}
      </ListItemButton>
    </ListItem>
  );
});

// 性能优化：将SubmenuItem渲染逻辑提取为单独组件
const SubmenuItemComponent: React.FC<{
  item: MenuItem;
  isOpen: boolean;
  onToggle: () => void;
  onNavigate: (path: string) => void;
}> = React.memo(({ item, isOpen, onToggle, onNavigate }) => {
  const location = useLocation();
  const theme = useTheme();
  const { label } = useInterface();
  
  const isActive = item.children?.some(child =>
    location.pathname === child.path || (!child.exact && location.pathname.startsWith(child.path + '/')));
  
  return (
    <React.Fragment>
      <ListItem disablePadding>
        <ListItemButton
          onClick={onToggle}
          selected={isActive}
          aria-expanded={isOpen}
          sx={{
            pl: 2,
            '&.Mui-selected': {
              backgroundColor: alpha(theme.palette.primary.main, 0.1),
              '&:hover': {
                backgroundColor: alpha(theme.palette.primary.main, 0.2),
              }
            }
          }}
        >
          <ListItemIcon sx={{ color: isActive ? 'primary.main' : 'inherit' }}>
            {item.badge ? (
              <Badge badgeContent={item.badge} color="error">
                {item.icon}
              </Badge>
            ) : (
              item.icon
            )}
          </ListItemIcon>
          <ListItemText 
            primary={label(item.name)}
            primaryTypographyProps={{
              fontWeight: isActive ? 500 : 400
            }}
          />
          {item.chip && (
            <Chip 
              label={label(item.chip.text)}
              color={item.chip.color} 
              size="small" 
              sx={{ ml: 1, minHeight: 20, fontSize: 'var(--rehab-caption)' }}
            />
          )}
          {isOpen ? <ExpandLess /> : <ExpandMore />}
        </ListItemButton>
      </ListItem>
      <Collapse in={isOpen} timeout="auto" unmountOnExit>
        <List component="div" disablePadding>
          {item.children?.map(child => (
            <MenuItemComponent 
              key={child.path}
              item={child}
              isNested
              onNavigate={onNavigate}
            />
          ))}
        </List>
      </Collapse>
    </React.Fragment>
  );
});

const Layout: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const location = useLocation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));
  
  const { user } = useSelector((state: RootState) => state.auth);
  const { label, text } = useInterface();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
  const [openSubmenu, setOpenSubmenu] = useState<string | null>(null);
  const userRole = user?.role || '';
  const adminDesktop = userRole === 'admin' && !isMobile;
  const [adminCollapsed, setAdminCollapsed] = useState(() => {
    try { return window.localStorage.getItem('rehabman.admin-sidebar-collapsed') === '1'; } catch { return false; }
  });
  const toggleAdminCollapsed = useCallback(() => {
    setAdminCollapsed(prev => {
      const next = !prev;
      try { window.localStorage.setItem('rehabman.admin-sidebar-collapsed', next ? '1' : '0'); } catch { /* Optional. */ }
      return next;
    });
  }, []);
  const isAdminMini = adminDesktop && adminCollapsed;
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
  const temporaryMenu = isMobile || Boolean(workspaceRole);
  const drawerWidth = adminDesktop ? (adminCollapsed ? 72 : 232) : DRAWER_WIDTH;
  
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
  const [searchQuery, setSearchQuery] = useState('');
  const [recentOpen, setRecentOpen] = useState(false);

  const { visibleBaseMenuItems, filteredRoleMenuItems, navigationLinks } = useMemo(() => {
    const visible = (item: MenuItem) => !item.roles || item.roles.includes(userRole);
    const withVisibleChildren = (item: MenuItem) => ({ ...item, children: item.children?.filter(visible) });
    const base = BASE_MENU_ITEMS.filter(visible).map(withVisibleChildren).map(item =>
      item.path === '/app/dashboard' ? { ...item, path: getRoleHomePath(userRole), exact: true } : item);
    const role = ROLE_MENU_ITEMS.filter(visible).map(withVisibleChildren);
    return { visibleBaseMenuItems: base, filteredRoleMenuItems: role,
      navigationLinks: [...base, ...role].flatMap(item => item.children ?? [item]) };
  }, [userRole]);
  const recentPages = recentPaths.map(path => navigationLinks.find(item => item.path === path))
    .filter((item): item is MenuItem => Boolean(item));
  const roleHome = getRoleHomePath(userRole);
  const activeNavigation = navigationLinks.reduce<MenuItem | undefined>((best, item) => {
    if (item.path === roleHome) return best;
    const matches = location.pathname === item.path || location.pathname.startsWith(item.path + '/');
    return matches && (!best || item.path.length > best.path.length) ? item : best;
  }, undefined);
  const returnTo = (location.state as { returnTo?: unknown } | null)?.returnTo;
  const parentPath = activeNavigation?.path;
  const parentDestination = parentPath && typeof returnTo === 'string' && returnTo.startsWith(parentPath + '?')
    ? returnTo : parentPath;

  useEffect(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem('openMenus') || 'null');
      if (typeof stored === 'string') setOpenSubmenu(stored);
    } catch { /* Navigation works with storage disabled. */ }
  }, []);

  useEffect(() => {
    const groups = [...visibleBaseMenuItems, ...filteredRoleMenuItems];
    const group = groups.find(item => item.children?.some(child =>
      location.pathname === child.path || location.pathname.startsWith(child.path + '/')));
    const groupId = group?.path.split('/').pop();
    if (groupId) setOpenSubmenu(groupId);
  }, [filteredRoleMenuItems, location.pathname, visibleBaseMenuItems]);

  useEffect(() => {
    const path = location.pathname;
    if (!navigationLinks.some(item => item.path === path)) return;
    setRecentPaths(current => current[0] === path ? current : [path, ...current.filter(item => item !== path)].slice(0, 5));
  }, [location.pathname, navigationLinks]);

  useEffect(() => {
    if (!recentPaths.length) return;
    try { localStorage.setItem('recentPages', JSON.stringify(recentPaths)); } catch { /* Optional cache. */ }
  }, [recentPaths]);

  const handleDrawerToggle = () => {
    setSidebarOpen(open => !open);
  };
  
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
  
  const handleNavigate = useCallback((path: string) => {
    navigate(path);
    setSearchQuery('');
    setSidebarOpen(false);
  }, [navigate]);
  
  const handleSubmenuToggle = useCallback((menuId: string) => {
    const newOpenSubmenu = openSubmenu === menuId ? null : menuId;
    setOpenSubmenu(newOpenSubmenu);
    try { localStorage.setItem('openMenus', JSON.stringify(newOpenSubmenu)); } catch { /* Optional cache. */ }
  }, [openSubmenu]);
  
  // 新增：搜索菜单处理
  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(event.target.value);
  };
  
  const query = searchQuery.trim().toLowerCase();
  const searchResults = query ? navigationLinks.filter(item =>
    item.name.toLowerCase().includes(query) || label(item.name).toLowerCase().includes(query)) : [];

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
      label: '健康管理师'
    }
  };
  
  // 获取当前用户角色配置
  const currentRoleConfig = userRole ? roleConfig[userRole as keyof typeof roleConfig] : null;
  
  // 优化：当菜单项渲染数量较多时，采用懒加载
  const renderMenuItems = useCallback((items: MenuItem[]) => {
    return items.map(item => {
      if (item.children) {
        const isSubmenuOpen = openSubmenu === item.path.split('/').pop();
        
        return (
          <SubmenuItemComponent
            key={item.path}
            item={item}
            isOpen={!!isSubmenuOpen}
            onToggle={() => handleSubmenuToggle(item.path.split('/').pop() || '')}
            onNavigate={handleNavigate}
          />
        );
      }
      
      return (
        <MenuItemComponent
          key={item.path}
          item={item}
          onNavigate={handleNavigate}
        />
      );
    });
  }, [openSubmenu, handleSubmenuToggle, handleNavigate]);
  
  // 抽屉内容
  const drawerContent = (
    <>
      {temporaryMenu ? (
        <Box sx={{
          px: 2, py: 1.5, display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          borderBottom: `1px solid ${theme.palette.divider}`,
        }}>
          <BrandLockup component="h1" />
          <IconButton onClick={() => setSidebarOpen(false)} size="small" aria-label={text('关闭菜单', 'Close menu')}>
            <ChevronLeftIcon />
          </IconButton>
        </Box>
      ) : <Toolbar />}

      {!isAdminMini && (
        <Box sx={{ mb: 1, px: 2, pt: 1.5 }}>
          <TextField
            fullWidth
            placeholder={text('搜索菜单…', 'Search menu…')}
            size="small"
            type="search"
            variant="outlined"
            value={searchQuery}
            onChange={handleSearchChange}
            inputProps={{ 'aria-label': text('搜索菜单', 'Search menu') }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setSearchQuery('');
              }
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && searchResults.length === 1) {
                event.preventDefault();
                handleNavigate(searchResults[0].path);
              }
            }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            }}
            sx={{
              '& .MuiOutlinedInput-root': {
                borderRadius: 2,
              }
            }}
          />
        </Box>
      )}
      <Box sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto' }}>
        {query ? (
          <List component="nav" aria-label={text('菜单搜索结果', 'Menu search results')} dense>
            {searchResults.map(item => <MenuItemComponent key={item.path} item={item} onNavigate={handleNavigate} />)}
            {!searchResults.length && <ListItem role="status">{text('无匹配结果', 'No matching results')}</ListItem>}
          </List>
        ) : (
          <>
            <List component="nav" aria-label={text('主导航', 'Main navigation')} sx={{ py: 1 }}>
              {renderMenuItems(visibleBaseMenuItems.filter(item => item.path === roleHome))}
              {renderMenuItems(filteredRoleMenuItems)}
              {renderMenuItems(visibleBaseMenuItems.filter(item => item.path !== roleHome))}
            </List>
            {recentPages.length > 0 && <>
              <Divider />
              <ListItemButton onClick={() => setRecentOpen(open => !open)} aria-expanded={recentOpen}>
                <ListItemIcon><HistoryIcon fontSize="small" /></ListItemIcon>
                <ListItemText primary={text('最近访问', 'Recently visited')} />
                {recentOpen ? <ExpandLess /> : <ExpandMore />}
              </ListItemButton>
              <Collapse in={recentOpen} timeout="auto" unmountOnExit>
                <List dense>
                  {recentPages.map(page => <MenuItemComponent key={page.path} item={page} isNested onNavigate={handleNavigate} />)}
                </List>
              </Collapse>
            </>}
          </>
        )}
      </Box>
      
      <Divider sx={{ mt: 'auto' }} />
      {adminDesktop && (
        <List sx={{ py: 0 }}>
          <ListItem disablePadding>
            <ListItemButton onClick={toggleAdminCollapsed} aria-label={isAdminMini ? text('展开侧栏', 'Expand sidebar') : text('收起侧栏', 'Collapse sidebar')}>
              <ListItemIcon>{isAdminMini ? <ChevronRightIcon /> : <ChevronLeftIcon />}</ListItemIcon>
              <ListItemText primary={text('收起菜单', 'Collapse')} />
            </ListItemButton>
          </ListItem>
        </List>
      )}
      <List sx={{ py: 0 }}>
        <ListItem disablePadding>
          <ListItemButton
            selected={location.pathname === '/app/profile'}
            onClick={() => handleNavigate('/app/profile')}
            sx={{
              '&.Mui-selected': {
                backgroundColor: alpha(theme.palette.primary.main, 0.1),
                '&:hover': {
                  backgroundColor: alpha(theme.palette.primary.main, 0.2),
                }
              }
            }}
          >
            <ListItemIcon sx={{ color: location.pathname === '/app/profile' ? 'primary.main' : 'inherit' }}>
              <PersonIcon />
            </ListItemIcon>
            <ListItemText primary={label('个人资料')} />
          </ListItemButton>
        </ListItem>
        {userRole !== 'admin' && (
          <ListItem disablePadding>
            <ListItemButton
              onClick={() => handleNavigate('/app/settings')}
              selected={location.pathname === '/app/settings'}
              sx={{
                '&.Mui-selected': {
                  backgroundColor: alpha(theme.palette.primary.main, 0.1),
                  '&:hover': {
                    backgroundColor: alpha(theme.palette.primary.main, 0.2),
                  }
                }
              }}
            >
              <ListItemIcon sx={{ color: location.pathname === '/app/settings' ? 'primary.main' : 'inherit' }}>
                <SettingsIcon />
              </ListItemIcon>
              <ListItemText primary={label('系统设置')} />
            </ListItemButton>
          </ListItem>
        )}
      </List>
    </>
  );
  
  return (
    <Box ref={shell} sx={{ display: 'flex', minHeight: '100vh', bgcolor: 'background.default' }}>
      <AppBar 
        position="fixed" 
        elevation={0}
        sx={{ 
          zIndex: temporaryMenu ? theme.zIndex.appBar : theme.zIndex.drawer + 1,
          borderBottom: `1px solid ${theme.palette.divider}`,
          backgroundColor: 'background.paper',
          color: 'text.primary',
          transition: theme.transitions.create(['width', 'margin'], {
            easing: theme.transitions.easing.sharp,
            duration: theme.transitions.duration.leavingScreen,
          }),
        }}
      >
        <Toolbar sx={{ flexWrap:"wrap", rowGap:0.5, py:0.5, containerType:"inline-size", "& .MuiIconButton-root svg":{fontSize:24} }}>
          <IconButton
            color="inherit"
            aria-label={text('打开菜单', 'Open menu')}
            aria-expanded={temporaryMenu ? sidebarOpen : undefined}
            edge="start"
            onClick={handleDrawerToggle}
            sx={{ 
              display: temporaryMenu ? 'inline-flex' : 'none',
              mr: 2,
              ...(currentRoleConfig && {
                color: theme.palette.primary.main
              })
            }}
          >
            <MenuIcon />
          </IconButton>
          
          <Box sx={{ display: { xs: 'none', sm: 'block' } }}>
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
            <MenuItem onClick={() => { handleMenuClose(); navigate('/app/profile'); }}>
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
      
      <Drawer
        variant={temporaryMenu ? 'temporary' : 'permanent'}
        open={temporaryMenu ? sidebarOpen : true}
        onClose={temporaryMenu ? () => setSidebarOpen(false) : undefined}
        sx={{
          width: drawerWidth,
          flexShrink: 0,
          '& .MuiDrawer-paper': {
            width: drawerWidth,
            boxSizing: 'border-box',
            border: 'none',
            boxShadow: isMobile ? '0px 4px 20px rgba(0,0,0,0.05)' : 'none',
            bgcolor: 'background.paper',
            display: 'flex',
            flexDirection: 'column',
            ...(currentRoleConfig && {
              borderRight: `3px solid ${alpha(theme.palette.primary.main, 0.2)}`
            }),
            ...(adminDesktop && {
              bgcolor: 'var(--rehab-nav-surface)', color: 'var(--rehab-nav-text)', borderRight: 0,
              '& .MuiListItemIcon-root': { color: 'inherit', minWidth: 34 },
              '& .MuiListItemButton-root': { minHeight: 38 },
              '& .MuiListItemButton-root:hover, & .MuiListItemButton-root.Mui-focusVisible': { bgcolor: 'var(--rehab-nav-line)' },
              '& .MuiListItemButton-root.Mui-selected': { bgcolor: 'var(--rehab-nav-bg)', color: 'var(--rehab-nav-ink)', boxShadow: 'inset 3px 0 var(--rehab-nav-ink)' },
              '& .MuiDivider-root': { borderColor: 'var(--rehab-nav-line)' },
              '& .MuiOutlinedInput-root': { bgcolor: 'background.paper', color: 'text.primary' },
              '& .MuiInputAdornment-root': { color: 'text.secondary' },
              ...(isAdminMini && {
                '& .MuiListItemButton-root': { justifyContent: 'center', px: 1.5 },
                '& .MuiListItemIcon-root': { minWidth: 0, justifyContent: 'center' },
                '& .MuiListItemText-root, & .MuiChip-root': { display: 'none' },
                '& .MuiCollapse-root': { display: 'none' },
                '& .MuiListItemButton-root > svg:last-child': { display: 'none' },
              }),
            })
          },
        }}
        // 为抽屉添加过渡动画
        transitionDuration={{
          enter: theme.transitions.duration.enteringScreen,
          exit: theme.transitions.duration.leavingScreen
        }}
      >
        {drawerContent}
      </Drawer>
      
      <Box
        component="main"
        sx={{
          flexGrow: 1,
          px: { xs: 2, md: 3 },
          backgroundImage: `url("${contours}"), linear-gradient(to bottom, ${alpha(theme.palette.primary.main, .05)}, transparent)`,
          backgroundPosition:'right var(--top-bar, 64px), top left',
          backgroundSize:'min(55%, 620px) auto, 100% 22rem',
          backgroundRepeat:'no-repeat',
          '@media print, (forced-colors: active)': { backgroundImage:'none' },
          pt:'calc(var(--top-bar, 64px) + 16px)',
          // Keep the last control above the fixed workspace tabs at every mobile width.
          pb: 'calc(var(--bottom-bar, 0px) + 24px)',
          width: temporaryMenu ? '100%' : `calc(100% - ${drawerWidth}px)`,
          minWidth: 0,
          maxWidth: '100%',
          transition: theme.transitions.create(['width', 'margin'], {
            easing: theme.transitions.easing.sharp,
            duration: theme.transitions.duration.enteringScreen,
          }),
        }}
      >
        {userRole === 'admin' && !isMobile && <AdminWorkspaceTabs key={user?.id} home={roleHome} active={activeNavigation} />}
        {(userRole !== 'admin' || isMobile) && activeNavigation && !(Boolean(currentTab) && location.pathname === activeNavigation.path) && (
          <Breadcrumbs aria-label={text('当前位置', 'Current location')} sx={{ mb: 2, minWidth: 0 }}
            separator="›">
            <MuiLink component={Link} to={roleHome} underline="hover" color="text.secondary" variant="body2">
              {text('工作台', 'Workspace')}
            </MuiLink>
            {location.pathname === activeNavigation.path
              ? <Typography variant="body2" color="text.primary" aria-current="page">{label(activeNavigation.name)}</Typography>
              : <MuiLink component={Link} to={parentDestination || activeNavigation.path} underline="hover" color="text.secondary" variant="body2">
                {label(activeNavigation.name)}
              </MuiLink>}
          </Breadcrumbs>
        )}
        <Outlet />
      </Box>
      {workspaceRole && isMobile && <RoleWorkspaceNavigation role={workspaceRole} mobile />}
    </Box>
  );
};

export default Layout;
