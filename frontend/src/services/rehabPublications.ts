import api from './httpClient';

export type RehabInterventionType = 'diet' | 'exercise' | 'medication' | 'psychology' | 'questionnaire' | 'monitoring' | 'education' | 'physiotherapy';

// T72 结构化处方增量字段（疗程 / 执行要求）；历史快照可能没有这两个字段
export interface PublishedRehabCourse {
  duration_days?: number | null;
  sessions_total?: number | null;
  note?: string | null;
  phase?: string | null;
  progression_rule?: string | null;
}

export interface PublishedRehabItem {
  item_id: string;
  intervention_type: RehabInterventionType;
  name: string;
  description?: string | null;
  schedule?: Record<string, unknown> | null;
  course?: PublishedRehabCourse | null;
  training_slots?: string[];
  execution_requirements?: string[] | null;
  patient_instructions?: string | null;
  guidance_video_url?: string | null;
  guidance_image_urls?: string[] | null;
  contraindications?: string[] | null;
  diet_fields?: Record<string, unknown> | null;
  medication_fields?: Record<string, unknown> | null;
  psychology_fields?: Record<string, unknown> | null;
  questionnaire_task_id?: string;
  questionnaire_phase?: 'before_training' | 'after_training' | null;
  questionnaire_status?: string | null;
}

export interface PublishedRehabPlan {
  id: string;
  training_today?: { date: string; total: number; submitted: number; items: Array<{
    item_id: string; name: string; slot: string; feedback_id?: string;
    status: 'pending' | 'submitted' | 'verified' | 'return_for_supplement';
  }> };
  version_id: string;
  publication_revision: number;
  published_at: string;
  completion?: { completed_at: string; note: string };
  content: { name: string; description?: string | null; goal?: string | null;
    start_date?: string | null; end_date?: string | null; frequency?: string | null;
    patient_instructions?: string | null };
  items: PublishedRehabItem[];
}

export interface PublishedRehabPage {
  items: PublishedRehabPlan[];
  total: number;
  status_counts: { active: number; completed: number };
  skip: number;
  limit: number;
}

export interface PatientRehabAttachment {
  id: string;
  content_type: string;
  name: string;
}

export interface MealEstimate { kcal: number; protein_g: number; fat_g: number; carbs_g: number }
export interface MealDraft { food_and_portions: string; estimate: MealEstimate; comparison: string[] }

export interface DietDiaryEntry {
  estimate?: MealEstimate;
  estimate_confirmed?: true;
  meal_type: 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'other';
  food_and_portions: string;
}

export interface MedicationDoseEntry {
  scheduled_date: string;
  scheduled_time: string;
  status: 'taken' | 'skipped';
}

export interface PatientRehabFeedback {
  event_id?: string;
  plan_id?: string;
  id: string;
  version_id: string;
  prescription_item_id: string;
  training_slot?: string | null;
  execution_status: 'completed' | 'partial' | 'not_done';
  feelings: string;
  performed_at: string;
  attachments?: PatientRehabAttachment[];
  cycle_id?: string | null;
  intervention_type?: RehabInterventionType | null;
  diet_log?: DietDiaryEntry | null;
  medication_log?: MedicationDoseEntry | null;
  review_history?: NonNullable<PatientRehabFeedback['clinical_review']>[];
  clinical_review?: { status: 'pending' | 'verified' | 'return_for_supplement'; revision: number; note?: string | null; reviewed_at?: string | null } | null;
  supplements?: { id: string; note: string; submitted_at: string; attachments?: PatientRehabAttachment[] }[];
}

export interface FeedbackOverview {
  days: { date: string; count: number }[];
  review_counts: { pending: number; return_for_supplement: number; verified: number };
}

export interface PatientTrainingCycle {
  id: string; title: string; start_date: string; end_date: string; status: 'open' | 'accepted';
  acceptance?: { note: string; accepted_at: string } | null;
}

export interface PoseJointRom {
  motion_cycles?: number | null;
  label: string;
  min_deg: number;
  max_deg: number;
  range_deg: number;
  mean_deg: number;
  min_at_sec: number;
  max_at_sec: number;
  samples: number;
}

export interface PoseQuality {
  paired_angle_gaps?: Record<string, { samples: number; mean_abs_deg: number }>;
  person_detected: boolean;
  full_body_visible: boolean;
  detection_rate: number;
  upper_body_rate?: number;
  lower_body_rate?: number;
  warnings: string[];
}

export interface PoseEvaluation {
  assessment: 'adequate' | 'partial' | 'inadequate' | 'unverified_quality';
  score: number;
  rule_id: string;
  rule_label: string;
  summary: string;
  key_findings: string[];
  disclaimer: string;
}

export interface PoseAnalysisResult {
  has_preview?: boolean;
  media_id: string;
  plan_id: string;
  patient_id: string;
  feedback_id?: string | null;
  prescription_item_id?: string | null;
  exercise_name: string;
  body_part: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  video_meta?: { duration_sec?: number; fps?: number; width?: number; height?: number; sampled_frames?: number; detected_frames?: number;
    sample_limit_reached?: boolean; last_sample_sec?: number | null } | null;
  quality?: PoseQuality | null;
  joint_rom?: Record<string, PoseJointRom> | null;
  evaluation?: PoseEvaluation | null;
  error?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  completed_at?: string | null;
}

