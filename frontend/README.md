# Rehabman Web 工作台

React、TypeScript、Vite、Material UI、Redux Toolkit 与 Axios。浏览器负责呈现和操作确认，服务端判定授权、证据有效性及可执行动作。[系统架构](../docs/structure.md) · [接口契约](../backend/docs/structure.md)

## 页面与任务

- 机构类型、科室和设备状态按本次成功读取的列表分组，统计不代表全院总数。人员还可用关键词和职称等原有条件缩小范围；健管师的管理人数只按账号接口返回值排序，不是工作负荷评定。设备、阈值、人工质控处置使用[窄屏逐项阅读](src/components/common/recordTable.ts)。
- [数据监测](src/pages/Doctor/DataMonitoring.tsx)未指定患者时先展示待处置预警，可从预警进入对应患者的随访并返回原队列。[随访日历](src/components/HealthManager/VisitDayPicker.tsx)以浏览器本地日历为准，指定某日时从该日零时读取到次日零时之前，按计划时间升序；日期可和状态、患者范围共同使用。
- [方案详情](src/pages/RehabPlan/PatientPlans.tsx)使用发布版本和项目标识定位具体运动项目，执行记录、训练内容、AI 提问互相独立。提问建议只填入草稿。
- [工作台交接](src/components/Agent/WorkBrief.tsx)先展示只含固定标签、汇总数或状态的提问。管理员核对接入、退回、同步与答卷；医护核对随访和训练队列。选择助手并确认才调用既有模型查询接口，服务端保存问答；没有可用助手或生成失败仍可使用原始队列。回复只作参考，不处置任务，不自动重试。

路径相对于部署前缀。配置见[路由表](src/config/appRoutes.ts)，装配见[应用入口](src/main.tsx)。

管理员从待办类别进入审批与核对，患者账号管理和临床档案分开。医生优先看到预警和训练核验；健管师可直接进入今日随访（本地日期）或筛选待安排、待填写、逾期和失访。患者首页先列未完成任务，确认无待办时优先展示进行中的方案。只有含运动项目的未完成方案提供训练反馈入口；就方案提问携带已发布版本号。

从菜单进入患者记录、ICF、评估报告、方案、训练进度、监测和时间线时，未指定患者的入口提供[授权目录](src/components/common/PatientDirectoryStart.tsx)。每页至多六人，保留搜索和完整编号核对；重合的编号尾号在同页自动展开。返回目录时恢复同账号同角色的页码，不保存患者名单。带患者上下文的入口仍直接打开指定对象，不以同名、排序或上次访问推断身份。评估类目只在医护进入具体患者评估时读取，读取失败可重试，不阻塞已有记录。

