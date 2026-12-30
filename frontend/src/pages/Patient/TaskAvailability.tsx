import { Alert, Button, Stack, Typography } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import dashboardService, { type ActionableTodo, type TodoCenter } from '../../services/dashboardService';
import PatientDoctorHandoff from '../../components/Communication/PatientDoctorHandoff';

const messages: Record<string, [string, string]> = {
  care_stage_unavailable: ['康复阶段暂时无法核对。', 'Care stage unavailable.'],
  diary_unavailable: ["日记暂时无法读取。", "Daily log unavailable."],
  intake_unavailable: ["入组资料暂时无法读取。", "Intake unavailable."],
  questionnaires_unavailable: ['问卷任务暂时无法读取。', 'Questionnaire tasks are temporarily unavailable.'],
  questionnaires_incomplete: ['问卷任务较多，本次未能完整读取。', 'Some questionnaire tasks could not be listed.'],
  consents_unavailable: ['知情同意文档暂时无法读取。', 'Consent documents are temporarily unavailable.'],
  scheduled_training_unavailable: ['今日训练暂时无法读取。', 'Scheduled training unavailable.'],
  training_unavailable: ['训练补交任务暂时无法读取。', 'Training requests are temporarily unavailable.'],
  training_incomplete: ['部分训练补交任务暂未列出。', 'Some training requests could not be listed.'],
};

export function taskLabel(type: ActionableTodo['type'], text: ReturnType<typeof useInterface>['text']) {
  switch (type) {
    case 'intake': return text('完善资料', 'Update intake');
    case 'diary': return text('写日记', 'Log today');
    case 'scheduled_training': return text('去训练', 'Start training');
    case 'training_supplement': return text('补交训练视频', 'Add training evidence');
    case 'questionnaire': return text('填写问卷', 'Complete questionnaire');
    case 'consent': return text('查看知情同意', 'Review consent');
    default: return text('查看任务', 'Open task');
  }
}

export function WaitingStage({ stage }: { stage: NonNullable<TodoCenter['care_stage']> }) {
  const { text } = useInterface();
  const title = stage === 'intake_review' ? text('入组资料已提交，等待医护核对', 'Intake submitted, awaiting review')
    : stage === 'awaiting_assessment' ? text('资料已核对，等待初评', 'Intake reviewed, awaiting assessment')
    : stage === 'awaiting_plan' ? text('评估已完成，等待医护安排方案', 'Assessment complete, awaiting your plan') : null;
  return title && <Stack spacing={1} alignItems="flex-start">
    <Typography variant="subtitle1" fontWeight={600}>{title}</Typography>
    <PatientDoctorHandoff compact />
  </Stack>;
}

export async function loadPatientTasks(signal: AbortSignal) {
  const data = await dashboardService.getTodoCenter(signal);
  if (!Array.isArray(data?.items) || !Array.isArray(data.source_errors)) throw Error('待办列表格式无效');
  if (data.care_stage != null && !['intake_review', 'awaiting_assessment', 'awaiting_plan'].includes(data.care_stage)
    || data.outcome_plan_id != null && (typeof data.outcome_plan_id !== 'string' || !data.outcome_plan_id || data.care_stage)) {
    throw Error('康复阶段格式无效');
  }
  return data;
}

export default function TaskAvailability({ codes, retry }: { codes: string[]; retry: () => void }) {
  const { text } = useInterface();
  if (!codes.length) return null;
  return <Alert severity="warning" sx={{ my: 1, overflowWrap: 'anywhere' }}>
    {codes.map(code => {
      const message = messages[code];
      return Array.isArray(message) ? text(...message) : text('部分待办来源暂时不可用。', 'Some tasks are unavailable.');
    }).join(' ')} {text('当前列表可能不完整。', 'This list may be incomplete.')}
    <Button size="small" color="inherit" sx={{ textDecoration: 'underline' }} onClick={retry}>
      {text('重新读取待办', 'Retry tasks')}
    </Button>
  </Alert>;
}
