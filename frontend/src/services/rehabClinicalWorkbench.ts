import api from './httpClient';
import type { PublishedRehabCourse, PublishedRehabItem, PublishedRehabPlan, PatientRehabFeedback } from './rehabPublications';

export interface ClinicalPlan {
  condition?: string | null; content_revision?: number; completion?: unknown;
  published_version_id?: string | null; active_draft_version_id?: string | null; has_publication_history?: boolean;
  _id: string; name: string; patient_id: string; description?: string; goal?: string;
  start_date?: string; end_date?: string | null; frequency?: string | null; status?: string;
}
export interface DraftContent {
  name: string; description: string; goal: string; start_date: string;
  end_date?: string | null; frequency?: string | null; patient_instructions?: string | null;
}
export interface DraftItem extends Omit<PublishedRehabItem, 'item_id'> {
  item_id?: string;
  applicability_conditions?: string[] | null;
  patient_instructions?: string | null;
  course?: PublishedRehabCourse | null;
}
// T72 禁忌规则命中提示（warn 不阻断，block 阻断发布）
export interface ContraindicationFinding {
  rule_id?: string; level?: 'warn' | 'block'; scope?: string; item_id?: string;
  item_name?: string; message?: string; status?: string; source?: string;
}
export interface ContraindicationReport {
  warnings?: ContraindicationFinding[]; blocks?: ContraindicationFinding[]; checked_at?: string;
}
// T72 发布签署记录（医护侧可见；患者投影不含签署内容）
export interface PublicationSignature {
  signed_by: string; signed_by_role?: string; signed_at: string;
  declaration: string; declaration_status?: string; declaration_acknowledged?: boolean;
  medication_reconciled?: boolean;
  confirmation_note?: string; snapshot_hash: string;
}
export interface SignatureDeclaration {
  declaration: string; status?: string; source?: string;
}
export interface GenerationBasis {
  followup_id: string; review_id: string; version: number; submission_id: string;
  source: 'manual_entry' | 'external_form'; response_id?: number; response_revision?: number;
}
export interface GenerationBasisPreview {
  basis: GenerationBasis; reviewed_at?: string | null; visit_type?: string | null;
  visit_name?: string | null; visit_code?: string | null;
  matching_definition?: { sha256: string; questions: string[] } | null;
}
export type GenerationCategory = Exclude<DraftItem['intervention_type'], 'questionnaire'>;
export interface ReviewedDraftRule {
  source: GenerationBasis['source']; definition_sha256: string; question_id: string; equals: string;
  clinical_reference: string; item: DraftItem; confirmed: true;
}
export interface SignedDraftRule extends ReviewedDraftRule { id: string; signed_at: string }
export interface ComprehensiveGeneration {
  rules: { id: string; signed_by: string; clinical_reference: string; intervention_type: GenerationCategory }[];
  missing_categories: GenerationCategory[];
  definition_sha256: string;
}
export interface ClinicalDraft {
  id: string; revision: number; version_no: number; content: DraftContent; items: DraftItem[];
  contraindication_findings?: ContraindicationReport | null;
  generation_basis?: GenerationBasis | null;
  comprehensive_generation?: ComprehensiveGeneration | null;
}
export interface DraftState {
  tracking?: {goal: string; due: string; pending: number; checked_at?: string};
  plan_id: string; draft: ClinicalDraft | null; published_version_id: string | null;
  published_source_review_required?: boolean;
  completion_reassessment_id?: string | null;
  completion_signed_by?: string | null;
  published_generation?: ComprehensiveGeneration | null;
  publication_revision: number; has_publication_history: boolean;
  published?: PublishedRehabPlan | null; signature?: PublicationSignature | null;
}
export interface CompletionReassessment {
  id: string;
  version: number;
  title: string;
  reviewed_at: string;
}
export interface ClinicalFeedback extends PatientRehabFeedback {
  plan_id: string; submitted_at?: string; cycle_id?: string | null;
  intervention_type?: 'exercise' | 'diet' | 'medication' | 'psychology' | null;
  clinical_review?: { status: 'pending' | 'verified' | 'return_for_supplement'; revision: number;
    note?: string | null; reviewed_at?: string | null };
  supplements?: { id: string; note: string; submitted_at: string; attachments?: { id: string; content_type: string; name: string }[] }[];
}
export interface TrainingCycle {
  id: string; plan_id: string; title: string; start_date: string; end_date: string;
  status: 'open' | 'accepted'; revision: number;
  acceptance?: { status: 'accepted'; note: string; accepted_at: string };
  pending_reviews_count?: number; feedback_count?: number; verified_count?: number;
}
const publicationPath = '/rehabilitation/publications';
const planPath = (id: string) => `${publicationPath}/plans/${encodeURIComponent(id)}`;
const rulePath = `${publicationPath}/generation-rules`;

