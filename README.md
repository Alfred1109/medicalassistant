# Rehabman · 肾脏康复平台

Rehabman 把患者资料、随访评估、康复处方、训练反馈和过程质控连接起来。系统按业务模块组织在同一个 FastAPI 后端，React Web 与微信小程序使用同一套服务端授权和业务规则。**患者是资料核心，疗程组织目标，方案版本决定执行内容，AI 辅助医护而不代替签认。**

[系统架构](docs/structure.md) · [完整文档目录](docs/README.md) · [临床接口示例](backend/docs/structure.md) · [本地验证与未验收项](docs/architecture-convergence.md)

## 从哪里开始

| 任务 | 入口 |
| --- | --- |
| 核对身份及登录设备 | 我的 → 个人资料 → 账号与登录设备。查看 OneID 绑定、撤销其他会话或退出全部康复端设备 |
| 查阅或修订病历 | 医生 / 健康管理师 → 患者工作区 → 健康档案 → 病历录入与查阅。区分新增就诊和修订；负责医生另行确认诊断、过敏原和禁用关键词 |
| 确认疗程 | 医生 → 康复方案工作台 → 指定患者和方案 → 疗程目标与随访准备。明确目标、复核日和评估依据；全程协作助手仅供参考。各方案结束后另行签认疗程结局 |
| 处理随访 | 未选择患者时打开跨患者随访待办，领取后进入具体方案准备清单。清单核对、反馈核验、周期验收和结案分别办理 |
| 患者执行 | 查看正式发布的安排并反馈执行情况。患者自报、设备采集和医护记录各自保留来源 |
| 审查质量 | 对照关联、发布、随访及核验状态；人工质量问题另行处理，不把过程数量作为临床结论 |

系统角色标识 `health_manager` 在既有接口和部分文档中称“健康管理师”，当前 Web 工作台显示为“康复治疗师”。这两种称谓目前指向同一个系统角色和既有授权范围，岗位资质与实际职责应由机构另行确认。

## 工程入口

- [后端](backend/README.md)：患者域、临床工作区、疗程和发布事务；[本地 MongoDB 副本集](deploy/mongodb/README.md)独立启停。
- [Web](frontend/README.md)：医护、患者和管理工作台；[微信小程序](miniprogram-f300/README.md)：患者任务、医护训练与 F300 采集。跨端共享契约在[共享目录](shared/)。
- [研究节点](docs/federated-training.md)：联邦逻辑回归和 Paillier 密文聚合，独立于临床决策链。

## 本地运行

按各端说明准备依赖和服务端配置后，在仓库根运行 `./start.sh --check`，再用 `./start.sh` 启动、`./start.sh --status` 核对、`./stop.sh` 停止。默认 Web 5501，后端 5502。经反向代理访问时使用[部署路径](deploy/nginx/README.md)。本地启动不等于生产发布、迁移患者域或初始化演示账号。

## 并行测试

前端先执行 `npm run build` 生成浏览器测试产物，并准备 Playwright 和 Chrome。后端在项目虚拟环境安装测试调度依赖。然后从仓库根目录运行：

```bash
backend/.venv/bin/python -m pip install -r backend/requirements-test.txt
python3 scripts/test.py
```

入口同时运行前端、后端、F300 小程序和运行脚本测试，分别保存日志到 `output/tests/`，任一套件失败时退出码非零。可用 `python3 scripts/test.py frontend backend --workers 4` 只跑指定套件，或用 `--serial` 对照排查。Playwright 在包外安装时，用 `REHAB_PLAYWRIGHT_MODULE` 指定模块路径；浏览器依赖或构建产物缺失时，相关用例可能跳过，请核对日志。

后端默认按测试文件分配给 pytest-xdist worker。同一文件内保持进程隔离边界；如果已通过 `REHAB_TEST_*` 启用真实服务夹具，则后端改用单进程执行，避免共用实例的测试互相影响。真实数据库验收沿用各用例文档的隔离环境。

详见[分层验证](backend/docs/develop.md)、[部署检查](docs/deploy-ops-checklist.md)和[恢复计划](docs/backup-restore-plan.md)。
