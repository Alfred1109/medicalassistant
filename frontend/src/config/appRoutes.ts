// 应用路由与侧边菜单的唯一配置源（单一事实）。
//
// 路由表（APP_ROUTES）与菜单（NAV_BASE / NAV_SECTIONS）都由本文件派生：
// - 路径、层级、角色守卫、菜单元数据只在这里声明一次；
// - src/routes.tsx 按 APP_ROUTES 渲染路由表；
// - src/components/Layout/Layout.tsx 按 NAV_* 渲染菜单；
// - frontend/tests/navigation-routes.test.cjs 校验菜单与路由表的双向一致性
//   （菜单路径必须在路由表里，反之路由必须出现在菜单里或显式标记 hidden）。
//
// 语义约定：
// - allowedRoles：路由访问守卫（RoleRoute），缺省表示登录即可访问；
// - menu.roles：菜单可见角色，缺省继承 allowedRoles（产品上刻意不同时才显式声明，
//   例如「质量监管」路由全员可访问，但只在医护/管理菜单里出现）；
// - hidden：有路由、无菜单入口（详情页、通知中心等），必须显式声明，
//   避免路由表与菜单漂移。

export type MenuIconKey =
  | 'home'
  | 'accessibility'
  | 'psychology'
  | 'fitnessCenter'
  | 'assessment'
  | 'trendingUp'
  | 'directionsRun'
  | 'star'
  | 'favorite'
  | 'admin'
  | 'doctor'
  | 'patient'
  | 'healthManager'
  | 'folder'
  | 'eventNote'
  | 'assignment'
  | 'monitorHeart'
  | 'chat'
  | 'queryStats'
  | 'description'
  | 'devices'
  | 'insights'
  | 'history'
  | 'link'
  | 'business'
  | 'label'
  | 'menuBook'
  | 'tune'
  | 'timeline'
  | 'dashboard';

export type MenuChipColor =
  | 'default' | 'primary' | 'secondary' | 'error' | 'info' | 'success' | 'warning';

export interface MenuChip {
  text: string;
  color: MenuChipColor;
}

export interface RouteMenuMeta {
  name: string;
  icon: MenuIconKey;
  /** 菜单可见角色；缺省继承路由守卫 allowedRoles */
  roles?: string[];
  chip?: MenuChip;
}

export interface AppRouteNode {
  /** 稳定 id：路由表与菜单都用它互指（元素注册表按 id 索引） */
  id: string;
  /** react-router 相对路径（相对父路由）；index 路由省略 */
  path?: string;
  /** index 路由（父路径下的默认路由） */
  index?: boolean;
  /** 路由访问守卫；缺省 = 登录即可访问 */
  allowedRoles?: string[];
  /** 菜单元数据；缺省 = 该路由不出现在菜单里 */
  menu?: RouteMenuMeta;
  /** 有路由、无菜单入口（必须显式声明，供一致性测试守护） */
  hidden?: boolean;
  children?: AppRouteNode[];
}

// 角色分组：医生 / 康复治疗师 / 患者 / 管理员
const MEDICAL_ROLES = ['doctor', 'health_manager', 'admin'];
const ADMIN_ROLES = ['admin'];
const DOCTOR_ROLES = ['doctor'];
const HEALTH_MANAGER_ROLES = ['health_manager'];
const PATIENT_ROLES = ['patient'];

/** Canonical landing page for each authenticated role. */
export const ROLE_HOME_PATHS: Record<string, string> = {
  admin: '/app/admin',
  doctor: '/app/doctor',
  health_manager: '/app/health-manager',
  patient: '/app/patient/main-dashboard',
};

export const getRoleHomePath = (role?: string): string =>
  (role && ROLE_HOME_PATHS[role]) || '/app/unknown-role';

