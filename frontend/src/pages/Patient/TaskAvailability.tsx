import { Alert, Button } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import dashboardService from '../../services/dashboardService';

const messages: Record<string, [string, string]> = {
  diary_unavailable: ["日记暂时无法读取。", "Daily log unavailable."],
  intake_unavailable: ["入组资料暂时无法读取。", "Intake unavailable."],
  questionnaires_unavailable: ['问卷任务暂时无法读取。', 'Questionnaire tasks are temporarily unavailable.'],
  questionnaires_incomplete: ['问卷任务较多，本次未能完整读取。', 'Some questionnaire tasks could not be listed.'],
  consents_unavailable: ['知情同意文档暂时无法读取。', 'Consent documents are temporarily unavailable.'],
  training_unavailable: ['训练补交任务暂时无法读取。', 'Training requests are temporarily unavailable.'],
  training_incomplete: ['部分训练补交任务暂未列出。', 'Some training requests could not be listed.'],
};

export async function loadPatientTasks(signal: AbortSignal) {
  const data = await dashboardService.getTodoCenter(signal);
  if (!Array.isArray(data?.items) || !Array.isArray(data.source_errors)) throw Error('待办列表格式无效');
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
