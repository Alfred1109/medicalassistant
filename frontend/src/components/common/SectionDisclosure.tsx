import type { ReactNode } from 'react';
import { Accordion, AccordionDetails, AccordionSummary, Typography } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';

interface SectionDisclosureProps {
  title: ReactNode;
  children: ReactNode;
  defaultExpanded?: boolean;
}

/** 统一替代原生 <details>/<summary> 的轻量折叠区块。 */
export default function SectionDisclosure({ title, children, defaultExpanded = false }: SectionDisclosureProps) {
  return (
    <Accordion
      defaultExpanded={defaultExpanded}
      disableGutters
      elevation={0}
      variant="outlined"
      sx={{
        borderRadius: 'var(--radius-control)',
        overflow: 'hidden',
        '&::before': { display: 'none' },
      }}
    >
      <AccordionSummary
        expandIcon={<ExpandMoreIcon fontSize="small" />}
        sx={{
          minHeight: 44,
          px: 1.5,
          bgcolor: 'action.hover',
          '& .MuiAccordionSummary-content': { my: 0.75 },
        }}
      >
        <Typography variant="body2" fontWeight={600} color="text.primary">
          {title}
        </Typography>
      </AccordionSummary>
      <AccordionDetails sx={{ p: 1.5 }}>
        {children}
      </AccordionDetails>
    </Accordion>
  );
}