export const APP_ROUTES: AppRouteNode[] = [
  { id: 'index', index: true, hidden: true },
  { id: 'dashboard', path: 'dashboard', menu: { name: '首页', icon: 'home' } },
  { id: 'notifications', path: 'notifications', menu: { name: '通知', icon: 'eventNote', roles: PATIENT_ROLES } },
  { id: 'follow-up-detail', path: 'follow-ups/:followUpId', hidden: true },
  { id: 'research-tasks', path: 'research', allowedRoles: MEDICAL_ROLES, menu: { name: '联邦研究', icon: 'insights' } },
  { id: 'report-schedules', path: 'report-schedules', allowedRoles: ['admin', 'doctor'], menu: { name: '定时报表', icon: 'queryStats' } },
  { id: 'content-review', path: 'content-review', allowedRoles: ['admin', 'doctor'], menu: { name: '医学内容审核登记', icon: 'assignment' } },
  {
    id: 'quality-control',
    path: 'quality-control',
    menu: { name: '质量监管', icon: 'assessment', roles: ['admin', 'doctor', 'health_manager'] },
  },
  { id: 'rehab-plans.new', path: 'rehab-plans/new', allowedRoles: MEDICAL_ROLES, hidden: true },
  { id: 'rehab-plans.edit', path: 'rehab-plans/edit/:id', allowedRoles: MEDICAL_ROLES, hidden: true },
  { id: 'rehab-plans.detail', path: 'rehab-plans/:id', hidden: true },
  { id: 'rehab-plans', path: 'rehab-plans', menu: { name: '康复方案', icon: 'fitnessCenter' } },
  { id: 'exercises.new', path: 'exercises/new', hidden: true },
  { id: 'exercises.edit', path: 'exercises/edit/:id', hidden: true },
  { id: 'exercises.detail', path: 'exercises/:id', hidden: true },
  { id: 'exercises', path: 'exercises', menu: { name: '练习库', icon: 'directionsRun' } },
  {
    id: 'agents.new',
    path: 'agents/new',
    allowedRoles: MEDICAL_ROLES,
    hidden: true,
  },
  {
    id: 'agents.edit',
    path: 'agents/edit/:id',
    allowedRoles: MEDICAL_ROLES,
    hidden: true,
  },
  {
    id: 'agents.detail',
    path: 'agents/:id',
    allowedRoles: MEDICAL_ROLES,
    hidden: true,
  },
  {
    id: 'agents',
    path: 'agents',
    allowedRoles: MEDICAL_ROLES,
    menu: { name: '智能问答', icon: 'star' },
  },
  {
    id: 'exercise-recommendations',
    path: 'exercise-recommendations',
    menu: { name: '训练推荐', icon: 'favorite' },
  },
  {
    id: 'rehab-assessment',
    path: 'rehab-assessment',
    menu: { name: '康复评估', icon: 'assessment' },
  },
  {
    id: 'rehab-progress',
    path: 'rehab-progress',
    menu: { name: '康复报告', icon: 'trendingUp' },
  },
  { id: 'profile', path: 'profile', hidden: true },
  { id: 'settings', path: 'settings', hidden: true },
  { id: 'app.not-found', path: '*', hidden: true },
  {
    id: 'doctor',
    path: 'doctor',
    allowedRoles: DOCTOR_ROLES,
    menu: { name: '医生工作站', icon: 'doctor' },
    children: [
      { id: 'doctor.discover', path: 'discover', hidden: true },
      { id: 'doctor.index', index: true, hidden: true },
      { id: 'doctor.knowledge', path: 'knowledge', menu: { name: '知识中心', icon: 'menuBook' } },
      { id: 'doctor.tasks', path: 'tasks', menu: { name: '任务中心', icon: 'assignment' } },
      { id: 'doctor.patients', path: 'patients', menu: { name: '患者列表', icon: 'patient' } },
      { id: 'doctor.health-records', path: 'health-records/:patientId?', hidden: true },
      { id: 'doctor.follow-ups', path: 'follow-ups', menu: { name: '随访管理', icon: 'eventNote' } },
      { id: 'doctor.form-fill', path: 'form-fill', menu: { name: '问卷填报', icon: 'assignment' } },
      { id: 'doctor.clinical', path: 'clinical', menu: { name: '患者工作区', icon: 'folder' } },
      { id: 'doctor.icf', path: 'icf', hidden: true },
      { id: 'doctor.devices', path: 'devices', menu: { name: '患者设备', icon: 'devices' } },
      { id: 'doctor.monitoring', path: 'monitoring/:patientId?', hidden: true },
      { id: 'doctor.communications', path: 'communications/:patientId?', menu: { name: '医患沟通', icon: 'chat' } },
      { id: 'doctor.statistics', path: 'statistics', menu: { name: '数据统计', icon: 'queryStats' } },
      { id: 'doctor.informed-consent', path: 'informed-consent', hidden: true },
      { id: 'doctor.documents', path: 'documents', menu: { name: '文档与知情同意', icon: 'assignment' } },
      { id: 'doctor.documents.templates', path: 'documents/templates', hidden: true },
      { id: 'doctor.documents.detail', path: 'documents/:documentId', hidden: true },
      { id: 'doctor.form-fill.detail', path: 'form-fill/:taskId', hidden: true },
    ],
  },
  {
    id: 'health-manager',
    path: 'health-manager',
    allowedRoles: HEALTH_MANAGER_ROLES,
    menu: { name: '康复治疗师', icon: 'healthManager' },
    children: [
      { id: 'health-manager.discover', path: 'discover', hidden: true },
      { id: 'health-manager.index', index: true, hidden: true },
      { id: 'health-manager.tasks', path: 'tasks', menu: { name: '任务中心', icon: 'assignment' } },
      { id: 'health-manager.patients', path: 'patients', menu: { name: '患者列表', icon: 'patient' } },
      { id: 'health-manager.health-records', path: 'health-records/:patientId?', hidden: true },
      { id: 'health-manager.health-data-timeline', path: 'health-data-timeline/:patientId?', menu: { name: '健康数据时间线', icon: 'timeline' } },
      { id: 'health-manager.thresholds', path: 'thresholds/:patientId?', menu: { name: '健康数据阈值', icon: 'tune' } },
      { id: 'health-manager.follow-ups', path: 'follow-ups', menu: { name: '随访管理', icon: 'eventNote' } },
      { id: 'health-manager.form-fill', path: 'form-fill', menu: { name: '问卷填报', icon: 'assignment' } },
      { id: 'health-manager.clinical', path: 'clinical', menu: { name: '患者工作区', icon: 'folder' } },
      { id: 'health-manager.icf', path: 'icf', hidden: true },
      { id: 'health-manager.devices', path: 'devices', menu: { name: '患者设备', icon: 'devices' } },
      { id: 'health-manager.monitoring', path: 'monitoring/:patientId?', hidden: true },
      { id: 'health-manager.communications', path: 'communications/:patientId?', menu: { name: '医患沟通', icon: 'chat' } },
      { id: 'health-manager.statistics', path: 'statistics', menu: { name: '数据统计', icon: 'queryStats' } },
      { id: 'health-manager.documents', path: 'documents', hidden: true },
      { id: 'health-manager.documents.templates', path: 'documents/templates', hidden: true },
      { id: 'health-manager.documents.detail', path: 'documents/:documentId', hidden: true },
      { id: 'health-manager.form-fill.detail', path: 'form-fill/:taskId', hidden: true },
    ],
  },
  {
    id: 'patient',
    path: 'patient',
    allowedRoles: PATIENT_ROLES,
    menu: { name: '患者中心', icon: 'patient' },
    children: [
      { id: 'patient.index', index: true, hidden: true },
      { id: 'patient.discover', path: 'discover', hidden: true },
      { id: 'patient.main-dashboard', path: 'main-dashboard', hidden: true },
      { id: 'patient.todos', path: 'todos', menu: { name: '待办中心', icon: 'assignment' } },
      { id: 'patient.questionnaires', path: 'questionnaires', menu: { name: '我的问卷', icon: 'assignment' } },
      { id: 'patient.questionnaires.detail', path: 'questionnaires/:taskId', hidden: true },
      { id: 'patient.health-records', path: 'health-records', menu: { name: '健康档案', icon: 'folder' } },
      { id: 'patient.service-packages', path: 'service-packages', menu: { name: '机构服务包', icon: 'assignment' } },
      { id: 'patient.clinical', path: 'clinical', menu: { name: '入组资料', icon: 'folder' } },
      { id: 'patient.daily-records', path: 'daily-records', menu: { name: '日常记录', icon: 'eventNote' } },
      { id: 'patient.devices', path: 'devices', menu: { name: '我的设备', icon: 'devices' } },
      { id: 'patient.communications', path: 'communications', menu: { name: '医患沟通', icon: 'chat' } },
      { id: 'patient.assistant', path: 'assistant', menu: { name: '康复助手', icon: 'chat', roles: PATIENT_ROLES } },
      { id: 'patient.contact-doctor', path: 'contact-doctor', menu: { name: '联系医护', icon: 'chat', roles: PATIENT_ROLES } },
      { id: 'patient.statistics', path: 'statistics', menu: { name: '数据统计', icon: 'queryStats' } },
      { id: 'patient.education', path: 'education', menu: { name: '健康教育', icon: 'menuBook' } },
      { id: 'patient.follow-ups', path: 'follow-ups', menu: { name: '我的随访', icon: 'eventNote' } },
      { id: 'patient.health-status', path: 'health-status', menu: { name: '健康指标与预警', icon: 'monitorHeart' } },
      { id: 'patient.documents', path: 'documents', menu: { name: '知情同意文档', icon: 'assignment' } },
      { id: 'patient.documents.templates', path: 'documents/templates', hidden: true },
      { id: 'patient.documents.sign', path: 'documents/:documentId/sign', hidden: true },
      { id: 'patient.documents.detail', path: 'documents/:documentId', hidden: true },
    ],
  },
  {
    id: 'admin',
    path: 'admin',
    allowedRoles: ADMIN_ROLES,
    menu: { name: '管理员', icon: 'admin' },
    children: [
      { id: 'admin.index', index: true, hidden: true },
      { id: 'admin.workspace', path: 'workspace', hidden: true },
      { id: 'admin.doctors', path: 'doctors', menu: { name: '医生管理', icon: 'doctor' } },
      { id: 'admin.patients', path: 'patients', menu: { name: '患者管理', icon: 'patient' } },
      { id: 'admin.project-sync', path: 'project-sync', menu: { name: '项目同步配置', icon: 'link' } },
      { id: 'admin.patient-links', path: 'patient-links', menu: { name: '患者与问卷来源', icon: 'assignment' } },
      { id: 'admin.form-fill', path: 'form-fill', menu: { name: '问卷填报', icon: 'assignment' } },
      { id: 'admin.form-fill.detail', path: 'form-fill/:taskId', hidden: true },
      { id: 'admin.account-bindings', path: 'account-bindings', menu: { name: '账号绑定管理', icon: 'link' } },
      { id: 'admin.access-applications', path: 'access-applications', menu: { name: '接入申请', icon: 'assignment' } },
      { id: 'admin.integration-runs', path: 'integration-runs', menu: { name: '同步记录', icon: 'history' } },
      { id: 'admin.clinical', path: 'clinical', menu: { name: '患者记录', icon: 'folder' } },
      { id: 'admin.health-managers', path: 'health-managers', menu: { name: '康复治疗师管理', icon: 'healthManager' } },
      { id: 'admin.organizations', path: 'organizations', menu: { name: '组织机构', icon: 'business' } },
      { id: 'admin.service-packages', path: 'service-packages', menu: { name: '机构服务包', icon: 'assignment' } },
      { id: 'admin.tags', path: 'tags', menu: { name: '标签管理', icon: 'label' } },
      { id: 'admin.devices', path: 'devices', menu: { name: '设备查看', icon: 'devices' } },
      { id: 'admin.visualization', path: 'visualization', menu: { name: '数据可视化', icon: 'insights' } },
      { id: 'admin.audit-logs', path: 'audit-logs', menu: { name: '审计日志', icon: 'history', chip: { text: '审', color: 'info' } } },
      { id: 'admin.permission-audit', path: 'permission-audit', hidden: true },
      { id: 'admin.settings', path: 'settings', hidden: true },
    ],
  },
];

