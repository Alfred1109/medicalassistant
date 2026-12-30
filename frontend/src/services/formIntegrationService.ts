/**
 * 表单平台（113.44）集成填报服务。
 *
 * 后端路由：/api/integrations/forms（全部要求登录）。
 * embedToken 明文只在创建任务响应中出现一次，由调用方立即交给 iframe 使用；
 * 服务与组件都不把它写入任何持久化存储。
 */

import apiClient from './apiClient';
import type { FollowUpWorkbenchPage } from '../types/followup';

export interface FillTaskRemoteRefs {
  project_id: number;
  center_id: number;
  subject_id: number;
  questionnaire_id: number;
}

export interface FillTask {
  assessment?: { needsReview: boolean; purpose: 'initial_assessment' | 'reassessment'; title?: string | null; version?: number | null };
  followupVisitId?: string | null;
  id: string;
  patientId: string;
  operator: { userId: string; role: string };
  remoteRefs: FillTaskRemoteRefs;
  visitCode?: string | null;
  visitName?: string | null;
  maTaskRef?: string | null;
  status:
    | 'session_created'
    | 'waiting_fill'
    | 'submitted'
    | 'confirmed'
    | 'cancelled'
    | 'failed';
  session: {
    sessionUuid: string | null;
    responseId: number | null;
    expiresAt: string | null;
  };
  sourceAttention?: {
    status: 'pending_review';
    eventType: string;
    revision: number;
    occurredAt: string;
    checkedAt: string | null;
    remoteStatus: string | null;
  } | null;
  confirmation?: {
    response_id: number;
    session_uuid: string;
    remote_status: string;
    visit_code?: string | null;
    submitted_at?: string | null;
    answers: { question_id: number; answer_text: string | null }[];
    verified_at: string;
  } | null;
  lastError?: string | null;
  remoteStatus?: string | null;
  remoteQueryError?: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  confirmedAt: string | null;
}

export interface PatientSelfTask {
  sourceAttention?: FillTask["sourceAttention"];
  id: string;
  status: string;
  patientId: string;
  followupVisitId: string | null;
  remoteRefs: FillTaskRemoteRefs;
  visitName?: string | null;
  questionnaireTitle?: string | null;
  createdAt?: string | null;
  submittedAt?: string | null;
  session: { sessionId: string | null; status: string | null; expiresAt: string | null };
  verifiedEvidence?: {
    fill_mode: string;
    session_uuid: string;
    response_id: number;
    remote_status: string;
    is_voided: boolean;
    user_id: number | null;
    submitted_at: string;
    updated_at: string;
    questionnaire_version_ref: {
      form_id: number;
      family_id: number;
      version: number;
      definition_sha256: string;
    };
    visit_code?: string | null;
    answers: { question_id: number; answer_text: string | null }[];
    verified_at: string;
    snapshot_sha256: string;
  };
}

export interface PatientSelfTaskPage {
  items: PatientSelfTask[];
  total: number;
  skip: number;
  limit: number;
}

export interface CreatePatientSelfTaskPayload {
  patientId: string;
  rehabPlanId?: string;
  remoteProjectId: number;
  remoteCenterId: number;
  remoteSubjectId: number;
  remoteQuestionnaireId: number;
  formBindingId: string;
  formPurpose: CreateFillTaskPayload['formPurpose'];
  allowedOrigin: string;
}

export interface PatientSelfLaunch {
  taskId: string;
  allowedOrigin: string;
  webviewUrl: string;
}


export interface CreateFillTaskPayload {
  patientId: string;
  remoteProjectId: number;
  remoteCenterId: number;
  remoteSubjectId: number;
  remoteQuestionnaireId: number;
  formBindingId: string;
  formPurpose: 'initial_assessment' | 'followup' | 'reassessment';
  allowedOrigin: string;
  visitCode?: string;
  visitName?: string;
  maTaskRef?: string;
  followupVisitId?: string;
}

export interface FillCandidateForm {
  binding_id: string;
  form_id: number;
  version: number;
  purpose: CreateFillTaskPayload['formPurpose'];
  title: string;
}

