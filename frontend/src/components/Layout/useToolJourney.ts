import { CLINICAL_QUEUES, getRoleHomePath, menuPathFor, type ResolvedNavItem } from '../../config/appRoutes';
import { useAsyncResource } from '../../hooks/useAsyncResource';
import { loadPendingApplications } from '../../services/dashboardService';
import { loadPublishedPlans } from '../../services/rehabPublications';
import { formatAppDate } from '../../utils/dateTime';

// These are search destinations, never a second copy of the patient workspace.
function clinicalSearch(role:string): ResolvedNavItem[] {
  const base = getRoleHomePath(role);
  const visits = base + '/follow-ups';
  const today = formatAppDate(new Date(), 'yyyy-MM-dd');
  const statuses = role === 'health_manager'
    ? [['待安排','pending_schedule'],['待填写','awaiting_fill'],['逾期跟进','overdue'],['失访联系','lost']]
    : [['随访审阅','in_review'],['逾期跟进','overdue']];
  return [
    ...CLINICAL_QUEUES.map(([queue,name]) => ({name, path:base + '/tasks?queue=' + queue, icon:'assignment' as const})),
    ...statuses.map(([name,status]) => ({name, path:visits + '?status=' + status, icon:'eventNote' as const})),
    ...(role === 'health_manager' ? [{name:'今日随访',path:visits + '?start=' + today + '&end=' + today,icon:'eventNote' as const}] : []),
    {name:'病历录入与查阅',path:base + '/health-records?entry=chart',icon:'description'},
    {name:'入组资料',path:base + '/clinical?action=intake',icon:'folder'},
    {name:'检验报告',path:base + '/clinical?tab=reports',icon:'description'},
    {name:'个人资料',path:'/app/profile?view=account',icon:'patient'},
    {name:'使用帮助',path:'/app/profile?view=help',icon:'menuBook'},
    {name:'通知',path:'/app/notifications',icon:'eventNote'},
  ];
}

export function useToolJourney(role:string) {
  const patient = role === 'patient';
  const plansPath = menuPathFor('rehab-plans');
  const plans = useAsyncResource(loadPublishedPlans, patient);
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
  ] : role === 'admin' ? [] : clinicalSearch(role);
  const pending = { path:menuPathFor('admin.access-applications'), count:applications.data };
  const flow = [['人员导入',menuPathFor('admin.patient-links')],['同步记录',menuPathFor('admin.integration-runs')],
    ['接入申请',pending.path],['权限审计',menuPathFor('admin.permission-audit')]];
  return { shortcuts, flow, pending, applications };
}