| 页面 | 路径和可见状态 |
| --- | --- |
| [管理工作台](src/pages/Admin/AdminDashboard.tsx) | `/app/admin/workspace`。待处理区按实际状态显示接入申请、退回材料、同步异常和来源答卷核对；未知状态单独重试。机构服务与临床记录仍分开 |
| [接入审核](src/pages/Admin/AccessApplications.tsx) | `/app/admin/access-applications`。按状态恢复列表；通过依据只对应当前选中的本地账号，服务端确认申请、角色、决定与绑定目标后显示成功 |
| [本地账号](src/components/Admin/AccountCreateDialog.tsx) | 医生、患者、健康管理师分别创建对应角色；[启停](src/components/Admin/AccountStatusButton.tsx)核对账号编号与角色。医生在职状态与登录状态分列，停用登录会撤销会话，不删除临床记录。OneID 接入仍走接入审核 |
| [账号绑定管理](src/pages/Admin/AccountBindings.tsx) | `/app/admin/account-bindings`。临床患者与本地登录账号的显式关系，仅支持创建和按患者停用。不能查询、自动替换或恢复；需人工核实、审核人和凭证 |
| [患者与问卷来源](src/pages/Admin/PatientLinks.tsx) | `/app/admin/patient-links`。按来源项目导入人员、核对角色和负责人；按项目、中心和受试者关联外部档案；按正式版本指定用途。历史列表跨项目，撤销患者关联影响整条记录，不等于停用账号 |
| [组织机构管理](src/pages/Admin/OrganizationManagement.tsx) | `/app/admin/organizations`。搜索、添加和启停机构，不能以机构启停替代成员授权 |
| [医学内容审核](src/pages/Clinical/ContentReviewRegistry.tsx) | `/app/content-review`。管理员可从工作台直达 `?status=returned`；医生默认待审。状态和页码可刷新恢复，历史与当前意见分开，审核通过不等于发布 |
| [问卷任务](src/pages/Integration/FormFillTasksPage.tsx) | 管理员、医生、健康管理师各自工作台路径下的 `form-fill`。创建前核对患者、来源、用途与可选随访；校验回执后进入任务并保留返回筛选 |
| [医护工作台](src/pages/Clinical/ClinicianHome.tsx) | `/app/doctor` 或 `/app/health-manager`。医生首页每行四个图标，可直达任务中心的五个分类、随访审阅、逾期跟进和全部任务。训练核验、随访审阅和逾期跟进各自显示已确认的待办数。康复治疗师优先跟进今日随访和各类随访状态。疗程预览按原队列顺序最多展示两份未核对清单，不推算患者总数或风险顺序 |
| [医护患者](src/pages/Doctor/PatientManagement.tsx) | 角色首页路径追加 `/patients`。列表可管理跨患者随访、问卷和医生文档。进入患者工作区后在页首核对姓名和编号尾号。[更多](src/components/common/PatientNavigation.tsx)按病历与档案、评估与干预、数据与设备分组。医生可打开该患者的文档与知情同意，治疗师可查看健康数据时间线和阈值 |
| [医护发现](src/components/Layout/ProfileMenu.tsx) | 角色首页路径追加 `/discover`。展示练习库、智能问答、质量监管和联邦研究，医生另有知识中心和医学内容审核登记。可跨菜单搜索角色有权使用的功能。全局搜索不带入上次访问的患者。兼容旧 `?view=tools` 入口 |
| [医护我的](src/pages/Profile/ProfileCollections.tsx) | “我的工作”提供数据统计，医生还可管理定时报表。个人资料、设置和帮助保留在“我的” |
| [任务中心](src/pages/RehabPlan/EpisodeInbox.tsx) | 工作台路径追加 `/tasks`。可选 `?queue=episode`（默认）、`preparation`、`alerts`、`followups`、`training`，窄屏可展开全部分类。刷新与浏览器返回按 URL 恢复分类，只读当前分类的队列。按患者和方案打开协作助手、准备清单或进入方案。领取不等于完成 |
| [患者工作区](src/pages/Clinical/ClinicalWorkbench.tsx) | [总览](src/pages/Clinical/PatientPanorama.tsx)显示患者随访待办、病历摘要、康复目标与方案和同来源 ICF 变化。多方案在目标旁选择，切换方案保留患者随访，切换患者清除原方案。诊疗记录按就诊日或录入日从近到远展示，日期未知的排在末尾。全局“康复”只携带患者编号 |
| [健康档案](src/pages/Doctor/HealthRecords.tsx) | `/app/doctor/health-records/:patientId` 或 `/app/health-manager/health-records/:patientId`。档案 ID 不一定等于患者 ID |
| [病历录入与查阅](src/pages/Doctor/ChartEntry.tsx) | 原路径加 `?entry=chart`。核对患者和来源，首录、新增就诊、按次回看修订。负责医生核对临床事实，可查更正记录。未保存跳转提示，冲突保留输入；从全景用 `revision` 定位只读历史，返回恢复同患者的方案选择 |
| [方案工作台](src/pages/RehabPlan/ClinicianPlanWorkbench.tsx) | `/app/rehab-plans` 未选人时可展开[跨患者待办](src/pages/RehabPlan/EpisodeInbox.tsx)；`patientId` 与 `planId` 定位同一授权范围内的方案。可选 `stage`：basis 核对依据、edit 编辑草稿、publish 确认发布、progress 训练反馈、followup 患者随访、completion 复评结案。环节只表示当前页面，不代表已办状态 |
| [疗程与随访](src/pages/RehabPlan/Episode.tsx) | 医生维护目标和依据，负责医护可准备和核对清单。跨患者待办可领取和释放。全程协作显示六阶段依据及排序来源；采纳仅留痕。方案结束后医生另行签认疗程结局 |
| [环节协作](src/pages/RehabPlan/CoordinationReview.tsx) | 方案工作台主动分析后，优先列出当前环节的核对项，其他项保持服务端顺序。依据和动作来自规则，明确标注是否由模型辅助排序；意见针对整次核对，依据冲突后停用旧结果 |
| [患者首页](src/pages/Patient/PatientMainDashboard.tsx) | `/app/patient/main-dashboard` 的待办、已发布方案和未来 7 天随访独立读取。待办数量只统计问卷、同意书和训练补交；最近随访可直达详情并返回原入口。首页最多列出两份在用方案，可去全部方案查看其余记录。没有在用方案时可回看最近发布的已完成版本。与[待办中心](src/pages/Patient/TodoCenter.tsx)共用来源提示和重试 |
| [患者联系](src/pages/Communication/CommunicationPage.tsx) | 从训练动作可问康复助手或选择已授权医护。医护会话中可主动带入动作名，消息由患者编辑并发送。返回方案时定位原动作 |
| [患者发现](src/pages/Patient/Discover.tsx) | 搜索练习和功能，按身体部位与难度筛选示范。搜索和筛选分别清除，返回时恢复条件。搜索旧名称“康复历程”可到健康档案。训练打卡按已发布方案执行 |
| [患者我的](src/pages/Profile/ProfileCollections.tsx) | “我的健康”收纳档案、指标、日常记录、统计和设备。“我的康复”收纳方案、报告、随访和已分配的健康教育。“我的服务”收纳问卷、知情同意文档和机构服务包 |
| [个人健康档案](src/pages/Patient/HealthRecords.tsx) | 入组资料、检查报告和语音资料共用本人档案。上传成功的报告独立保存，入组时可解除关联。患者旧链接 `/app/rehab-assessment` 打开已审核的检查报告。康复评估记录可从康复报告进入时间线查阅 |
| [我的随访](src/pages/Patient/MyFollowUps.tsx) | `/app/patient/follow-ups` 的 `status=pending` 或 `status=completed` 与零基页码 `page` 可刷新恢复。按状态先筛选后分页，从[随访详情](src/pages/FollowUpDetailPage.tsx)返回定位原记录；从方案查看末次复评时，医护可返回同患者的方案 |

