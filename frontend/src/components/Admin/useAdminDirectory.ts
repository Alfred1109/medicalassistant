import { useCallback, useEffect, useState } from 'react';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { useAdminId } from './useAdminScope';

type Load<T> = (signal: AbortSignal) => Promise<{data: T[]}>;

// A refresh may keep the previous list, but only for the same account and endpoint.
export function useAdminDirectory<T>(request: Load<T>, failure: string) {
  const actor = useAdminId();
  const load = useCallback(async (signal: AbortSignal) => {
    const {data} = await request(signal);
    if (!Array.isArray(data)) throw new Error('Invalid directory');
    return data;
  }, [request, actor]);
  const {data, loading, error, reload} = useAsyncResource(load, !!actor);
  const [previous, setPrevious] = useState<{load: typeof load; rows: T[]}>();
  useEffect(() => {
    if (data) setPrevious({load, rows: data});
  }, [load, data]);

  const {response, message} = (error ?? {}) as {
    response?: {status: number; statusText?: string; data?: {detail?: string}};
    message?: string;
  };
  const reason = response
    ? `${response.status} ${response.statusText || ''}${response.data?.detail ? ' (' + response.data.detail + ')' : ''}`
    : message || '未知错误';
  return {
    rows: data ?? (previous?.load === load ? previous.rows : []),
    isLoading: loading,
    error: error ? failure + ': ' + reason : null,
    reload,
  };
}
