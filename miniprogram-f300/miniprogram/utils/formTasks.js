const {
  SELF_TASK_FILTERS: selfTaskFilters,
  SELF_TASK_LAUNCH_STATUSES: selfTaskLaunchStatuses,
  STAFF_TASK_LAUNCH_STATUSES: staffTaskLaunchStatuses,
} = require('../shared/contracts');

function taskTime(value) {
  if (typeof value !== 'string' || !value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', { hour12: false });
}

function taskReceipt(task) {
  if (!['submitted', 'confirmed'].includes(task.status) && task.remoteStatus !== 'submitted') return null;
  const verified = task.status === 'confirmed';
  const confirmation = task.confirmation || {};
  return {
    taskId: task.id,
    responseId: confirmation.response_id || task.responseId || task.session?.responseId || '',
    submittedAt: taskTime(confirmation.submitted_at || task.submittedAt),
    confirmedAt: taskTime(task.confirmedAt || confirmation.verified_at),
    timeLabel: verified ? '提交时间' : '系统记录提交',
  };
}

module.exports = { selfTaskFilters, selfTaskLaunchStatuses, staffTaskLaunchStatuses, taskTime, taskReceipt };
