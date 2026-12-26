import type { ReactNode } from 'react';
import { Stack, Typography } from '@mui/material';

type HeadingProps = { title: ReactNode; icon?: ReactNode; children?: ReactNode; mb?: number };

export default function WorkspaceHeading({ title, icon, children, mb = 2 }: HeadingProps) {
  return <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1.5} mb={mb}>
    <Typography component="h1" variant="h4" sx={{
      flex: '1 1 10rem', minWidth: 0,
      ...(icon && {
        display: 'flex', alignItems: 'flex-start', gap: 1,
        '& > svg': { fontSize: 'inherit', width: '0.85em', height: '1lh' },
      }),
    }}>{icon}{title}</Typography>
    {children}
  </Stack>;
}
