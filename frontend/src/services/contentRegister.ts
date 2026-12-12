import httpClient from './httpClient';

export const contentRegisterPath = '/clinical/content-register';
export const contentStatuses = {
  draft: ['草稿', 'Draft'],
  pending: ['待医生审核', 'Awaiting medical review'],
  returned: ['已退回', 'Returned'],
  approved: ['审核通过', 'Approved'],
  archived: ['已归档', 'Archived'],
} as const;
export type ReferenceStatus = keyof typeof contentStatuses;

export async function listReferences<T extends { status: ReferenceStatus }>(
  status: ReferenceStatus | '', skip: number, limit: number, signal: AbortSignal,
) {
  const { data } = await httpClient.get<{ items: T[]; total: number }>(contentRegisterPath, {
    signal, params: { skip, limit, status: status || undefined },
  });
  if (!Array.isArray(data?.items) || !Number.isSafeInteger(data.total) || data.total < data.items.length ||
      data.items.some(row => !Object.prototype.hasOwnProperty.call(contentStatuses, row.status) || (status && row.status !== status))) {
    throw new Error('Invalid content registry');
  }
  return data;
}
