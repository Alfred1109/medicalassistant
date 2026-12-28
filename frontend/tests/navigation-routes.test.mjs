// 菜单与路由表必须来自同一份声明（config/appRoutes.ts）。
// 运行：node --experimental-strip-types frontend/tests/navigation-routes.test.mjs
import { careDestinations, careRouteState, planReturn, planStage, scopedPlanContext } from '../src/utils/clinicalNavigation.ts';
import { taskPosition, taskReturn, taskSource } from '../src/utils/clinicalTasks.ts';
import assert from 'node:assert/strict';
import { PATIENT_PROFILE_SECTIONS, APP_ROUTE_PATHS, NAV_BASE, NAV_SECTIONS, flattenRoutes, navigationGaps, resolveNavEntry } from '../src/config/appRoutes.ts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const gaps = navigationGaps();
if (gaps.length) {
  console.error(gaps.join('\n'));
  process.exit(1);
}

const paths = [
  ...NAV_BASE.flatMap(entry => {
    const item = resolveNavEntry(entry);
    return [item.path, ...(item.children ?? []).map(child => child.path)];
  }),
  ...NAV_SECTIONS.flatMap(entry => {
    const item = resolveNavEntry(entry);
    return [item.path, ...(item.children ?? []).map(child => child.path)];
  }),
];

const required = [
  '/app/dashboard',
  '/app/rehab-plans',
  '/app/agents',
  '/app/doctor/patients',
  '/app/doctor/tasks',
  '/app/health-manager/tasks',
  '/app/doctor/statistics',
  '/app/health-manager/statistics',
  '/app/health-manager/health-data-timeline',
  '/app/patient/contact-doctor',
  '/app/admin/account-bindings',
  '/app/quality-control',
];
const missing = required.filter(path => !paths.includes(path));
if (missing.length) {
  console.error('菜单缺少路径：\n' + missing.join('\n'));
  process.exit(1);
}

const handoffRoute = flattenRoutes().find(route => route.id === 'patient.contact-doctor');
const patientRoute = flattenRoutes().find(route => route.id === 'patient');
const patientHomeRoute = flattenRoutes().find(route => route.id === 'patient.main-dashboard');
const patientClinicalRoute = flattenRoutes().find(route => route.id === 'patient.clinical');
const agentRoute = flattenRoutes().find(route => route.id === 'agents');
const assistantMenu = resolveNavEntry(NAV_SECTIONS.find(entry => entry.id === 'patient-messages'));
if (APP_ROUTE_PATHS['patient.contact-doctor'] !== 'patient/contact-doctor'
    || !handoffRoute || !patientRoute?.allowedRoles?.includes('patient')
    || !handoffRoute.menu?.roles?.includes('patient')
    || assistantMenu.children?.find(child => child.path === '/app/patient/contact-doctor')?.roles?.includes('patient') !== true) {
  throw new Error('患者转人工页面必须在患者保护路由和消息菜单中可达');
}
if (APP_ROUTE_PATHS['patient.main-dashboard'] !== 'patient/main-dashboard'
    || !patientHomeRoute?.hidden
    || NAV_SECTIONS.some(entry => resolveNavEntry(entry).children?.some(child => child.path === '/app/patient/main-dashboard'))) {
  throw new Error('患者首页应由通用首页入口承接，侧栏不能重复显示主面板');
}
const adminGroups = NAV_SECTIONS.filter(entry => entry.id?.startsWith('admin-'));
const patientRecordsGroup = NAV_SECTIONS.find(entry => entry.id === 'patient-records');
const adminRoute = flattenRoutes().find(route => route.id === 'admin');
const adminWorkflowIds = ['admin.patient-links', 'admin.form-fill', 'admin.integration-runs'];
const adminWorkflowRoutes = adminWorkflowIds.map(id => flattenRoutes().find(route => route.id === id));
if (adminGroups.map(entry => entry.name).join('/') !== '机构与人员/数据接入与人员导入/账号与权限/康复业务管理/设备与服务/数据分析与质控/系统与安全'
    || adminGroups.some(entry => entry.roles?.join(',') !== 'admin')) {
  throw new Error('管理员侧栏分组必须明确限制在 admin 角色');
}
if (adminRoute?.allowedRoles?.join(',') !== 'admin'
    || adminWorkflowRoutes.some(route => !route || route.hidden || !route.path)
    || adminGroups.some(group => group.children?.some(entry => entry.routeId && !flattenRoutes().some(route => route.id === entry.routeId)))) {
  throw new Error('管理员导航必须关联可访问的实际路由，并保留问卷来源、填报、同步记录流程');
}
assert.equal(patientClinicalRoute.menu.name,'入组资料');
assert.ok(patientRecordsGroup.children.some(entry=>entry.routeId==='patient.health-records'));
assert.equal(PATIENT_PROFILE_SECTIONS.flatMap(group=>group.children).some(entry=>entry.routeId==='patient.clinical'),false);
assert.equal(paths.filter(path=>path==='/app/patient/clinical').length,1,'保留患者资料的搜索和旧链接入口');
if (!agentRoute?.allowedRoles?.includes('doctor') || !agentRoute.allowedRoles.includes('health_manager')
    || agentRoute.allowedRoles.includes('patient')) {
  throw new Error('患者转人工入口不能放开医护智能助手配置权限');
}
const routeBindings = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/routes.tsx'), 'utf8');
if (!routeBindings.includes("'patient.contact-doctor': <DoctorContact />")
    || !routeBindings.includes("'exercise-recommendations': <PatientAssistantRecommendations />")) {
  throw new Error('患者转人工页面或患者训练推荐入口没有挂载到实际路由组件');
}
const context = { patientId: 'p1', planId: 'a1', stage: 'completion' };
assert.equal(planReturn('p2', context), null);
assert.equal(planReturn('p1', context), '/app/rehab-plans?patientId=p1&planId=a1&stage=completion');
assert.equal(planStage('https://invalid.test'), 'basis');

