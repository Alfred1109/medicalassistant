import type { FillTask } from '../../services/formIntegrationService';

type Translate = (zh: string, en: string) => string;

const labels: Record<FillTask['status'], [string, string]> = {
  session_created: ['会话已创建', 'Session created'], waiting_fill: ['等待填写', 'Waiting for completion'],
  submitted: ['已提交', 'Submitted'], confirmed: ['待审阅（已核实）', 'Awaiting review (verified)'],
  cancelled: ['已取消', 'Cancelled'], failed: ['失败', 'Failed'],
};

export const FORM_FILL_STATUSES = Object.keys(labels);

export function fillTaskStatus(status: string, text: Translate) {
  const pair = labels[status as FillTask['status']];
  return Array.isArray(pair) ? text(...pair) : text('状态未知', 'Status unknown');
}

export function sourceAttentionMessage(attention: NonNullable<FillTask['sourceAttention']>, text: Translate) {
  let message = text('来源答卷已变更，请重新核验。', 'The source response changed. Recheck it before proceeding.');
  if (attention.eventType === 'response.restored') {
    message = text('来源已恢复。已完成的随访请先退回复核，再核验恢复版本。', 'The source restored this response. Reopen a completed follow-up before verifying the restored revision.');
  } else if (attention.eventType === 'response.returned') {
    message = text('来源已退回，原提交已保留。请为同一随访重新分配填报。', 'The source returned this response. Previous evidence is retained. Assign a new fill task for the follow-up.');
  } else if (attention.checkedAt) {
    message = text('已核对来源，请在随访中退回并重新提交。', 'Source checked. Return the follow-up for resubmission.');
  }
  return message;
}
