import { useCallback } from 'react';
import { assignedPatientsApi } from '../services/api';
import httpClient from '../services/httpClient';
import { mergePatientBatches } from '../services/patientList';
import type { Patient } from '../types/patient.types';
import { useAsyncResource } from './useAsyncResource';

/** Fetch a bounded, server-filtered slice of the current actor's patient directory. */
export function usePatientDirectory(role: string, actorId: string, q: string, page: number, pageSize: number, open = true) {
  const load = useCallback(async (signal: AbortSignal) => {
    const params = { skip: page * pageSize, limit: pageSize + 1, ...(q && { q }) };
    const { data } = role === 'admin'
      ? await httpClient.get<Patient[]>('/admin/clinical-patients', { params, signal })
      : await assignedPatientsApi(role).getPatients(params, signal);
    if (!Array.isArray(data)) throw new Error('患者目录响应格式无效');
    return { patients: mergePatientBatches(data.slice(0, pageSize), []), hasMore: data.length > pageSize };
  }, [role, actorId, q, page, pageSize]);
  return useAsyncResource(load, Boolean(actorId && open && ['doctor', 'health_manager', 'admin'].includes(role)));
}
