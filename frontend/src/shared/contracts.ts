// GENERATED FROM shared/contracts.mjs — DO NOT EDIT DIRECTLY.
// Run `node scripts/sync_shared.mjs` to regenerate.

// Decorative only. Match named activities conservatively, never goals or advice.
export function hasWalkingActivity(plan?: { completion?: unknown; items?: { intervention_type: string; name?: string }[] }) {
  return !plan?.completion && Array.isArray(plan?.items) && plan.items.some(item =>
    item?.intervention_type === 'exercise' && typeof item.name === 'string' &&
    /^(室内|户外|日常)?(步行|散步|慢走|快走)(训练|记录)?$|^walking( exercise)?$/i.test(item.name.trim()));
}

export const FOLLOWUP_ROLES = ['patient', 'doctor', 'health_manager', 'admin'];

export const ROLE_LABELS = {
  doctor: '医生',
  health_manager: '康复治疗师',
  patient: '患者',
  admin: '管理员',
};

export const VITAL_LABELS = {
  blood_pressure: '血压',
  heart_rate: '心率',
  blood_glucose: '血糖',
  body_temperature: '体温',
  respiratory_rate: '呼吸频率',
  oxygen_saturation: '血氧饱和度',
};

export const FOLLOWUP_TYPES = [
  { value: 'phone', label: '电话随访' },
  { value: 'online', label: '线上随访' },
  { value: 'onsite', label: '门诊随访' },
  { value: 'home_visit', label: '家庭访视' },
  { value: 'remote_monitoring', label: '远程监测' },
  { value: 'group', label: '小组随访' },
  { value: 'other', label: '其他' },
];

export const FOLLOWUP_ACTIONS = {
  reschedule: { key: 'reschedule', label: '重新安排时间', status: 'rescheduled', receipt: '随访已改期至 ' },
  cancel: { key: 'cancel', label: '取消随访', status: 'canceled', receipt: '随访已取消。' },
  overdue: { key: 'overdue', label: '标记逾期', status: 'overdue', receipt: '随访已标记为逾期。' },
  lost: { key: 'lost', label: '认定失访', status: 'lost', receipt: '随访已认定为失访。' },
  restore: { key: 'restore', label: '恢复随访', status: 'awaiting_fill', receipt: '随访已恢复为待填写。' },
};

export const SELF_TASK_FILTERS = [
  { value: '', label: '全部' },
  { value: 'pending', label: '待填写' },
  { value: 'submitted', label: '待核实' },
  { value: 'confirmed', label: '已核实' },
  { value: 'closed', label: '已关闭' },
];

export const SELF_TASK_LAUNCH_STATUSES = ['assigned', 'active'];
export const STAFF_TASK_LAUNCH_STATUSES = ['session_created', 'waiting_fill'];

export const PATIENT_QUESTIONNAIRE_STATUS_LABELS = {
  pending_plan_publication: '待方案发布',
  assigned: '待填写',
  active: '填写中',
  submitted: '已提交 · 待医护核实',
  confirmed: '已核实',
  revoking: '正在取消',
  revoked: '已取消',
  cancelled: '已取消',
  revoke_failed: '取消处理中',
  expired: '已过期',
};

export const PATIENT_SELF_SNAPSHOT_FIELDS = [
  'fill_mode',
  'session_uuid',
  'response_id',
  'remote_status',
  'submitted_at',
  'updated_at',
  'questionnaire_version_ref',
  'visit_code',
  'answers',
];

export function validObjectId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value);
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort((left, right) => left.localeCompare(right));
    const record = value as Record<string, unknown>;
    return `{${keys.map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function serializePatientSelfSnapshot(evidence: Record<string, unknown>): string {
  const snapshot: Record<string, unknown> = {};
  for (let i = 0; i < PATIENT_SELF_SNAPSHOT_FIELDS.length; i += 1) {
    const key = PATIENT_SELF_SNAPSHOT_FIELDS[i];
    snapshot[key] = evidence[key] === undefined ? null : evidence[key];
  }
  return stableJson(snapshot);
}

export function followupManagementActions(item: { status?: string; next_visit_id?: unknown; next_follow_up_id?: unknown; scheduled_date?: string | null }) {
  if (!item || typeof item !== 'object') return [];
  if (item.status === 'overdue') return [FOLLOWUP_ACTIONS.lost];
  if (item.status === 'lost') return [FOLLOWUP_ACTIONS.restore];
  if (!item.status || !['scheduled', 'awaiting_fill', 'rescheduled'].includes(item.status)) return [];
  const actions = [FOLLOWUP_ACTIONS.reschedule];
  if (!item.next_visit_id && !item.next_follow_up_id) actions.push(FOLLOWUP_ACTIONS.cancel);
  if (item.scheduled_date && new Date(item.scheduled_date).getTime() <= Date.now()) {
    actions.push(FOLLOWUP_ACTIONS.overdue);
  }
  return actions;
}

// A 2xx transport response is not proof that this specific decision was saved.
export function matchesFollowupReview(saved: { id: string; patient_id: string; mutation_version: number; review?: Record<string, unknown> | null; status: string }, record: { id: string; patient_id: string; mutation_version: number }, decision: 'approved' | 'returned', reviewerId?: string) {
  return !!reviewerId && !!record.id && !!record.patient_id && saved?.id === record.id
    && saved.patient_id === record.patient_id && Number.isSafeInteger(record.mutation_version)
    && saved.mutation_version === record.mutation_version + 1
    && saved.review?.decision === decision && saved.review.reviewer_id === reviewerId
    && saved.status === (decision === 'approved' ? 'completed' : 'awaiting_fill');
}

export function matchesTrainingReview(saved: { id: string; plan_id: string; clinical_review?: { status: string; revision: number } | null }, planId: string, feedbackId: string, revision: number, status: string) {
  return !!planId && !!feedbackId && saved?.id === feedbackId && saved.plan_id === planId
    && Number.isSafeInteger(revision) && saved.clinical_review?.status === status
    && saved.clinical_review.revision === revision + 1;
}

export function matchesTrainingCycle(cycle: { id: string; plan_id: string; status: string; revision: number; acceptance?: { status: string; note: string } | null; title: string; start_date: string; end_date: string }, planId: string, cycleId: string | null, request: { expected_revision?: number; note?: string; title?: string; start_date?: string; end_date?: string }) {
  if (!cycle?.id || !planId || cycle.plan_id !== planId || (cycleId && cycle.id !== cycleId)) return false;
  if (cycleId) {
    if (typeof request.expected_revision !== 'number' || !Number.isSafeInteger(request.expected_revision)
        || cycle.revision !== request.expected_revision + 1) return false;
  } else if (cycle.revision !== 0) return false;
  if (request.note) return !!cycleId && cycle.status === 'accepted'
    && cycle.acceptance?.status === 'accepted' && cycle.acceptance.note === request.note;
  return !!request.title && cycle.status === 'open' && cycle.title === request.title
    && cycle.start_date === request.start_date && cycle.end_date === request.end_date;
}
