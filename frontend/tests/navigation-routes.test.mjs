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
  '/app/patient/main-dashboard',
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
const agentRoute = flattenRoutes().find(route => route.id === 'agents');
const assistantMenu = resolveNavEntry(NAV_BASE.find(entry => entry.id === 'ai-assistant'));
if (APP_ROUTE_PATHS['patient.contact-doctor'] !== 'patient/contact-doctor'
    || !handoffRoute || !patientRoute?.allowedRoles?.includes('patient')
    || !handoffRoute.menu?.roles?.includes('patient')
    || assistantMenu.children?.find(child => child.path === '/app/patient/contact-doctor')?.roles?.includes('patient') !== true) {
  throw new Error('患者转人工页面必须在患者保护路由和智能助手菜单中可达');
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
