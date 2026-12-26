import type { ReactNode } from 'react';
import { Box } from '@mui/material';
import admin from '../../shared/admin.svg';
import doctor from '../../shared/doctor.svg';
import health_manager from '../../shared/health_manager.svg';
import patient from '../../shared/patient.svg';
import walk from '../../shared/renal-walk.webp';
import plan from '../../shared/renal-plan.webp';
import review from '../../shared/renal-review.webp';

const scenes = {admin, doctor, health_manager, patient};
const patientScenes = { patient, walk, plan, review };

type LeadProps = { children: ReactNode } & (
  { role: 'patient'; scene?: keyof typeof patientScenes; compact?: boolean } |
  { role: Exclude<keyof typeof scenes, 'patient'>; scene?: never; compact?: never }
);

export default function WorkspaceLead({ role, scene = 'patient', compact, children }: LeadProps) {
  const illustrated = role === 'patient';
  const artHeight = compact ? 'clamp(48px, 21cqi, 112px)' : 'clamp(78px, 27cqi, 138px)';
  return <Box component="header" data-workspace-lead={role} sx={{
    display:'grid', alignItems:'center',
    minWidth:0, columnGap:1,
    '@container workspace (min-width: 54rem)': { columnGap: 6 },
    // Reserve a stable slot while the active plan and artwork load. Give long titles priority.
    ...(illustrated ? {
      gridTemplateColumns: compact
        ? 'minmax(0,1fr) min(42%, 216px)'
        : 'minmax(0,1fr) min(49%, 252px)',
      '@container workspace (max-width: 28rem)': {
        ...(!compact && { gridTemplateColumns:'minmax(0,1fr) 30%' }),
      },
      '@container workspace (max-width: 21rem)': {
        ...(compact && { gridTemplateColumns:'minmax(0,1fr) 34%', '& img': {height:'min(16cqi, 60px)' } }),
      },
    } : {
      gridTemplateColumns:'minmax(0,1fr) 30%',
      '@media (min-width:600px)': { gridTemplateColumns:'minmax(0,1fr) min(28%, 210px)' },
    }),
    '@container workspace (max-width: 16rem)': {
      gridTemplateColumns:'minmax(0,1fr)', pr:1.75, '& img':{display:'none'},
    },
    '@media print, (forced-colors: active)': { background:'none', display:'block', '& img':{display:'none'} },
  }}>
    <Box sx={{minWidth:0, py:compact ? 0 : {xs:1,sm:2}, overflowWrap:'anywhere', textWrap:'balance',
      '& h1': {lineHeight:1.35}, '& button, & a':{maxWidth:'100%'}}}>
      {children}
    </Box>
    <Box component="img" src={illustrated ? patientScenes[scene] : scenes[role]} alt="" aria-hidden="true" draggable={false} width={400} height={168}
      sx={theme=>({display:'block', width:'100%', height:illustrated ? artHeight : 'auto',
        objectFit:'contain', objectPosition:'right center', pointerEvents:'none',
        opacity:theme.palette.mode==='dark' ? .85 : 1})} />
  </Box>;
}
