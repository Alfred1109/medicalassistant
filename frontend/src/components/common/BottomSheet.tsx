import type { ReactNode } from 'react';
import { Box, Drawer, IconButton, Stack, Typography } from '@mui/material';
import { Close } from '@mui/icons-material';

type BottomSheetProps = {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  maxHeight?: string;
};

/** Reusable mobile-first half-screen sheet (Mini Program style picker / filter panel). */
export default function BottomSheet({
  open,
  onClose,
  title,
  children,
  footer,
  maxHeight = '85dvh',
}: BottomSheetProps) {
  return (
    <Drawer
      anchor="bottom"
      open={open}
      onClose={onClose}
      PaperProps={{
        sx: {
          borderTopLeftRadius: 'var(--radius-panel)',
          borderTopRightRadius: 'var(--radius-panel)',
          maxHeight,
          mx: 'auto',
          width: '100%',
          maxWidth: 640,
          display: 'flex',
          flexDirection: 'column',
          bgcolor: 'background.paper',
          backgroundImage: 'none',
        },
      }}
    >
      <Box sx={{ display: 'flex', justifyContent: 'center', pt: 1, pb: 0.5, flexShrink: 0 }}>
        <Box sx={{ width: 36, height: 4, borderRadius: 2, bgcolor: 'divider' }} />
      </Box>
      {title && (
        <Stack
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          sx={{ px: 2, py: 1, borderBottom: 1, borderColor: 'divider', flexShrink: 0 }}
        >
          <Typography variant="subtitle1" fontWeight={700} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            {title}
          </Typography>
          <IconButton aria-label="关闭" onClick={onClose} size="small" sx={{ width: 36, height: 36 }}>
            <Close fontSize="small" />
          </IconButton>
        </Stack>
      )}
      <Box sx={{ px: 2, py: 2, overflowY: 'auto', flex: 1, minHeight: 0 }}>
        {children}
      </Box>
      {footer && (
        <Box
          sx={{
            px: 2,
            pt: 1.25,
            pb: 'max(12px, env(safe-area-inset-bottom))',
            borderTop: 1,
            borderColor: 'divider',
            flexShrink: 0,
            bgcolor: 'background.paper',
          }}
        >
          {footer}
        </Box>
      )}
    </Drawer>
  );
}
