export const CLINICAL_RECORD_TABS = ['portrait', 'education', 'reports', 'voice', 'indicators', 'scope'];

export type PatientDirectoryContext = { actorId: string; role: string; keyword: string; page: number; patientId: string; patientName: string };

export function patientWorkspaceReturn(role: string, patientId: string, destination: unknown): string {
  const workspace = role === 'health_manager' ? '/app/health-manager/clinical' : '/app/doctor/clinical';
  const fallback = `${workspace}?patientId=${encodeURIComponent(patientId)}`;
  if (typeof destination !== 'string' || !destination.startsWith(workspace + '?')) return fallback;
  const params = new URLSearchParams(destination.slice(workspace.length + 1));
  if (params.get('patientId') !== patientId) return fallback;
  const tab = params.get('tab');
  return tab && tab !== 'portrait' && CLINICAL_RECORD_TABS.includes(tab)
    ? `${fallback}&tab=${tab}` : fallback;
}
