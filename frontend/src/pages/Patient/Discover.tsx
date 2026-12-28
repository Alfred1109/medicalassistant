import WorkspaceHeading from '../../components/common/WorkspaceHeading';
import { useContext, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Box, Button, ButtonBase, InputAdornment, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { ChevronRight, DirectionsRunOutlined, PlayCircleOutline, Search } from '@mui/icons-material';
import { WorkspaceHistory } from '../../components/Layout/useWorkspaceHistory';
import { workspaceTabTitle } from '../../components/Layout/RoleWorkspaceNavigation';
import type { ResolvedNavItem } from '../../config/appRoutes';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useInterface } from '../../interface/InterfaceProvider';
import { readExerciseLibrary } from '../../store/slices/rehabSlice';
import { bodyParts, difficultyLevels } from '../Exercise/filters';
import { fileSections, patientFile } from './patientFile';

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
  const exercises = (library.data ?? []).filter(item => {
    const body = bodyParts.find(p => p.value === item.body_part)?.label;
    return (part === 'all' || item.body_part === part) && (level === 'all' || item.difficulty?.toLowerCase() === level) &&
      (!query || match(text('康复练习库', 'Exercise library')) || [item.name, item.description, body && label(body), item.body_part].some(s => typeof s === "string" && match(s)));
  });
  const clear = () => change('');
  const resetFilters = () => {
    setPart('all'); setLevel('all');
    if (visit) { visit.bodyPart = 'all'; visit.difficulty = 'all'; }
  };
  return <Stack spacing={2} component="nav" aria-label={query ? text('菜单搜索结果','Menu search results') : text('发现','Discover')}>
    <TextField type="search" size="small" fullWidth value={search} placeholder={text('搜索练习或功能','Search exercises or tools')}
      inputProps={{'aria-label':text('搜索菜单','Search menu')}} onChange={e=>change(e.target.value)}
      onKeyDown={e=>{ if (e.key === 'Escape') clear(); }}
      InputProps={{startAdornment:<InputAdornment position="start"><Search /></InputAdornment>}} />
    {query && <Box>
      <Stack direction="row" alignItems="center" justifyContent="space-between">
        <Typography component="h2" variant="subtitle1" fontWeight={700}>{text('功能','Tools')}</Typography>
        <Button onClick={clear} sx={{minHeight:44}}>{text('清除搜索','Clear search')}</Button>
      </Stack>
      {tools.length ? <Paper sx={{px:2}}>{tools.map(tool=>{
        const tab = workspaceTabTitle('patient', tool.path.split('?')[0]);
        return <ButtonBase key={tool.path} component={Link} to={tool.path} data-tool-tile="" sx={row}>
          <Typography component="span" sx={{flex:1}}>{tool.name}</Typography>
          <Typography variant="body2" color="text.secondary">{text(tab.cn,tab.en)}</Typography><ChevronRight color="action" />
        </ButtonBase>;
      })}</Paper> : <Typography role="status" color="text.secondary">{text('没有匹配的功能','No matching tools')}</Typography>}
    </Box>}
    <Box component="section">
      <WorkspaceHeading mb={0.5} title={text('康复练习库','Exercise library')} />
      <Typography variant="body2" color="text.secondary" sx={{mt:0.5}}>{text('这里可以查看动作示范。今天的训练请按康复方案执行。','Browse demonstrations here. Follow your plan for today’s training.')}</Typography>
      <Stack direction={{xs:'column',sm:'row'}} gap={1.5} sx={{mt:2.5,mb:2,'@media(min-width:360px)':{flexDirection:'row'}}}>
        <TextField select fullWidth size="small" label={text('身体部位','Body part')} value={part}
          onChange={e=>{ setPart(e.target.value); if (visit) visit.bodyPart=e.target.value; }}>
          {bodyParts.map(p=><MenuItem key={p.value} value={p.value}>{label(p.label)}</MenuItem>)}
        </TextField>
        <TextField select fullWidth size="small" label={text('难度','Difficulty')} value={level}
          onChange={e=>{ setLevel(e.target.value); if (visit) visit.difficulty=e.target.value; }}>
          {difficultyLevels.map(d=><MenuItem key={d.value} value={d.value}>{label(d.label)}</MenuItem>)}
        </TextField>
      </Stack>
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
