import { Box, Button, Stack, Typography } from '@mui/material';
import { Link } from 'react-router-dom';
import { useInterface } from '../../interface/InterfaceProvider';
import { planReturn, planStage, type CareRouteState, type PlanStage } from '../../utils/clinicalNavigation';
import { stageReview } from './CoordinationReview';

import type { Periods } from './ReportPeriods';

export type Overview = {
  periods: Periods;
  steps: { stage: PlanStage; reasons: { code: string; text: string }[] }[];
};

const reasons: Record<string, string> = {
  facts: 'Chart updated. Recheck confirmed facts.',
  safety: 'Confirmed facts changed. Check contraindications.',
  publication: 'No active publication.',
  review: 'Training feedback needs review.',
  cycle: 'Training cycles due for review.',
  stale: 'Linked evidence changed.',
  missing: 'Reviewed evidence not linked.',
  due: 'Target review due. Prepare follow-up.',
};

export function ReviewSteps({ steps, patientId, planId, state }: {
  steps: Overview['steps']; patientId: string; planId: string; state: CareRouteState;
}) {
  const { text } = useInterface();
  if (!steps?.length) return null;
  return <Box component="section" aria-label={text('本方案核对提示', 'Plan checks')}>
    <Typography variant="subtitle2">{text('本方案核对提示', 'Plan checks')}</Typography>
    {steps.map(({stage, reasons: items}) => {
      const to = planReturn(patientId, {patientId, planId, stage});
      if (!to || planStage(stage) !== stage || !items?.length) return null;
      return <Stack key={stage} direction="row" alignItems="center" spacing={1}
        sx={{borderBottom: 1, borderColor: 'divider', py: 0.5}}>
        <Box flex={1}>{items.map(item => <Typography key={item.code} variant="body2">
          {text(item.text, reasons[item.code] || item.text)}
        </Typography>)}</Box>
        <Button component={Link} state={state} to={to} sx={{ minHeight: 44 }}>
          {text(stageReview[stage].label, stage)}
        </Button>
      </Stack>;
    })}
  </Box>;
}
