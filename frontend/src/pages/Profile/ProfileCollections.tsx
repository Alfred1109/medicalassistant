import { Link } from 'react-router-dom';
import { Box, ButtonBase, Paper, Typography } from '@mui/material';
import { ChevronRight } from '@mui/icons-material';
import { type NavGroup, resolveNavEntry } from '../../config/appRoutes';
import { iconFor, toolTone } from '../../components/Layout/ProfileMenu';
import { useInterface } from '../../interface/InterfaceProvider';

export default function ProfileCollections({ sections, staff }: { sections:NavGroup[]; staff:boolean }) {
  const collections = sections.map(resolveNavEntry);
  const { label, text } = useInterface();
  return <Box component="nav" aria-label={staff ? text('我的工作','My work') : text('个人健康与服务','Personal health and services')}
    sx={{ display:'grid', gridTemplateColumns:staff ? 'minmax(0,1fr)' : {xs:'1fr',md:'repeat(3,minmax(0,1fr))'}, gap:2, mt:2, alignItems:'start' }}>
    {collections.map(group => <Box component="section" key={group.path}>
      <Typography component="h2" variant="subtitle1" fontWeight={700} sx={{ mb:0.75, px:1 }}>{label(group.name)}</Typography>
      <Paper sx={{ px:2 }}>
        {group.children!.map(item => <ButtonBase key={item.path} component={Link} to={item.path} data-tool-tile=""
          sx={{ display:'flex', width:'100%', gap:1.5, textAlign:'start', minHeight:54, py:1,
            '& + &':{borderTop:1,borderColor:'divider'}, '&:hover':{bgcolor:'action.hover'},
            '&:focus-visible':{outline:'2px solid',outlineColor:'primary.main'} }}>
          <Box component="span" aria-hidden="true" sx={{ display:'flex',color:'var(--rehab-'+toolTone(item)+')' }}>{iconFor(item)}</Box>
          <Typography component="span" sx={{ flex:1, overflowWrap:'anywhere' }}>{label(item.name)}</Typography>
          <ChevronRight color="action" fontSize="small" />
        </ButtonBase>)}
      </Paper>
    </Box>)}
  </Box>;
}