export const rehabClinicalWorkbench = {
  plans: (patientId: string, skip: number, limit: number, signal?: AbortSignal) => api.get<ClinicalPlan[]>(
    '/rehabilitation/plans', { params: { patient_id: patientId, skip, limit }, signal }),
  get: (id: string, signal?: AbortSignal) => api.get<ClinicalPlan>(`/rehabilitation/plans/${encodeURIComponent(id)}`, { signal }),
  create: (patientId: string, content: DraftContent, condition?: string) => api.post<ClinicalPlan>('/rehabilitation/plans', {
    patient_id: patientId, name: content.name, description: content.description, goal: content.goal,
    ...(condition && { condition }),
    start_date: content.start_date, end_date: content.end_date || null, frequency: content.frequency || null,
    status: 'draft', exercises: [],
  }),
  // Edit base information only. A clinical version is saved/signed through the publication workflow.
  updateBase: (plan: ClinicalPlan, content: DraftContent, condition: string) =>
    api.put<ClinicalPlan>(`/rehabilitation/plans/${encodeURIComponent(plan._id)}`, {
      name: content.name, description: content.description, goal: content.goal,
      end_date: content.end_date || null, frequency: content.frequency || null, condition: condition || null,
      expected_content_revision: plan.content_revision ?? 0,
    }),
  draft: (id: string, signal?: AbortSignal) => api.get<DraftState>(`${planPath(id)}/draft`, { signal }),
  save: (id: string, body: { request_id: string; expected_draft_id: string | null;
    expected_draft_revision: number | null; content: DraftContent; items: DraftItem[] }) => api.put<DraftState>(`${planPath(id)}/draft`, body),
  generationBasis: (id: string, signal?: AbortSignal) =>
    api.get<GenerationBasisPreview>(`${planPath(id)}/draft/generation-basis`, { signal }),
  generate: (id: string, body: { request_id: string; expected_draft_id: string | null;
    expected_draft_revision: number | null; content: DraftContent; basis: GenerationBasis; reviewed_summary: string; replace_generated: boolean }) =>
    api.post<DraftState>(`${planPath(id)}/draft/generate`, body, { timeout: 35000 }),
  generateComprehensive: (id: string, body: { request_id: string; expected_draft_id: string | null;
    expected_draft_revision: number | null; content: DraftContent; basis: GenerationBasis; replace_generated: boolean }) =>
    api.post<DraftState>(`${planPath(id)}/draft/generate-comprehensive`, body, { timeout: 35000 }),
  generationRules: (skip: number, limit: number, signal?: AbortSignal) =>
    api.get<{ items: SignedDraftRule[]; total: number }>(rulePath,
      { params: { skip, limit }, signal }),
  signGenerationRule: (body: ReviewedDraftRule) => api.post<SignedDraftRule>(rulePath, body),
  retireGenerationRule: (id: string) => api.delete(`${rulePath}/${encodeURIComponent(id)}`),
  publish: (id: string, body: { request_id: string; draft_id: string; expected_draft_revision: number;
    expected_publication_id: string | null; confirmed: true; declaration_acknowledged?: true;
    medication_reconciled?: true; training_replacement_confirmed?: true;
    confirmation_note: string }) => api.post(`${planPath(id)}/publish`, body),
  withdraw: (id: string, body: { request_id: string; expected_publication_id: string;
    reason: string; action: 'withdraw' | 'cancel' | 'archive' }) => api.post(`${planPath(id)}/withdraw`, body),
  completionReassessments: (id: string, signal?: AbortSignal) =>
    api.get<{ items: CompletionReassessment[] }>(`${planPath(id)}/completion-reassessments`, { signal }),
  complete: (id: string, body: { request_id: string; expected_publication_id: string; reassessment_id: string;
    expected_reassessment_version: number; confirmed: true; note: string }) => api.post(`${planPath(id)}/complete`, body),
  signatureDeclaration: (signal?: AbortSignal) => api.get<SignatureDeclaration>(
    '/rehabilitation/publications/signature-declaration', { signal }),
  contraindicationRules: (signal?: AbortSignal) => api.get<{ rules: { rule_id?: string;
    level?: string; scope?: string; description?: string; status?: string; source?: string }[] }>(
    '/rehabilitation/publications/contraindication-rules', { signal }),
  feedback: (id: string, skip: number, limit: number, signal?: AbortSignal, feedbackId?: string) => api.get<{
    items: ClinicalFeedback[]; total: number; skip: number; limit: number;
  }>(`/rehabilitation/plans/${encodeURIComponent(id)}/patient-feedback`, { params: { skip, limit, feedback_id:feedbackId }, signal }),
  reviewFeedback: (planId: string, feedbackId: string, body: { expected_revision: number;
    status: 'verified' | 'return_for_supplement'; note: string }) => api.post<{ feedback: ClinicalFeedback }>(
    `/rehabilitation/plans/${encodeURIComponent(planId)}/patient-feedback/${encodeURIComponent(feedbackId)}/review`, body),
  trainingCycles: (planId: string, signal?: AbortSignal, skip = 0) => api.get<{ items: TrainingCycle[]; total: number }>(
    `/rehabilitation/plans/${encodeURIComponent(planId)}/training-cycles`, { signal, ...(skip > 0 && { params: { skip, limit: 200 } }) }),
  createTrainingCycle: (planId: string, body: { request_id: string; title: string; start_date: string; end_date: string }) =>
    api.post<{ cycle: TrainingCycle; created: boolean }>(`/rehabilitation/plans/${encodeURIComponent(planId)}/training-cycles`, body),
  updateTrainingCycle: (planId: string, cycleId: string, body: { request_id: string; expected_revision: number;
    title: string; start_date: string; end_date: string }) => api.put<{ cycle: TrainingCycle; updated: boolean }>(
    `/rehabilitation/plans/${encodeURIComponent(planId)}/training-cycles/${encodeURIComponent(cycleId)}`, body),
  acceptTrainingCycle: (planId: string, cycleId: string, body: { request_id: string; expected_revision: number; note: string }) =>
    api.post<{ cycle: TrainingCycle; created: boolean }>(
      `/rehabilitation/plans/${encodeURIComponent(planId)}/training-cycles/${encodeURIComponent(cycleId)}/acceptance`, body),
};
