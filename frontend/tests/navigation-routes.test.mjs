// 菜单与路由表必须来自同一份声明（config/appRoutes.ts）。
// 运行：node --experimental-strip-types frontend/tests/navigation-routes.test.mjs
import { APP_ROUTE_PATHS, NAV_BASE, NAV_SECTIONS, flattenRoutes, navigationGaps, resolveNavEntry } from '../src/config/appRoutes.ts';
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
if (adminGroups.map(entry => entry.name).join('/') !== '机构与人员/服务运营/内容与表单/设备与协同/系统配置'
    || adminGroups.some(entry => entry.roles?.join(',') !== 'admin')) {
  throw new Error('管理员侧栏分组必须明确限制在 admin 角色');
}
if (adminRoute?.allowedRoles?.join(',') !== 'admin'
    || adminWorkflowRoutes.some(route => !route || route.hidden || !route.path)
    || adminGroups.some(group => group.children?.some(entry => entry.routeId && !flattenRoutes().some(route => route.id === entry.routeId)))) {
  throw new Error('管理员导航必须关联可访问的实际路由，并保留问卷来源、填报、同步记录流程');
}
if (!patientClinicalRoute?.menu
    || !patientRecordsGroup?.children?.some(entry => entry.routeId === 'patient.clinical')) {
  throw new Error('患者康复记录必须保留独立、可见的菜单入口');
}
if (!agentRoute?.allowedRoles?.includes('doctor') || !agentRoute.allowedRoles.includes('health_manager')
    || agentRoute.allowedRoles.includes('patient')) {
  throw new Error('患者转人工入口不能放开医护智能助手配置权限');
}
const routeBindings = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/routes.tsx'), 'utf8');
if (!routeBindings.includes("'patient.contact-doctor': <DoctorContact />")
    || !routeBindings.includes("'exercise-recommendations': <PatientAssistantRecommendations />")) {
  throw new Error('患者转人工页面或患者训练推荐入口没有挂载到实际路由组件');
}
console.log('navigation routes consistent');
