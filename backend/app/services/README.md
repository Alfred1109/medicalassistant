# `backend/app/services/` 架构冻结约定

- **新功能冻结**：新的独立业务域不再继续往 `services/` 根目录堆积，统一放在对应的领域子目录（如 `clinical/`、`episodes/`、`patients/`、`directory/`、`federated/`、`operations/`）。
- **存量拆分优先级（> 1,000 行）**：后续改动以下文件时，顺手按「仓储（DB 查询/事务） / 领域规则（纯校验/计算） / 编排（API 流程与通知）」三层渐进拆分：
  1. `followup_service.py`（1,850 行）
  2. `communication_service.py`（1,364 行）
  3. `device_analysis_service.py`（1,247 行）
  4. `rehab_publication_service.py`（1,028 行）
- **媒体存储**：新建或修改文件上传/读取逻辑时，优先调用 `app.core.storage.get_storage_backend(namespace)`，避免直接拼接 `data/` 本地路径。
