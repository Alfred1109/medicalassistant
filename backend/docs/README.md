# 后端文档导航

从[系统架构](../../docs/structure.md)了解模块关系，从[临床接口](structure.md)核对字段和权限，从[开发与验证](develop.md)选择测试。这里不再维护另一套系统架构图。

| 要解决的问题 | 权威实现与说明 |
| --- | --- |
| 登录身份与患者是不是同一对象 | [统一身份](../../docs/oidc-client.md) · [患者模块](../app/patients/README.md) |
| 如何查阅、保存或追溯病历 | [病历用例](../app/clinical/chart.py) · [接口示例](structure.md) |
| 哪份评估可用于草稿与结案 | [证据范围](../app/episodes/scope.py) · [发布](../README-rehab-publication.md) |
| 患者反馈如何进入医护核验 | [执行反馈](../README-rehab-patient-feedback.md) · [随访完成口径](../../docs/followup-completion-policy.md) |
| 待办、提醒和质控问题是否通用 | [随访跟踪](../app/episodes/runtime.py) · [站内提醒](../README-followup-reminders.md) · [监测](../README-quality-process-monitoring.md) · [人工问题](../README-quality-issues.md) |
| 如何发布和恢复 | [部署运维](../../docs/deploy-ops-checklist.md) · [备份恢复](../../docs/backup-restore-plan.md) |
