import { Box } from '@mui/material';
import type { ReactNode } from 'react';

type Tone = 'accent' | 'sage' | 'butter' | 'mist' | 'lavender' | 'chart' | 'muted';

// The link supplies its own accessible name and hit area.
export function FeatureIcon({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <Box component="span" aria-hidden="true" sx={{
    display:'grid', placeItems:'center', flexShrink:0, width:52, height:52,
    borderRadius:'var(--radius-icon)', color:'var(--rehab-' + tone + ')',
    bgcolor:'action.hover',
    backgroundImage:'linear-gradient(155deg, color-mix(in srgb, currentColor 7%, var(--rehab-surface)), color-mix(in srgb, currentColor 16%, var(--rehab-surface)))',
    boxShadow:'inset 0 0 0 1px color-mix(in srgb, currentColor 8%, transparent)',
    '& svg':{ fontSize:26 },
  }}>{children}</Box>;
}