const root = '/rehabilitation/publications';
export const rehabPublications = {
  myPlans: (skip: number, limit: number, signal?: AbortSignal, intervention?: 'exercise' | 'diet') =>
    api.get<PublishedRehabPage>(`${root}/my-plans`, { params: intervention ? { skip, limit, intervention } : { skip, limit }, signal }),
  myPlan: (planId: string, signal?: AbortSignal) =>
    api.get<PublishedRehabPlan>(`${root}/my-plans/${encodeURIComponent(planId)}`, { signal }),
  mealDraft: (planId: string, version: string, item: string, photo: File, correction: string) => {
    const body = new FormData();
    body.append('file', photo);
    body.append('version_id', version);
    body.append('item_id', item);
    body.append('correction', correction);
    return api.post<MealDraft>(`/rehabilitation/plans/${encodeURIComponent(planId)}/patient-feedback/meal-draft`, body, {
      headers: { 'Content-Type': 'multipart/form-data' }, timeout: 55000,
    });
  },
  posePreview: (planId: string, mediaId: string) => api.get<{ image: string }>(
    `/rehabilitation/plans/${encodeURIComponent(planId)}/patient-feedback/media/${encodeURIComponent(mediaId)}/pose-preview`),
  uploadFeedbackMedia: (planId: string, file: File, progress?: (value: number) => void) => {
    const body = new FormData();
    body.append('file', file);
    return api.post<PatientRehabAttachment>(`/rehabilitation/plans/${encodeURIComponent(planId)}/patient-feedback/media`, body, {
      headers: { 'Content-Type': 'multipart/form-data' },
      onUploadProgress: event => { if (event.total) progress?.(Math.round(100 * event.loaded / event.total)); },
    });
  },
  feedbackMedia: (planId: string, mediaId: string) => api.get<Blob>(
    `/rehabilitation/plans/${encodeURIComponent(planId)}/patient-feedback/media/${encodeURIComponent(mediaId)}`,
    { responseType: 'blob' }),
  readReview: (planId: string, id: string, revision: number) =>
    api.post(`/rehabilitation/plans/${planId}/patient-feedback/${id}/reviews/${revision}/read`),
  submitFeedback: (planId: string, body: { event_id: string; version_id: string; prescription_item_id: string;
    training_slot?: string; execution_status: PatientRehabFeedback['execution_status']; feelings: string; performed_at: string; media_ids?: string[];
    diet_log?: DietDiaryEntry; medication_log?: MedicationDoseEntry }) =>
    api.post<{ feedback: PatientRehabFeedback; created: boolean; pose_binding_pending?: boolean }>(
      `/rehabilitation/plans/${encodeURIComponent(planId)}/patient-feedback`, body),
  feedback: (planId: string, skip: number, limit: number, signal?: AbortSignal,
             filter?: { journal: true; category?: string; day?: string } | { feedback_id: string } | { review_status: 'return_for_supplement' }) =>
    api.get<{ items: PatientRehabFeedback[]; total: number; overview?: FeedbackOverview | null; week?: { records: number; completed: number; training_days: number } }>(
      `/rehabilitation/plans/${encodeURIComponent(planId)}/patient-feedback`, { params: { skip, limit, ...filter }, signal }),
  supplement: (planId: string, feedbackId: string, body: { event_id: string; note: string; media_ids: string[] }) =>
    api.post<{ feedback: PatientRehabFeedback; created: boolean; pose_binding_pending?: boolean }>(`/rehabilitation/plans/${encodeURIComponent(planId)}/patient-feedback/${encodeURIComponent(feedbackId)}/supplements`, body),
  trainingCycles: (planId: string, signal?: AbortSignal, skip = 0) => api.get<{ items: PatientTrainingCycle[]; total?: number }>(
    `/rehabilitation/plans/${encodeURIComponent(planId)}/training-cycles`, { signal, ...(skip > 0 && { params: { skip, limit: 200 } }) }),
  mediaPoseAnalysis: (planId: string, mediaId: string, signal?: AbortSignal) => api.get<PoseAnalysisResult>(
    `/rehabilitation/plans/${encodeURIComponent(planId)}/patient-feedback/media/${encodeURIComponent(mediaId)}/pose-analysis`, { signal }),
  feedbackPoseAnalyses: (planId: string, feedbackId: string, signal?: AbortSignal) => api.get<{ feedback_id: string; items: PoseAnalysisResult[]; pose_binding_pending?: boolean }>(
    `/rehabilitation/plans/${encodeURIComponent(planId)}/patient-feedback/${encodeURIComponent(feedbackId)}/pose-analyses`, { signal }),
  reanalyzeMediaPose: (planId: string, mediaId: string, body?: { exercise_name?: string; body_part?: string }) => api.post<PoseAnalysisResult>(
    `/rehabilitation/plans/${encodeURIComponent(planId)}/patient-feedback/media/${encodeURIComponent(mediaId)}/pose-analysis/reanalyze`, body ?? {}),
};

export async function loadPublishedPlans(signal: AbortSignal) {
  const { data } = await rehabPublications.myPlans(0, 5, signal);
  const active = data.status_counts?.active;
  if (!Array.isArray(data.items) || !Number.isSafeInteger(active) || active < 0 ||
      data.items.some(plan => !plan?.id || !plan.content)) throw Error('Invalid plan response');
  return data;
}
