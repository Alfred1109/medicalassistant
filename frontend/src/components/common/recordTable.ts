import type { Theme } from '@mui/material/styles';

// Preserve the header for assistive technology; repeat each label beside its value on phones.
export const recordTable = (theme: Theme) => ({
  [theme.breakpoints.down('md')]: {
    display: 'block', minWidth: 0, width: '100%',
    '& thead': { position: 'absolute', clipPath: 'inset(50%)', width: '1px', height: '1px', overflow: 'hidden' },
    '& tbody': { display: 'block' },
    '& tbody tr': { display: 'block', p: 1.5, borderBottom: 1, borderColor: 'divider' },
    '& td[data-field]': {
      display: 'grid', gridTemplateColumns: 'minmax(0, 32%) minmax(0, 1fr)',
      '@container workspace (max-width: 17rem)': { gridTemplateColumns:'minmax(0,1fr)', rowGap:0.25 },
      alignItems: 'center', gap: 1, maxWidth: 'none', overflowWrap: 'anywhere',
      px: 0, py: 0.6, border: 0, textAlign: 'left',
      '&:before': { content: 'attr(data-field)', color: 'text.secondary' },
      '&:first-of-type': { fontWeight: 700 },
      '& button': { minHeight: 44, minWidth: 44, justifySelf: 'start' },
      '& .MuiChip-root': { justifySelf: 'start', maxWidth: '100%' },
    },
  },
});
