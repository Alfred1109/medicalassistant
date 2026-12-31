import { PatientInvitation, invitationReturn } from './pages/Auth/PatientInvitation';
import React from 'react';
import { Navigate, Route, useLocation, useParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { RootState } from './store';
import { CircularProgress, Box } from '@mui/material';

// Layout
const Layout = React.lazy(() => import('./components/Layout/Layout'));
import { APP_ROUTES, AppRouteNode, getRoleHomePath } from './config/appRoutes';
import { clearLoginReturn, readLoginReturn, rememberLoginReturn } from './services/authSession';

// IndexPage - 新添加的入口页面
const IndexPage = React.lazy(() => import('./pages/IndexPage'));
import HomePage from './pages/HomePage';

// Auth Pages
const AuthPage = React.lazy(() => import('./pages/Auth/AuthPage'));
const Login = React.lazy(() => import('./pages/Auth/Login'));
const Register = React.lazy(() => import('./pages/Auth/Register'));
const PatientIdentityAuth = React.lazy(() => import('./pages/Auth/PatientIdentityAuth'));

// App Pages
const Dashboard = React.lazy(() => import('./pages/Dashboard'));
const RehabPlans = React.lazy(() => import('./pages/RehabPlan/RehabPlans'));
const RehabPlanDetail = React.lazy(() => import('./pages/RehabPlan/RehabPlanDetail'));
const RehabPlanForm = React.lazy(() => import('./pages/RehabPlan/RehabPlanForm'));
const PatientPlanList = React.lazy(() => import('./pages/RehabPlan/PatientPlans').then(module => ({ default: module.PatientPlanList })));
const PatientPlanDetail = React.lazy(() => import('./pages/RehabPlan/PatientPlans').then(module => ({ default: module.PatientPlanDetail })));
const ClinicianPlanWorkbench = React.lazy(() => import('./pages/RehabPlan/ClinicianPlanWorkbench'));
const Agents = React.lazy(() => import('./pages/Agent/Agents'));
const AgentDetail = React.lazy(() => import('./pages/Agent/AgentDetail'));
const AgentForm = React.lazy(() => import('./pages/Agent/AgentForm'));
const Profile = React.lazy(() => import('./pages/Profile/Profile'));
const NotFound = React.lazy(() => import('./pages/NotFound'));

// 通知中心组件
const NotificationsPage = React.lazy(() => import('./pages/NotificationsPage'));
const FollowUpDetailPage = React.lazy(() => import('./pages/FollowUpDetailPage'));
const QualityControlWorkbench = React.lazy(() => import('./pages/Quality/QualityControlWorkbench'));
const ContentReviewRegistry = React.lazy(() => import('./pages/Clinical/ContentReviewRegistry'));

function RehabPlansEntry() {
  const role = useSelector((state: RootState) => state.auth.user?.role);
  return role === 'patient' ? <PatientPlanList /> :
    role === 'doctor' || role === 'health_manager' ? <ClinicianPlanWorkbench /> : <RehabPlans />;
}

function RehabPlanDetailEntry() {
  const role = useSelector((state: RootState) => state.auth.user?.role);
  return role === 'patient' ? <PatientPlanDetail /> : <RehabPlanDetail />;
}

// 康复练习库页面
const Exercises = React.lazy(() => import('./pages/Exercise/Exercises'));
const ExerciseDetail = React.lazy(() => import('./pages/Exercise/ExerciseDetail'));
const ExerciseForm = React.lazy(() => import('./pages/Exercise/ExerciseForm'));

// 新增角色页面
const DoctorDashboard = React.lazy(() => import('./pages/Doctor/DoctorDashboard'));
const ClinicianHome = React.lazy(() => import('./pages/Clinical/ClinicianHome'));
const ClinicalKnowledgeCenter = React.lazy(() => import('./pages/Clinical/ClinicalKnowledgeCenter'));
const PatientManagement = React.lazy(() => import('./pages/Doctor/PatientManagement'));
const HealthRecords = React.lazy(() => import('./pages/Doctor/HealthRecords'));
const FollowUpManagement = React.lazy(() => import('./pages/Doctor/FollowUpManagement'));
const DataMonitoring = React.lazy(() => import('./pages/Doctor/DataMonitoring'));
const Communication = React.lazy(() => import('./pages/Doctor/Communication'));
const Statistics = React.lazy(() => import('./pages/Doctor/Statistics'));
const InformedConsent = React.lazy(() => import('./pages/Doctor/InformedConsent'));

// 表单平台（113.44）嵌入填报（首轮隔离联调）
const FormFillEmbedPage = React.lazy(() => import('./pages/Integration/FormFillEmbedPage'));
const FormFillTasksPage = React.lazy(() => import('./pages/Integration/FormFillTasksPage'));

const HealthManagerDashboard = React.lazy(() => import('./pages/HealthManager/HealthManagerDashboard'));
const HealthDataTimelinePage = React.lazy(() => import('./pages/HealthManager/HealthDataTimelinePage'));
const HealthThresholdPage = React.lazy(() => import('./pages/HealthManager/HealthThresholdPage'));

const ProfileMenu = React.lazy(() => import('./components/Layout/ProfileMenu'));
const PatientDashboard = React.lazy(() => import('./pages/Patient/PatientDashboard'));
const PatientMainDashboard = React.lazy(() => import('./pages/Patient/PatientMainDashboard'));
const PatientHealthRecords = React.lazy(() => import('./pages/Patient/HealthRecords'));
const PatientServicePackages = React.lazy(() => import('./pages/Patient/ServicePackages'));
const DailyRecords = React.lazy(() => import('./pages/Patient/DailyRecords'));
const DeviceBinding = React.lazy(() => import('./pages/Patient/DeviceBinding'));
const PatientDevices = React.lazy(() => import('./pages/Clinical/PatientDevices'));
const PatientCommunication = React.lazy(() => import('./pages/Patient/Communication'));
const PatientStatistics = React.lazy(() => import('./pages/Patient/Statistics'));
const PatientEducation = React.lazy(() => import('./pages/Patient/Education'));
const PatientHealthStatus = React.lazy(() => import('./pages/Patient/HealthStatus'));
const PatientMyFollowUps = React.lazy(() => import('./pages/Patient/MyFollowUps'));
const DoctorContact = React.lazy(() => import('./pages/Patient/DoctorContact'));
const PatientAssistantRecommendations = React.lazy(() => import('./pages/Patient/PatientAssistantRecommendations'));

// 知情同意文档相关页面
const ConsentDocumentList = React.lazy(() => import('./pages/Patient/ConsentDocumentList'));
const ConsentDocumentView = React.lazy(() => import('./pages/Patient/ConsentDocumentView'));
const Questionnaires = React.lazy(() => import('./pages/Patient/Questionnaires'));
const TodoCenter = React.lazy(() => import('./pages/Patient/TodoCenter'));
const ReportSchedules = React.lazy(() => import('./pages/Admin/ReportSchedules'));
const ConsentTemplateList = React.lazy(() => import('./pages/Patient/ConsentTemplateList'));

const AdminDashboard = React.lazy(() => import('./pages/Admin/AdminDashboard'));
const AdminHome = React.lazy(() => import('./pages/Admin/AdminDashboard').then(module => ({ default: module.AdminHome })));
const DoctorManagement = React.lazy(() => import('./pages/Admin/DoctorManagement'));
const AdminPatientManagement = React.lazy(() => import('./pages/Admin/PatientManagement'));
const PatientLinks = React.lazy(() => import('./pages/Admin/PatientLinks'));
const AccountBindings = React.lazy(() => import('./pages/Admin/AccountBindings'));
const AccessApplications = React.lazy(() => import('./pages/Admin/AccessApplications'));
const ResearchTasks = React.lazy(() => import('./pages/Admin/ResearchTasks'));
const IntegrationRuns = React.lazy(() => import('./pages/Admin/IntegrationRuns'));
const ProjectSyncConfig = React.lazy(() => import('./pages/Admin/ProjectSyncConfig'));
const AccessAndBindings = React.lazy(() => import('./pages/Admin/AccessAndBindings'));
const ClinicalWorkbench = React.lazy(() => import('./pages/Clinical/ClinicalWorkbench'));
const IcfWorkbenchPage = React.lazy(() => import('./pages/Clinical/IcfWorkbenchPage'));
const HealthManagerManagement = React.lazy(() => import('./pages/Admin/HealthManagerManagement'));
const OrganizationManagement = React.lazy(() => import('./pages/Admin/OrganizationManagement'));
const AdminServicePackages = React.lazy(() => import('./pages/Admin/ServicePackages'));
const TagManagement = React.lazy(() => import('./pages/Admin/TagManagement'));
const DeviceManagement = React.lazy(() => import('./pages/Admin/DeviceManagement'));
const DataVisualization = React.lazy(() => import('./pages/Admin/DataVisualization'));
const AuditLogsPage = React.lazy(() => import('./pages/Admin/AuditLogsPage'));
const PermissionAuditLog = React.lazy(() => import('./components/Admin/PermissionAuditLog'));

// 康复评估相关页面
const RehabAssessment = React.lazy(() => import('./pages/Assessment/RehabAssessment'));
const RehabProgress = React.lazy(() => import('./pages/Assessment/RehabProgress'));

// 训练推荐相关页面

// 系统设置页面
const SystemSettings = React.lazy(() => import('./pages/Settings/SystemSettings'));

// 加载中组件
export const LoadingFallback = () => (
  <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '50vh' }}>
    <CircularProgress />
  </Box>
);

