import type { ReactNode } from 'react';
import { Box } from '@mui/material';
import { alpha } from '@mui/material/styles';
import admin from '../../shared/admin.svg';
import doctor from '../../shared/doctor.svg';
import health_manager from '../../shared/health_manager.svg';
import patient from '../../shared/patient.svg';

const scenes = {admin, doctor, health_manager, patient};

export default function WorkspaceLead({ role, children }: {role:keyof typeof scenes; children:ReactNode}) {
  return <Box component="header" data-workspace-lead={role} sx={theme => ({
    display:'grid', gridTemplateColumns:'minmax(0,1fr) 39%', alignItems:'center',
    background: `linear-gradient(105deg, ${theme.palette.background.paper}, ${alpha(theme.palette.primary.main, .09)})`,
    borderRadius:'18px', pl:{xs:1.75, sm:3}, pr:{xs:.75,sm:2}, minWidth:0, columnGap:1,
    '@container workspace (min-width: 54rem)': { columnGap: 6 },
    '@media (min-width:600px)': { gridTemplateColumns:'minmax(0,1fr) min(40%, 320px)' },
    '@container workspace (max-width: 16rem)': {
      gridTemplateColumns:'minmax(0,1fr)', pr:1.75, '& img':{display:'none'},
    },
    '@media print, (forced-colors: active)': { background:'none', display:'block', '& img':{display:'none'} },
  })}>
    <Box sx={{minWidth:0, py:{xs:1.5,sm:2.5}, overflowWrap:'anywhere', textWrap:'balance',
      '& h1': {lineHeight:1.35}, '& button, & a':{maxWidth:'100%'}}}>
      {children}
    </Box>
    <Box component="img" src={scenes[role]} alt="" aria-hidden="true" draggable={false} width={400} height={168}
      sx={theme=>({display:'block', width:'100%', height:'auto', pointerEvents:'none',
        opacity:theme.palette.mode==='dark' ? .85 : 1})} />
  </Box>;
}