export type AssessmentForm = FillCandidateForm & { project_id: number };

export interface FillCandidateReference {
  project_id: number;
  center_id: number;
  subject_id: number;
  forms: FillCandidateForm[];
}

export interface FillCandidatePatient {
  patient_id: string;
  name: string;
  references: FillCandidateReference[];
}

export interface FillCandidatesPage {
  patients: FillCandidatePatient[];
  skip: number;
  limit: number;
  total: number;
}

export type CreateFillTaskResult = FillTask;

export interface EmbedUrlResult {
  taskId: string;
  embedUrl: string;
  sessionUuid: string | null;
  expiresAt: string | null;
  allowedOrigin: string;
}

export type FillTaskLaunch = {
  taskId: string;
  sessionUuid: string;
  expiresAt: string;
  allowedOrigin: string;
} & ({ mode: 'launch'; action: string; token: string } | { mode: 'resume'; url: string });

/** Submit a one-use credential without putting it in browser navigation URLs. */
export const submitFillLaunch = (launch: FillTaskLaunch, frame: HTMLIFrameElement): void => {
  const destination = launch.mode === 'launch' ? launch.action : launch.url;
  const url = new URL(destination);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
      || !launch.sessionUuid || !frame.name) throw new Error('填报入口无效');
  const expectedPath = `/integration/${launch.mode === 'launch' ? 'embed' : 'resume'}/${encodeURIComponent(launch.sessionUuid)}`;
  if (url.pathname !== expectedPath) throw new Error('填报会话不匹配');
  if (launch.mode === 'resume') {
    frame.src = url.href;
    return;
  }
  if (typeof launch.token !== 'string' || !launch.token) throw new Error('填报凭证无效');
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = url.href;
  form.target = frame.name;
  form.hidden = true;
  const input = document.createElement('input');
  input.type = 'hidden';
  input.name = 'token';
  input.value = launch.token;
  form.appendChild(input);
  document.body.appendChild(form);
  try { form.submit(); } finally { input.value = ''; form.remove(); }
};

export interface FillTaskListPage {
  patientId?: string;
  status: string;
  page: number;
  pageSize: number;
}

export const FORM_PLATFORM_POST_MESSAGE_SOURCE = 'form11344';

export interface FormPlatformFillStatusMessage {
  source: typeof FORM_PLATFORM_POST_MESSAGE_SOURCE;
  type: 'fill_status';
  sessionSid: string;
  responseId: number | null;
  status: string;
}

export const isFormPlatformFillStatusMessage = (
  data: unknown,
): data is FormPlatformFillStatusMessage => {
  if (typeof data !== 'object' || data === null) return false;
  const candidate = data as Record<string, unknown>;
  return (
    candidate.source === FORM_PLATFORM_POST_MESSAGE_SOURCE &&
    candidate.type === 'fill_status' &&
    typeof candidate.sessionSid === 'string' &&
    candidate.sessionSid.length > 0 &&
    (candidate.responseId === null || typeof candidate.responseId === 'number') &&
    typeof candidate.status === 'string'
  );
};

/** Only the iframe opened for this task may report its fill status. */
export const isTrustedFormPlatformFillStatusEvent = (
  event: Pick<MessageEvent, 'origin' | 'source' | 'data'>,
  frameWindow: Window | null,
  embed: Pick<EmbedUrlResult, 'embedUrl' | 'sessionUuid'>,
): event is Pick<MessageEvent<FormPlatformFillStatusMessage>, 'origin' | 'source' | 'data'> => {
  if (!frameWindow || event.source !== frameWindow || !embed.sessionUuid) return false;
  let url: URL;
  try {
    url = new URL(embed.embedUrl);
  } catch {
    return false;
  }
  if (!['https:', 'http:'].includes(url.protocol) || event.origin !== url.origin) return false;
  return isFormPlatformFillStatusMessage(event.data) && event.data.sessionSid === embed.sessionUuid;
};

