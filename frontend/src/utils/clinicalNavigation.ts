export const CLINICAL_RECORD_TABS = ['portrait', 'education', 'reports', 'outcomes', 'voice', 'indicators', 'scope'];

export function trainingView(params: URLSearchParams) {
  if (params.get('feedbackId')) return 'review';
  return params.get('view') === 'training' ? 'guidance' : 'report';
}

export type PatientDirectoryContext = { actorId: string; role: string; keyword: string; page: number; patientId: string; patientName: string };

export function patientWorkspaceReturn(role: string, patientId: string, destination: unknown, selectedPlan?: string | null): string {
  const workspace = role === 'health_manager' ? '/app/health-manager/clinical' : '/app/doctor/clinical';
  const fallback = `${workspace}?patientId=${encodeURIComponent(patientId)}`;
  const params = typeof destination === 'string' && destination.startsWith(workspace + '?')
    ? new URLSearchParams(destination.slice(workspace.length + 1)) : new URLSearchParams();
  const matches = params.get('patientId') === patientId;
  const plan = selectedPlan === undefined && matches ? params.get('planId') : selectedPlan;
  const selected = plan && /^[a-f0-9]{24}$/.test(plan) ? fallback + '&planId=' + plan : fallback;
  const tab = matches && params.get('tab');
  if (!tab || tab === 'portrait' || !CLINICAL_RECORD_TABS.includes(tab)) return selected;
  const report = params.get('reportId');
  return selected + '&tab=' + tab + (tab === 'reports' && report && /^[a-f0-9]{24}$/.test(report) ? '&reportId=' + report : '');
}

const planStages = ['basis', 'edit', 'publish', 'progress', 'followup', 'completion'] as const;
export type PlanStage = typeof planStages[number];

export function planStage(value: unknown): PlanStage {
  return planStages.find(stage => stage === value) ?? 'basis';
}

// Reconstruct a local destination, never navigate to an arbitrary history value.
export function planReturn(patientId: string, context?: {
  patientId: string; planId: string; stage: PlanStage; page?: number;
}): string | null {
  if (!patientId || context?.patientId !== patientId || typeof context.planId !== 'string' || !context.planId) return null;
  return '/app/rehab-plans?' + new URLSearchParams({
    patientId, planId: context.planId, stage: planStage(context.stage),
    ...(context.page && Number.isSafeInteger(context.page) && context.page > 0 ? { page: String(context.page) } : {}),
  });
}

type Clinician = { id: string; role: string };
export type CarePlanContext = {
  actorId: string; role: string; patientId: string; planId: string; stage: PlanStage;
  page?: number; feedbackId?: string;
};
export type CareRouteState = {
  returnTo: string;
  patientDirectory: PatientDirectoryContext | null;
  planContext?: CarePlanContext;
};

// A history entry is a navigation hint, never evidence that a visit belongs to a plan.
export function scopedPlanContext(actor: Clinician, patientId: string, value: unknown): CarePlanContext | undefined {
  const hint = value as Partial<CarePlanContext> | null;
  if (!actor.id || !['doctor', 'health_manager'].includes(actor.role) || !patientId
      || hint?.actorId !== actor.id || hint.role !== actor.role || hint.patientId !== patientId
      || typeof hint.planId !== 'string' || !/^[\w-]{1,128}$/.test(hint.planId)) return;
  const context: CarePlanContext = { actorId: actor.id, role: actor.role, patientId, planId: hint.planId, stage: planStage(hint.stage) };
  if (hint.page && Number.isSafeInteger(hint.page) && hint.page > 0) context.page = hint.page;
  if (typeof hint.feedbackId === 'string' && /^[\w-]{1,128}$/.test(hint.feedbackId)) context.feedbackId = hint.feedbackId;
  return context;
}

export function careRouteState(actor: Clinician, patientId: string, directory: PatientDirectoryContext | null | undefined,
  from: unknown, plan?: { planId: string; stage: PlanStage; page?: number; feedbackId?: string }): CareRouteState {
  const patientDirectory = directory?.actorId === actor.id && directory.role === actor.role
    && directory.patientId === patientId ? directory : null;
  const planContext = plan && scopedPlanContext(actor, patientId, { ...plan, patientId, actorId: actor.id, role: actor.role });
  const returnTo = patientWorkspaceReturn(actor.role, patientId, from, planContext?.planId ?? null);
  return { returnTo, patientDirectory, planContext };
}

export function careDestinations(role: string, patientId: string, context?: CarePlanContext) {
  const prefix = role === 'health_manager' ? '/app/health-manager' : '/app/doctor';
  const patient = new URLSearchParams({ patientId });
  const plan = new URLSearchParams(patient);
  if (context?.patientId === patientId && context.role === role) plan.set('planId', context.planId);
  const progress = new URLSearchParams(plan);
  if (context?.feedbackId && progress.has('planId')) progress.set('feedbackId', context.feedbackId);
  return {
    intake: prefix + '/clinical?' + patient + '&action=intake',
    chart: prefix + '/health-records/' + encodeURIComponent(patientId) + '?entry=chart',
    assessment: prefix + '/icf?' + patient,
    visits: prefix + '/follow-ups?' + patient,
    plan: plan.has('planId') && context && (context.stage !== 'basis' || context.page)
      ? planReturn(patientId, context) ?? '/app/rehab-plans?' + patient
      : '/app/rehab-plans?' + plan,
    progress: '/app/rehab-progress?' + progress,
  };
}

export function preparationAction(step: import('../services/rehabReports').PreparationItem['step'],
  to: ReturnType<typeof careDestinations>, text: (zh: string, en: string) => string): [string, string] {
  switch (step) {
    case 'intake': return [text('核对入组资料', 'Review intake'), to.intake];
    case 'chart': return [text('录入病历', 'Record visit'), to.chart];
    case 'assess': return [text('开始初评', 'Start assessment'), to.assessment];
    case 'create': return [text('创建康复方案', 'Create plan'), to.plan + '&create=1'];
    case 'draft': return [text('核对方案草稿', 'Review draft'), to.plan];
  }
}
