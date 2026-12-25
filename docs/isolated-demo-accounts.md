# 隔离演示账号初始化

## 新架构演示范围

默认只建账号。需要可操作的病例时，使用下面的 `--with-case`，通过已有业务服务向独立本地数据库写入合成数据。浏览器测试中的请求拦截和旧图册中的界面样例不属于这条链路。

普通 `start.sh` 启动只连接数据库，不再自动创建管理员、医生、健康管理师或患者。所有账号（包括演示账号）的登录都使用数据库中的密码哈希，邮箱与预设密码不能绕过哈希校验。已更换哈希后，旧演示密码不再有效；停用账号也不能登录。

## 六人全流程演练（Web / H5）

在[本地登录页](http://127.0.0.1:5621/medical/auth/login)切换身份。想直接看结果，用医生快捷登录 → 患者 → 患者操作台 → 林八 → 查看报告 → 康复效果；患者用 demo6@example.com 登录 → 康复进度 → 查看报告 → 下载 PDF。想练习操作，从下表任一阶段开始。**六人是六个独立病例，不要把不同人的记录接成同一疗程。**

| 病例 | 患者账号（密码同下表张三） | 当前阶段及下一步 |
|---|---|---|
| 赵六 | demo1@example.com | 管理员在「患者与问卷来源」选择本地模拟项目，查看已导入但未关联的受试者，核对关联、指定负责人。未分配前医护看不到他。 |
| 李四 | demo2@example.com | 入组已核对、病历已建；医护开始 ICF 初评，创建方案。 |
| 王五 | demo3@example.com | 已初评；医护查看方案草稿、核对后发布。 |
| 张三 | zhangsan@example.com | 患者快捷登录，待办里补交视频、填写模拟问卷、写当日日记；另有预约随访。医护查看待核验和退回记录。 |
| 陈七 | demo5@example.com | 首期已验收；医护查看复评随访，完成后审阅并核对报告依据。 |
| 林八 | demo6@example.com | 两版方案、四期验收、四份阶段进展、一份效果报告、方案与疗程均已结束。可下载报告或返回方案管理。 |

林八的 28 天记录：运动 56 条（完成 45、部分完成 7、未执行 4），饮食 28 条，日记 28 天，体征 84 条。真实运行本机骨架分析、一次餐食样图识别和效果报告 AI 起草；体征为手工合成值，核验、报告发布、结案均由脚本按业务服务演练，疗程结论为未知。没有真实设备、临床签认或疗效验证。八段公开运动片段循环复用，不是患者动作，不纳入视频前后对照。阶段报告为演练文案。

项目目录由隔离库提供。患者在「我的问卷」填写本地练习题，医护在患者工作区展开「演练问卷」只读查看。林八已填 8 份，正式核验 0 份。演练记录不创建 MedVault 会话，不进入正式答卷表，也不作为结案和效果依据。正式联调另需真实来源身份、任务发放、回传与复核。

### 重建或切回

使用下文相同的本机副本集、项目依赖和 FFmpeg，另需本机 Ollama 接口 `127.0.0.1:11434/v1` 上可用的 `qwen3.8:27b-fast`（含图像能力）、后端 `data/models/pose_landmarker_lite.task`。媒体来源：[美国陆军公开示范片](https://commons.wikimedia.org/wiki/File:Strength_Training_Circuit-_Forward_Lunge.webm)、[Foodie Factor 餐食样图](https://commons.wikimedia.org/wiki/File:Pexels-photo-566566.jpg)。从仓库根目录执行；不要在原库上重建。

```bash
cd backend
.venv/bin/python -m pip install -r requirements-demo.txt
fixtures=$(mktemp -d)
curl -fsSL 'https://upload.wikimedia.org/wikipedia/commons/5/57/Strength_Training_Circuit-_Forward_Lunge.webm' -o "$fixtures/motion.webm"
curl -fsSL 'https://upload.wikimedia.org/wikipedia/commons/9/9d/Pexels-photo-566566.jpg' -o "$fixtures/meal.jpg"
URL=mongodb://127.0.0.1:37021
DB="medicalassistant_demo_journey_$(date +%s)"
echo "$DB"
.venv/bin/python -m app.tools.seed_journey --mongo-url "$URL" --database "$DB" --fixtures "$fixtures" &&
.venv/bin/python -m app.tools.run_demo --mongo-url "$URL" --database "$DB"
```

脚本校验素材摘要、隔离目标、副本集与最终病例数据。失败库不能启动为已完成示例；排除故障后用新库重试。只重开或切回旧演示时，在根目录执行 `./stop.sh`，再到 backend 目录设置原 URL 和对应 DB，单独执行最后一条 run_demo，不重新造数。预约和「今日」待办随真实日期变化；查历史报告时选原报告周期。

## 运行带病例的演示（原单例）

需要项目原有前后端依赖、本机可写 MongoDB 副本集及支持 libx264 的 FFmpeg。以下示例使用本机 37021 端口；只接受字面回环地址，数据库名必须全新。先确认项目自己的开发服务未运行（共用现有进程管理器）。不要向这个环境导入真实数据。

在仓库根目录执行：

```bash
cd backend
DB="medicalassistant_demo_$(date +%s)_local"
echo "$DB"  # 保留这个名字，重新打开用同一个库
URL=mongodb://127.0.0.1:37021
REHAB_LOCAL_DEMO=1 .venv/bin/python -m app.tools.seed_demo --with-case --mongo-url "$URL" --database "$DB"
.venv/bin/python -m app.tools.run_demo --mongo-url "$URL" --database "$DB"
```

打开 [本地登录页](http://127.0.0.1:5621/medical/auth/login)，使用下表中的账号。停止时在仓库根目录执行 `./stop.sh`。重开时在 backend 目录恢复 URL 和 DB 变量，只执行 run_demo，不重复初始化。启动器检查合成病例完成标记，Web 与 API 只监听回环端口 5621、5622；每次启动需重新登录。它不连接正式 MedVault，不从相邻项目加载模型或邮件配置。

- 患者张三：首页查看当前方案与近期随访；方案内查看动作、执行反馈及报告。第二名测试患者未分配，用于核对隔离。
- 医生与治疗师：从患者目录选择张三，核对同一份病历、初评与复评、疗程、执行记录及电话随访。随访为预约，并非已完成的随访依据。
- 视频是静音测试色条，不是真人训练。已核验状态、进展报告与结果报告均为业务服务写入的演练记录；报告结论为预设演示文案，不代表模型生成或临床结论。媒体文件由原有上传服务存放在本机，数据库保存关联与元数据。
- 在方案中选择「就此方案提问」才会调用本机 Ollama 的 OpenAI 兼容接口（127.0.0.1:11434，默认 qwen3.8:27b-fast，可用 --model 指定已安装的对话模型）。初始化不预填助手回复。可询问活动数量和起止日期；模型只接收允许披露的方案摘要，不接收动作名称等自由文本。模型不可用时不伪造回答。
- 小程序仍使用原 HTTPS 配置。联调须在独立开发者工具项目中指向同一后端的本地 HTTPS 代理，不能把演示密码发往正式地址。不要把临时调试配置提交到正式小程序。

## 只建账号（不创建病例）

先准备仅供合成数据使用的本地 MongoDB。初始化必须显式提供字面回环地址和端口，数据库名称以 `medicalassistant_demo_` 开头，并带至少8位独立后缀。工具拒绝已有任何集合的数据库、远程地址、DNS/SRV、凭证、URI参数或副本集种子列表，不读取默认数据库作为写入目标。

从项目根目录执行，例如使用一个**全新**数据库名：

```bash
cd backend
DEBUG=false .venv/bin/python -m app.tools.seed_demo \
  --mongo-url mongodb://127.0.0.1:37020 \
  --database medicalassistant_demo_20261107_local
cd ..
DEBUG=false MONGODB_URL=mongodb://127.0.0.1:37020 \
  MONGODB_DB_NAME=medicalassistant_demo_20261107_local ./start.sh
```

完成后使用项目 `./stop.sh` 停止前后端；数据库服务仍由原持有方管理。

| 演示角色 | 合成账号 | 演示密码 |
|---|---|---|
| 管理员 | admin@example.com | Admin123! |
| 医生 | doctor@example.com | Doctor123! |
| 健康管理师 | liujk@example.com | Manager123! |
| 患者 | zhangsan@example.com | Patient123! |
| 测试患者 | test@example.com | password123 |

这些公开演示凭据仅适用于隔离合成数据，不可用于真实患者环境。前端开发模式展示的演示快捷入口不会自行创建账号。

## 现有数据与边界

重复初始化会拒绝，不会重设已有用户的密码。初始化失败会留下可审查的 `demo_seed_manifest`；选择新的隔离数据库，不要通过重置现有账号来恢复。

此变更不删除或停用历史账号、不清理任何既有数据库。历史自动创建的账号及其旧会话需要先核实来源和实际使用，再执行经授权的处置。已有访问令牌不会仅因密码哈希变化而自动失效；账号停用后当前认证会拒绝其访问，完整凭据变更/会话撤销仍属于统一身份改造。

113.44 继续是目标账号权威，以上工具只保障本地开发演示与真实数据分离，不代表已完成统一登录或多中心授权。
