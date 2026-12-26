import { useCallback } from 'react';
import api from '../services/httpClient';
import { useAsyncResource } from './useAsyncResource';

export interface PatientOption { id: string; name: string; diagnosis?: string; age?: number | null; gender?: string }

/** Resolve a scoped link whose authorized patient is outside the first directory page. */
export function useScopedPatientOption(role?: string, actorId?: string, missingPatientId?: string) {
  const enabled = Boolean(actorId && missingPatientId) && (role === 'doctor' || role === 'health_manager' || role === 'admin');
  const load = useCallback(async (signal: AbortSignal): Promise<PatientOption> => {
    const prefix = role === 'health_manager' ? '/health-managers' : '/doctors';
    const id = missingPatientId!;
    if (role === 'admin') {
      const { data } = await api.get<PatientOption[]>('/admin/clinical-patients', {
        params: { q: id, skip: 0, limit: 20 }, signal,
      });
      const patient = Array.isArray(data) && data.find(row => row.id === id);
      if (!patient || !patient.name?.trim()) throw new Error('无法核实所选患者信息');
      return patient;
    }
    const { data } = await api.get<{ name?: string }>(`${prefix}/health-records/${encodeURIComponent(id)}`, { signal });
    if (!data || typeof data.name !== 'string' || !data.name.trim()) throw new Error('无法读取所选患者信息');
    return { id, name: data.name };
  }, [role, actorId, missingPatientId]);
  return useAsyncResource(load, enabled);
}