export interface NavEntry {
  /** 绑定的路由 id；虚拟分组（无对应路由）不绑定 */
  routeId?: string;
  /** 菜单项 id（虚拟分组必填） */
  id?: string;
  /** 覆盖显示名/图标（缺省取路由的菜单元数据） */
  name?: string;
  icon?: MenuIconKey;
  /** 覆盖可见角色（缺省取路由的菜单可见角色） */
  roles?: string[];
  chip?: MenuChip;
  /** 虚拟分组的路径（不绑定路由时必填） */
  path?: string;
  children?: NavEntry[];
}

export interface NavGroup extends NavEntry {
  path: string;
}

// Keep grouping and visibility in the same route declaration. Groups are not destinations.
export const NAV_BASE: NavEntry[] = [{ routeId: 'dashboard' }];

function group(id: string, name: string, roles: string[], items: (string | NavEntry)[], routeId?: string): NavGroup {
  return {
    id, name, roles, routeId, path: '/app/' + id, icon: 'folder',
    children: items.map(item => typeof item === 'string' ? { routeId: item } : item),
  };
}

const planEntry: NavEntry = { routeId: 'rehab-plans', name: '康复方案' };
function clinicalGroups(base: 'doctor' | 'health-manager', roles: string[]) {
  const therapist = base === 'health-manager';
  const section = (key: string, name: string, ...items: (string | NavEntry)[]) =>
    group(base + '-' + key, name, roles, items, key === 'patients' ? base : undefined);
  const workspace = [section('tasks', '今日工作', base + '.tasks')];
  const patients = [
    section('patients', '患者管理', base + '.patients', base + '.clinical',
      {routeId: base + '.health-records', name:'健康档案', icon:'folder'},
      {routeId: base + '.icf', name:'ICF 评估', icon:'assessment'}),
    section('plans', '评估与方案', 'rehab-assessment', planEntry, 'exercise-recommendations', 'rehab-progress'),
    section('monitoring', '数据与设备', {routeId: base + '.monitoring', name:'数据监测', icon:'monitorHeart'},
      base + '.devices', ...(therapist ? ['health-manager.health-data-timeline', 'health-manager.thresholds'] : [])),
    section('messages', '沟通与协作', base + '.communications', base + '.follow-ups', base + '.form-fill',
      ...(!therapist ? ['doctor.documents'] : [])),
  ];
  const discover = [
    section('resources', '专业资源', 'exercises', 'agents', ...(!therapist ? ['doctor.knowledge'] : [])),
    section('quality', '科研与质控', 'quality-control', 'research-tasks', ...(!therapist ? ['content-review'] : [])),
  ];
  const profile = [section('work', '我的工作', base + '.statistics', ...(!therapist ? ['report-schedules'] : []))];
  return { workspace, patients, discover, profile };
}

