import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useContext, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Box, Button, ButtonBase, Dialog, DialogActions, DialogContent, DialogTitle, InputAdornment, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import {
  AccessibilityNewOutlined,
  BalanceOutlined,
  DirectionsWalkOutlined,
  AssessmentOutlined,
  ChevronRight,
  DescriptionOutlined,
  DevicesOutlined,
  DirectionsRunOutlined,
  FitnessCenterOutlined,
  FolderOutlined,
  HelpOutlineOutlined,
  MenuBookOutlined,
  PersonOutline,
  PlayCircleOutline,
  Search,
} from '@mui/icons-material';
import { WorkspaceHistory } from '../../components/Layout/useWorkspaceHistory';
import { workspaceTabTitle } from '../../components/Layout/RoleWorkspaceNavigation';
import type { ResolvedNavItem } from '../../config/appRoutes';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import { readExerciseLibrary } from '../../store/slices/rehabSlice';
import { browseLibrary, type LibraryItem } from '../../shared/discovery';
import { fileSections, patientFile } from './patientFile';

function toolIcon(path: string) {
  const base = path.split('?')[0];
  if (path.includes('tab=reports')) return { Icon: DescriptionOutlined, tone: 'chart' };
  if (path.includes('source=assessments')) return { Icon: AssessmentOutlined, tone: 'chart' };
  if (path.includes('view=help')) return { Icon: HelpOutlineOutlined, tone: 'butter' };
  if (path.includes('view=account')) return { Icon: PersonOutline, tone: 'mist' };
  if (base.endsWith('/rehab-plans')) return { Icon: FitnessCenterOutlined, tone: 'sage' };
  if (base.endsWith('/health-records')) return { Icon: FolderOutlined, tone: 'mist' };
  if (base.endsWith('/education')) return { Icon: MenuBookOutlined, tone: 'lavender' };
  if (base.endsWith('/devices')) return { Icon: DevicesOutlined, tone: 'accent' };
  return { Icon: DirectionsRunOutlined, tone: 'sage' };
}


function IconBadge({ tone, children }: { tone: string; children: React.ReactNode }) {
  return (
    <Box
      component="span"
      aria-hidden="true"
      sx={{
        width: 38,
        height: 38,
        flexShrink: 0,
        borderRadius: 'var(--radius-control)',
        display: 'grid',
        placeItems: 'center',
        color: `var(--rehab-${tone})`,
        bgcolor: 'action.hover',
        backgroundImage: 'linear-gradient(155deg, color-mix(in srgb, currentColor 7%, var(--rehab-surface)), color-mix(in srgb, currentColor 16%, var(--rehab-surface)))',
        boxShadow: 'inset 0 0 0 1px color-mix(in srgb, currentColor 8%, transparent)',
        '& svg': { fontSize: 21 },
      }}
    >
      {children}
    </Box>
  );
}

function ToolRowIcon({ path }: { path: string }) {
  const { Icon, tone } = toolIcon(path);
  return (
    <IconBadge tone={tone}>
      <Icon />
    </IconBadge>
  );
}

const row = {
  width:'100%', justifyContent:'flex-start', textAlign:'start', minHeight:56, py:1.25, gap:{xs:0.75,sm:1.5},
  '& + &': { borderTop:1, borderColor:'divider' }, '&:hover':{ bgcolor:'action.hover' },
  '&:focus-visible':{ outline:'2px solid', outlineColor:'primary.main' }, overflowWrap:'anywhere',
} as const;

