import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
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
  Paper,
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
  InfoOutlined as InfoOutlinedIcon,
  Star as StarIcon,
  History as HistoryIcon,
  Settings as SettingsIcon,
  Accessibility as AccessibilityIcon,
  DirectionsRun as DirectionsRunIcon,
  Favorite as FavoriteIcon,
  Schedule as ScheduleIcon,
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
    <Box component={component} sx={{ display: 'flex', alignItems: 'center', gap: 1.25, m: 0, minWidth: 0, color: '#172033', font: 'inherit' }}>
      <Box sx={{
        width: 32, height: 32, borderRadius: '10px', flex: '0 0 32px', display: 'grid', placeItems: 'center',
        color: 'primary.dark', bgcolor: alpha(theme.palette.primary.main, 0.12),
      }}>
        <MonitorHeartIcon aria-hidden sx={{ fontSize: 20 }} />
      </Box>
      <Typography noWrap sx={{ fontWeight: 700, fontSize: 15, letterSpacing: '-0.2px', color: '#172033' }}>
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
              height: 20, 
              fontSize: '0.625rem',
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
              sx={{ ml: 1, height: 20, fontSize: '0.625rem' }}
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
  const [isSearching, setIsSearching] = useState(false);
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
  
  const handleNavigate = (path: string) => {
    navigate(path);
    setSidebarOpen(false);
  };
  
  const handleSubmenuToggle = (menuId: string) => {
    const newOpenSubmenu = openSubmenu === menuId ? null : menuId;
    setOpenSubmenu(newOpenSubmenu);
    try { localStorage.setItem('openMenus', JSON.stringify(newOpenSubmenu)); } catch { /* Optional cache. */ }
  };
  
  // 新增：搜索菜单处理
  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(event.target.value);
    setIsSearching(true);
  };
  
  const query = searchQuery.trim().toLowerCase();
  const searchResults = query ? navigationLinks.filter(item =>
    item.name.toLowerCase().includes(query) || label(item.name).toLowerCase().includes(query)).slice(0, 5) : [];

  // 新增：角色个性化配置
  const roleConfig = {
    admin: {
      color: theme.palette.error.main,
      icon: <AdminIcon />,
      label: '系统管理员'
    },
    doctor: {
      color: theme.palette.primary.main,
      icon: <DoctorIcon />,
      label: '医生'
    },
    patient: {
      color: theme.palette.success.main,
      icon: <PatientIcon />,
      label: '患者'
    },
    health_manager: {
      color: theme.palette.warning.main,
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
  
  // 优化菜单滚动性能
  const drawerContentRef = useRef<HTMLDivElement>(null);
  
  // 优化：使用ResizeObserver监听窗口尺寸变化
  useEffect(() => {
    function updateDrawerScroll() {
      if (drawerContentRef.current) {
        const content = drawerContentRef.current;
        content.style.maxHeight = `${window.innerHeight - 200}px`;
      }
    }
    
    // 初始更新
    updateDrawerScroll();
    
    // 创建ResizeObserver
    if (typeof ResizeObserver !== 'undefined') {
      const resizeObserver = new ResizeObserver(() => {
        updateDrawerScroll();
      });
      
      if (drawerContentRef.current) {
        resizeObserver.observe(drawerContentRef.current);
      }
      
      return () => {
        resizeObserver.disconnect();
      };
    } else {
      // 降级处理：使用传统resize事件
      window.addEventListener('resize', updateDrawerScroll);
      return () => {
        window.removeEventListener('resize', updateDrawerScroll);
      };
    }
  }, [drawerContentRef]);
  
  // 抽屉内容
  const drawerContent = (
    <>
      {isMobile ? (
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

      <Box sx={{ mb: 1, px: 2, pt: 1.5, position: 'relative' }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setIsSearching(false);
        }}>
        <TextField
          fullWidth
          placeholder={text('搜索菜单…', 'Search menu…')}
          size="small"
          variant="outlined"
          value={searchQuery}
          onChange={handleSearchChange}
          onFocus={() => setIsSearching(true)}
          inputProps={{ 'aria-label': text('搜索菜单', 'Search menu') }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setSearchQuery('');
              setIsSearching(false);
            }
            if (event.key === 'Enter' && searchResults.length === 1) {
              event.preventDefault();
              handleNavigate(searchResults[0].path);
              setSearchQuery('');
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
        
        {isSearching && searchQuery && (
          <Paper 
            elevation={3} 
            sx={{ 
              position: 'absolute', 
              width: 'calc(100% - 32px)', 
              mt: 0.5, 
              zIndex: 1100,
              maxHeight: 300,
              overflow: 'auto'
            }}
          >
            <List dense>
              {searchResults.map(item => (
                <ListItem key={item.path} disablePadding>
                  <ListItemButton 
                    onClick={() => {
                      handleNavigate(item.path);
                      setSearchQuery('');
                    }}
                    sx={{ py: 1 }}
                  >
                    <ListItemIcon sx={{ minWidth: 36 }}>
                      {item.icon}
                    </ListItemIcon>
                    <ListItemText 
                      primary={label(item.name)}
                      primaryTypographyProps={{ fontSize: '0.875rem' }}
                    />
                  </ListItemButton>
                </ListItem>
              ))}
              {searchResults.length === 0 && (
                <ListItem sx={{ py: 1 }}>
                  <ListItemText 
                    primary={text('无匹配结果', 'No matching results')}
                    primaryTypographyProps={{ 
                      fontSize: '0.875rem',
                      fontStyle: 'italic',
                      color: 'text.secondary',
                      textAlign: 'center'
                    }}
                  />
                </ListItem>
              )}
            </List>
          </Paper>
        )}
      </Box>
      
      {/* 最近访问 */}
      {recentPages.length > 0 && (
        <Box sx={{ mb: 2 }}>
          <ListItemButton
            onClick={() => setRecentOpen(open => !open)}
            aria-expanded={recentOpen}
            sx={{ py: 0.75, minHeight: 36 }}
          >
            <ListItemText
              primary={text('最近访问', 'Recently visited')}
              primaryTypographyProps={{
                variant: 'caption',
                color: 'text.secondary',
                fontWeight: 'medium',
                textTransform: 'uppercase',
                letterSpacing: '0.5px',
              }}
            />
            {recentOpen ? <ExpandLess fontSize="small" /> : <ExpandMore fontSize="small" />}
          </ListItemButton>
          <Collapse in={recentOpen} timeout="auto" unmountOnExit>
          <List dense>
            {recentPages.map(page => (
              <ListItem key={page.path} disablePadding>
                <ListItemButton 
                  onClick={() => handleNavigate(page.path)}
                  selected={location.pathname === page.path}
                  sx={{ 
                    pl: 3,
                    minHeight: 42,
                    '&.Mui-selected': {
                      backgroundColor: alpha(theme.palette.primary.main, 0.1),
                    }
                  }}
                >
                  <ListItemIcon sx={{ 
                    minWidth: 36,
                    color: location.pathname === page.path ? 'primary.main' : 'inherit' 
                  }}>
                    <HistoryIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText 
                    primary={label(page.name)}
                    primaryTypographyProps={{ 
                      fontSize: '0.8125rem',
                      fontWeight: location.pathname === page.path ? 'medium' : 'normal'
                    }}
                  />
                </ListItemButton>
              </ListItem>
            ))}
          </List>
          </Collapse>
          <Divider sx={{ mx: 2, my: 1 }} />
        </Box>
      )}
      
      <Box 
        ref={drawerContentRef}
        sx={{ 
          overflowY: 'auto',
          overflowX: 'hidden',
          flexGrow: 1,
          // 采用硬件加速，优化滚动性能
          WebkitOverflowScrolling: 'touch',
          '&::-webkit-scrollbar': {
            width: 6,
          },
          '&::-webkit-scrollbar-thumb': {
            backgroundColor: alpha(theme.palette.text.secondary, 0.2),
            borderRadius: 3,
          }
        }}
      >
        <List component="nav" aria-label={text('主导航', 'Main navigation')} sx={{ py: 1 }}>
          {renderMenuItems(visibleBaseMenuItems)}
        
          {filteredRoleMenuItems.length > 0 && (
            <>
              <Divider sx={{ mx: 2, my: 1.5 }} />
              <ListItem sx={{ mt: 1, mb: 0.5 }}>
                 <ListItemText
                   primary={text('角色功能', 'Role tools')}
                   primaryTypographyProps={{
                     variant: 'caption',
                     sx: {
                       px: 1,
                       color: 'text.secondary',
                       fontWeight: 'medium',
                       textTransform: 'uppercase',
                       letterSpacing: '0.5px'
                     }
                   }}
                 />
              </ListItem>
              {renderMenuItems(filteredRoleMenuItems)}
            </>
          )}
        </List>
      </Box>
      
      <Divider sx={{ mt: 'auto' }} />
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
      </List>
    </>
  );
  
  return (
    <Box sx={{ display: 'flex', minHeight: '100vh', bgcolor: 'background.default' }}>
      <AppBar 
        position="fixed" 
        elevation={0}
        sx={{ 
          zIndex: { xs: theme.zIndex.appBar, md: theme.zIndex.drawer + 1 },
          borderBottom: `1px solid ${theme.palette.divider}`,
          backgroundColor: 'background.paper',
          color: 'text.primary',
          transition: theme.transitions.create(['width', 'margin'], {
            easing: theme.transitions.easing.sharp,
            duration: theme.transitions.duration.leavingScreen,
          }),
        }}
      >
        <Toolbar>
          <IconButton
            color="inherit"
            aria-label={text('打开菜单', 'Open menu')}
            aria-expanded={isMobile ? sidebarOpen : undefined}
            edge="start"
            onClick={handleDrawerToggle}
            sx={{ 
              display: { xs: 'inline-flex', md: 'none' },
              mr: 2,
              ...(currentRoleConfig && {
                color: currentRoleConfig.color
              })
            }}
          >
            <MenuIcon />
          </IconButton>
          
          <Box sx={{ display: { xs: 'none', sm: 'block' } }}>
            <BrandLockup />
          </Box>
          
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
                bgcolor: alpha(currentRoleConfig.color, 0.1),
                color: currentRoleConfig.color,
                borderColor: alpha(currentRoleConfig.color, 0.3),
                '& .MuiChip-icon': { color: currentRoleConfig.color },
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
                  ml: 1,
                  border: currentRoleConfig ? 
                    `1px solid ${alpha(currentRoleConfig.color, 0.5)}` : 
                    `1px solid ${theme.palette.divider}`,
                  p: 0.5
                }}
                aria-controls="account-menu"
                aria-haspopup="true"
              >
                <Avatar 
                  sx={{ 
                    width: 32, 
                    height: 32, 
                    bgcolor: currentRoleConfig ? 
                      alpha(currentRoleConfig.color, 0.8) : 
                      alpha(theme.palette.primary.main, 0.8)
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
                  color: currentRoleConfig?.color || 'text.secondary',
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
        variant={isMobile ? 'temporary' : 'permanent'}
        open={isMobile ? sidebarOpen : true}
        onClose={isMobile ? () => setSidebarOpen(false) : undefined}
        sx={{
          width: DRAWER_WIDTH,
          flexShrink: 0,
          '& .MuiDrawer-paper': {
            width: DRAWER_WIDTH,
            boxSizing: 'border-box',
            border: 'none',
            boxShadow: isMobile ? '0px 4px 20px rgba(0,0,0,0.05)' : 'none',
            bgcolor: 'background.paper',
            display: 'flex',
            flexDirection: 'column',
            ...(currentRoleConfig && {
              borderRight: `3px solid ${alpha(currentRoleConfig.color, 0.2)}`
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
          p: { xs: 2, md: 3 },
          pt: { xs: 9, md: 10 },
          width: { xs: '100%', md: `calc(100% - ${DRAWER_WIDTH}px)` },
          minWidth: 0,
          maxWidth: '100%',
          transition: theme.transitions.create(['width', 'margin'], {
            easing: theme.transitions.easing.sharp,
            duration: theme.transitions.duration.enteringScreen,
          }),
        }}
      >
        {activeNavigation && (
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
    </Box>
  );
};

export default Layout;