const buildCreatePayload = (payload: CreateFillTaskPayload): Record<string, unknown> => ({
  patient_id: payload.patientId,
  remote_project_id: payload.remoteProjectId,
  remote_center_id: payload.remoteCenterId,
  remote_subject_id: payload.remoteSubjectId,
  remote_questionnaire_id: payload.remoteQuestionnaireId,
  form_binding_id: payload.formBindingId,
  form_purpose: payload.formPurpose,
  allowed_origin: payload.allowedOrigin,
  ...(payload.visitCode ? { visit_code: payload.visitCode } : {}),
  ...(payload.visitName ? { visit_name: payload.visitName } : {}),
  ...(payload.maTaskRef ? { ma_task_ref: payload.maTaskRef } : {}),
  ...(payload.followupVisitId ? { followup_visit_id: payload.followupVisitId } : {}),
});

export const formIntegrationService = {
  async assessmentEntry(form: AssessmentForm | undefined, signal: AbortSignal) {
    const entry = await apiClient.get<Pick<AssessmentForm, 'binding_id' | 'version' | 'purpose'> & { url: string }>(
      '/integrations/forms/assessment-entry', { params: { binding_id: form?.binding_id ?? 'directory' }, signal });
    const url = new URL(entry.url);
    if (!form) {
      if (entry.binding_id !== 'directory' || url.protocol !== 'https:' ||
        entry.url !== url.origin + '/questionnaire/list') throw Error('Invalid assessment directory');
      return entry.url;
    }
    const path = `/questionnaire/projects/${form.project_id}/questionnaires/${form.form_id}/fill`;
    if (entry.binding_id !== form.binding_id || entry.version !== form.version || entry.purpose !== form.purpose ||
      url.protocol !== 'https:' || entry.url !== url.origin + path) throw Error('Invalid assessment entry');
    return entry.url;
  },

  async assessmentForms(skip: number, limit: number, signal: AbortSignal) {
    return apiClient.get<{forms: AssessmentForm[]; total: number}>('/integrations/forms/fill-candidates', {
      params: { skip, limit, assessment: 'forms' }, signal,
    });
  },

  async listFillCandidates(skip = 0, limit = 50, signal?: AbortSignal, patientId?: string, assessment?: string): Promise<FillCandidatesPage> {
    return apiClient.get<FillCandidatesPage>('/integrations/forms/fill-candidates', {
      params: { skip, limit, ...(assessment ? { assessment } : {}), ...(patientId ? { patient_id: patientId } : {}) }, signal,
    });
  },

  async listPatientFollowups(patientId: string, skip = 0, limit = 50): Promise<FollowUpWorkbenchPage> {
    return apiClient.get<FollowUpWorkbenchPage>('/health-records/followup-workbench', {
      params: { patient_id: patientId, skip, limit },
    });
  },

  async listFillTasks(params?: {
    status?: string;
    patientId?: string;
    skip?: number;
    limit?: number;
  }): Promise<{ items: FillTask[]; total: number; skip: number; limit: number }> {
    const query: Record<string, string | number> = {};
    if (params?.status) query.status = params.status;
    if (params?.patientId) query.patient_id = params.patientId;
    if (params?.skip !== undefined) query.skip = params.skip;
    if (params?.limit !== undefined) query.limit = params.limit;
    return apiClient.get<{ items: FillTask[]; total: number; skip: number; limit: number }>(
      '/integrations/forms/fill-tasks',
      { params: query },
    );
  },

  async listFillTaskPage(query: FillTaskListPage): Promise<{
    items: FillTask[]; total: number; page: number;
  }> {
    if (!Number.isInteger(query.page) || query.page < 0 ||
        !Number.isInteger(query.pageSize) || query.pageSize < 1 || query.pageSize > 100) {
      throw new RangeError('填报任务分页参数无效');
    }
    const fetch = (page: number) => this.listFillTasks({
      ...(query.patientId ? { patientId: query.patientId } : {}),
      ...(query.status ? { status: query.status } : {}),
      skip: page * query.pageSize,
      limit: query.pageSize,
    });
    let page = query.page;
    let result = await fetch(page);
    // 筛选、撤权或取消后总数可能缩小；重新取得仍存在的末页。
    while (page > Math.max(0, Math.ceil(result.total / query.pageSize) - 1)) {
      page = Math.max(0, Math.ceil(result.total / query.pageSize) - 1);
      result = await fetch(page);
    }
    if (query.patientId && result.items.some(task => task.patientId !== query.patientId)) {
      throw new Error('任务与所选患者不符，请刷新重试。');
    }
    return { items: result.items, total: result.total, page };
  },

  async createFillTask(payload: CreateFillTaskPayload): Promise<CreateFillTaskResult> {
    const task = await apiClient.post<CreateFillTaskResult>(
      '/integrations/forms/fill-tasks',
      buildCreatePayload(payload),
    );
    const refs = task?.remoteRefs;
    if (!/^[a-f\d]{24}$/i.test(task?.id || '') || task.patientId !== payload.patientId ||
        refs?.project_id !== payload.remoteProjectId || refs.center_id !== payload.remoteCenterId ||
        refs.subject_id !== payload.remoteSubjectId || refs.questionnaire_id !== payload.remoteQuestionnaireId ||
        (task.followupVisitId ?? null) !== (payload.followupVisitId ?? null)) {
      throw new Error('任务回执与当前选择不符，请返回任务列表核对。');
    }
    return task;
  },

  async getFillTask(taskId: string): Promise<FillTask> {
    return apiClient.get<FillTask>(`/integrations/forms/fill-tasks/${taskId}`);
  },

  async listPatientSelfTasks(skip: number, limit: number, signal?: AbortSignal, patientId?: string, rehabPlanId?: string): Promise<PatientSelfTaskPage> {
    return apiClient.get<PatientSelfTaskPage>('/integrations/forms/patient-self/tasks', {
      params: { skip, limit, ...(patientId ? { patient_id: patientId } : {}), ...(rehabPlanId ? { rehab_plan_id: rehabPlanId } : {}) }, signal,
    });
  },

  async createPatientSelfTask(payload: CreatePatientSelfTaskPayload): Promise<PatientSelfTask> {
    return apiClient.post<PatientSelfTask>('/integrations/forms/patient-self/tasks', {
      patient_id: payload.patientId,
      ...(payload.rehabPlanId ? { rehab_plan_id: payload.rehabPlanId } : {}),
      remote_project_id: payload.remoteProjectId,
      remote_center_id: payload.remoteCenterId,
      remote_subject_id: payload.remoteSubjectId,
      remote_questionnaire_id: payload.remoteQuestionnaireId,
      form_binding_id: payload.formBindingId,
      form_purpose: payload.formPurpose,
      allowed_origin: payload.allowedOrigin,
    });
  },

  async getPatientSelfTask(taskId: string, signal?: AbortSignal): Promise<PatientSelfTask> {
    return apiClient.get<PatientSelfTask>(`/integrations/forms/patient-self/tasks/${encodeURIComponent(taskId)}`, { signal });
  },

  async launchPatientSelfTask(taskId: string, signal?: AbortSignal): Promise<PatientSelfLaunch> {
    return apiClient.post<PatientSelfLaunch>(`/integrations/forms/patient-self/tasks/${encodeURIComponent(taskId)}/launch`, undefined, { signal });
  },

  async launchFillTask(taskId: string): Promise<FillTaskLaunch> {
    return apiClient.post<FillTaskLaunch>(`/integrations/forms/fill-tasks/${encodeURIComponent(taskId)}/launch`);
  },

  async confirmFillTask(taskId: string): Promise<FillTask> {
    return apiClient.post<FillTask>(
      `/integrations/forms/fill-tasks/${taskId}/confirm`,
    );
  },

  async cancelFillTask(taskId: string): Promise<FillTask> {
    return apiClient.post<FillTask>(
      `/integrations/forms/fill-tasks/${taskId}/cancel`,
    );
  },
};
