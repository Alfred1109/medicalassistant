import React from 'react';
import { Box, Typography } from '@mui/material';

export interface SummaryRow {
  label: React.ReactNode;
  value: React.ReactNode;
}

export const dialogActionsSx = {
  px: 3,
  py: 1.75,
  gap: 1,
} as const;

export const dialogContentSx = {
  px: 3,
  py: 2.25,
} as const;

/**
 * 统一的弹窗目标对象摘要卡（KV 两列对齐，浅底描边，防长文本溢出）。
 */
export default function DialogSummaryCard({
  rows,
  title,
}: {
  rows: SummaryRow[];
  title?: React.ReactNode;
}) {
  const visible = rows.filter(row => row.value !== undefined && row.value !== null && row.value !== '');
  if (visible.length === 0) return null;
  return (
    <Box
      sx={{
        p: 1.5,
        border: 1,
        borderColor: 'divider',
        borderRadius: 1.5,
        bgcolor: 'action.hover',
        overflowWrap: 'anywhere',
      }}
    >
      {title && (
        <Typography variant="caption" fontWeight={700} color="text.secondary" sx={{ display: 'block', mb: 1 }}>
          {title}
        </Typography>
      )}
      <Box
        component="dl"
        sx={{
          m: 0,
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', sm: 'auto 1fr' },
          columnGap: 2,
          rowGap: 0.75,
          alignItems: 'baseline',
        }}
      >
        {visible.map((row, idx) => (
          <React.Fragment key={idx}>
            <Typography component="dt" variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
              {row.label}
            </Typography>
            <Typography component="dd" variant="body2" fontWeight={500} sx={{ m: 0, minWidth: 0 }}>
              {row.value}
            </Typography>
          </React.Fragment>
        ))}
      </Box>
    </Box>
  );
}
