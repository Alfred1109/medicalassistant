import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useContext, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Box, Button, ButtonBase, InputAdornment, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import {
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
import { bodyParts, difficultyLevels } from '../Exercise/filters';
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

const BODY_PART_TONES = ['sage', 'mist', 'chart', 'lavender', 'accent', 'butter'] as const;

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
  width:'100%', justifyContent:'flex-start', textAlign:'start', minHeight:56, py:1.25, gap:1.5,
  '& + &': { borderTop:1, borderColor:'divider' }, '&:hover':{ bgcolor:'action.hover' },
  '&:focus-visible':{ outline:'2px solid', outlineColor:'primary.main' }, overflowWrap:'anywhere',
} as const;

export default function Discover({ search, change, results }: {
  search:string; change:(value:string)=>void; results:ResolvedNavItem[];
}) {
  const { label, text } = useInterface();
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
  const allExercises = library.data ?? [];
  const exercises = allExercises.filter(item => {
    const body = bodyParts.find(p => p.value === item.body_part)?.label;
    return (part === 'all' || item.body_part === part) && (level === 'all' || item.difficulty?.toLowerCase() === level) &&
      (!query || match(text('康复练习库', 'Exercise library')) || [item.name, item.description, body && label(body), item.body_part].some(s => typeof s === "string" && match(s)));
  });
  const bodyPartRows = bodyParts
    .filter(p => p.value !== 'all')
    .map((p, index) => {
      const items = allExercises.filter(item => item.body_part === p.value);
      const videoCount = items.filter(item => item.video_url).length;
      return { value: p.value, name: label(p.label), count: items.length, videoCount, tone: BODY_PART_TONES[index % BODY_PART_TONES.length] };
    })
    .filter(item => item.count > 0);
  const selectPart = (value: string) => {
    setPart(value);
    if (visit) visit.bodyPart = value;
  };
  const clear = () => change('');
  const resetFilters = () => {
    setPart('all'); setLevel('all');
    if (visit) { visit.bodyPart = 'all'; visit.difficulty = 'all'; }
  };
  return <Stack spacing={2} component="nav" aria-label={query ? text('菜单搜索结果','Menu search results') : text('发现','Discover')}>
    <Box>
      <TextField type="search" size="small" fullWidth value={search} placeholder={text('搜索练习或功能','Search exercises or tools')}
        inputProps={{'aria-label':text('搜索菜单','Search menu')}} onChange={e=>change(e.target.value)}
        onKeyDown={e=>{ if (e.key === 'Escape') clear(); }}
        InputProps={{startAdornment:<InputAdornment position="start"><Search /></InputAdornment>}} />
      {!query && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.75, px: 0.5 }}>
          {text('可搜索练习动作、健康档案、设备、检查报告等', 'Search exercises, health records, devices, reports and more')}
        </Typography>
      )}
    </Box>
    {query && <Box>
      <Stack direction="row" alignItems="center" justifyContent="space-between">
        <Typography component="h2" variant="subtitle1" fontWeight={700}>{text('功能','Tools')}</Typography>
        <Button onClick={clear} sx={{minHeight:44}}>{text('清除搜索','Clear search')}</Button>
      </Stack>
      {tools.length ? <Paper sx={{px:2}}>{tools.map(tool=>{
        const tab = workspaceTabTitle('patient', tool.path.split('?')[0]);
        return <ButtonBase key={tool.path} component={Link} to={tool.path} data-tool-tile="" sx={row}>
          <ToolRowIcon path={tool.path} />
          <Typography component="span" fontWeight={600} sx={{flex:1}}>{tool.name}</Typography>
          <Typography variant="body2" color="text.secondary">{text(tab.cn,tab.en)}</Typography><ChevronRight color="action" />
        </ButtonBase>;
      })}</Paper> : <Typography role="status" color="text.secondary">{text('没有匹配的功能','No matching tools')}</Typography>}
    </Box>}
    <Box component="section" aria-label={text('康复练习库','Exercise library')}>
      <WorkspaceHeading mb={0.5} title={text('康复练习库','Exercise library')} />
      <Typography variant="body2" color="text.secondary" sx={{mt:0.5}}>{text('这里可以查看动作示范。今天的训练请按康复方案执行。','Browse demonstrations here. Follow your plan for today’s training.')}</Typography>
      <Stack direction={{xs:'column',sm:'row'}} gap={1.5} sx={{mt:2.5,mb:2,'@media(min-width:360px)':{flexDirection:'row'}}}>
        <TextField select fullWidth size="small" label={text('身体部位','Body part')} value={part}
          onChange={e=>selectPart(e.target.value)}>
          {bodyParts.map(p=><MenuItem key={p.value} value={p.value}>{label(p.label)}</MenuItem>)}
        </TextField>
        <TextField select fullWidth size="small" label={text('难度','Difficulty')} value={level}
          onChange={e=>{ setLevel(e.target.value); if (visit) visit.difficulty=e.target.value; }}>
          {difficultyLevels.map(d=><MenuItem key={d.value} value={d.value}>{label(d.label)}</MenuItem>)}
        </TextField>
      </Stack>
      {!query && part === 'all' && level === 'all' && !!bodyPartRows.length && (
        <Box component="section" aria-label={text('按部位浏览', 'Browse by body part')} sx={{ mb: 2 }}>
          <Typography component="h3" variant="subtitle2" fontWeight={700} color="text.secondary" sx={{ mb: 1 }}>
            {text('按部位浏览', 'Browse by body part')}
          </Typography>
          <Paper sx={{ px: 2 }}>
            {bodyPartRows.map(item => (
              <ButtonBase key={item.value} type="button" onClick={() => selectPart(item.value)} sx={row}>
                <IconBadge tone={item.tone}><DirectionsRunOutlined /></IconBadge>
                <Box component="span" sx={{ flex: 1, minWidth: 0 }}>
                  <Typography component="span" fontWeight={600}>{item.name}</Typography>
                  <Typography component="span" display="block" color="text.secondary" variant="body2">
                    {item.videoCount > 0
                      ? text(`${item.count} 个练习 · 含 ${item.videoCount} 个视频示范`, `${item.count} exercises · ${item.videoCount} with video`)
                      : text(`${item.count} 个练习`, `${item.count} exercises`)}
                  </Typography>
                </Box>
                <ChevronRight color="action" />
              </ButtonBase>
            ))}
          </Paper>
        </Box>
      )}
      {!query && part === 'all' && level === 'all' && !!exercises.length && (
        <Typography component="h3" variant="subtitle2" fontWeight={700} color="text.secondary" sx={{ mb: 1 }}>
          {text('全部练习', 'All exercises')}
        </Typography>
      )}
      {!query && (part !== 'all' || level !== 'all') && !!exercises.length && (
        <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
          <Typography component="h3" variant="subtitle2" fontWeight={700} color="text.secondary">
            {text(`筛选结果（${exercises.length}）`, `Filtered (${exercises.length})`)}
          </Typography>
          <Button size="small" onClick={resetFilters}>{text('清除筛选', 'Reset filters')}</Button>
        </Stack>
      )}
      {library.loading && <Typography role="status">{text('正在读取练习…','Loading exercises…')}</Typography>}
      {!!library.error && <Alert severity="warning" action={<Button onClick={library.reload}>{text('重试','Retry')}</Button>}>{text('练习库暂时无法读取','Could not load exercises')}</Alert>}
      {library.data && !exercises.length && <Paper sx={{p:2}}>
        <Typography>{library.data.length ? text('没有符合条件的练习','No matching exercises') : text('暂无可浏览的练习','No exercises available')}</Typography>
        {(part !== 'all' || level !== 'all') && <Button onClick={resetFilters}>{text('清除筛选','Reset filters')}</Button>}
      </Paper>}
      {!!exercises.length && <Paper sx={{px:2}}>{exercises.map(item=>{
        const id = item._id || item.id;
        if (!id) return null;
        const tags = [bodyParts.find(p=>p.value===item.body_part)?.label || item.body_part,
          difficultyLevels.find(p=>p.value===item.difficulty?.toLowerCase())?.label].flatMap(tag=>tag ? [label(tag)] : []);
        const Icon = item.video_url ? PlayCircleOutline : DirectionsRunOutlined;
        return <ButtonBase component={Link} key={id} data-tool-tile="" state={{returnTo:'/app/patient/discover'}}
          to={'/app/exercises/'+encodeURIComponent(id)} sx={row}>
          <Icon sx={{color:'var(--rehab-sage)',fontSize:28}} />
          <Box component="span" sx={{flex:1,minWidth:0}}>
            <Typography component="span" fontWeight={600}>{item.name}</Typography>
            <Typography component="span" display="block" color="text.secondary" variant="body2">
              {[...tags,...(item.video_url ? [text('视频示范','Video')] : [])].join(' · ')}
            </Typography>
          </Box><ChevronRight color="action" />
        </ButtonBase>;
      })}</Paper>}
    </Box>
  </Stack>;
}
