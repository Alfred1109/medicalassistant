/** Validate one bounded page before adding it to the displayed cycle list. */
export async function readTrainingCycles<T extends { id: string }>(
  load: (skip: number) => Promise<{ items: T[]; total?: number }>,
  existing: T[] = [], expectedTotal?: number,
): Promise<{ items: T[]; total: number }> {
  const page = await load(existing.length);
  if (!page || !Array.isArray(page.items)) throw new Error('训练周期数据格式异常');
  const total = page.total ?? (existing.length === 0 && page.items.length < 200 ? page.items.length : NaN);
  if (!Number.isSafeInteger(total) || total < 0 || (expectedTotal !== undefined && total !== expectedTotal) ||
      existing.length + page.items.length > total || (existing.length < total && !page.items.length)) {
    throw new Error('训练周期列表已变化，请重新读取。');
  }
  const seen = new Set(existing.map(item => item.id));
  for (const item of page.items) {
    if (!item || !item.id || seen.has(item.id)) throw new Error('训练周期列表已变化，请重新读取。');
    seen.add(item.id);
  }
  return { items: [...existing, ...page.items], total };
}