## 临床任务的返回与确认

- [任务来源](src/utils/clinicalTasks.ts)只保存办理入口和列表位置。直接从列表打开方案、训练反馈或随访后，可返回对应角色的工作台或任务分类，重新请求列表；任务中心的疗程批次、训练和预警页码随此次跳转保留。跨账号、角色、患者或方案不沿用返回入口。
- 疗程任务先核对患者和方案，再由医护主动发起全程分析或准备随访清单。模型只辅助排序，可按规则工作；意见留痕不改变临床结果。任务内不编辑疗程目标或签认结案。清单核对要收到回执并重读当前依据；关闭弹窗后刷新原队列。待办消失本身不是临床完成证明。
- 训练核验读取原视频和患者补交视频，加载失败可重试。未附视频可退回补充，不可通过；加载就绪不代表医护已观看。[共享回执契约](../shared/contracts.mjs)覆盖训练核验、周期创建/调整/验收及随访决定。
- 预警处置按患者、记录、状态与版本核对。训练核验按方案、反馈、状态与版本核对，退回补充不同于核验通过；随访审阅按患者、节点、审阅者、决定、状态与版本核对。遇到回执不符先重读，不能把错误或未知状态当作成功。

## 状态与请求

[账号中心](src/pages/Profile/AccountCenter.tsx)在个人资料内展示绑定和会话，不按联系方式认领账号。退出全部设备后需重新认证。

[HTTP 客户端](src/services/httpClient.ts)按认证模式处理请求：OIDC 使用同源 Cookie 和写入 CSRF 头，legacy 使用本地令牌。患者切换时取消过期读取，禁止沿用上一人的内容。病历正文不写浏览器持久草稿。断网后以同一基版、相同内容和请求号重试；冲突不能自动重放覆盖。

