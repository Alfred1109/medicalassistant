import type { ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';

type EmptyStateProps = {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
};

/** Warm, consistent empty state with optional icon and next-step action. */
export default function EmptyState({ icon, title, description, action }: EmptyStateProps) {
  return (
    <Box
      sx={{
        py: { xs: 4, sm: 5 },
        px: 2.5,
        textAlign: 'center',
        borderRadius: 'var(--radius-inset)',
        bgcolor: 'action.hover',
      }}
    >
      <Stack spacing={1.25} alignItems="center">
        {icon && (
          <Box
            sx={{
              width: 48,
              height: 48,
              borderRadius: '50%',
              display: 'grid',
              placeItems: 'center',
              bgcolor: 'background.paper',
              color: 'primary.main',
              '& svg': { fontSize: 26 },
            }}
          >
            {icon}
          </Box>
        )}
        <Typography variant="subtitle1" fontWeight={700}>
          {title}
        </Typography>
        {description && (
          <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 360 }}>
            {description}
          </Typography>
        )}
        {action && <Box sx={{ pt: 0.75 }}>{action}</Box>}
      </Stack>
    </Box>
  );
}
