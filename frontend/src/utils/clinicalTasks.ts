// Only navigation position crosses workspaces. Clinical outcomes come from the owning APIs.
type Actor = { id: string; role: string };
type Position = { page?: number; after?: string };
type Queue = 'episode' | 'training' | 'followups' | 'alerts' | 'monitoring';
type Origin = Position & {
  actorId: string;
  role: string;
  home: boolean;
  queue: Queue;
  patientId: string;
  planId?: string;
};

export function taskSource(actor: Actor, home: boolean, queue: Queue, position: Position = {}) {
  return (patientId: string, planId?: string) => ({
    taskOrigin: { ...position, actorId: actor.id, role: actor.role, home, queue, patientId, planId },
  });
}

export function taskPosition(actor: Actor, home: boolean, queue: Queue, state: unknown): Position {
  const value = state as Partial<Origin> | null;
  if (value?.actorId !== actor.id || value.role !== actor.role || value.queue !== queue || value.home !== home)
    return {};
  if (queue === 'episode' && !home && typeof value.after === 'string' && /^[0-9a-f]{24}$/.test(value.after))
    return { after: value.after };
  if (value.page && Number.isSafeInteger(value.page) && value.page > 0) return { page: value.page };
  return {};
}

export function taskReturn(actor: Actor, patientId: string, planId: string | null, state: unknown) {
  const value = state as Origin | null;
  if (
    !patientId ||
    !actor.id ||
    !['doctor', 'health_manager'].includes(actor.role) ||
    value?.actorId !== actor.id ||
    value.role !== actor.role ||
    value.patientId !== patientId ||
    typeof value.home !== 'boolean' ||
    !['episode', 'training', 'alerts', 'followups', 'monitoring'].includes(value.queue)
  )
    return;
  const { queue, home } = value;
  if (queue === 'episode' || queue === 'training') {
    if (!planId || value.planId !== planId) return;
  } else if (planId) return;
  const base = actor.role === 'health_manager' ? '/app/health-manager' : '/app/doctor';
  return {
    home,
    to: queue === 'monitoring' ? base + '/monitoring' : home ? base : base + '/tasks?queue=' + queue,
    state: {
      taskPosition: { actorId: actor.id, role: actor.role, home, queue, ...taskPosition(actor, home, queue, value) },
    },
  };
}
