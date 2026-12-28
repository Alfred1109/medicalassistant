import Discover from '../../pages/Patient/Discover';
import { FeatureIcon } from '../common/FeatureIcon';
import React, { useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { Box, Button, ButtonBase, Chip, InputAdornment, Paper, TextField, Typography } from '@mui/material';
import {
  SupportAgentOutlined, SearchOffOutlined,
  QuizOutlined, DriveFileRenameOutline, ScienceOutlined, MedicalInformationOutlined,
  PsychologyOutlined as PsychologyIcon,
  AdminPanelSettingsOutlined as AdminIcon,
  LocalHospitalOutlined as DoctorIcon,
  HealthAndSafetyOutlined as HealthManagerIcon,
  HomeOutlined as HomeIcon,
  BusinessOutlined as BusinessIcon,
  QueryStatsOutlined as QueryStatsIcon,
  TimelineOutlined as TimelineIcon,
  TuneOutlined as TuneIcon,
  LabelOutlined as LabelIcon,
  DevicesOutlined as DevicesIcon,
  InsightsOutlined as InsightsIcon,
  StarOutlined as StarIcon,
  HistoryOutlined as HistoryIcon,
  AccessibilityOutlined as AccessibilityIcon,
  DirectionsRunOutlined as DirectionsRunIcon,
  FavoriteOutlined as FavoriteIcon,
  TrendingUpOutlined as TrendingUpIcon,

  AssignmentOutlined as AssignmentIcon,
  LinkOutlined as LinkIcon,
  SearchOutlined as SearchIcon,
} from '@mui/icons-material';
import {
  Folder as FolderIcon, Monitor as MonitorHeartIcon, Report as DescriptionIcon, Chart as AssessmentIcon,
  Discover as DashboardIcon, Discover as AppsOutlined, Profile as PatientIcon, Contact as ChatIcon,
  Assistant as SmartToyOutlined, Rehab as FitnessCenterIcon, Calendar as EventNoteIcon,
  Book as MenuBookIcon, Tasks as FactCheckOutlined, Bell as NotificationsOutlined,
} from '../common/LineIcons';
import { CLINICAL_SECTIONS, menuPathFor, MenuIconKey, NAV_BASE, NAV_SECTIONS, ResolvedNavItem, getRoleHomePath, resolveNavEntry } from '../../config/appRoutes';
import { useInterface } from '../../interface/InterfaceProvider';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { useToolJourney } from './useToolJourney';
import { WorkspaceHistory } from './useWorkspaceHistory';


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
  [menuPathFor('agents')]: <SmartToyOutlined />,
  [menuPathFor('patient.assistant')]: <SmartToyOutlined />,
  [menuPathFor('patient.contact-doctor')]: <SupportAgentOutlined />,
  [menuPathFor('patient.todos')]: <FactCheckOutlined />,
  [menuPathFor('notifications')]: <NotificationsOutlined />,
  [menuPathFor('patient.questionnaires')]: <QuizOutlined />,
  [menuPathFor('patient.documents')]: <DriveFileRenameOutline />,
  [menuPathFor('doctor.documents')]: <DriveFileRenameOutline />,
  [menuPathFor('patient.clinical')]: <MedicalInformationOutlined />,
  [menuPathFor('report-schedules')]: <EventNoteIcon />,
  [menuPathFor('research-tasks')]: <ScienceOutlined />,
};

// Colour reinforces the destination; names and pictograms remain the primary cue.
export function toolTone(item: ResolvedNavItem) {
  const path = item.path.replace(/^\/app\/(health-manager|doctor|patient)\//, '');
  if (/assistant|agents/.test(path)) return 'lavender';
  if (/plan|exercise|training/.test(path)) return 'sage';
  if (/diet|meal|nutrition|education|knowledge/.test(path)) return 'butter';
  if (/assessment|questionnaire|document|todo/.test(path)) return 'accent';
  if (/health|device|record/.test(path)) return 'sage';
  if (/statistics|progress|clinical|icf|report/.test(path)) return 'chart';
  if (/contact|communication|follow|patient[s]?$/.test(path)) return 'mist';
  return 'muted';
}
export const iconFor = (item: ResolvedNavItem) => distinctIcons[item.path] ?? MENU_ICONS[item.icon];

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
  const actor = useSelector((state:RootState) => state.auth.user);
  return actor?.role === role ? <ToolDirectory key={role + ':' + actor.id} actor={actor} /> : null;
}

