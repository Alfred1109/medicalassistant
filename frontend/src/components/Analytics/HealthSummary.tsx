import { Box, Stack, Typography } from '@mui/material';

// Adapt to the active role, including high contrast and dark themes.
export const metricGrid = {
  fontVariantNumeric: 'tabular-nums',
  '& .MuiCard-root': { height: '100%', borderRadius: 'var(--radius-panel)' },
  '& .MuiCardContent-root': { p: { xs: 2, sm: 2.5 } },
  '& .MuiCardContent-root .health-value': {
    fontSize: '2rem', lineHeight: 1.15, fontWeight: 750, letterSpacing: '-0.035em',
    my: 1.25, color: 'primary.main', overflowWrap: 'anywhere',
  },
};

type Count = { name: string; count: number | null };
const tones = ['var(--rehab-chart)', 'var(--rehab-chart-alt)', 'var(--rehab-chart-third)'];

// Only for non-negative counts in mutually exclusive categories. A zero stays visible in the key.
export function CountBreakdown({ rows }: { rows: Count[] }) {
  const total = rows.reduce((sum, row) => sum + (row.count ?? 0), 0);
  return <Stack spacing={2} sx={{ pt: 1, containerType: 'inline-size', fontVariantNumeric: 'tabular-nums' }}>
    {total > 1 && rows.every(row => row.count != null) && rows.filter(row => (row.count ?? 0) > 0).length > 1 && <Box aria-hidden="true" sx={{ display: 'flex', height: 12, borderRadius: '10px', overflow: 'hidden' }}>
      {rows.map(({ name, count }, i) => <Box key={name} sx={{ flex: count ?? 0, bgcolor: tones[i % tones.length] }} />)}
    </Box>}
    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(' + rows.length + ',minmax(0,1fr))', gap: 1,
      '@container (max-width: 15rem)': {
        gridTemplateColumns: 'minmax(0,1fr)',
        '& > div': { flexDirection: 'row', alignItems: 'baseline', gap: 1 },
      },
    }}>
      {rows.map(({ name, count }, i) => <Box key={name} sx={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere', textWrap: 'balance' }}>
          <Box component="span" sx={{ display: 'inline-block', width: 8, height: 8, mr: .65,
            borderRadius: '50%', bgcolor: tones[i % tones.length] }} />{name}
        </Typography>
        <Typography sx={{ fontSize: '1.55rem', fontWeight: 700, overflowWrap: 'anywhere' }}>{count ?? '—'}</Typography>
      </Box>)}
    </Box>
  </Stack>;
}