for (const role of ['health_manager', 'doctor']) {
  const actor = { id: 'staff-a', role };
  const directory = { actorId: actor.id, role, patientId: 'p1', patientName: '患者甲', page: 2, keyword: '甲' };
  const root = '/app/' + role.replace('_', '-');
  const workspace = root + '/clinical?patientId=p1';
  const planId = 'a'.repeat(24);
  const report = '&tab=reports&reportId=' + 'b'.repeat(24);
  const training = taskSource(actor, false, 'training', { page: 2 })('p1', planId).taskOrigin;
  const back = taskReturn(actor, 'p1', planId, training);
  assert.equal(back.to, root + '/tasks?queue=training');
  assert.deepEqual(taskPosition(actor, false, 'training', back.state.taskPosition), { page: 2 });
  assert.deepEqual(taskPosition(actor, true, 'training', back.state.taskPosition), {});
  assert.deepEqual(taskPosition(actor, false, 'alerts', back.state.taskPosition), {});
  assert.equal(taskReturn(actor, 'p2', planId, training), undefined);
  assert.equal(taskReturn(actor, 'p1', 'another', training), undefined);
  for (const invalid of [{ actorId: 'other' }, {role:'patient'}, { queue:'//example.test' }])
    assert.equal(taskReturn(actor, 'p1', planId, { ...training, ...invalid }), undefined);
  const after = 'd'.repeat(24);
  const inbox = taskSource(actor, false, 'episode', { after })('p1', planId);
  assert.equal(taskReturn(actor, 'p1', planId, inbox.taskOrigin).state.taskPosition.after, after);
  assert.deepEqual(taskPosition(actor, false, 'episode', { ...inbox.taskOrigin, after: '../' }), {});
  const home = taskSource(actor, true, 'followups')('p1');
  const preparation = taskSource(actor, false, 'preparation', {page: 2})('p1', planId).taskOrigin;
  assert.equal(taskReturn(actor, 'p1', planId, preparation).to, root + '/tasks?queue=preparation&page=2');
  assert.equal(taskReturn(actor, 'p1', 'another', preparation), undefined);
  assert.equal(taskReturn(actor, 'p2', planId, preparation), undefined);
  assert.equal(taskReturn(actor, 'p1', null, taskSource(actor, true, 'preparation')('p1').taskOrigin).to, root);
  assert.equal(taskReturn(actor, 'p1', null, home.taskOrigin).to, root);
  const choice = { planId, stage: 'completion', page: 3, feedbackId: 'feedback-1' };
  const state = careRouteState(actor, 'p1', directory, workspace + report + '&ignored=1', choice);
  assert.equal(state.returnTo, workspace + '&planId=' + planId + report);
  assert.equal(state.patientDirectory, directory);
  const hint = state.planContext;
  assert.equal(planReturn('p1', hint), '/app/rehab-plans?patientId=p1&planId=' + planId + '&stage=completion&page=3');
  const actions = careDestinations(role, 'p1', hint);
  assert.equal(actions.assessment, root + '/icf?patientId=p1');
  assert.equal(actions.visits, root + '/follow-ups?patientId=p1');
  assert.equal(actions.progress, '/app/rehab-progress?patientId=p1&planId=' + planId + '&feedbackId=feedback-1');
  for (const invalid of [{ actorId: 'staff-b' }, { role: 'admin' }, { patientId: 'p2' }, { planId: '../other' }])
    assert.equal(scopedPlanContext(actor, 'p1', { ...hint, ...invalid }), undefined);
  assert.equal(careRouteState(actor, 'p2', directory, state.returnTo).patientDirectory, null);
  assert.equal(careRouteState(actor, 'p2', directory, state.returnTo).returnTo, root + '/clinical?patientId=p2');
  assert.equal(careRouteState(actor, 'p1', null, 'https://invalid.test' + state.returnTo).returnTo, workspace);
  assert.equal(careRouteState(actor, 'p1', null, state.returnTo).returnTo, workspace + report);
}
console.log('navigation routes consistent');
