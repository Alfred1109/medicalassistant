import api from './httpClient';

export type PreparationItem = { patient_id: string; patient_name: string } & (
  { step: 'intake' | 'chart' | 'assess' | 'create' } | { step: 'draft'; plan_id: string }
);

export interface RehabReportSummary {
  kind?: 'progress' | 'outcome';
  id: string;
  plan_id: string;
  plan_name: string;
  start_date: string;
  end_date: string;
  status: 'draft' | 'published';
  revision: number;
  published_at: string | null;
}
interface Journey {
  linked: boolean; chart: boolean; icf: boolean; intake: string | null; initial?: boolean;
  published?: boolean; completed?: boolean; exercise?: boolean; execution?: boolean; pending_review?: boolean;
  open_cycles?: number; accepted?: number; reassessed?: boolean; outcome?: boolean;
}
interface Readiness {
  comparison_count: number; training_count: number; verified_training_count: number; diet_count: number;
  diary_days: number; followup_count: number; questionnaire_count: number; accepted_cycle_count: number;
}
export interface RehabReport extends RehabReportSummary {
  snapshot: {
    comparisons?: Array<{source:'plan'|'icf'|'video'; title:string; label:string;
      from:string; to:string; prior:number; value:number; change:string}>;
    patient_name: string;
    plan_name: string;
    goal: string;
    publication_id: string;
    followup_count: number;
    questionnaire_count: number;
    measurements: { label: string; value: string; unit: string; count: number; at: string }[];
    feedback_count: number;
    training_count?: number; verified_training_count?: number; missed_count?: number; diet_count?: number; diary_days?: number;
    verified_feedback_count: number;
    accepted_cycle_count: number;
  };
  conclusion: string;
  next_steps: string;
}
export interface ReportPeriod {
  kind?: RehabReportSummary['kind'];
  plan_id: string;
  start_date: string;
  end_date: string;
  refresh_revision?: number;
}
interface ReportReview {
  expected_revision: number;
  conclusion: string;
  next_steps: string;
}

const root = '/rehabilitation/reports';
const reportPath = (id: string) => `${root}/${encodeURIComponent(id)}`;
const patientPath = (id: string) => `${root}/patients/${encodeURIComponent(id)}`;

export const rehabReports = {
  preparation: (skip: number, limit: number, signal: AbortSignal) =>
    api.get<{ items: PreparationItem[]; total: number }>(root + '/preparation', { params: { skip, limit }, signal }),
  journey: (id: string, planId: string | undefined, signal: AbortSignal) =>
    api.get<Journey>(patientPath(id) + "/journey", { params: { plan_id: planId }, signal }),
  readiness: (id: string, period: ReportPeriod, signal: AbortSignal) =>
    api.post<Readiness>(patientPath(id) + "/readiness", period, { signal }),
  list: (scope: { patient_id?: string; plan_id?: string; skip: number }, signal: AbortSignal) =>
    api.get<{ items: RehabReportSummary[]; has_more: boolean }>(root, { params: scope, signal }),
  plans: (patientId: string, signal: AbortSignal) => api.get<{ items: { id: string; name: string }[] }>(
    `${patientPath(patientId)}/plans`, { signal }),
  detail: (id: string, signal: AbortSignal) => api.get<RehabReport>(reportPath(id), { signal }),
  generate: (patientId: string, period: ReportPeriod) => api.post<RehabReport>(patientPath(patientId), period),
  compose: (id: string, revision: number) => api.post<Pick<RehabReport,'conclusion'|'next_steps'>>(
    reportPath(id) + '/compose', null, { params:{ revision }, timeout:45000 }),
  save: (id: string, review: ReportReview) => api.put<RehabReport>(`${reportPath(id)}/draft`, review),
  publish: (id: string, review: ReportReview) => api.post<RehabReport>(`${reportPath(id)}/publish`, review),
  pdf: (id: string) => api.get<Blob>(`${reportPath(id)}/pdf`, { responseType: 'blob' }),
};