// 错误边界组件
export class ErrorBoundary extends React.Component<
  { children: React.ReactNode, fallback: React.ReactNode },
  { hasError: boolean, error: Error | null }
> {
  constructor(props: { children: React.ReactNode, fallback: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('页面渲染错误:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }

    return this.props.children;
  }
}

// 安全组件加载方式
export const SafeComponent = (
  Component: React.ComponentType,
  FallbackComponent: React.ComponentType
) => {
  return (
    <ErrorBoundary fallback={<FallbackComponent />}>
      <React.Suspense fallback={<LoadingFallback />} >
        <Component />
      </React.Suspense>
    </ErrorBoundary>
  );
};

// 直接加载组件（绕过安全检查，用于开发环境中有编译错误但仍需强制显示的组件）
export const ForceLoadComponent = (
  Component: React.ComponentType
) => {
  return (
    <React.Suspense fallback={<LoadingFallback />}>
      <Component />
    </React.Suspense>
  );
};

function ReturnToLogin() {
  const { pathname, search, hash } = useLocation();
  React.useLayoutEffect(() => {
    rememberLoginReturn(pathname + search + hash);
  }, [pathname, search, hash]);
  return <Navigate to="/auth/login" replace />;
}

function ResumeAfterLogin({ role }: { role?: string }) {
  const [destination] = React.useState(() => readLoginReturn() ?? getRoleHomePath(role));
  React.useLayoutEffect(clearLoginReturn, []);
  return <Navigate to={destination} replace />;
}

// Protected Route Component
export const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { token, user, checking, mode } = useSelector((state: RootState) => state.auth);
  if (checking) return <LoadingFallback />;
  const isAuthenticated = Boolean(user && (mode === 'oidc' || token));
  
  if (!isAuthenticated) {
    return <ReturnToLogin />;
  }
  
  return <>{children}</>;
};

// Public Route Component (accessible only if NOT authenticated)
export const PublicRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const location = useLocation();
  const { token, user, checking, mode, identityState } = useSelector((state: RootState) => state.auth);
  if (checking) return <LoadingFallback />;
  const invitation = location.pathname === '/auth/oidc/complete' && !new URLSearchParams(location.search).has('error')
    && (user || identityState === 'pending_binding') && invitationReturn();
  if (invitation) return <Navigate to={'/invite?code=' + invitation} replace />;
  const isAuthenticated = Boolean(user && (mode === 'oidc' || token));
  
  if (isAuthenticated) {
    return <ResumeAfterLogin role={user?.role} />;
  }
  
  return <>{children}</>;
};