function ToolDirectory({actor}:{actor:{id:string; role:string}}) {
  const { role } = actor;
  const staff = role === 'doctor' || role === 'health_manager';
  const { shortcuts, flow, pending, applications } = useToolJourney(role);
  const { label, text } = useInterface();
  const { common, groups, navigationLinks } = React.useMemo(() => roleMenu(role), [role]);
  const { recentPaths = [] } = useOutletContext<{ recentPaths?: string[] } | null>() ?? {};
  const visit = React.useContext(WorkspaceHistory)?.current;
  const [search, setSearch] = useState(visit?.toolSearch ?? '');
  React.useLayoutEffect(() => {
    if (visit) visit.toolSearch = search;
  }, [search, visit]);
  const query = search.trim().toLowerCase();
  const recent = recentPaths.flatMap(path => navigationLinks.filter(item => item.path === path && !common.includes(item)));
  const aliases: Record<string, string> = {
    '健康档案':staff ? '档案' : '我的健康 档案 康复历程 时间线', '入组资料':staff ? '入组 填写资料' : '病历 入组 填写资料', '健康教育':'宣教材料 健康课堂 课程', '我的设备':'设备绑定', '患者工作区':'患者操作台', '康复计划':'康复方案', '康复方案':'康复计划', '智能问答':'AI 助手',
    '康复助手':'智能助手', '待办中心':'全部待办 补交 补充材料', '医患沟通':'消息 联系医护', '任务中心':'全部任务 待办', '训练核验':'训练审核 待核验 核验训练', '首页':staff ? '工作台' : '',
    'ICF 评估':'ICF评估 功能评估', '患者列表':'患者目录', '检验报告':'检查报告 化验单', '逾期跟进':'逾期随访',
    '数据统计':staff ? '我的工作 工作统计' : '', '定时报表':'我的报表', '病历录入与查阅':'病例 就诊记录',
    '开始训练':'打卡 运动 记录训练 提交训练 拍视频', '执行记录':'训练记录 历史记录', '饮食记录':'食物 营养 记录饮食',
    '康复评估':'复评 初评 评估报告', '康复报告':'进展报告 训练结果 训练进度 疗效',
    '患者与问卷来源':'导入人员 人员导入 导入患者 关联账号 授权 分配角色 来源项目 工作人员',
    '权限审计':'权限变更', '康复计划管理':'康复方案', '随访管理':'回访',
  };
  const matches = (name: string) => [label(name), name, aliases[name] ?? ''].some(value => value.toLowerCase().includes(query));
  const results = [...shortcuts.filter(item => matches(item.name)), ...common.filter(item => matches(item.name)), ...groups.flatMap(group =>
    [label(group.name),group.name].some(title => title.toLowerCase() === query) ? group.items : group.items.filter(item => matches(item.name)))];
  if (role === 'patient') return <Discover search={search} change={setSearch} results={results} />;
  const sections = staff ? CLINICAL_SECTIONS[role].discover.map(group => {
    const resolved = resolveNavEntry(group);
    return {name:resolved.name, items:resolved.children!};
  }) : [...groups, {name:text('常用入口','Shortcuts'), items:common}];
  const tiles = (items: ResolvedNavItem[]) => (
    <Box sx={{ display:'grid', gridTemplateColumns:'repeat(auto-fill,minmax(min(100%,6.15rem),1fr))',
      columnGap:0.25, rowGap:1,
      // Resource groups share column anchors. Large text can reflow to fewer columns.
      '@container directory (max-width: 25rem)': {gridTemplateColumns:staff ? (items.length === 2 ? 'repeat(2,minmax(0,1fr))' : 'repeat(3,minmax(0,1fr))') : 'repeat(4,minmax(0,1fr))'},
      '@container directory (max-width: 20rem)': {gridTemplateColumns:staff && items.length === 3 ? 'repeat(3,minmax(0,1fr))' : 'repeat(2,minmax(0,1fr))'},
      ...(staff && {'@container directory (max-width: 15rem)':{gridTemplateColumns:'repeat(2,minmax(0,1fr))'}}),
      '@container directory (max-width: 11rem)': {gridTemplateColumns:'minmax(0,1fr)'},
    }}>
      {items.map(item => (
        <ButtonBase key={item.path} component={Link} data-tool-tile="" to={item.path} sx={{
          flexDirection:'column', gap:1, px:0.5, py:1, borderRadius:'var(--radius-control)', justifyContent:'flex-start',
          fontSize:'0.875rem', lineHeight:1.4, overflowWrap:'anywhere', textAlign:'center', textWrap:'balance',
          '&:hover':{ bgcolor:'action.hover' }, '&:active':{ bgcolor:'action.selected' },
          '@media (prefers-reduced-motion: no-preference)': {
            '& svg':{ transition:'transform 150ms' }, '&:hover svg':{transform:'translateY(-2px)'},
            '&:active svg':{transform:'scale(.92)'},
          }, '&:focus-visible':{ outline:'2px solid', outlineColor:'primary.main' },
        }}>
          <FeatureIcon tone={toolTone(item)}>{iconFor(item)}</FeatureIcon>
          {label(item.name)}
          {item.chip && <Chip size="small" color={item.chip.color} label={label(item.chip.text)} />}
        </ButtonBase>
      ))}
    </Box>
  );

  return <Paper component="nav" aria-label={query ? text('菜单搜索结果','Menu search results') : staff ? text('发现','Discover') : text('全部功能','All tools')}
    sx={{ p:{ xs:2, md:3 }, my:staff ? 0 : 2, containerType:'inline-size', containerName:'directory' }}>
    <Box sx={{ display:'flex', alignItems:'center', justifyContent:'space-between', flexWrap:'wrap', gap:1 }}>
      <Typography variant="h6" component={role === 'admin' ? 'h2' : 'h1'} sx={{display:'flex',alignItems:'flex-start',gap:1,
        ...(staff && {display:{xs:'none', md:'flex'}}),
        '& > svg':{ fontSize:'inherit', width:'0.85em', height:'1lh' }}}><AppsOutlined color="primary" />
        {role === 'admin' ? text('管理工作台 · 全部功能','Administration · All tools') : text('发现','Discover')}</Typography>
      <TextField type="search" size="small" placeholder={text(role === 'admin' ? '搜索功能，如导入人员' : '搜索全部功能','Search tools')}
        sx={{ width:{ xs:'100%', sm:staff ? '100%' : 300, md:staff ? 400 : 300 } }} value={search} onChange={event => setSearch(event.target.value)}
        onKeyDown={event => { if (event.key === 'Escape') setSearch(''); }}
        inputProps={{ 'aria-label':text('搜索菜单','Search menu') }}
        InputProps={{ startAdornment:<InputAdornment position="start"><SearchIcon /></InputAdornment> }} />
    </Box>
    {query ? <Box sx={{ mt:2 }}>
      {results.length ? tiles(results) : <Typography role="status" sx={{display:"flex",alignItems:"center",gap:1,p:2}}><SearchOffOutlined color="action" />{text('没有匹配的功能','No matching tools')}</Typography>}
      <Button sx={{minHeight:44}} onClick={() => setSearch('')}>{text('清除搜索','Clear search')}</Button>
    </Box> : <>
      {!staff && <>
      <Box sx={{mt:2,borderRadius:'var(--radius-inset)',bgcolor:'action.hover',p:0.5}}>
        <Box sx={{display:'flex',alignItems:'center',flexWrap:'wrap',justifyContent:'space-evenly',gap:0}}>
          {flow.map(([title,path]) => <Box component="span" key={path} sx={{ display:'inline-flex', alignItems:'center',
            flex:'1 0 40%' }}>
            <Button data-navigation="" variant={'text'} component={Link} to={path} aria-label={label(title) + text('快捷入口',' shortcut')}
              sx={{minHeight:44,minWidth:44,px:{xs:0,sm:1},whiteSpace:'normal',flex:'1 0 auto'}}>{label(title)}
              {path === pending.path && !!pending.count && <Chip color="primary" size="small" sx={{ml:0.5}} label={pending.count} />}
            </Button>
          </Box>)}
        </Box>
      </Box>
      {!!applications.error && <Button onClick={applications.reload} sx={{minHeight:44}}>
        {text('部分数据未加载 · 重试','Some data unavailable · Retry')}</Button>}
      </>}
      <Box sx={{display:'grid',gridTemplateColumns:{xs:'minmax(0,1fr)',md:'repeat(2,minmax(0,1fr))'},columnGap:4}}>
      {sections.map(group => (
        <Box component="section" key={group.name} sx={{ mt:2, pt:2, borderTop:1, borderColor:'divider', minWidth:0, containerType:'inline-size', containerName:'directory' }}>
          <Typography variant="subtitle1" component={role === "admin" ? "h3" : "h2"} fontWeight={700} mb={1}>{label(group.name)}</Typography>
          {tiles(group.items)}
        </Box>
      ))}
      </Box>
      {!staff && recent.length > 0 && <Box sx={{ display:'flex', alignItems:'center', gap:1, flexWrap:'wrap', mt:1.5 }}>
        <Typography variant="body2" color="text.secondary">{text('最近访问','Recent')}</Typography>
        {recent.map(item => <Chip key={item.path} component={Link} to={item.path} clickable
          icon={iconFor(item)} label={label(item.name)} />)}
      </Box>}
    </>}
  </Paper>;
}
