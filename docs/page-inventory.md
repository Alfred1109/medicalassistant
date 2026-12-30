# 页面入口清单

Web 登录区 110 个路由节点（分区 4、菜单 70、默认 5、非菜单 31），旧前缀 6 个，小程序 31 页。

由 [盘点脚本](../scripts/page-inventory.mjs) 生成。分类依据菜单声明，不含公共首页、登录和站外兜底。分区不是独立业务页；非菜单含详情、快捷入口与兜底。守卫列只表示路由层，不能推断接口授权、菜单可见性或已完成人工验收。

## Web 登录区

| ID | 路径 | 入口 | 绑定 | 路由守卫 |
| --- | --- | --- | --- | --- |
| index | /app/ | 默认 | IndexPage | 登录 |
| dashboard | /app/dashboard | 菜单 | Dashboard | 登录 |
| notifications | /app/notifications | 菜单 | NotificationsPage | 登录 |
| follow-up-detail | /app/follow-ups/:followUpId | 非菜单 | FollowUpDetailPage | 登录 |
| research-tasks | /app/research | 菜单 | ResearchTasks | doctor / health_manager / admin |
| report-schedules | /app/report-schedules | 菜单 | ReportSchedules | admin / doctor |
| content-review | /app/content-review | 菜单 | ContentReviewRegistry | admin / doctor |
| quality-control | /app/quality-control | 菜单 | QualityControlWorkbench | 登录 |
| rehab-plans.new | /app/rehab-plans/new | 非菜单 | RehabPlanForm | doctor / health_manager / admin |
| rehab-plans.edit | /app/rehab-plans/edit/:id | 非菜单 | RehabPlanForm | doctor / health_manager / admin |
| rehab-plans.detail | /app/rehab-plans/:id | 非菜单 | RehabPlanDetailEntry | 登录 |
| rehab-plans | /app/rehab-plans | 菜单 | RehabPlansEntry | 登录 |
| exercises.new | /app/exercises/new | 非菜单 | ExerciseForm | 登录 |
| exercises.edit | /app/exercises/edit/:id | 非菜单 | ExerciseForm | 登录 |
| exercises.detail | /app/exercises/:id | 非菜单 | ExerciseDetail | 登录 |
| exercises | /app/exercises | 菜单 | Exercises | 登录 |
| agents.new | /app/agents/new | 非菜单 | AgentForm | doctor / health_manager / admin |
| agents.edit | /app/agents/edit/:id | 非菜单 | AgentForm | doctor / health_manager / admin |
| agents.detail | /app/agents/:id | 非菜单 | AgentDetail | doctor / health_manager / admin |
| agents | /app/agents | 菜单 | Agents | doctor / health_manager / admin |
| exercise-recommendations | /app/exercise-recommendations | 菜单 | PatientAssistantRecommendations | 登录 |
| rehab-assessment | /app/rehab-assessment | 菜单 | RehabAssessment | 登录 |
| rehab-progress | /app/rehab-progress | 菜单 | RehabProgress | 登录 |
| profile | /app/profile | 非菜单 | Profile | 登录 |
| settings | /app/settings | 非菜单 | SystemSettings | 登录 |
| app.not-found | /app/* | 非菜单 | NotFound | 登录 |
| doctor | /app/doctor | 分区 | DoctorDashboard | doctor |
| doctor.discover | /app/doctor/discover | 非菜单 | ProfileMenu | doctor |
| doctor.index | /app/doctor | 默认 | ClinicianHome | doctor |
| doctor.knowledge | /app/doctor/knowledge | 菜单 | ClinicalKnowledgeCenter | doctor |
| doctor.tasks | /app/doctor/tasks | 菜单 | ClinicianHome | doctor |
| doctor.patients | /app/doctor/patients | 菜单 | PatientManagement | doctor |
| doctor.health-records | /app/doctor/health-records/:patientId? | 菜单 | HealthRecords | doctor |
| doctor.follow-ups | /app/doctor/follow-ups | 菜单 | FollowUpManagement | doctor |
| doctor.form-fill | /app/doctor/form-fill | 菜单 | FormFillTasksPage | doctor |
| doctor.clinical | /app/doctor/clinical | 菜单 | ClinicalWorkbench | doctor |
| doctor.icf | /app/doctor/icf | 菜单 | IcfWorkbenchPage | doctor |
| doctor.devices | /app/doctor/devices | 菜单 | PatientDevices | doctor |
| doctor.monitoring | /app/doctor/monitoring/:patientId? | 菜单 | DataMonitoring | doctor |
| doctor.communications | /app/doctor/communications/:patientId? | 菜单 | Communication | doctor |
| doctor.statistics | /app/doctor/statistics | 菜单 | Statistics | doctor |
| doctor.informed-consent | /app/doctor/informed-consent | 非菜单 | InformedConsent | doctor |
| doctor.documents | /app/doctor/documents | 菜单 | ConsentDocumentList | doctor |
| doctor.documents.templates | /app/doctor/documents/templates | 非菜单 | ConsentTemplateList | doctor |
| doctor.documents.detail | /app/doctor/documents/:documentId | 非菜单 | ConsentDocumentView | doctor |
| doctor.form-fill.detail | /app/doctor/form-fill/:taskId | 非菜单 | FormFillEmbedPage | doctor |
| health-manager | /app/health-manager | 分区 | HealthManagerDashboard | health_manager |
| health-manager.discover | /app/health-manager/discover | 非菜单 | ProfileMenu | health_manager |
| health-manager.index | /app/health-manager | 默认 | ClinicianHome | health_manager |
| health-manager.tasks | /app/health-manager/tasks | 菜单 | ClinicianHome | health_manager |
| health-manager.patients | /app/health-manager/patients | 菜单 | PatientManagement | health_manager |
| health-manager.health-records | /app/health-manager/health-records/:patientId? | 菜单 | HealthRecords | health_manager |
| health-manager.health-data-timeline | /app/health-manager/health-data-timeline/:patientId? | 菜单 | HealthDataTimelinePage | health_manager |
| health-manager.thresholds | /app/health-manager/thresholds/:patientId? | 菜单 | HealthThresholdPage | health_manager |
| health-manager.follow-ups | /app/health-manager/follow-ups | 菜单 | FollowUpManagement | health_manager |
| health-manager.form-fill | /app/health-manager/form-fill | 菜单 | FormFillTasksPage | health_manager |
| health-manager.clinical | /app/health-manager/clinical | 菜单 | ClinicalWorkbench | health_manager |
| health-manager.icf | /app/health-manager/icf | 菜单 | IcfWorkbenchPage | health_manager |
| health-manager.devices | /app/health-manager/devices | 菜单 | PatientDevices | health_manager |
| health-manager.monitoring | /app/health-manager/monitoring/:patientId? | 菜单 | DataMonitoring | health_manager |
| health-manager.communications | /app/health-manager/communications/:patientId? | 菜单 | Communication | health_manager |
| health-manager.statistics | /app/health-manager/statistics | 菜单 | Statistics | health_manager |
| health-manager.documents | /app/health-manager/documents | 非菜单 | ConsentDocumentList | health_manager |
| health-manager.documents.templates | /app/health-manager/documents/templates | 非菜单 | ConsentTemplateList | health_manager |
| health-manager.documents.detail | /app/health-manager/documents/:documentId | 非菜单 | ConsentDocumentView | health_manager |
| health-manager.form-fill.detail | /app/health-manager/form-fill/:taskId | 非菜单 | FormFillEmbedPage | health_manager |
| patient | /app/patient | 分区 | PatientDashboard | patient |
| patient.index | /app/patient | 默认 | Navigate | patient |
| patient.discover | /app/patient/discover | 非菜单 | ProfileMenu | patient |
| patient.main-dashboard | /app/patient/main-dashboard | 非菜单 | PatientMainDashboard | patient |
| patient.todos | /app/patient/todos | 菜单 | TodoCenter | patient |
| patient.questionnaires | /app/patient/questionnaires | 菜单 | Questionnaires | patient |
| patient.questionnaires.detail | /app/patient/questionnaires/:taskId | 非菜单 | Questionnaires | patient |
| patient.health-records | /app/patient/health-records | 菜单 | PatientHealthRecords | patient |
| patient.service-packages | /app/patient/service-packages | 菜单 | PatientServicePackages | patient |
| patient.clinical | /app/patient/clinical | 菜单 | ClinicalWorkbench | patient |
| patient.daily-records | /app/patient/daily-records | 菜单 | DailyRecords | patient |
| patient.devices | /app/patient/devices | 菜单 | DeviceBinding | patient |
| patient.communications | /app/patient/communications | 菜单 | PatientCommunication | patient |
| patient.assistant | /app/patient/assistant | 菜单 | PatientCommunication | patient |
| patient.contact-doctor | /app/patient/contact-doctor | 菜单 | DoctorContact | patient |
| patient.statistics | /app/patient/statistics | 菜单 | PatientStatistics | patient |
| patient.education | /app/patient/education | 菜单 | PatientEducation | patient |
| patient.follow-ups | /app/patient/follow-ups | 菜单 | PatientMyFollowUps | patient |
| patient.health-status | /app/patient/health-status | 菜单 | PatientHealthStatus | patient |
| patient.documents | /app/patient/documents | 菜单 | ConsentDocumentList | patient |
| patient.documents.templates | /app/patient/documents/templates | 非菜单 | ConsentTemplateList | patient |
| patient.documents.sign | /app/patient/documents/:documentId/sign | 非菜单 | ConsentDocumentView | patient |
| patient.documents.detail | /app/patient/documents/:documentId | 非菜单 | ConsentDocumentView | patient |
| admin | /app/admin | 分区 | AdminDashboard | admin |
| admin.index | /app/admin | 默认 | AdminHome | admin |
| admin.workspace | /app/admin/workspace | 非菜单 | Navigate | admin |
| admin.doctors | /app/admin/doctors | 菜单 | DoctorManagement | admin |
| admin.patients | /app/admin/patients | 菜单 | AdminPatientManagement | admin |
| admin.patient-links | /app/admin/patient-links | 菜单 | PatientLinks | admin |
| admin.form-fill | /app/admin/form-fill | 菜单 | FormFillTasksPage | admin |
| admin.form-fill.detail | /app/admin/form-fill/:taskId | 非菜单 | FormFillEmbedPage | admin |
| admin.account-bindings | /app/admin/account-bindings | 菜单 | AccountBindings | admin |
| admin.access-applications | /app/admin/access-applications | 菜单 | AccessApplications | admin |
| admin.integration-runs | /app/admin/integration-runs | 菜单 | IntegrationRuns | admin |
| admin.clinical | /app/admin/clinical | 菜单 | ClinicalWorkbench | admin |
| admin.health-managers | /app/admin/health-managers | 菜单 | HealthManagerManagement | admin |
| admin.organizations | /app/admin/organizations | 菜单 | OrganizationManagement | admin |
| admin.service-packages | /app/admin/service-packages | 菜单 | AdminServicePackages | admin |
| admin.tags | /app/admin/tags | 菜单 | TagManagement | admin |
| admin.devices | /app/admin/devices | 菜单 | DeviceManagement | admin |
| admin.visualization | /app/admin/visualization | 菜单 | DataVisualization | admin |
| admin.audit-logs | /app/admin/audit-logs | 菜单 | AuditLogsPage | admin |
| admin.permission-audit | /app/admin/permission-audit | 菜单 | PermissionAuditLog | admin |
| admin.settings | /app/admin/settings | 菜单 | SystemSettings | admin |

## 旧地址前缀

- /rehab-plans/* → /app/rehab-plans（保留后缀）
- /exercises/* → /app/exercises（保留后缀）
- /agents/* → /app/agents（保留后缀）
- /patient/* → /app/patient（保留后缀）
- /doctor/* → /app/doctor（保留后缀）
- /health-manager/* → /app/health-manager（保留后缀）

## Web 表单弹窗候选

按 pages、components 下同文件出现 Dialog 与 TextField 或 Autocomplete 粗筛，共 45 个文件，直接调用共享退出保护的有 9 个。不是表单总量或验收率：含只读、筛选与已有专用保护的页面，不含拆到子组件的控件或非弹窗表单。

| 组件 | 直接调用 useFormExit |
| --- | --- |
| [components/Admin/AccountCreateDialog.tsx](../frontend/src/components/Admin/AccountCreateDialog.tsx) | 是 |
| [components/Admin/AuditLogList.tsx](../frontend/src/components/Admin/AuditLogList.tsx) | 否 |
| [components/Admin/FormBindingPanel.tsx](../frontend/src/components/Admin/FormBindingPanel.tsx) | 否 |
| [components/Admin/PatientLinkPanel.tsx](../frontend/src/components/Admin/PatientLinkPanel.tsx) | 否 |
| [components/Admin/PermissionAuditLog.tsx](../frontend/src/components/Admin/PermissionAuditLog.tsx) | 否 |
| [components/Admin/ProjectPeoplePanel.tsx](../frontend/src/components/Admin/ProjectPeoplePanel.tsx) | 否 |
| [components/Agent/WorkBrief.tsx](../frontend/src/components/Agent/WorkBrief.tsx) | 否 |
| [components/Devices/DeviceCaptureArchive.tsx](../frontend/src/components/Devices/DeviceCaptureArchive.tsx) | 否 |
| [components/Devices/DeviceRepairRecords.tsx](../frontend/src/components/Devices/DeviceRepairRecords.tsx) | 否 |
| [components/HealthManager/FollowUpDetailsDialog.tsx](../frontend/src/components/HealthManager/FollowUpDetailsDialog.tsx) | 否 |
| [components/HealthManager/FollowUpHandoffDialog.tsx](../frontend/src/components/HealthManager/FollowUpHandoffDialog.tsx) | 否 |
| [components/HealthManager/FollowUpList.tsx](../frontend/src/components/HealthManager/FollowUpList.tsx) | 否 |
| [components/HealthManager/FollowUpManualEntryDialog.tsx](../frontend/src/components/HealthManager/FollowUpManualEntryDialog.tsx) | 否 |
| [components/HealthManager/FollowUpReEvaluateDialog.tsx](../frontend/src/components/HealthManager/FollowUpReEvaluateDialog.tsx) | 否 |
| [components/HealthManager/FollowUpReviewDialog.tsx](../frontend/src/components/HealthManager/FollowUpReviewDialog.tsx) | 否 |
| [components/HealthManager/HealthThresholdManagement.tsx](../frontend/src/components/HealthManager/HealthThresholdManagement.tsx) | 否 |
| [components/Rehabilitation/PlanVersionHistoryDialog.tsx](../frontend/src/components/Rehabilitation/PlanVersionHistoryDialog.tsx) | 否 |
| [components/common/VoiceInput.tsx](../frontend/src/components/common/VoiceInput.tsx) | 否 |
| [pages/Admin/AccessApplications.tsx](../frontend/src/pages/Admin/AccessApplications.tsx) | 是 |
| [pages/Admin/AccountBindings.tsx](../frontend/src/pages/Admin/AccountBindings.tsx) | 是 |
| [pages/Admin/DeviceIngestionPanel.tsx](../frontend/src/pages/Admin/DeviceIngestionPanel.tsx) | 否 |
| [pages/Admin/DoctorManagement.tsx](../frontend/src/pages/Admin/DoctorManagement.tsx) | 否 |
| [pages/Admin/OrganizationManagement.tsx](../frontend/src/pages/Admin/OrganizationManagement.tsx) | 是 |
| [pages/Admin/ReportSchedules.tsx](../frontend/src/pages/Admin/ReportSchedules.tsx) | 否 |
| [pages/Admin/ResearchTasks.tsx](../frontend/src/pages/Admin/ResearchTasks.tsx) | 否 |
| [pages/Admin/TagManagement.tsx](../frontend/src/pages/Admin/TagManagement.tsx) | 否 |
| [pages/Clinical/ClinicalReviewQueues.tsx](../frontend/src/pages/Clinical/ClinicalReviewQueues.tsx) | 否 |
| [pages/Clinical/ContentReviewRegistry.tsx](../frontend/src/pages/Clinical/ContentReviewRegistry.tsx) | 是 |
| [pages/Clinical/PatientIntakePanel.tsx](../frontend/src/pages/Clinical/PatientIntakePanel.tsx) | 是 |
| [pages/Communication/CommunicationPage.tsx](../frontend/src/pages/Communication/CommunicationPage.tsx) | 否 |
| [pages/Doctor/FollowUpManagement.tsx](../frontend/src/pages/Doctor/FollowUpManagement.tsx) | 是 |
| [pages/Doctor/InformedConsent.tsx](../frontend/src/pages/Doctor/InformedConsent.tsx) | 否 |
| [pages/Integration/FillTaskCreateDialog.tsx](../frontend/src/pages/Integration/FillTaskCreateDialog.tsx) | 是 |
| [pages/Patient/DailyRecords.tsx](../frontend/src/pages/Patient/DailyRecords.tsx) | 是 |
| [pages/Patient/DeviceBinding.tsx](../frontend/src/pages/Patient/DeviceBinding.tsx) | 否 |
| [pages/Patient/Discover.tsx](../frontend/src/pages/Patient/Discover.tsx) | 否 |
| [pages/Profile/Profile.tsx](../frontend/src/pages/Profile/Profile.tsx) | 否 |
| [pages/Quality/QualityIssueDetail.tsx](../frontend/src/pages/Quality/QualityIssueDetail.tsx) | 否 |
| [pages/RehabPlan/CareVisit.tsx](../frontend/src/pages/RehabPlan/CareVisit.tsx) | 否 |
| [pages/RehabPlan/ClinicianPlanWorkbench.tsx](../frontend/src/pages/RehabPlan/ClinicianPlanWorkbench.tsx) | 否 |
| [pages/RehabPlan/Episode.tsx](../frontend/src/pages/RehabPlan/Episode.tsx) | 否 |
| [pages/RehabPlan/PatientSelfTaskCreateDialog.tsx](../frontend/src/pages/RehabPlan/PatientSelfTaskCreateDialog.tsx) | 否 |
| [pages/RehabPlan/RehabPlans.tsx](../frontend/src/pages/RehabPlan/RehabPlans.tsx) | 否 |
| [pages/RehabPlan/RehabReports.tsx](../frontend/src/pages/RehabPlan/RehabReports.tsx) | 否 |
| [pages/Settings/SystemSettings.tsx](../frontend/src/pages/Settings/SystemSettings.tsx) | 否 |

## 微信小程序

按注册顺序列出，校验 JS、WXML 文件存在，不代表真机运行。

- [pages/index/index](../miniprogram-f300/miniprogram/pages/index/index.js)
- [pages/invitation/index](../miniprogram-f300/miniprogram/pages/invitation/index.js)
- [pages/capture/index/index](../miniprogram-f300/miniprogram/pages/capture/index/index.js)
- [pages/capture/diagnostics/index](../miniprogram-f300/miniprogram/pages/capture/diagnostics/index.js)
- [pages/capture/ecg/index](../miniprogram-f300/miniprogram/pages/capture/ecg/index.js)
- [pages/admin/index/index](../miniprogram-f300/miniprogram/pages/admin/index/index.js)
- [pages/admin/devices/index](../miniprogram-f300/miniprogram/pages/admin/devices/index.js)
- [pages/patient/home/index](../miniprogram-f300/miniprogram/pages/patient/home/index.js)
- [pages/patient/assistant/index](../miniprogram-f300/miniprogram/pages/patient/assistant/index.js)
- [pages/patient/plans/index](../miniprogram-f300/miniprogram/pages/patient/plans/index.js)
- [pages/patient/plan-detail/index](../miniprogram-f300/miniprogram/pages/patient/plan-detail/index.js)
- [pages/patient/records/index](../miniprogram-f300/miniprogram/pages/patient/records/index.js)
- [pages/patient/reports/index](../miniprogram-f300/miniprogram/pages/patient/reports/index.js)
- [pages/metrics/history/index](../miniprogram-f300/miniprogram/pages/metrics/history/index.js)
- [pages/patient/daily-records/index](../miniprogram-f300/miniprogram/pages/patient/daily-records/index.js)
- [pages/patient/followups/index](../miniprogram-f300/miniprogram/pages/patient/followups/index.js)
- [pages/patient/education/index](../miniprogram-f300/miniprogram/pages/patient/education/index.js)
- [pages/patient/questionnaires/index](../miniprogram-f300/miniprogram/pages/patient/questionnaires/index.js)
- [pages/patient/questionnaires/webview/index](../miniprogram-f300/miniprogram/pages/patient/questionnaires/webview/index.js)
- [pages/clinical/index/index](../miniprogram-f300/miniprogram/pages/clinical/index/index.js)
- [pages/clinical/assistant/index](../miniprogram-f300/miniprogram/pages/clinical/assistant/index.js)
- [pages/clinical/knowledge/index](../miniprogram-f300/miniprogram/pages/clinical/knowledge/index.js)
- [pages/clinical/education/index](../miniprogram-f300/miniprogram/pages/clinical/education/index.js)
- [pages/clinical/training/index](../miniprogram-f300/miniprogram/pages/clinical/training/index.js)
- [pages/clinical/tasks/index](../miniprogram-f300/miniprogram/pages/clinical/tasks/index.js)
- [pages/clinical/tasks/webview/index](../miniprogram-f300/miniprogram/pages/clinical/tasks/webview/index.js)
- [pages/messages/index/index](../miniprogram-f300/miniprogram/pages/messages/index/index.js)
- [pages/profile/index/index](../miniprogram-f300/miniprogram/pages/profile/index/index.js)
- [pages/help/index/index](../miniprogram-f300/miniprogram/pages/help/index/index.js)
- [pages/patient/consents/index](../miniprogram-f300/miniprogram/pages/patient/consents/index.js)
- [pages/patient/consent-detail/index](../miniprogram-f300/miniprogram/pages/patient/consent-detail/index.js)
