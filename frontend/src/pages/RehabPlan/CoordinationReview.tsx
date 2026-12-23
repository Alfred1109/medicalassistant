import { Box, Button, Divider, Stack, Typography } from '@mui/material';
import type { PlanStage } from '../../utils/clinicalNavigation';
import { ReportPeriods, type Periods } from './ReportPeriods';

const targets = {
  chart: { stage: 'basis', label: '核对病历' },
  assessment: { stage: 'basis', label: '核对评估' },
  plan: { stage: 'edit', label: '查看方案' },
  execution: { stage: 'progress', label: '核验训练' },
  followup: { stage: 'followup', label: '准备随访' },
  quality: { stage: 'completion', label: '查看复评结案' },
} as const;

type Check = keyof typeof targets;
type Evidence = { code: Check; title: string; attention: boolean; evidence: string; action: string };
export type Advice = {
  periods?: Periods | null;
  visit_draft?: string | null;
  reassessment?: boolean;
  linked_visit?: {id?:string; status:string; date?:string} | null;
  run: string;
  source: 'rules' | 'model';
  references: { title: string; version: string }[];
  items: Evidence[];
};

export const stageReview: Record<PlanStage, { label: string; checks: Check[] }> = {
  basis: { label: '病历与评估', checks: ['chart', 'assessment'] },
  edit: { label: '方案草稿', checks: ['plan'] },
  publish: { label: '发布依据', checks: ['plan'] },
  progress: { label: '训练执行', checks: ['execution'] },
  followup: { label: '随访安排', checks: ['followup'] },
  completion: { label: '结案依据', checks: ['quality'] },
};

export function validateAdvice(result: Advice) {
  if (!Array.isArray(result?.items)) throw Error('未返回协作依据');
  const codes = new Set(result.items.map(item => item?.code));
  if (!/^[a-f0-9]{24}$/.test(result.run) || !['model', 'rules'].includes(result.source) ||
      !Array.isArray(result.references) || result.references.some(ref => typeof ref?.title !== "string" || typeof ref.version !== "string") ||
      result.items.length !== Object.keys(targets).length || Object.keys(targets).some(code => !codes.has(code as Check)) ||
      result.items.some(item => typeof item.attention !== 'boolean' ||
        [item.title, item.evidence, item.action].some(value => typeof value !== 'string' || !value.trim()))) {
    throw Error('协作结果不完整');
  }
  return result;
}

export function CoordinationReview({ advice, stage, onStage }: {
  advice: Advice; stage?: PlanStage; onStage?: (stage: PlanStage) => void;
}) {
  const current = stage ? stageReview[stage].checks : [];
  const rows = (items: Evidence[]) => items.map(item => {
    const target = targets[item.code];
    return <Box key={item.code} sx={{ py: 1 }}>
      <Typography fontWeight={600}>{item.title}{item.attention && ' · 需关注'}</Typography>
      <Typography variant="body2" color="text.secondary">{item.evidence}</Typography>
      {item.code === 'execution' && advice.periods && <ReportPeriods periods={advice.periods} />}
      <Typography variant="body2">{item.action}</Typography>
      {onStage && !current.includes(item.code) && <Button size="small" onClick={() => onStage(target.stage)}>
        {target.label}
      </Button>}
    </Box>;
  });
  const others = advice.items.filter(item => !current.includes(item.code));
  return <Stack divider={<Divider />}>
    {stage && <Box sx={{ borderLeft: 3, borderColor: 'primary.main', pl: 1.5, mb: 1 }}>
      <Typography variant="subtitle2">当前环节 · {stageReview[stage].label}</Typography>
      {rows(advice.items.filter(item => current.includes(item.code)))}
    </Box>}
    {stage && <Typography variant="subtitle2" pt={1}>其他环节 · {others.filter(item => item.attention).length} 项需关注</Typography>}
    {rows(others)}
    {advice.references.map((ref,i) => <Typography key={i} variant="body2" py={1}>
      已审资料索引：{ref.title} · {ref.version}（适用性待核对）
    </Typography>)}
  </Stack>;
}
