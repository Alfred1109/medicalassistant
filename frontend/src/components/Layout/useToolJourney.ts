import { useLocation } from 'react-router-dom';
import { getRoleHomePath, menuPathFor, type ResolvedNavItem } from '../../config/appRoutes';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { loadPendingApplications } from '../../services/dashboardService';
import { loadPublishedPlans } from '../../services/rehabPublications';
import { loadPatientTasks } from '../../pages/Patient/TaskAvailability';
import { useClinicalReviewQueue } from '../../pages/Clinical/ClinicalReviewQueues';
import { careDestinations, careRouteState, scopedPlanContext } from '../../utils/clinicalNavigation';

type Actor = { id:string; role:string };

export function useToolJourney(actor: Actor) {
  const { role } = actor;
  const patient = role === 'patient';
  const staff = role === 'doctor' || role === 'health_manager';
  const home = getRoleHomePath(role);
  const { state } = useLocation();
  const selected = state?.toolsPatient;
  const scoped = staff && selected?.actorId === actor.id && selected.role === role &&
    typeof selected.id === 'string' && /^[\w-]{1,128}$/.test(selected.id) &&
    typeof selected.name === 'string' && selected.name.trim() && selected.name.length <= 128;
  const id = scoped ? selected.id : '';
  const journey = scoped ? careRouteState(actor, id, state.patientDirectory, state.returnTo,
    scopedPlanContext(actor, id, state.planContext)) : undefined;
  const care = careDestinations(role, id, journey?.planContext);
  const plansPath = menuPathFor('rehab-plans');
  const progress = menuPathFor('rehab-progress');
  const assessment = menuPathFor('rehab-assessment');
  const visits = patient ? menuPathFor('patient.follow-ups') : home + '/follow-ups';
  const workspace = home + '/clinical';
  const planId = journey?.planContext?.planId;
  const targets: Record<string,string> = journey ? {
    [workspace]: journey.returnTo, [visits]: care.visits, [plansPath]: care.plan, [progress]: care.progress,
    [assessment]: assessment + '?patientId=' + id,
    [home + '/communications']: home + '/communications/' + id,
    [home + '/devices']: home + '/devices?patientId=' + id,
    [home + '/health-data-timeline']: home + '/health-data-timeline/' + id,
    [home + '/thresholds']: home + '/thresholds/' + id,
    [home + '/monitoring']: home + '/monitoring/' + id + (planId ? '?planId=' + encodeURIComponent(planId) : ''),
  } : {};
  const link = (path:string) => ({ to:targets[path] ?? path, state:targets[path] ? journey : undefined });

  const tasks = useAsyncResource(loadPatientTasks, patient);
  const plans = useAsyncResource(loadPublishedPlans, patient);
  const training = useClinicalReviewQueue('training', 'active', staff && !scoped);
  const applications = useAsyncResource(loadPendingApplications, role === 'admin');
  const active = plans.data?.items.filter(plan => !plan.completion);
  const current = plans.data?.status_counts.active === 1 && active?.length === 1 ? active[0] : null;
  function action(key:string, hash:string, type?:string) {
    return current && (!type || (Array.isArray(current.items) && current.items.some(item => item?.intervention_type === type)))
      ? plansPath + '/' + encodeURIComponent(current.id) + '#' + hash : plansPath + '?action=' + key;
  }
  const exercises = action('training', 'patient-feedback', 'exercise');
  const shortcuts:ResolvedNavItem[] = patient ? [
    {name:'开始训练', path:exercises, icon:'directionsRun'},
    {name:'执行记录', path:action('history','execution-history'), icon:'history'},
    {name:'饮食记录', path:action('diet','diet-feedback','diet'), icon:'favorite'},
  ] : [];
  const pending = patient ? { name:'待办中心', path:menuPathFor('patient.todos'),
    count:tasks.data?.source_errors.length ? undefined : tasks.data?.items.length }
    : staff ? { name:'训练核验', path:home + '/tasks?queue=training', count:training.data?.total }
    : { name:'接入申请', path:menuPathFor('admin.access-applications'), count:applications.data };
  const failed = [tasks, plans, training, applications].filter(resource => resource.error);
  if (tasks.data?.source_errors.length) failed.push(tasks);
  const flow = patient ? [['评估',assessment],['方案',plansPath],['训练',exercises],['报告',progress],['随访',visits]]
    : staff ? [['工作区',workspace],['评估',assessment],['方案',plansPath],['进度',progress],['随访',visits]]
    : [['人员导入',menuPathFor('admin.patient-links')],['同步记录',menuPathFor('admin.integration-runs')],
       ['接入申请',pending.path],['权限审计',menuPathFor('admin.permission-audit')]];
  return { link, name:scoped ? selected.name : '', shortcuts, flow, pending, failed };
}
