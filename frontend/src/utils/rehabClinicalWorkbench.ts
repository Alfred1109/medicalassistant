import { formatAppDate } from './dateTime';
import type { ClinicalPlan, ContraindicationReport, DraftContent, DraftItem } from '../services/rehabClinicalWorkbench';
import { patientDomainErrorCopy } from '../services/patientErrors';

export const interventionLabels = {
  diet: '饮食',
  exercise: '运动',
  medication: '用药',
  psychology: '心理',
  questionnaire: '问卷',
  monitoring: '监测',
  education: '宣教',
  physiotherapy: '理疗护理',
} as const;
export type FormContent = { name: string; description: string; goal: string; start_date: string;
  end_date: string; frequency: string; patient_instructions: string };
export const emptyContent = (): FormContent => ({ name: '', description: '', goal: '', start_date: '',
  end_date: '', frequency: '', patient_instructions: '' });
export function localDateInput(value?: string | null): string {
  return formatAppDate(value, "yyyy-MM-dd'T'HH:mm:ss.SSS", { assumeUtc: true, parse: 'native' });
}
export function contentForm(content: Partial<Record<keyof FormContent, string | null>> | ClinicalPlan): FormContent {
  return { name: content.name || '', description: content.description || '', goal: content.goal || '',
    start_date: localDateInput(content.start_date), end_date: localDateInput(content.end_date),
    frequency: content.frequency || '', patient_instructions: 'patient_instructions' in content ? content.patient_instructions || '' : '' };
}
export function draftContentIssue(value: FormContent): string {
  const missing = [
    !value.name.trim() && '方案名称', !value.description.trim() && '方案说明',
    !value.goal.trim() && '康复目标', !value.start_date && '开始时间',
  ].filter(Boolean);
  if (missing.length) return '请填写' + missing.join('、') + '。';
  const start = new Date(value.start_date);
  const end = value.end_date ? new Date(value.end_date) : null;
  if (!Number.isFinite(start.getTime()) || (end && (!Number.isFinite(end.getTime()) || end < start))) {
    return '请检查开始和结束时间。';
  }
  return '';
}

export function contentPayload(value: FormContent): DraftContent {
  const issue = draftContentIssue(value);
  if (issue) throw new Error(issue);
  const start = new Date(value.start_date);
  const end = value.end_date ? new Date(value.end_date) : null;
  return { name: value.name.trim(), description: value.description.trim(), goal: value.goal.trim(),
    start_date: start.toISOString(), end_date: end?.toISOString() || null, frequency: value.frequency.trim() || null,
    patient_instructions: value.patient_instructions.trim() || null };
}
export function validateItems(items: DraftItem[]): DraftItem[] {
  if (items.some(item => !item.name.trim())) throw new Error('请为每条干预填写名称。');
  if (items.some(item => item.intervention_type === 'questionnaire'
    && !/^[a-f\d]{24}$/i.test(item.questionnaire_task_id || ''))) {
    throw new Error('请选择有效的患者自填问卷任务。');
  }
  return items.map(item => {
    if (item.intervention_type === 'questionnaire') return {
      item_id: item.item_id,
      intervention_type: item.intervention_type,
      name: item.name.trim(),
      description: item.description?.trim() || null,
      questionnaire_task_id: item.questionnaire_task_id,
      questionnaire_phase: item.questionnaire_phase || null,
    };
    const requirements = item.execution_requirements?.map(line => line.trim()).filter(Boolean);
    const requirementLines = requirements && requirements.length ? requirements : null;
    const course = item.course && (item.course.duration_days || item.course.sessions_total || item.course.note?.trim()
      || item.course.phase?.trim() || item.course.progression_rule?.trim())
      ? {
        ...item.course,
        note: item.course.note?.trim() || null,
        ...(item.course.phase !== undefined ? { phase: item.course.phase?.trim() || null } : {}),
        ...(item.course.progression_rule !== undefined ? { progression_rule: item.course.progression_rule?.trim() || null } : {}),
      } : null;
    return { ...item, name: item.name.trim(), description: item.description?.trim() || null,
      patient_instructions: item.patient_instructions?.trim() || null,
      guidance_video_url: item.guidance_video_url?.trim() || null,
      ...(item.guidance_image_urls !== undefined
        ? {
          guidance_image_urls: item.guidance_image_urls?.map(url => url.trim()).filter(Boolean).length
            ? item.guidance_image_urls.map(url => url.trim()).filter(Boolean)
            : null,
        }
        : {}),
      execution_requirements: requirementLines, course };
  });
}

// T72 禁忌命中提示文案（warn 与 block 都展示；block 另行阻断发布）
export function findingLines(report: ContraindicationReport | null | undefined): string[] {
  const findings = [...(report?.blocks || []), ...(report?.warnings || [])];
  return findings.filter(finding => typeof finding?.message === 'string' && finding.message.trim())
    .map(finding => `${finding.level === 'block' ? '【阻断】' : '【提示】'}${finding.message}` +
      (finding.status ? `（${finding.status}）` : ''));
}
export function operationId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
export type OperationAttempt = { signature: string; id: string };
export function nextOperationAttempt(current: OperationAttempt | null, action: string, body: unknown): OperationAttempt {
  const signature = JSON.stringify([action, body]);
  return current?.signature === signature ? current : { signature, id: operationId() };
}
export function workbenchError(error: unknown, fallback: string): string {
  // 患者域错误（如 503 REHAB_PATIENT_DOMAIN_UNSUPPORTED）优先使用统一提示文案
  const patientCopy = patientDomainErrorCopy(error);
  if (patientCopy) return patientCopy;
  const response = (error as { response?: { status?: number; data?: { detail?: unknown; message?: string } } })?.response;
  if (response?.status === 409) return '方案已更新或本次操作发生冲突。请重新加载核对后再操作。';
  if (response?.status === 403) return '当前已无权管理该患者的方案。';
  if (response?.status === 404) return '方案不存在或当前不可访问。';
  const detail = response?.data?.detail;
  if (typeof detail === 'string') return detail;
  // 结构化错误（如 422 REHAB_CONTRAINDICATION_BLOCK：detail={error,message,details}）
  if (detail && typeof detail === 'object' && typeof (detail as { message?: unknown }).message === 'string') {
    return (detail as { message: string }).message;
  }
  return fallback;
}
