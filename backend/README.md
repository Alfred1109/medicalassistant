# Rehabman 后端

FastAPI + Pydantic + Motor / MongoDB。业务在同一应用内部按领域协作；不是 Model–Controller–Presenter 框架，也不以通用智能体作为临床写入口。

[整体架构](../docs/structure.md) · [模块导航](docs/README.md) · [接口与重试](docs/structure.md) · [测试与联调](docs/develop.md)

## 准备本地环境

从仓库根执行。已有项目虚拟环境时复用，不必重建。

```bash
python3 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements.txt -r backend/requirements-test.txt
```

按[副本集说明](../deploy/mongodb/README.md)配置 `MONGODB_URL`、`DATABASE_NAME`，在受控服务端环境设置独立 `SECRET_KEY`。统一身份、外部问卷、模型和研究节点按需单独配置。不要写入仓库、浏览器或示例命令。准备好[前端](../frontend/README.md)后使用根目录启停脚本。事务失败不退回顺序写入；单机能 ping 不等于满足持久化要求。

## 调用边界

- [应用入口](app/main.py)、[生命周期](app/bootstrap.py)：路由、数据库和后台任务。每个运行进程都可能扫描跟踪记录，不能假设全局单进程。
- [患者访问](app/core/patient_access.py)：先解析域，再按角色核实患者与操作者。会话支持 legacy 或 [OIDC](../docs/oidc-client.md)，不能混用账号 ID 和患者 ID。
- [临床工作区](app/clinical/)负责病历、自报、报告和资料审核；[疗程](app/episodes/)持有目标、证据引用、跟踪和核对。原始事实不迁入模型上下文库。
- [服务层](app/services/)负责随访、草稿、发布、训练周期、报告和质控。新增业务先查现有规则归属，HTTP 路由只适配输入与返回。
- [模型步骤](app/core/agent_runtime.py)共用调用策略，凭据和错误语义见[模型配置](../docs/llm-configuration.md)。候选不是已发布安排。
- [事务](app/db/transactions.py)和[授权并发保护](app/core/fences.py)与用例一起保障重复请求、并发撤权和中途失败时的一致性。

## 数据和部署

普通启动不写随机患者。使用[隔离演示账号](../docs/isolated-demo-accounts.md)或测试专用临时库。旧集合按[迁移脚本](scripts/migrate_legacy_collections.py)盘点，不用演示数据填补生产缺失。上线按[运维检查单](../docs/deploy-ops-checklist.md)验证副本集、媒体、密钥、来源授权与恢复，不按示例固定 worker 数。
