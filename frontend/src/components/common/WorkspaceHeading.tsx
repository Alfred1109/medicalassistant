import type { ReactNode } from 'react';
import { Stack, Typography } from '@mui/material';

export default function WorkspaceHeading({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return <Stack direction="row" alignItems="center" flexWrap="wrap" gap={1.5} mb={2}>
    <Typography component="h1" variant="h4" sx={{ flex: '1 1 10rem', minWidth: 0 }}>{title}</Typography>
    {children}
  </Stack>;
}
