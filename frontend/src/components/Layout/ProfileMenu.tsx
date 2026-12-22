import React, { useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { Box, Button, ButtonBase, Chip, InputAdornment, Paper, TextField, Typography } from '@mui/material';
import {
  FactCheckOutlined, QuizOutlined, DriveFileRenameOutline, ScienceOutlined, MedicalInformationOutlined,
  Dashboard as DashboardIcon,
  FitnessCenter as FitnessCenterIcon,
  Psychology as PsychologyIcon,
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
  Accessibility as AccessibilityIcon,
  DirectionsRun as DirectionsRunIcon,
  Favorite as FavoriteIcon,
  TrendingUp as TrendingUpIcon,
  Assignment as AssignmentIcon,
  Link as LinkIcon,
  Search as SearchIcon,
} from '@mui/icons-material';
import { menuPathFor, MenuIconKey, NAV_BASE, NAV_SECTIONS, ResolvedNavItem, getRoleHomePath, resolveNavEntry } from '../../config/appRoutes';
import { useInterface } from '../../interface/InterfaceProvider';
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

const distinctIcons: Record<string, React.ReactElement> = {
  [menuPathFor('patient.todos')]: <FactCheckOutlined />,
  [menuPathFor('patient.questionnaires')]: <QuizOutlined />,
  [menuPathFor('patient.documents')]: <DriveFileRenameOutline />,
  [menuPathFor('doctor.documents')]: <DriveFileRenameOutline />,
  [menuPathFor('patient.clinical')]: <MedicalInformationOutlined />,
  [menuPathFor('research-tasks')]: <ScienceOutlined />,
};

const iconFor = (item: ResolvedNavItem) => distinctIcons[item.path] ?? MENU_ICONS[item.icon];

export function roleMenu(role: string) {
  const visible = (item: ResolvedNavItem) => !item.roles || item.roles.includes(role);
  const entries = [...NAV_SECTIONS, ...NAV_BASE].map(resolveNavEntry).filter(visible);
  const groups = entries.filter(item => item.children).map(item => ({
    name: item.name, items: item.children!.filter(visible),
  })).filter(group => group.items.length);
  const common = entries.filter(item => !item.children).map(item =>
    item.path === '/app/dashboard' ? { ...item, path: getRoleHomePath(role) } : item);
  if (role !== 'admin') common.push({ name:'个人设置', path:'/app/settings', icon:'tune' });
  return { common, groups, navigationLinks: [...common, ...groups.flatMap(group => group.items)] };
}


export default function ProfileMenu({ role }: { role: string }) {
  const { label, text } = useInterface();
  const { common, groups, navigationLinks } = React.useMemo(() => roleMenu(role), [role]);
  const { recentPaths = [] } = useOutletContext<{ recentPaths?: string[] } | null>() ?? {};
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const recent = recentPaths.flatMap(path => navigationLinks.filter(item => item.path === path && !common.includes(item)));
  const matches = (name: string) => [label(name), name].some(value => value.toLowerCase().includes(query));
  const results = [...common.filter(item => matches(item.name)), ...groups.flatMap(group =>
    matches(group.name) ? group.items : group.items.filter(item => matches(item.name)))];
  const tiles = (items: ResolvedNavItem[]) => (
    <Box sx={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(min(100%, 5.15rem), 1fr))',
      columnGap:0.25, rowGap:1, '@media (min-width:600px)':{ gridTemplateColumns:'repeat(auto-fill,minmax(7.5rem,1fr))' } }}>
      {items.map(item => (
        <ButtonBase key={item.path} component={Link} to={item.path} sx={{
          flexDirection:'column', gap:1, px:0.5, py:1, borderRadius:2, justifyContent:'flex-start',
          fontSize:'0.875rem', lineHeight:1.4, overflowWrap:'anywhere', textAlign:'center', textWrap:'balance',
          '&:hover':{ bgcolor:'action.hover' }, '&:focus-visible':{ outline:'2px solid', outlineColor:'primary.main' },
        }}>
          <Box sx={{ display:'grid', placeItems:'center', width:44, height:44, borderRadius:3,
            color:'primary.main', bgcolor:'action.selected' }}>{iconFor(item)}</Box>
          {label(item.name)}
          {item.chip && <Chip size="small" color={item.chip.color} label={label(item.chip.text)} />}
        </ButtonBase>
      ))}
    </Box>
  );

  return <Paper component="nav" aria-label={query ? text('菜单搜索结果','Menu search results') : text('全部功能','All tools')}
    sx={{ p:{ xs:1.5, sm:3 }, my:2 }}>
    <Box sx={{ display:'flex', alignItems:'center', justifyContent:'space-between', flexWrap:'wrap', gap:1 }}>
      <Typography variant="h6" component="h2">{text('全部功能','All tools')}</Typography>
      <TextField type="search" size="small" placeholder={text('搜索菜单','Search menu')}
        sx={{ width:{ xs:'100%', sm:300 } }} value={search} onChange={event => setSearch(event.target.value)}
        onKeyDown={event => { if (event.key === 'Escape') setSearch(''); }}
        inputProps={{ 'aria-label':text('搜索菜单','Search menu') }}
        InputProps={{ startAdornment:<InputAdornment position="start"><SearchIcon /></InputAdornment> }} />
    </Box>
    {query ? <Box sx={{ mt:2 }}>
      {results.length ? tiles(results) : <Typography role="status">{text('没有匹配的功能','No matching tools')}</Typography>}
      <Button onClick={() => setSearch('')}>{text('清除搜索','Clear search')}</Button>
    </Box> : <>
      {recent.length > 0 && <Box sx={{ display:'flex', alignItems:'center', gap:1, flexWrap:'wrap', mt:1.5 }}>
        <Typography variant="body2" color="text.secondary">{text('最近访问','Recent')}</Typography>
        {recent.map(item => <Chip key={item.path} component={Link} to={item.path} clickable
          icon={iconFor(item)} label={label(item.name)} />)}
      </Box>}
      {[...groups, {name:text('常用入口','Shortcuts'), items:common}].map(group => (
        <Box component="section" key={group.name} sx={{ mt:2, pt:2, borderTop:1, borderColor:'divider' }}>
          <Typography variant="subtitle1" component="h3" fontWeight={700} mb={1}>{label(group.name)}</Typography>
          {tiles(group.items)}
        </Box>
      ))}
    </>}
  </Paper>;
}
