export const PATIENT_LIST_PAGE_SIZE = 50;

type IdentifiedItem = { id: string };

// 归并患者条目，按 id 去重并保持顺序。
// 非法元素（缺失字符串 id）不进入结果，与患者选择器的名单校验同口径。
export function mergePatientBatches<T extends IdentifiedItem>(
  base: T[] | null | undefined,
  extra: T[] | null | undefined,
): T[] {
  const merged: T[] = [];
  const known = new Set<string>();
  for (const item of [...(base ?? []), ...(extra ?? [])]) {
    if (!item || typeof item.id !== 'string' || !item.id || known.has(item.id)) continue;
    known.add(item.id);
    merged.push(item);
  }
  return merged;
}
