# 医疗助手系统 (Medical Assistant)

本轮开发依据：[肾脏康复平台开发计划（2026-11-07）](docs/development-plan-2026-11-07.md)。该计划包含113.44表单嵌入、康复与质控、多中心及隐私计算；以下为既有项目介绍，功能须以本轮验证结果为准。

一个综合性的医疗健康管理平台，旨在连接医生和患者，提供健康记录管理、康复跟踪和医患沟通服务。

研究节点支持联邦逻辑回归和 Paillier 密文聚合，运行与复现步骤见[联邦训练说明](docs/federated-training.md)。

## 项目结构

项目采用前后端分离架构：

- **前端**：React + TypeScript + Material UI
- **后端**：Python FastAPI + MongoDB

### 目录结构

```
├── backend/             # 后端服务
│   ├── app/             # 应用核心代码
│   ├── docs/            # 项目文档
│   └── tests/           # 测试用例
│
├── frontend/            # 前端应用
│   ├── public/          # 静态资源
│   └── src/             # 源代码
│       ├── components/  # UI组件
│       ├── pages/       # 页面组件
│       ├── services/    # API服务
│       └── store/       # 状态管理
│
└── docs/                # 项目整体文档
    ├── structure.md     # 架构说明文档
    ├── develop.md       # 开发计划文档
    └── milestone.md     # 里程碑文档
```

## 核心功能

- 医生患者管理
- 健康记录追踪
- 数据可视化仪表盘
- 康复进度管理
- 医患即时沟通
- 任务提醒与通知

## 开发与部署

### 并行测试

前端先执行 `npm run build` 生成浏览器测试产物，并准备 Playwright 和 Chrome。后端在项目虚拟环境安装测试调度依赖。然后从仓库根目录运行：

```bash
backend/.venv/bin/python -m pip install -r backend/requirements-test.txt
python3 scripts/test.py
```

入口同时运行前端、后端、F300 小程序和运行脚本测试，分别保存日志到 `output/tests/`，任一套件失败时退出码非零。可用 `python3 scripts/test.py frontend backend --workers 4` 只跑指定套件，或用 `--serial` 对照排查。Playwright 在包外安装时，用 `REHAB_PLAYWRIGHT_MODULE` 指定模块路径；浏览器依赖或构建产物缺失时，相关用例可能跳过，请核对日志。

后端默认按测试文件分配给 pytest-xdist worker。同一文件内保持进程隔离边界；如果已通过 `REHAB_TEST_*` 启用真实服务夹具，则后端改用单进程执行，避免共用实例的测试互相影响。真实数据库验收沿用各用例文档的隔离环境。

请查看 `docs/develop.md` 文件获取详细的开发指南和部署说明。
