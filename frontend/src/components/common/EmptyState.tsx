import type { ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';

type EmptyStateProps = {
  icon?: ReactNode;
  image?: string;
  imageAlt?: string;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
};

/** Warm, consistent empty state with optional illustration, icon, and next-step action. */
export default function EmptyState({ icon, image, imageAlt = '', title, description, action }: EmptyStateProps) {
  return (
    <Box
      sx={{
        py: { xs: 4, sm: 5 },
        px: 2.5,
        textAlign: 'center',
        borderRadius: 'var(--radius-panel)',
        background: 'radial-gradient(circle at top, color-mix(in srgb, var(--rehab-accent) 10%, transparent), transparent 68%)',
        bgcolor: 'var(--rehab-surface-container)',
      }}
    >
      <Stack spacing={1.5} alignItems="center">
        {image ? (
          <Box
            component="img"
            src={image}
            alt={imageAlt}
            sx={{
              width: { xs: 140, sm: 168 },
              height: 'auto',
              borderRadius: 'var(--radius-inset)',
              opacity: 0.92,
              objectFit: 'cover',
            }}
          />
        ) : icon && (
          <Box
            sx={{
              width: 52,
              height: 52,
              borderRadius: '50%',
              display: 'grid',
              placeItems: 'center',
              bgcolor: 'background.paper',
              color: 'primary.main',
              boxShadow: '0 2px 10px color-mix(in srgb, var(--rehab-accent) 12%, transparent)',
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
