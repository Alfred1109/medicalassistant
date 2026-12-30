import api from './httpClient';
import type {
  CatalogCenter, CatalogForm, CatalogProject, CatalogResult, CatalogSubject,
  AddPatientContext, CreatePatientLink, LocalLinkPatient, PatientLink, PatientLinksResult, PatientReference,
  CreateFormBinding, FormBinding, FormBindingsResult, ImportedPerson, ImportedPeopleResult, ImportedRole,
  IntegrationRunItem, ProjectSyncResult, ProjectSyncState, SyncedFormsResult,
} from '../types/formCatalog';

const ROOT = '/integrations/forms';
interface RosterResult {
  next_pending?: { page: number; person: ImportedPerson } | null;
  counts?: Record<string,number>; people: ImportedPerson[]; total: number; clinicians: ImportedPerson[]; staff_count: number; }
interface PageQuery { limit?: number; cursor?: string; }

export interface StaffPreview {account_id:string; name:string; role:ImportedRole; member_name:string; member_ref:string; project_id:number; revision:string}
export const formCatalog = {
  previewStaff: (project:number, member_ref:string, email?:string) => api.post<(StaffPreview & {email?:string}) | {can_create:true; email:string; member_ref:string; member_name:string; project_id:number}>(`${ROOT}/catalog/projects/${project}/staff-account`, {member_ref,email}),
  linkStaff: (project:number, member_ref:string, email:string|undefined, expected:StaffPreview, evidence_reference:string) => api.post<ImportedPerson>(`${ROOT}/catalog/projects/${project}/staff-account`, {member_ref,email,expected,evidence_reference}),
  projects: (query: PageQuery = {}, signal?: AbortSignal) => api.get<CatalogResult<CatalogProject>>(`${ROOT}/catalog/projects`, { params: query, signal }),
  importedPeople: (projectId: number, signal: AbortSignal, params: {
    skip: number; limit: number; search: string; progress: string; kind: string; role: string; center_id?: number; order: string;
  }) => {
    const { search, ...filters } = params;
    const url = `${ROOT}/catalog/projects/${projectId}/people`;
    // Keep patient names out of request URLs and access logs.
    return search.trim() ? api.post<RosterResult>(url + '/search', { search }, { signal, params: filters })
      : api.get<RosterResult>(url, { signal, params: filters });
  },
  projectRuns: (project_id: number, signal: AbortSignal) =>
    api.get<{ runs: IntegrationRunItem[]; total?: number }>(
      `${ROOT}/catalog/runs`, { params: { project_id }, signal }),
  projectSyncStates: (signal?: AbortSignal) =>
    api.get<{ projects: ProjectSyncState[] }>(`${ROOT}/catalog/project-sync`, { signal }),
  projectSyncState: (projectId: number, signal?: AbortSignal) =>
    api.get<ProjectSyncState>(`${ROOT}/catalog/projects/${projectId}/sync`, { signal }),
  updateProjectSync: (projectId: number, body: { auto_sync_enabled: boolean; project_name?: string; interval_seconds?: number }) =>
    api.put<ProjectSyncState>(`${ROOT}/catalog/projects/${projectId}/sync`, body),
  triggerProjectSync: (projectId: number, body: { project_name?: string; sync_people?: boolean; sync_forms?: boolean } = {}) =>
    api.post<ProjectSyncResult>(`${ROOT}/catalog/projects/${projectId}/sync`, body),
  syncedForms: (projectId: number, signal?: AbortSignal) =>
    api.get<SyncedFormsResult>(`${ROOT}/catalog/projects/${projectId}/synced-forms`, { signal }),
  retryRun: (runId: string) =>
    api.post<{ run?: IntegrationRunItem; forms?: ProjectSyncResult['forms']; state?: ProjectSyncState }>(`${ROOT}/catalog/runs/${encodeURIComponent(runId)}/retry`),
  importPeople: (projectId: number) => api.post<ImportedPeopleResult>(`${ROOT}/catalog/projects/${projectId}/people/import`),
  assignImportedRole: (userId: string, role: ImportedRole, evidence_reference: string, expected_role: ImportedRole, project_id: number) => api.post<ImportedPerson>(`${ROOT}/catalog/people/${encodeURIComponent(userId)}/role`, { role, evidence_reference, expected_role, project_id }),
  setImportedCare: (patientId: string, practitionerId: string, assigned: boolean, evidence_reference: string) => api.post<ImportedPerson>(`${ROOT}/catalog/people/${encodeURIComponent(patientId)}/care`, { practitioner_id: practitionerId, assigned, evidence_reference }),
  centers: (projectId: number, query: PageQuery = {}, signal?: AbortSignal) => api.get<CatalogResult<CatalogCenter>>(`${ROOT}/catalog/projects/${projectId}/centers`, { params: query, signal }),
  subjects: (projectId: number, centerId: number, query: PageQuery & { include_names?: boolean } = {}, signal?: AbortSignal) => api.get<CatalogResult<CatalogSubject>>(`${ROOT}/catalog/projects/${projectId}/subjects`, { params: { ...query, center_id: centerId, status: 'all' }, signal }),
  forms: (projectId: number, query: PageQuery = {}, signal?: AbortSignal) => api.get<CatalogResult<CatalogForm>>(`${ROOT}/catalog/projects/${projectId}/forms`, { params: { ...query, status: 'active' }, signal }),
  formVersion: (projectId: number, formId: number, signal?: AbortSignal) => api.get<{ source: CatalogProject['source']; form: CatalogForm; version: NonNullable<CatalogForm['current_version']> }>(`${ROOT}/catalog/projects/${projectId}/forms/${formId}/version`, { signal }),
  patientReference: (projectId: number, centerId: number, subjectId: number, signal?: AbortSignal) => api.get<PatientReference>(`${ROOT}/catalog/projects/${projectId}/centers/${centerId}/subjects/${subjectId}/patient-reference`, { signal }),
  localPatients: (skip = 0, limit = 100, signal?: AbortSignal) => api.get<LocalLinkPatient[]>('/admin/patients', { params: { skip, limit }, signal }),
  links: (skip = 0, limit = 20, signal?: AbortSignal) => api.get<PatientLinksResult>(`${ROOT}/patient-links`, { params: { skip, limit }, signal }),
  createLink: (body: CreatePatientLink) => api.post<PatientLink>(`${ROOT}/patient-links`, body),
  revokeLink: (id: string, reason: string) => api.post<{ id: string; status: 'revoked'; revoked_at: string }>(`${ROOT}/patient-links/${encodeURIComponent(id)}/revoke`, { reason }),
  addLinkContext: (id: string, body: AddPatientContext) => api.post<Pick<PatientLink, 'id' | 'reference' | 'status'>>(`${ROOT}/patient-links/${encodeURIComponent(id)}/contexts`, body),
  formBindings: (skip = 0, limit = 20, signal?: AbortSignal) => api.get<FormBindingsResult>(`${ROOT}/form-bindings`, { params: { skip, limit }, signal }),
  createFormBinding: (body: CreateFormBinding) => api.post<FormBinding>(`${ROOT}/form-bindings`, body),
  revokeFormBinding: (id: string, reason: string) => api.post<{ id: string; status: 'revoked'; revoked_at: string }>(`${ROOT}/form-bindings/${encodeURIComponent(id)}/revoke`, { reason }),
};

export function isStaleReview(error: unknown): boolean {
  const detail = (error as { response?: { data?: { detail?: { code?: string; error?: string } } } })?.response?.data?.detail;
  const code = detail?.code || detail?.error;
  return !!code && ['SOURCE_REFERENCE_CHANGED', 'FORM_DEFINITION_CHANGED', 'FORM_SOURCE_CHANGED',
    'FORM_VERSION_NOT_CURRENT', 'FORM_DEFINITION_NOT_PUBLISHED'].includes(code);
}

export function formCatalogError(error: unknown, fallback: string): string {
  const value = error as { response?: { status?: number; data?: { detail?: unknown; message?: unknown; } }; message?: unknown };
  const detail = value?.response?.data?.detail;
  if (value?.response?.status === 403) return '当前账号没有访问这项来源资料的权限。';
  if (detail && typeof detail === 'object' && 'message' in detail && typeof detail.message === 'string') return detail.message;
  if (typeof detail === 'string') return detail;
  if (typeof value?.response?.data?.message === 'string') return value.response.data.message;
  return fallback;
}
