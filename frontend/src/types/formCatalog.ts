export interface CatalogSource { system: string; environment: string; }
export interface CatalogPage { limit: number; has_more: boolean; next_cursor: string | null; }
export interface CatalogResult<T> { data: T[]; page: CatalogPage; }
export interface CatalogProject { project_id: number; name: string; status: string; source: CatalogSource; }
export interface CatalogCenter { center_id: number; project_id: number; name: string | null; center_code: string; status: string; }
export interface CatalogSubject { display_name?: string | null; subject_id: number; project_id: number; center_id: number | null; code: string; status: string; }
export interface CatalogForm {
  form_id: number; project_id: number; title: string; status: string;
  current_version: null | { form_id: number; family_id: number; version: number; version_state: string; definition_sha256: string | null; };
}
export interface PatientReference {
  source: CatalogSource; project_id: number; center_id: number; subject_id: number;
  patient_id: number; patient_archive_id: number;
}
export interface PatientLink {
  local_patient_name?: string | null;
  id: string; local_patient_id: string; reference: PatientReference;
  references?: PatientReference[];
  status: string; verified_at: string; revoked_at?: string | null;
}
export interface PatientLinksResult { items: PatientLink[]; skip: number; limit: number; total: number; }
export interface LocalLinkPatient { id: string; name?: string; status?: string; }
export interface CreatePatientLink {
  expected_reference: CatalogSource & Pick<PatientReference, 'patient_id' | 'patient_archive_id'>;
  local_patient_id: string; project_id: number; center_id: number; subject_id: number;
  evidence_reference: string; identity_verified: true;
}
export type AddPatientContext = Omit<CreatePatientLink, 'local_patient_id'>;
export type FormPurpose = 'initial_assessment' | 'followup' | 'reassessment';
export interface FormBinding {
  id: string; project_id: number; form_id: number; version: number; title: string;
  version_ref: NonNullable<CatalogForm['current_version']>;
  purpose: FormPurpose; status: string; verified_at: string;
}
export interface FormBindingsResult { items: FormBinding[]; skip: number; limit: number; total: number; }
export type ImportedRole = 'unassigned' | 'patient' | 'doctor' | 'health_manager';
export interface ImportedPerson {
  staff_local_link?: boolean; member_name?: string; account_active?: boolean;
  link_state?: 'linked' | 'pending' | 'incomplete';
  role_mutable: boolean;
  source_memberships?: { center_id: number | null; role: string }[];
  source_account_active?: boolean | null;
  id: string; name: string; role: ImportedRole; source_kind: 'subject' | 'member';
  subject_id?: number | null; center_id?: number | null; source_roles?: string[];
  source_person_ref: string; source_project_id: number; subject_code?: string | null;
  practitioners: string[]; health_managers: string[];
}
export interface ImportedPeopleResult { created: number; existing: number; people: ImportedPerson[]; }
export interface CreateFormBinding {
  expected_source: CatalogSource;
  expected_definition_sha256: string;
  project_id: number; form_id: number; version: number; purpose: FormPurpose;
  evidence_reference: string; confirmed: true;
}
export interface ProjectSyncState {
  source_origin: string;
  project_id: number;
  project_name?: string | null;
  auto_sync_enabled: boolean;
  interval_seconds: number;
  status: 'idle' | 'running' | 'succeeded' | 'failed';
  last_attempt_at: string | null;
  last_success_at: string | null;
  last_people_sync_at: string | null;
  last_forms_sync_at: string | null;
  last_people_result: { created: number; existing: number } | null;
  last_forms_result: { total: number; new: number; updated: number; closed: number; version_changed: number } | null;
  last_error_code: string | null;
  last_error_message: string;
  consecutive_failures: number;
  next_attempt_at: string | null;
  scheduler_enabled: boolean;
}
export interface ProjectSyncResult {
  state: ProjectSyncState;
  people: { created: number; existing: number } | null;
  forms: { total: number; new: number; updated: number; closed: number; version_changed: number } | null;
}
export interface SyncedFormItem {
  form_id: number;
  project_id: number;
  title: string;
  status: string;
  current_version: CatalogForm['current_version'];
  synced_at: string | null;
  missing_from_source: boolean;
  source_closed: boolean;
  has_newer_version: boolean;
  bindings: Array<{
    id: string;
    purpose: FormPurpose;
    version: number;
    version_ref?: CatalogForm['current_version'];
    verified_at: string | null;
  }>;
}
export interface SyncedFormsResult {
  items: SyncedFormItem[];
  total: number;
  sync_state: ProjectSyncState;
}
export interface IntegrationRunItem {
  id: string;
  kind: string;
  project_id: number;
  status: string;
  started_at?: string;
  finished_at: string;
  created?: number | null;
  existing?: number | null;
  error_code?: string | null;
  message?: string;
}