// 角色路由守卫组件
export const RoleRoute: React.FC<{ children: React.ReactNode, allowedRoles: string[] }> = ({ children, allowedRoles }) => {
  const { token, user, checking, mode } = useSelector((state: RootState) => state.auth);
  if (checking) return <LoadingFallback />;
  const isAuthenticated = Boolean(user && (mode === 'oidc' || token));
  
  if (!isAuthenticated) {
    return <ReturnToLogin />;
  }
  
  if (!user || !allowedRoles.includes(user.role)) {
    return <Navigate to={getRoleHomePath(user?.role)} replace />;
  }
  
  return <>{children}</>;
};

// Legacy paths remain inside the same authenticated and role-guarded /app tree.
const LegacyRedirect: React.FC<{ to: string }> = ({ to }) => {
  const params = useParams();
  const location = useLocation();
  const rest = params['*'] || '';
  return <Navigate to={{ pathname: rest ? `${to}/${rest}` : to, search: location.search, hash: location.hash }} replace />;
};

// 页面绑定（路径、角色、菜单在 config/appRoutes.ts，这里只登记每个 id 画什么）
const ROUTE_ELEMENTS: Record<string, React.ReactNode> = {
  index: <IndexPage />,
  dashboard: <Dashboard />,
  notifications: <NotificationsPage />,
  'follow-up-detail': <FollowUpDetailPage />,
  'report-schedules': <ReportSchedules />,
  'quality-control': <QualityControlWorkbench />,
  'content-review': <ContentReviewRegistry />,
  'research-tasks': <ResearchTasks />,
  'rehab-plans.new': <RehabPlanForm />,
  'rehab-plans.edit': <RehabPlanForm />,
  'rehab-plans.detail': <RehabPlanDetailEntry />,
  'rehab-plans': <RehabPlansEntry />,
  'exercises.new': <ExerciseForm />,
  'exercises.edit': <ExerciseForm />,
  'exercises.detail': <ExerciseDetail />,
  exercises: <Exercises />,
  'agents.new': <AgentForm />,
  'agents.edit': <AgentForm />,
  'agents.detail': <AgentDetail />,
  agents: <Agents />,
  'exercise-recommendations': <PatientAssistantRecommendations />,
  'rehab-assessment': <RehabAssessment />,
  'rehab-progress': <RehabProgress />,
  profile: <Profile />,
  settings: <SystemSettings />,
  'app.not-found': <NotFound />,
  doctor: <DoctorDashboard />,
  'doctor.discover': <ProfileMenu role="doctor" />,
  'doctor.index': <ClinicianHome />,
  'doctor.tasks': <ClinicianHome tasks />,
  'doctor.knowledge': <ClinicalKnowledgeCenter />,
  'doctor.patients': <PatientManagement />,
  'doctor.health-records': <HealthRecords />,
  'doctor.follow-ups': <FollowUpManagement />,
  'doctor.form-fill': <FormFillTasksPage />,
  'doctor.clinical': <ClinicalWorkbench />,
  'doctor.icf': <IcfWorkbenchPage />,
  'doctor.devices': <PatientDevices />,
  'doctor.monitoring': <DataMonitoring />,
  'doctor.communications': <Communication />,
  'doctor.statistics': <Statistics />,
  'doctor.informed-consent': <InformedConsent />,
  'doctor.documents': <ConsentDocumentList />,
  'doctor.documents.templates': <ConsentTemplateList />,
  'doctor.documents.detail': <ConsentDocumentView />,
  'doctor.form-fill.detail': <FormFillEmbedPage />,
  'health-manager': <HealthManagerDashboard />,
  'health-manager.discover': <ProfileMenu role="health_manager" />,
  'health-manager.index': <ClinicianHome />,
  'health-manager.tasks': <ClinicianHome tasks />,
  'health-manager.patients': <PatientManagement />,
  'health-manager.health-records': <HealthRecords />,
  'health-manager.health-data-timeline': <HealthDataTimelinePage />,
  'health-manager.thresholds': <HealthThresholdPage />,
  'health-manager.follow-ups': <FollowUpManagement />,
  'health-manager.form-fill': <FormFillTasksPage />,
  'health-manager.clinical': <ClinicalWorkbench />,
  'health-manager.icf': <IcfWorkbenchPage />,
  'health-manager.devices': <PatientDevices />,
  'health-manager.monitoring': <DataMonitoring />,
  'health-manager.communications': <Communication />,
  'health-manager.statistics': <Statistics />,
  'health-manager.documents': <ConsentDocumentList />,
  'health-manager.documents.templates': <ConsentTemplateList />,
  'health-manager.documents.detail': <ConsentDocumentView />,
  'health-manager.form-fill.detail': <FormFillEmbedPage />,
  patient: <PatientDashboard />,
  'patient.index': <Navigate to="/app/patient/main-dashboard" replace />,
  'patient.discover': <ProfileMenu role="patient" />,
  'patient.main-dashboard': <PatientMainDashboard />,
  'patient.todos': <TodoCenter />,
  'patient.questionnaires': <Questionnaires />,
  'patient.questionnaires.detail': <Questionnaires />,
  'patient.health-records': <PatientHealthRecords />,
  'patient.service-packages': <PatientServicePackages />,
  'patient.clinical': <ClinicalWorkbench />,
  'patient.daily-records': <DailyRecords />,
  'patient.devices': <DeviceBinding />,
  'patient.assistant': <PatientCommunication />,
  'patient.communications': <PatientCommunication />,
  'patient.contact-doctor': <DoctorContact />,
  'patient.statistics': <PatientStatistics />,
  'patient.education': <PatientEducation />,
  'patient.follow-ups': <PatientMyFollowUps />,
  'patient.health-status': <PatientHealthStatus />,
  'patient.documents': <ConsentDocumentList />,
  'patient.documents.templates': <ConsentTemplateList />,
  'patient.documents.sign': <ConsentDocumentView />,
  'patient.documents.detail': <ConsentDocumentView />,
  admin: <AdminDashboard />,
  'admin.index': <AdminHome />,
  'admin.workspace': <Navigate to="/app/admin" replace />,
  'admin.doctors': <DoctorManagement />,
  'admin.patients': <AdminPatientManagement />,
  'admin.project-sync': <ProjectSyncConfig />,
  'admin.access-bindings': <AccessAndBindings />,
  'admin.patient-links': <PatientLinks />,
  'admin.form-fill': <FormFillTasksPage />,
  'admin.form-fill.detail': <FormFillEmbedPage />,
  'admin.account-bindings': <AccountBindings />,
  'admin.access-applications': <AccessApplications />,
  'admin.integration-runs': <IntegrationRuns />,
  'admin.clinical': <ClinicalWorkbench />,
  'admin.health-managers': <HealthManagerManagement />,
  'admin.organizations': <OrganizationManagement />,
  'admin.service-packages': <AdminServicePackages />,
  'admin.tags': <TagManagement />,
  'admin.devices': <DeviceManagement />,
  'admin.visualization': <DataVisualization />,
  'admin.audit-logs': <AuditLogsPage />,
  'admin.permission-audit': <PermissionAuditLog />,
  'admin.settings': <SystemSettings platformEntry />,
};