[医护导航](src/utils/clinicalNavigation.ts)统一患者全景、病历、ICF、康复方案、训练进度与随访的去向。全景中有多个方案时显式选择；同一账号、角色和患者可回到原方案的办理阶段，返回全景保留有效页签及报告定位。改选患者或方案不沿用旧方案的办理位置。

选定患者后，[患者工作区标签栏](src/components/common/PatientNavigation.tsx)提供总览、病历、ICF 评估、康复方案、训练进度、患者随访和报告。点击“总览”可从任一标签回到该患者的摘要。窄屏分两行，长页滚动时保留标签栏，展开“更多”后工具随正文滚动。键盘左右方向键移动焦点，Home 和 End 跳到首尾，Enter 打开，Esc 收起工具。

ICF 和随访按患者读取和写入，不以当前浏览的方案过滤或创建关联。[流程栏](src/components/common/PatientJourneyBar.tsx)只在核对方案归属后提供对应的返回和进度入口。引用信息只在本次路由历史中传递；复制 ICF 或随访地址到新窗口时不带参考方案。无法核实时可以重试或继续按患者查看。离开未提交的评估、方案或新建随访有提示，草稿内容不写入浏览器持久存储。医生在同一发布版本内回查训练周期时保留结案输入，但须重新勾选确认。

[通用 API](src/services/api.ts)、[医护方案](src/services/rehabClinicalWorkbench.ts)与[正式发布投影](src/services/rehabPublications.ts)各自处理所属契约，页面也可调用统一客户端。新类型遵守[类型边界](src/types/README.md)。

## 工作台外观

- 登录前入口与工作台共用[心形脉搏标记](src/components/common/BrandMark.tsx)。角色首页按待办组织，选定患者后显示患者、方案和下一步。需本人审阅或处理的随访优先于方案进度，患者随访范围独立于方案。已结案时可直接查看报告。
- 移动端内页的同名标题随滚动在正文与顶栏之间切换。患者健康档案的顶栏返回上一步，“患者列表”直接进入目录。日期与状态可分别取消，周历在大字下按整天换行。见[浏览器回归](tests/workspace-title-browser.test.cjs)。
- 医护统计用接口返回的方案总数计算构成。进行中与已完成之外的差额显示为“其他状态”，小计超出总数时提示重试。审计列表区分没有记录、筛选无结果及读取失败。
- 收起筛选后保留已应用的范围。质控列表和导出都以已应用的患者为准。健康时间线选择历史快照时，仍可见快照与当前记录可能不同的提示。窄屏下，待办和问卷操作在内容下方，权限审计按事件逐条展示，宽屏保留对照表格。
- 先用留白和分隔线表达同一组内的关系。独立面板用轻描边、浅色低阴影；深色靠明度与边缘区分，内层不叠加阴影。面板、内层、控件、弹窗分别取[共享圆角](../shared/design.mjs) 20、14、12、22px，不把像素数传给 MUI 的倍数圆角。
- [功能图标](src/components/common/FeatureIcon.tsx)用 52px 底座、15px 圆角、26px 图形，导航图标 24px；小程序按设计基准换算为 rpx。入口始终显示名称，文字和图标构成同一个点击目标。优先复用[线性图标](src/components/common/LineIcons.tsx)，不以颜色代替业务语义。
- 同一操作区突出下一步，普通操作用浅边框，返回与刷新可用文字按钮。键盘焦点须清晰，禁用和报错不能被悬停样式覆盖。列表数值对齐，状态标签不冒充可点击操作。

- 桌面和 H5 的顶栏、导航与正文统一由[公共布局](src/components/Layout/Layout.tsx)控制，所有角色的首页、内页统一最大宽度 1280px。患者首页与日记在桌面按主次分栏，窄屏依次堆叠；问卷任务详情在版心内限宽 720px。背景通栏，内容居中，两侧至少留 16px（从 900px 起为 24px）。路由根容器不另设限宽或重复加边距；方案与助手表单、患者待办限宽 52rem，练习表单 58rem，问卷任务列表 48rem。宽表按容器重排或内部滚动，保留全部字段。新增入口按[角色导航回归](tests/role-home-navigation-browser.test.cjs)核对跳转前后的边界。

