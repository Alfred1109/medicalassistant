const selfTaskFilters = [
  { value: '', label: '全部' },
  { value: 'pending', label: '待填写' },
  { value: 'submitted', label: '待核实' },
  { value: 'confirmed', label: '已核实' },
  { value: 'closed', label: '已关闭' },
];

const selfTaskLaunchStatuses = ['assigned', 'active'];
const staffTaskLaunchStatuses = ['session_created', 'waiting_fill'];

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