export const CLINICAL_SECTIONS = {
  doctor: clinicalGroups('doctor', DOCTOR_ROLES),
  health_manager: clinicalGroups('health-manager', HEALTH_MANAGER_ROLES),
};

export const CLINICAL_QUEUES = [
  ['episode', '疗程跟踪'], ['preparation', '入组与方案准备'], ['alerts', '监测预警'],
  ['followups', '随访处理'], ['training', '训练核验'],
] as const;

// Profile owns personal collections. Other patient groups are search targets,
// not another visible directory on the discovery page.
export const PATIENT_PROFILE_SECTIONS = [
  group('patient-records', '我的健康', PATIENT_ROLES, [
    'patient.health-records', 'patient.health-status', 'patient.daily-records', 'patient.statistics', 'patient.devices',
  ]),
  group('patient-rehab', '我的康复', PATIENT_ROLES, [
    planEntry, 'rehab-progress', 'patient.follow-ups', 'patient.education',
  ]),
  group('patient-services', '我的服务', PATIENT_ROLES, [
    'patient.questionnaires', 'patient.documents', 'patient.service-packages',
  ]),
];

export const NAV_SECTIONS: NavGroup[] = [
  ...PATIENT_PROFILE_SECTIONS,
  group('patient-tasks', '我的任务', PATIENT_ROLES, ['patient.todos', 'notifications'], 'patient'),
  group('patient-library', '发现', PATIENT_ROLES, ['exercises']),
  group('patient-file', '健康档案', PATIENT_ROLES, ['patient.clinical']),
  group('patient-messages', '咨询与帮助', PATIENT_ROLES, [
    'patient.communications', 'patient.assistant', { routeId: 'exercise-recommendations', name: '训练咨询' },
    'patient.contact-doctor',
  ]),
  ...Object.values(CLINICAL_SECTIONS).flatMap(tabs => Object.values(tabs).flat()),
  group('admin-people', '机构与人员', ADMIN_ROLES, [
    'admin.organizations', 'admin.patients', 'admin.doctors', 'admin.health-managers',
  ], 'admin'),
  group('admin-sources', '数据接入与人员导入', ADMIN_ROLES, ['admin.project-sync', 'admin.patient-links', 'admin.integration-runs']),
  group('admin-accounts', '账号与权限', ADMIN_ROLES, [
    'admin.access-applications', 'admin.account-bindings', { routeId: 'admin.permission-audit', name: '权限审计', icon: 'admin' },
  ]),
  group('admin-care', '康复业务管理', ADMIN_ROLES, [
    'admin.clinical', 'admin.form-fill', 'rehab-assessment', 'rehab-plans', 'exercises', 'exercise-recommendations', 'agents',
  ]),
  group('admin-services', '设备与服务', ADMIN_ROLES, ['admin.devices', 'admin.service-packages']),
  group('admin-quality', '数据分析与质控', ADMIN_ROLES, [
    'admin.visualization', 'report-schedules', 'quality-control', 'research-tasks', 'content-review',
  ]),
  group('admin-settings', '系统与安全', ADMIN_ROLES, [
    'admin.tags', { routeId: 'admin.settings', name: '平台设置', icon: 'tune' }, 'admin.audit-logs',
  ]),
];

