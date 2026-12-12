# OIDC 客户端接入与核实绑定

本模块默认关闭。统一模式使用 113.44 验证身份，管理员逐个核实绑定后保留康复系统原有 actor、角色和对象授权。源端研究角色、同名账号或单纯 OIDC 身份声明不会获得康复权限。实验目录不用于生产；本地实现与隔离测试不代表现网已切换。

> **现状：** [本机 HTTPS 联调](local-https-rehearsal.md)与[单患者测试](../backend/tests/test_single_patient_closed_loop.py)已有隔离证据，不等于正式环境联调。以下为 2026-11-14 快照：源端（113.44 问卷系统）技术栈为 Flask + SQLAlchemy + SQLite（可选 SM4 字段加密），不是 FastAPI；部署为 gunicorn workers=1、nginx TLS 终结，`TRUSTED_PROXY_HOPS` 必须配置。下文「填报身份委托」所述的显式一对一配对与操作人解析已在源端实现并有测试。两端均为本地实现，未做真实 provider/RP 与浏览器全链路验收，本文不宣称跨端闭环已完成。

启用配置 `OIDC_ENABLED=true`、`OIDC_ISSUER`、`OIDC_CLIENT_ID`、`OIDC_CLIENT_SECRET`、`OIDC_PUBLIC_BASE_URL` 和独立持久 `OIDC_SESSION_ENCRYPTION_KEY`（Fernet 32 字节密钥的 urlsafe-base64 编码）。密钥保存在服务端私有配置，不进 Git。两项 URL 必须是精确 HTTPS 地址且末尾无 `/`；例如公开根可为 `https://care.example/medical`，预登记回调必须精确为 `https://care.example/medical/api/auth/oidc/callback`。配置不允许公开 HTTP 豁免。后端可在受控 Nginx 后运行 HTTP，浏览器入口与身份提供方对外连接仍需可信 TLS。

`OIDC_AUTHENTICATION_MODE=legacy` 为默认值，保留已有账号的本地认证；此时 OIDC 只进行身份验证，不进入业务依赖。明确切到 `oidc` 后，所有业务 HTTP/WS 使用服务器会话，旧 JWT、密码登录、刷新路由与服务签发入口均拒绝，源不可用不会回退旧身份。部署切换必须同时交付对应前端和源状态接口。

两种模式共享康复业务账号，不是两个患者库，也不是让用户在同一部署中任选密码或 OneID。管理员停用账号或实际变更角色时，同一次写入清除本地会话并更换账号会话代次。即便中间没有访问，恢复账号后旧会话也不能复活。OneID 仍需通过原有绑定版本和角色审核；患者本人链接另行校验。

| 入口 | 登录与续期 | 退出与异常 |
| --- | --- | --- |
| 原生 Web | 表单 POST `/api/users/login/refresh`；接近过期时使用 `/api/users/refresh-token`，并发请求共用一次刷新 | POST `/api/users/logout` 撤销本次登录。改本地密码使所有原生会话失效 |
| 原生小程序 | POST `/api/users/login` 签发不可续期访问凭据，重启后复核本人 | 同一原生退出接口；本机清除不代表离线时服务端已撤销 |
| OneID Web / 小程序 | 浏览器会话与小程序授权兑换分开；小程序每次解析都复核关联会话，沿用同一源状态缓存策略 | 源失效拒绝访问；源暂时不可用不删除小程序凭据。退出康复端不等于退出 OneID 浏览器 |

**账号中心**：个人资料 → 账号与登录设备。绑定仍走 OneID 身份核实及管理员审核，不按邮箱合并。患者本人关联与登录绑定分开显示。GET `/api/users/me/account` 返回本账号绑定状态和未过期的会话摘要，不返回源 subject、令牌或原始会话键。会话不是硬件指纹或实时在线证明。

DELETE `/api/users/me/account/sessions/{target}` 接受本账号的会话句柄或 `all`。单条仅可撤销其他会话，撤销 OneID 浏览器同时使派生小程序会话失效。全部退出原子清空原生凭据、要求 sid 并轮换账号会话代次，旧 OneID 康复会话也不能继续使用；不删除绑定，不退出身份源。当前设备单独退出仍用原菜单。

原生新会话使用独立随机 sid，访问和刷新都要匹配账号中同一未过期条目。服务端仅保存新刷新凭据的 SHA-256 摘要；刷新沿用同一凭据与绝对截止时间，不新增会话。运营会话时限约束每次续期窗口，超过窗口必须重新登录。浏览器仍使用本地存储，并非 HttpOnly Cookie。旧版无 sid 的访问凭据没有设备级撤销能力，退出返回 `revoked: false`；自然到期或账号改密、停用、变更角色后失效。旧刷新凭据首次换新时消费，失败可重新登录。升级先交付后端，再更新客户端；旧后端不会执行新会话撤销检查。

公开注册统一由 OneID 处理。康复系统已移除旧本地患者自助注册及运营设置中的注册开关。`GET /api/auth/config` 在统一模式提供 `registration_url`，指向 OneID 的康复风格注册页。

`GET /api/auth/oidc/start` 发起顶层授权码 + S256 PKCE；state、nonce、verifier 保存在 Mongo 服务端，回调一次原子消费。使用 Authlib OAuth 客户端与 OIDC claims 校验、joserfc RS256/JWKS 验签。发现文档固定 issuer，并将端点限制在该 HTTPS 源；不跟随远端重定向。启用时 TTL/唯一索引失败会阻止启动，不降级为非原子内存状态。

