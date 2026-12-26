/** Translate known legacy plan states without hiding unfamiliar stored values. */
export function planStatusLabel(status?: string): string {
  const labels: Record<string, string> = {
    active: '进行中', completed: '已完成', archived: '已归档',
    cancelled: '已取消', canceled: '已取消', paused: '已暂停', draft: '草稿',
  };
  return status ? labels[status] || status : '状态未记录';
}