// ---------------------------------------------------------------------------
// 派生工具（路由表与菜单的唯一派生入口）
// ---------------------------------------------------------------------------

export function flattenRoutes(nodes: AppRouteNode[] = APP_ROUTES): AppRouteNode[] {
  const flat: AppRouteNode[] = [];
  for (const node of nodes) {
    flat.push(node);
    if (node.children) flat.push(...flattenRoutes(node.children));
  }
  return flat;
}

/** 路由 id → 相对 /app 的路径（index 路由取父路径） */
export function resolveRoutePaths(
  nodes: AppRouteNode[] = APP_ROUTES,
  parent = '',
): Record<string, string> {
  const paths: Record<string, string> = {};
  for (const node of nodes) {
    const absolute = node.index
      ? parent
      : (parent ? `${parent}/${node.path ?? ''}` : (node.path ?? ''));
    paths[node.id] = absolute;
    if (node.children) Object.assign(paths, resolveRoutePaths(node.children, absolute));
  }
  return paths;
}

export const APP_ROUTE_PATHS: Record<string, string> = resolveRoutePaths();

/** 路由节点的菜单元数据（按 id 查找） */
export function routeMenuMeta(id: string): RouteMenuMeta | undefined {
  return flattenRoutes().find(node => node.id === id)?.menu;
}

