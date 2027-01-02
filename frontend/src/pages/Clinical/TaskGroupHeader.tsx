import type { ReactNode } from 'react';
import { Box, Button, Stack, Typography } from '@mui/material';
import {
  AssignmentOutlined, ChevronRight, EventNoteOutlined, FactCheckOutlined,
  FitnessCenterOutlined, MonitorHeartOutlined, PendingActionsOutlined, TimelineOutlined,
} from '@mui/icons-material';
import { Link } from 'react-router-dom';
import { useInterface } from '../../interface/InterfaceProvider';

// The dashboard shortcuts and the corresponding work lists share their visual identifiers.
export const taskIcons = {
  episode: { Icon: TimelineOutlined, tone: 'sage' },
  preparation: { Icon: AssignmentOutlined, tone: 'mist' },
  alerts: { Icon: MonitorHeartOutlined, tone: 'accent' },
  training: { Icon: FitnessCenterOutlined, tone: 'lavender' },
  followups: { Icon: EventNoteOutlined, tone: 'chart' },
  in_review: { Icon: FactCheckOutlined, tone: 'sage' },
  overdue: { Icon: PendingActionsOutlined, tone: 'butter' },
} as const;

export function TaskGroupLink({ to, name }: { to: string; name: string }) {
  const { text } = useInterface();
  return <Button variant="text" component={Link} to={to} aria-label={name} size="small"
    endIcon={<ChevronRight />} sx={{ px: 0.5, minWidth: 44,
      '& .MuiButton-endIcon': { ml: 0, mr: 0 } }}>
    <Box component="span" sx={{ '@container workspace (max-width: 32rem)': { display: 'none' } }}>{name}</Box>
    <Box component="span" sx={{ display: 'none', '@container workspace (max-width: 32rem)': { display: 'inline' } }}>
      {text('全部', 'All')}
    </Box>
  </Button>;
}

export default function TaskGroupHeader({ kind, title, count, children }: {
  kind: keyof typeof taskIcons; title: string; count?: number | null; children?: ReactNode;
}) {
  const { Icon, tone } = taskIcons[kind];
  return (
    <Stack component="header" direction="row" alignItems="center" flexWrap="wrap" columnGap={0.5}
      sx={{
        minHeight: 44, mx: -0.75, pl: 1, pr: 0.5, borderRadius: 'var(--radius-control)',
        bgcolor: kind === 'overdue' ? 'var(--rehab-butter-soft)' : 'var(--rehab-canvas)',
        '& > .MuiButton-root': { ml: 'auto', minHeight: 44 },
        '& + .MuiAlert-root, & + [role=status], & + [role=progressbar]': { mt: 1 },
        '@media (forced-colors: active)': { borderBlock: '1px solid' },
      }}>
      <Typography variant="subtitle1" component="h3" aria-label={count == null ? title : title + ' · ' + count}
        sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0, py: 0.5, textWrap: 'balance' }}>
        <Icon aria-hidden sx={{ fontSize: '1.25em', color: 'var(--rehab-' + tone + ')',
          '@container workspace (max-width: 17.5rem)': { display: 'none' } }} />
        <span>{title}</span>
        {count != null && <Box component="span" sx={{
          bgcolor: 'background.paper', color: 'var(--rehab-' + tone + ')', fontSize: '0.875rem',
          fontVariantNumeric: 'tabular-nums', fontWeight: 700, borderRadius: 'var(--radius-pill)',
          minWidth: '1.7em', px: 0.65, textAlign: 'center', lineHeight: 1.7,
        }}>{count}</Box>}
      </Typography>
      {children}
    </Stack>
  );
}
