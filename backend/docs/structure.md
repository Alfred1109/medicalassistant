# 后端架构与临床接口

全局边界见[系统架构](../../docs/structure.md)。下面的 URL 是应用路径；经 Nginx 部署时按[反代说明](../../deploy/nginx/README.md)加公开前缀。请求使用当前认证身份，不能把客户端提交的操作者、角色或归属当授权。

## 请求如何到达业务规则

| 入口 | 用例与规则 | 状态持有者 |
| --- | --- | --- |
| [临床路由](../app/clinical/router.py) | [患者、项目与中心检查](../app/clinical/workspace.py) → [病历摘要](../app/clinical/chart.py) | 患者当前指针和不可变版本 |
| [方案路由](../app/api/routers/rehab_publication_router.py) | [疗程用例](../app/episodes/service.py) → [证据范围](../app/episodes/scope.py)、[目标与信号](../app/episodes/domain.py) | 方案当前关联、疗程及历史 |
| 准备及核对 | [事实快照](../app/episodes/context.py) → [随访助手](../app/episodes/assistant.py) → [审核资料](../app/clinical/content_registry.py) | 清单快照与核对记录 |
| 后台与待办 | [跟踪任务](../app/episodes/runtime.py)写摘要，[队列查询](../app/episodes/queue.py)按当前权限读取 | 关联上的跟踪状态和变化事件，不另建任务副本 |
| 发布及结案 | [发布服务](../app/services/rehab_publication_service.py)、[反馈服务](../app/services/rehab_feedback_service.py)、[周期服务](../app/services/rehab_training_cycle_service.py) | 正式版本、执行事件、训练周期 |

## 病历摘要

`GET /api/clinical/patients/{patient_id}/chart` 返回 `patient_id`、当前 `revision`、所读 `record` 与 `references`。首次读取为 0 和空记录；指定 `?revision=1` 时，所读版本看 `record.revision`，不是顶层当前版本。历史读取不夹带今天的自报。当前参考仅包含授权可见的最近三份原始文本及入组关注、目标和审阅状态。

`PUT` 同一路径提交完整摘要，非局部补丁。以下为合成首录示例；每次新操作分配新的 32 位小写十六进制请求号。

```json
{
  "revision": 0,
  "request_id": "11112222333344445555666677778888",
  "visit_date": "2026-01-01",
  "source": "document",
  "complaint": "合成案例：活动后疲劳三周",
  "allergies": "unknown"
}
```

- `source` 为 `interview`（患者或家属陈述）、`document`（转录）或 `consultation`（仅接诊医生）。主诉必填，就诊日期不得晚于上海时区当天。
- `illness`、`history`、`family`、`medication`、`findings`、`diagnosis`、`function` 为可选文本。每项及主诉、过敏详情上限 2000 字符。`unknown` 不等于 `denied`；仅 `reported` 必须且允许非空 `allergy_detail`。
- 成功返回患者 ID 和新版本。原请求原样重试返回原回执，不保证它仍是最新版。保存后重读；版本冲突保留未提交输入，核对后再修订，不自动用新版本号重发旧内容。详情见[录入页](../../frontend/src/pages/Doctor/ChartEntry.tsx)。

- `new_encounter: true` 新开就诊，否则修订当前就诊；版本号仍按患者递增。GET 的 `timeline` 按就诊日期和分组倒序，旧记录归入第一组，不凭日期猜测就诊。历史正文不附带当前确认事实。
- 仅负责医生可 PUT `/api/clinical/patients/{patient_id}/chart/facts`：提交当前 `revision`、`fact_version`（初次 0）、`request_id`、`confirmed: true`、`reason` 及三个完整数组 `diagnoses`、`allergens`、`prohibited`。同一请求重放返回原版号，任一基版落后返回 409。当前读取含 `confirmed_facts` 和 `fact_history`。更正不覆盖旧记录，空数组不表示否认病史。
- 发布前重新检查事实版本及规则。版本不符返回 `REHAB_FACTS_CHANGED`，命中阻断返回 `REHAB_CONTRAINDICATION_BLOCK`。新病历不会清除既有确认；跟踪中的方案提示复核病历与发布依据的变化。

## 疗程接口

以下相对路径统一加 `/api/rehabilitation/publications`。负责医生和健康管理师可读、准备和核对；确认或更新疗程仅限负责医生。

| 方法与路径 | 输入、返回和限制 |
| --- | --- |
| GET `/plans/{plan_id}/episode` | `skip` 从 0 开始，最多 50 个随访候选，`more` 指示后续。`requires_binding` 提示需显式关联；无关联不能生成清单 |
| PUT `/plans/{plan_id}/episode` | 提交基版、请求号、目标、证据与跟踪状态。提供 `episode_id` 复用同患者疗程；省略或置空会新建，修订时切勿误丢该字段 |
| POST `/plans/{plan_id}/episode/brief` | 不接受客户端拼装事实；返回 `facts`、`digest`、`items`、`source`、`reviewed`，有权限且触发检索时另有 `references` |
| POST `/plans/{plan_id}/episode/brief/review` | 提交原清单的 64 位小写十六进制 `digest` 和非空 `note`。同人同摘要重复提交同备注幂等，换备注或依据变化需重新处理 |
| POST `/plans/{plan_id}/episode/task` | 待办的 digest、revision 和 action（claim / release）。领取 30 分钟；依据更新、过期或释放后可重新领取，不授予患者权限 |
| POST `/plans/{plan_id}/episode/conclude` | 医生提交 episode_id、course.digest 作为 digest、request_id、outcome（achieved / not_achieved / unknown）与 conclusion；重验成员和末次复评后同事务封存。取消不算复评 |
| POST `/plans/{plan_id}/episode/agent` | 服务端生成六项核对和 run，返回来源及可选参考资料。模型不写临床状态 |
| POST `/plans/{plan_id}/episode/agent/decision` | 本人提交 run、decision（use / dismiss）、note。原决定幂等，依据变化或改写拒绝；读取疗程时附本人最近五次决定 |
| GET `/episode-inbox` | 每批最多 20 条。下一批原样传回 `after`；为空表示没有下一批。使用返回的患者和方案 ID 打开工作台 |

首次关联请求示例（空依据允许跟踪，不代表可作结局评价）：

```json
{
  "revision": 0,
  "request_id": "episode-create-0001",
  "goal": {"target": "跟踪日常活动变化", "measure": "按已确认复评记录比较", "due": "2027-01-10"},
  "monitoring": "active",
  "evidence": [],
  "outcome": "tracking"
}
```

`monitoring` 可为 `active / paused / cancelled`。`evidence` 最多 100 个不重复的随访 `{id, version}`。`tracking` 不填结论；`achieved / not_achieved / unknown` 要求结论和依据。跟踪开关、目标评价和发布状态相互独立。

## 失败与重试

- 401/403/404：停止展示不可访问的资料，核对会话、归属和对象。不要借用其他患者或管理员接口。
- 409：区分版本冲突、依据变化、重复请求内容不一致、训练未验收等业务原因；不能通过自动加一版本解决。
- 422：修订字段、枚举或条件必填项。503、超时或连接中断：先确认患者域和副本集可用；提交结果未知时按原操作重试，禁止生成不同请求号反复写入。
- 模型失败与数据源失败不同。清单可以按规则退回；患者、权限或版本校验不可跳过。详见[模型配置](../../docs/llm-configuration.md)。