function renderConfiguredRoutes(nodes: AppRouteNode[]): React.ReactNode {
  return nodes.map((node) => {
    const page = ROUTE_ELEMENTS[node.id];
    if (page === undefined) {
      throw new Error(`路由 ${node.id} 没有对应页面`);
    }
    const content = <React.Suspense fallback={<LoadingFallback />}>{page}</React.Suspense>;
    const element = node.allowedRoles
      ? <RoleRoute allowedRoles={node.allowedRoles}>{content}</RoleRoute>
      : content;
    if (node.index) {
      return <Route key={node.id} index element={element} />;
    }
    return (
      <Route key={node.id} path={node.path} element={element}>
        {node.children?.length ? renderConfiguredRoutes(node.children) : null}
      </Route>
    );
  });
}

export const appRouteElements = (
  <>
    <Route path="/" element={<HomePage />} />

    {/* 兼容线上历史链接，目标仍受 /app 身份和角色检查。 */}
    <Route path="/rehab-plans/*" element={<LegacyRedirect to="/app/rehab-plans" />} />
    <Route path="/exercises/*" element={<LegacyRedirect to="/app/exercises" />} />
    <Route path="/agents/*" element={<LegacyRedirect to="/app/agents" />} />
    <Route path="/patient/*" element={<LegacyRedirect to="/app/patient" />} />
    <Route path="/doctor/*" element={<LegacyRedirect to="/app/doctor" />} />
    <Route path="/health-manager/*" element={<LegacyRedirect to="/app/health-manager" />} />

    <Route path="/invite" element={<PatientInvitation />} />
    {/* Public routes (Auth) */}
    <Route 
      path="/auth" 
      element={
        <PublicRoute>
          <AuthPage />
        </PublicRoute>
      }
    >
      <Route index element={<Navigate to="/auth/login" replace />} />
      <Route path="login" element={<Login />} />
      <Route path="register" element={<Register />} />
      <Route path="patient-identity" element={<PatientIdentityAuth />} />
      <Route path="oidc/complete" element={<Login />} />
    </Route>
    
    {/* Protected routes (App) */}
    <Route 
      path="/app" 
      element={
        <ProtectedRoute>
          <Layout />
        </ProtectedRoute>
      }
    >
      {renderConfiguredRoutes(APP_ROUTES)}
    </Route>
    
    {/* Not Found route */}
    <Route path="*" element={<NotFound />} />
  </>
);