- 桌面和 H5 共用[工作台主题](src/theme.ts)，与[微信小程序](../docs/miniprogram.md)及独立 H5 跳转页共用[语义配色](../shared/design.mjs)。修改色彩请在仓库根执行 `node scripts/sync_shared.mjs`，再用 `node --test shared/tests/*.test.mjs` 检查生成文件与对比度。品牌色标识操作，风险与完成状态使用独立颜色、文字或图标。
- 管理员从 `/app/admin/settings` 进入「界面设置 → 平台默认」。可按角色推荐（患者樱花粉、工作人员专业工作台），也可为所有角色指定樱花粉、梦幻糖果色或专业工作台。保存前核对影响范围；其他账号下次加载工作台时读取新默认值。
- 从 `/app/settings` 的「界面设置」或 `/app/profile` 修改个人外观。管理员也能在平台入口切换至「我的外观」。配色、显示模式（浅色、深色、跟随系统）、阅读模式、语言、紧凑模式和动画分别继承。选择「全部跟随平台」后仍需保存个人外观，通知设置不受影响。
- 阅读模式可跟随系统字号（浏览器默认字号），或选标准、舒适、大字。色板不改变字号；正文、读数、表格和患者指引分别使用[共享字级](../shared/design.mjs)。切换明暗或放大后，标题与主要操作优先，装饰可以让位。
- [工作台页首](src/components/common/WorkspaceLead.tsx)与小程序使用同一组[本地矢量小景](../shared/landscapes.mjs)，内页仅用淡色背景。修改插图或字级也通过上述同步命令生成，不直接改各端产物。插图无业务含义，不替代状态文字或训练图示。
- [外观面板](src/interface/AppearancePanel.tsx)共用[账号设置](src/interface/InterfaceRoot.tsx)。个人选择随账号同步，设备减弱动态优先。登录前 Web 与同源 OneID 页面共享设备上的访客配色与语言。Web 入口默认跟随系统深浅模式，也可以在该设备上单独选择。访客设置不会自动写入账号。遇到版本冲突或保存结果不确定，重新读取后核对再改。

## 安装与验证

构建使用 [TypeScript 严格检查](tsconfig.json)，包括未使用声明和参数。必须保留位置的回调占位参数以 `_` 开头；不需要的导入和局部变量直接删除。[API 地址用例](src/config/apiBase.test.ts)通过 [CJS 入口](tests/api-base.test.cjs)纳入常规测试，不需要重复执行。代理测试沿用实际 Vite 配置，仅在该套件内关闭无关的依赖预构建，不影响开发服务器。

在 frontend 目录使用 `npm ci`。仓库根启动脚本负责前后端联合运行；单独开发可在后端可用时用 `npm run dev`。构建和测试：

```bash
npm run lint
npm run build
npm test
REHAB_BROWSER_ARTIFACT_DIR=../output/records/after REHAB_EPISODE_SHOTS=../output/records/app \
  node --test tests/provider-health-records-browser.test.cjs tests/rehab-completion-browser.test.cjs
```

准备 Playwright 和 Chrome，外部安装时指定 `REHAB_PLAYWRIGHT_MODULE`。检查跳过数与截图：病历覆盖键盘、320px 窄屏、保存失败与冲突；构建版覆盖真实路由、保存及待办跳转。接口夹具不能替代数据库联调。

### Batch review of the auth screens

After building the frontend, run this from `frontend/` with Playwright and Chrome available:

```bash
REHAB_AUTH_REVIEW_DIR=../output/playwright/auth-review node --test tests/auth-navigation-browser.test.cjs
```

Set `REHAB_PLAYWRIGHT_MODULE` if Playwright is installed outside this package. Check that the browser test ran without skips, then open the generated `index.html`. It shows three priority views and links to 24 screenshots covering home, sign-in, registration and callback errors. Without `REHAB_AUTH_REVIEW_DIR`, the same browser checks run without saving screenshots.
