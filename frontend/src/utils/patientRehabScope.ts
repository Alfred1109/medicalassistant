import type { PatientRehabFeedback, PublishedRehabPlan, RehabInterventionType } from '../services/rehabPublications';
import { validQuestionnaireTaskId } from './patientSelfQuestionnaire';

export const categories: Record<RehabInterventionType, string> = {
  diet: '饮食', exercise: '运动', medication: '用药', psychology: '心理', questionnaire: '问卷',
  monitoring: '体征监测', education: '健康宣教', physiotherapy: '理疗护理',
};

export function validPatientPlan(value: unknown, expectedId?: string): value is PublishedRehabPlan {
  if (!value || typeof value !== 'object') return false;
  const plan = value as PublishedRehabPlan;
  return typeof plan.id === 'string' && /^[a-f\d]{24}$/i.test(plan.id)
    && (!expectedId || plan.id.toLowerCase() === expectedId.toLowerCase())
    && typeof plan.version_id === 'string' && /^[a-f\d]{24}$/i.test(plan.version_id)
    && Number.isSafeInteger(plan.publication_revision) && plan.publication_revision >= 0
    && typeof plan.published_at === 'string' && Boolean(plan.content) && typeof plan.content.name === 'string'
    && Array.isArray(plan.items) && plan.items.every(item => item && typeof item === 'object'
      && typeof item.item_id === 'string' && /^[a-f\d]{24}$/i.test(item.item_id)
      && Object.prototype.hasOwnProperty.call(categories, item.intervention_type) && typeof item.name === 'string'
      && (item.intervention_type !== 'questionnaire' || validQuestionnaireTaskId(item.questionnaire_task_id || '')));
}

export function validPatientFeedback(value: unknown, planId: string, accountId: string): value is PatientRehabFeedback {
  if (!value || typeof value !== 'object') return false;
  const record = value as PatientRehabFeedback & { plan_id?: string; recorded_by?: string };
  return record.plan_id === planId && record.recorded_by === accountId
    && typeof record.id === 'string' && /^[a-f\d]{24}$/i.test(record.id)
    && typeof record.version_id === 'string' && /^[a-f\d]{24}$/i.test(record.version_id)
    && typeof record.prescription_item_id === 'string' && /^[a-f\d]{24}$/i.test(record.prescription_item_id)
    && ['completed', 'partial', 'not_done'].includes(record.execution_status)
    && typeof record.feelings === 'string' && typeof record.performed_at === 'string'
    && (!record.attachments || (Array.isArray(record.attachments) && record.attachments.every(item =>
      typeof item?.id === 'string' && /^[a-f\d]{32}$/i.test(item.id) && typeof item.content_type === 'string' && typeof item.name === 'string')));
}
