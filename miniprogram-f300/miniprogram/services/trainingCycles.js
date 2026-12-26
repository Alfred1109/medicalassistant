// Read one bounded page and reject inconsistent or duplicated results.
async function readTrainingCycles(request, planId, current, existing = [], expectedTotal) {
  const base = `/rehabilitation/plans/${encodeURIComponent(planId)}/training-cycles`;
  if (!current()) throw new Error('登录状态或方案已变化，请重新读取训练周期。');
  const page = await request(base + (existing.length ? `?skip=${existing.length}&limit=200` : ''));
  if (!current()) throw new Error('登录状态或方案已变化，请重新读取训练周期。');
  if (!page || !Array.isArray(page.items) || !Number.isSafeInteger(page.total) || page.total < 0 ||
      (expectedTotal !== undefined && page.total !== expectedTotal) || existing.length + page.items.length > page.total ||
      (existing.length < page.total && !page.items.length)) throw new Error('训练周期列表已变化，请重新读取。');
  const seen = new Set(existing.map(item => item.id));
  for (const item of page.items) {
    if (!item || !item.id || seen.has(item.id)) throw new Error('训练周期列表已变化，请重新读取。');
    seen.add(item.id);
  }
  return { items: [...existing, ...page.items], total: page.total, tracking: page.tracking || null };
}
module.exports = { readTrainingCycles };