export default function Discover({ search, change, results }: {
  search:string; change:(value:string)=>void; results:ResolvedNavItem[];
}) {
  const { label, text, preferences } = useInterface();
  const visit = useContext(WorkspaceHistory)?.current;
  const [part, setPart] = useState(visit?.bodyPart ?? 'all');
  const [level, setLevel] = useState(visit?.difficulty ?? 'all');
  const library = useAsyncResource(readExerciseLibrary);
  const query = search.trim().toLowerCase();
  const match = (value:string) => value.toLowerCase().includes(query);
  const more = [
    ...fileSections.filter(item => item.tab !== 'intake').map(item => ({
      path: patientFile(item.tab), name: text(item.zh, item.en), terms: item.terms,
    })),
    { path:'/app/patient/health-records?source=assessments', name:label('康复评估'), terms:'初评 复评' },
    { path:'/app/profile?view=account', name:text('个人资料','Profile'), terms:'头像' },
    { path:'/app/profile?view=help', name:text('使用帮助','Help'), terms:'帮助' },
  ];
  const tools = query ? [...results.filter(item => item.path !== '/app/exercises')
    .map(item => ({name:label(item.name), path:item.path})),
    ...more.filter(item => match(item.name) || match(item.terms))] : [];
  const [type, setType] = useState(visit?.exerciseType ?? 'all');
  const [video, setVideo] = useState(visit?.videoOnly ?? false);
  const [latest, setLatest] = useState(visit?.latestFirst ?? false);
  const [guide, setGuide] = useState<LibraryItem | null>(null);
  const catalog = browseLibrary(library.data ?? [], { query, part, level, type, video, latest }, preferences.language === 'en-US');
  const hasLevels = catalog.levels.length > 1 || level !== 'all';
  const filtered = part !== 'all' || level !== 'all' || type !== 'all' || video;
  const resetFilters = () => {
    setPart('all'); setLevel('all'); setType('all'); setVideo(false);
    if (visit) Object.assign(visit, { bodyPart:'all', difficulty:'all', exerciseType:'all', videoOnly:false });
  };
  const clear = () => change('');
  const pill = { minHeight:44, minWidth:44, px:{xs:1,sm:1.5}, borderRadius:'var(--radius-pill)' };
  return <Stack spacing={1.5} component="nav" aria-label={query ? text('菜单搜索结果','Menu search results') : text('发现','Discover')}>
    <Box>
      <WorkspaceHeading mb={0.5} title={text('康复练习库','Exercise library')} />
      <Typography variant="body2" color="text.secondary">{text('动作资料供查阅，训练请以医护方案为准。','For reference only. Follow your care team’s training plan.')}</Typography>
    </Box>
    <Stack direction="row" flexWrap="wrap" gap={0.5} role="group" aria-label={text('训练类型','Training type')}>
      {catalog.types.map(option => <Button key={option.value} aria-pressed={type === option.value}
        variant={type === option.value ? 'contained' : 'text'} sx={pill}
        onClick={() => { setType(option.value); if (visit) visit.exerciseType = option.value; }}>{option.label}</Button>)}
    </Stack>
    <Stack component="section" aria-label={text('按部位浏览','Browse by body part')} gap={1.5}
      sx={{ display:'grid', gridTemplateColumns:hasLevels ? 'repeat(2,minmax(0,1fr))' : 'minmax(0,1fr)', alignItems:'center',
        '@media(min-width:720px)':{ gridTemplateColumns:'1fr 1fr 2fr' } }}>
      <TextField select fullWidth size="small" label={text('身体部位','Body part')} value={part}
        onChange={e=>{ setPart(e.target.value); if (visit) visit.bodyPart=e.target.value; }}>
        {catalog.parts.map(p=><MenuItem key={p.value} value={p.value}>{p.label}</MenuItem>)}
        {!catalog.parts.some(p=>p.value===part) && <MenuItem value={part} disabled>{part}</MenuItem>}
      </TextField>
      {hasLevels && <TextField select fullWidth size="small" label={text('难度','Difficulty')} value={level}
        onChange={e=>{ setLevel(e.target.value); if (visit) visit.difficulty=e.target.value; }}>
        {catalog.levels.map(d=><MenuItem key={d.value} value={d.value}>{d.label}</MenuItem>)}
        {!catalog.levels.some(d=>d.value===level) && <MenuItem value={level} disabled>{level}</MenuItem>}
      </TextField>}
      <TextField type="search" size="small" fullWidth value={search} placeholder={text('搜索练习或功能','Search exercises or tools')}
        sx={{gridColumn:'1/-1', '@media(min-width:720px)':{gridColumn:hasLevels ? 'auto' : '2/-1'}}}
        inputProps={{'aria-label':text('搜索菜单','Search menu')}} onChange={e=>change(e.target.value)}
        onKeyDown={e=>{ if (e.key === 'Escape') clear(); }}
        InputProps={{startAdornment:<InputAdornment position="start"><Search /></InputAdornment>}} />
    </Stack>
    <Stack direction="row" alignItems="center" flexWrap="wrap" gap={0.5}>
      <Typography role="status" variant="body2" color="text.secondary" sx={{mr:'auto'}}>
        {text(`${catalog.items.length} 个动作`, `${catalog.items.length} exercises`)}
      </Typography>
      {(catalog.hasVideo || video) && <Button aria-pressed={video} variant={video?'contained':'text'} sx={pill}
        onClick={()=>{ setVideo(!video); if(visit) visit.videoOnly=!video; }}>{text('只看视频','Video only')}</Button>}
      {(catalog.hasDates || latest) && <Button aria-pressed={latest} variant={latest?'contained':'text'} sx={pill}
        onClick={()=>{ setLatest(!latest); if(visit) visit.latestFirst=!latest; }}>{text('最新优先','Newest first')}</Button>}
      {filtered && <Button sx={pill} onClick={resetFilters}>{text('清除筛选','Reset filters')}</Button>}
      {query && <Button sx={pill} onClick={clear}>{text('清除搜索','Clear search')}</Button>}
    </Stack>
    {library.loading && <Typography role="status">{text('正在读取院内练习…','Loading clinic exercises…')}</Typography>}
    {!!library.error && <Alert severity="warning" action={<Button onClick={library.reload}>{text('重试','Retry')}</Button>}>{text('练习库暂时无法读取','Could not load exercises')}</Alert>}
    {!library.loading && !catalog.items.length && !tools.length && <Paper sx={{p:2}}>
      <Typography role="status">{query ? text('没有匹配的功能或练习','No matching tools or exercises') : text('没有符合条件的练习','No matching exercises')}</Typography>
    </Paper>}
    {!!catalog.items.length && <Paper component="section" aria-label={text('康复练习库','Exercise library')} sx={{px:2}}>
      {catalog.items.map(item=>{
        const [Icon, tone] = item.video ? [PlayCircleOutline, 'sage'] as const :
          item.type === 'strength' ? [FitnessCenterOutlined, 'accent'] as const :
          item.type === 'balance' ? [BalanceOutlined, 'chart'] as const :
          item.type === 'flexibility' ? [AccessibilityNewOutlined, 'sage'] as const : [DirectionsWalkOutlined, 'lavender'] as const;
        const content = <>
          <IconBadge tone={tone}><Icon /></IconBadge>
          <Box component="span" sx={{flex:1,minWidth:0}}>
            <Typography component="span" fontWeight={600}>{item.name}</Typography>
            <Typography component="span" display="block" color="text.secondary" variant="body2">
              {item.tags}{latest && !!item.timestamp && ' · ' + new Date(item.timestamp).toLocaleDateString(preferences.language)}
            </Typography>
          </Box><ChevronRight color="action" />
        </>;
        return item.sourceUrl
          ? <ButtonBase key={item.id} sx={row} onClick={()=>setGuide(item)} aria-haspopup="dialog">{content}</ButtonBase>
          : <ButtonBase component={Link} key={item.id} data-tool-tile="" state={{returnTo:'/app/patient/discover'}}
              to={'/app/exercises/'+encodeURIComponent(item.id)} sx={row}>{content}</ButtonBase>;
      })}
    </Paper>}
    {!!tools.length && <Box>
      <Typography component="h2" variant="subtitle1" fontWeight={700}>{text('功能','Tools')}</Typography>
      <Paper sx={{px:2}}>{tools.map(tool=>{
        const tab = workspaceTabTitle('patient', tool.path.split('?')[0]);
        return <ButtonBase key={tool.path} component={Link} to={tool.path} data-tool-tile="" sx={row}>
          <ToolRowIcon path={tool.path} />
          <Typography component="span" fontWeight={600} sx={{flex:1}}>{tool.name}</Typography>
          <Typography variant="body2" color="text.secondary">{text(tab.cn,tab.en)}</Typography><ChevronRight color="action" />
        </ButtonBase>;
      })}</Paper>
    </Box>}
    <Dialog open={!!guide} onClose={()=>setGuide(null)} aria-labelledby="guide-title" maxWidth="xs" fullWidth>
      <DialogTitle id="guide-title">{guide?.name}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" gutterBottom>{guide?.tags}</Typography>
        <Typography>{guide?.description}</Typography>
        <Typography sx={{mt:2}} variant="body2" color="text.secondary">
          {text('仅供了解动作。用椅时请选择无轮稳固座椅。请先向医护确认是否适合，如有不适立即停止。','For reference only. Use a stable chair without wheels. Check with your care team before trying. Stop if uncomfortable.')}
        </Typography>
      </DialogContent>
      <DialogActions sx={{flexWrap:'wrap'}}>
        {guide?.sourceUrl && <Button component="a" href={guide.sourceUrl} target="_blank" rel="noopener noreferrer">{text('查看 NHS 原文图解（英文）','Open NHS illustrated guide')}</Button>}
        <Button onClick={()=>setGuide(null)}>{text('关闭','Close')}</Button>
      </DialogActions>
    </Dialog>
  </Stack>;
}