浏览器持有随机的 HttpOnly 会话 Cookie 与用于写请求的可读 CSRF Cookie，不接收源令牌。源 access token 与可用的 refresh token 由服务端用 Fernet 加密保存；ID Token 仅用于初始核验。默认 `OIDC_INTROSPECT_CACHE_SECONDS=0`，检查固定源 `/oidc/introspect` 的 issuer、client、subject、有效期和 active。显式启用缓存会延迟感知源端撤权；配置范围 0–3600 秒。源网络错误不得降级成旧 JWT 放行。

`OIDC_SESSION_SECONDS` 默认 7 天，实际受运营会话上限约束。无可用刷新令牌时还受源访问令牌有效期限制；有刷新令牌时，源状态校验不通过可尝试服务端续期，不能续期则原会话失效。续期不改变已设定的本地会话绝对到期时间。不要把默认配置当作每位用户实际登录时长。配置和流程见[身份配置](../backend/app/integrations/identity/config.py)与[会话服务](../backend/app/integrations/identity/service.py)。

统一模式的浏览器写请求校验精确 Origin 和 `X-CSRF-Token`，该值由可读 `__Host-rehab_csrf` Cookie 获取，并与服务器会话哈希比对。非同源 Origin 的读请求也拒绝。`POST /api/auth/logout` 先事务撤销康复会话及其关联的小程序会话，再限时尝试撤销 OneID 访问令牌。响应头 `X-Session-Logout` 报告源令牌撤销结果。OneID 浏览器登录状态由源服务管理。`GET /api/auth/config` 提供模式和受控登录 URL；`GET /api/auth/session` 对已核实绑定返回原业务 user，对未绑定用户仅返回身份及 pending_binding。

小程序会话签发和登录交易消费在同一 MongoDB 事务提交。同一 PKCE 证明在短时恢复窗口内只能取回原兑换结果，重试仍需验证源会话及康复身份。`OIDC_MINI_SESSION_SECONDS` 默认 7 天，签发时结合运营时限计算（最少 60 秒），访问仍受关联会话及绑定状态限制。小程序可从本地存储恢复凭据后重新核实身份，详见[小程序说明](../miniprogram-f300/README.md)。

管理员须独立核实源永久 subject 和现有 Mongo actor_id。维护命令默认只读：

绑定带有审核版本，身份会话保存登录时的版本。绑定首次建立、角色复核或停用后，先前会话不能获得新授权，须重新认证。历史会话若缺少版本则失效；历史绑定若缺少版本，须由管理员核实相同 issuer、subject、actor 和当前角色后执行下述 `review-role --apply`，然后用户重新登录。先以不带 `--apply` 的命令检查；不要批量猜测绑定或自动补发版本。此为上线兼容要求，本地代码变更没有修改现有数据库。

```bash
DEBUG=false backend/.venv/bin/python backend/scripts/manage_oidc_bindings.py bind \
  --issuer https://identity.example --subject '<已核实永久subject>' \
  --actor-id '<现有Mongo用户ID>' --reviewer '<核实人引用>' \
  --approved-role '<已核实的原角色>' \
  --evidence-reference '<受控核实记录引用>'
```

审阅一致后加 `--apply`。命令写入身份映射、已复核的原角色快照及同文档审计，不创建账号、不复制密码、不变更角色。`disable` 使用相同参数及 `--apply` 停用精确绑定；已有记录不能被 bind 覆盖或复活，同一源下一个业务 actor 不能被多个 subject 占用。若原角色发生变化，该会话失效；管理员用 `review-role` 显式重新核实当前角色，用户重新认证后才生效，旧会话不会复活。核实证据仅存引用，不能在命令参数或数据库里放身份证照片等材料。本轮未提供管理界面，特权维护工具不是普通用户接口。

权限归属按本轮用户决定：身份统一到 113.44，康复权限继续由本系统管理；它不是跨系统集中临床授权。现有患者归属和管理员原有范围仍按原规则执行。上线前须独立核实所绑定旧角色及数据范围，不把任何源研究管理员自动映射为康复管理员。

填报身份委托要求源端私有 `OIDC_CLIENTS_FILE` 中，为该 OIDC 客户端显式配置 `integration_client_id`，其值为同一康复系统所用的源端集成客户端 ID；源端检查一对一关系，不凭两个 ID 相同推断配对。康复侧只从当前统一登录的服务器会话取得源令牌并经 HTTPS 传递；源端解析操作人，拒绝请求自带操作人 ID，令牌不明文保存到填报会话。缺少配对或源端结构迁移时拒绝填报。旧填报会话缺少身份委托材料时不能继续使用；上线迁移须先备份、隔离演练并核对旧任务处置。本地实现不代表已经配置或部署 113.44。

2026-11-14 复核确认上述要求已在源端实现并有测试：缺配对时源端以 503 拒绝填报；源端从 OIDC access token 解析操作人并在请求自带 `operator_user_id` 时拒绝。此外源端在打开、消费与委托请求中核验会话版本与授权代际（`FillSession.authority_generation`，Grant 撤销、成员撤销、客户端降级、中心停用、问卷关闭、受试者退出等入口触发 bump，与业务变更同事务提交；源端有并行在途改动，不锚定行号），提交时核验 presentation token；版本失效或代际落后即拒绝。

隔离测试：`DEBUG=false REHAB_TEST_OIDC_MONGO_URI=mongodb://127.0.0.1:<隔离端口> PYTHONPATH=backend backend/.venv/bin/python -m pytest backend/tests/test_oidc_client.py`。仅接受显式本机 URI，各测试创建并清理独立数据库；测试真实 Mongo 一次性消费、JOSE 与 Cookie 路由，身份提供方 HTTP 使用注入 MockTransport，不修改系统或生产 TLS 策略。此项使用模拟身份服务，不能替代后续本机 TLS 演练或目标环境下的真实身份、浏览器及撤权复验。