/** 路由节点的菜单可见角色（menu.roles 缺省继承路由守卫 allowedRoles） */
export function routeVisibleRoles(id: string): string[] | undefined {
  const node = flattenRoutes().find(item => item.id === id);
  if (!node) return undefined;
  return node.menu?.roles ?? node.allowedRoles;
}

export interface ResolvedNavItem {
  name: string;
  path: string;
  icon: MenuIconKey;
  roles?: string[];
  chip?: MenuChip;
  children?: ResolvedNavItem[];
}

/** 把 NAV_* 声明展开成菜单项（名称/图标/角色都从路由表派生）。 */
export function resolveNavEntry(entry: NavEntry): ResolvedNavItem {
  const meta = entry.routeId ? routeMenuMeta(entry.routeId) : undefined;
  const icon = entry.icon ?? meta?.icon;
  const name = entry.name ?? meta?.name;
  if (!icon || !name) {
    throw new Error(`菜单项缺少名称或图标：${entry.routeId ?? entry.id ?? ''}`);
  }
  return {
    name,
    path: entry.path ?? (entry.routeId ? menuPathFor(entry.routeId) : ''),
    icon,
    roles: entry.roles ?? (entry.routeId ? routeVisibleRoles(entry.routeId) : undefined),
    chip: entry.chip ?? meta?.chip,
    children: entry.children?.map(resolveNavEntry),
  };
}

function collectNavRouteIds(entries: NavEntry[], into: Set<string>) {
  for (const entry of entries) {
    if (entry.routeId) into.add(entry.routeId);
    if (entry.children) collectNavRouteIds(entry.children, into);
  }
}

/**
 * 菜单与路由表的一致性缺口。空数组表示：
 * 菜单引用的 routeId 都在路由表里；带菜单的路由都进了 NAV_*（或显式 hidden）。
 */
export function navigationGaps(): string[] {
  const gaps: string[] = [];
  const byId = new Map(flattenRoutes().map(node => [node.id, node]));
  const referenced = new Set<string>();
  collectNavRouteIds(NAV_BASE, referenced);
  collectNavRouteIds(NAV_SECTIONS, referenced);
  for (const id of referenced) {
    if (!byId.has(id)) gaps.push(`菜单引用了不存在的路由 ${id}`);
  }
  for (const node of flattenRoutes()) {
    if (node.hidden && node.menu) gaps.push(`${node.id} 同时标记了 hidden 与菜单`);
    if (!node.hidden && !node.menu) gaps.push(`${node.id} 既没有菜单也没有 hidden`);
    if (node.menu && !node.hidden && !referenced.has(node.id)) {
      gaps.push(`${node.id} 有菜单但没有出现在 NAV_BASE / NAV_SECTIONS`);
    }
  }
  return gaps;
}

/** 菜单路径：路由绝对路径去掉参数段（菜单只到功能页，不带详情参数） */
export function menuPathFor(id: string): string {
  const path = APP_ROUTE_PATHS[id] ?? '';
  const segments = path.split('/').filter(segment => segment && !segment.includes(':'));
  return segments.length ? `/app/${segments.join('/')}` : '/app';
}
