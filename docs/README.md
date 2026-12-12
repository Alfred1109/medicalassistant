# Rehabman 文档地图

**当前视图：2026-12-12 本地工作树。** 从[系统架构](structure.md)开始理解患者、疗程、处方、AI 与质控的关系。接口以[后端契约](../backend/docs/structure.md)和实际路由为准；生产状态查对应环境的验收记录，不从设计稿或本地测试推断。

## 按任务查找

| 我要做什么 | 读哪些文档 |
| --- | --- |
| 启动与开发 | [仓库入口](../README.md) · [开发指南](develop.md) · [后端环境](../backend/README.md) · [后端导航](../backend/docs/README.md) · [分层测试](../backend/docs/develop.md) |
| 核对角色、菜单、旧地址和小程序入口 | [页面入口清单](page-inventory.md) · [架构收敛与验收](architecture-convergence.md) |
| 新增就诊、查阅修订、确认临床事实 | [Web 工作台](../frontend/README.md) · [病历接口](../backend/docs/structure.md) · [前端类型边界](../frontend/src/types/README.md) · [时间线与历史](medical-timeline-projection.md) |
| 分辨账号、实体与外部身份 | [患者模块](../backend/app/patients/README.md) · [身份职责契约](identity-integration-contract.md) · [OIDC 配置](oidc-client.md) · [隔离账号](isolated-demo-accounts.md) |
| 跨患者待办、六阶段协作与疗程结案 | [临床任务的返回与确认](../frontend/README.md#临床任务的返回与确认) · [完成率](followup-completion-policy.md) · [填报恢复](form-integration-recovery.md) · [疗程与发布](../backend/README-rehab-publication.md) · [执行反馈](../backend/README-rehab-patient-feedback.md) |
| 理解智能协作、提醒与质量 | [模型配置与回退](llm-configuration.md) · [站内提醒](../backend/README-followup-reminders.md) · [过程监测](../backend/README-quality-process-monitoring.md) · [人工质量问题](../backend/README-quality-issues.md) |
| 使用微信与设备 | [小程序架构](miniprogram.md) · [F300 操作与限制](../miniprogram-f300/README.md) · [第三方组件声明](../miniprogram-f300/THIRD_PARTY.md) |
| 开展独立研究 | [联邦训练与同态聚合](federated-training.md) · [待确认业务口径](pending-decision-checklist.md) |

## 部署、恢复与迁移

1. 准备[副本集](../deploy/mongodb/README.md)、[反向代理](../deploy/nginx/README.md)，逐项核对[部署运维检查单](deploy-ops-checklist.md)。
2. 迁移前完成[患者引用盘点](patient-reference-audit.md)、[异常处置](patient-data-remediation-plan.md)和[备份恢复](backup-restore-plan.md)。[标签唯一性](tag-uniqueness-plan.md)单独核实。
3. [患者域切换方案](patient-domain-cutover-plan.md)描述目标与回拨，不是执行许可。核实实际部署的域状态、CLI 限制及[外部验证](external-validation-checklist.md)。

## 进度和证据

- [架构收敛记录](architecture-convergence.md)：实施先后、测试环境、截图路径和待验事项。
- [开发计划及历次修订](development-plan-2026-11-07.md)、[里程碑](milestone.md)、[目标验收复核](goal-acceptance-2026-12-01.md)、[性能与可靠性](optimization_plan.md)：按日期区分原始目标、工程实现和实测。
- [OIDC 协议实验](../experiments/oidc-pilot/README.md)、[首次医护联调](first-integration-pilot.md)、[本机 HTTPS 演练](local-https-rehearsal.md)：三个不同的验证环境，不能作为当前生产凭据或操作脚本。

## 历史分析与设计依据

下列材料保留形成决策时的事实、代码位置与限制。涉及路由、配置和上线操作时先看上方现行文档。

- 基线与收敛：[初始基线](baseline-2026-11-07.md) · [业务冗余](business-redundancy-review-2026-11-15.md) · [技术冗余](redundancy-review-2026-11-15.md) · [报表调度处置](t53-dead-code-disposal-report-scheduler.md)
- 身份与集成：[身份缺口](wp0-auth01-gap-analysis-2026-11-07.md) · [对外 API 草案](wp1-api-contract-draft-2026-11-07.md) · [嵌入凭证](embed-credential-contract-gap.md)
- 临床与设备：[领域归属](wp0-domain-convergence-analysis-2026-11-07.md) · [随访设计](wp3-fu01-domain-design-draft-2026-11-07.md) · [方案链路核查](rehabilitation-contract-review-2026-11-07.md) · [原生设备评估](device-sdk-assessment-2026-11-07.md)
- 通信：[消息结构](wp5-ws01-message-structure-inventory-2026-11-07.md) · [多进程广播](wp5-ws04-multiworker-design-draft-2026-11-07.md)
