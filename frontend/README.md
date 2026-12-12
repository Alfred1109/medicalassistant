# Rehabman Web 工作台

React、TypeScript、Vite、Material UI、Redux Toolkit 与 Axios。浏览器负责呈现和操作确认，服务端判定授权、证据有效性及可执行动作。[系统架构](../docs/structure.md) · [接口契约](../backend/docs/structure.md)

## 页面与任务

路径相对于部署前缀。配置见[路由表](src/config/appRoutes.ts)，装配见[应用入口](src/main.tsx)。

| 页面 | 路径和可见状态 |
| --- | --- |
| [患者工作区](src/pages/Clinical/ClinicalWorkbench.tsx) | 选择已授权患者进入档案、随访、训练计划、监测及沟通 |
| [健康档案](src/pages/Doctor/HealthRecords.tsx) | `/app/doctor/health-records/:patientId` 或 `/app/health-manager/health-records/:patientId`。档案 ID 不一定等于患者 ID |
| [病历录入与查阅](src/pages/Doctor/ChartEntry.tsx) | 原路径加 `?entry=chart`。核对患者和来源，首录、新增就诊、按次回看修订。负责医生核对临床事实，可查更正记录。未保存跳转提示，冲突保留输入，历史版本只读 |
| [方案工作台](src/pages/RehabPlan/ClinicianPlanWorkbench.tsx) | `/app/rehab-plans` 未选人时可展开[跨患者待办](src/pages/RehabPlan/EpisodeInbox.tsx)；`patientId` 与 `planId` 定位同一授权范围内的方案 |
| [疗程与随访](src/pages/RehabPlan/Episode.tsx) | 医生维护目标和依据，负责医护可准备和核对清单。跨患者待办可领取和释放。全程协作显示六阶段依据及排序来源；采纳仅留痕。方案结束后医生另行签认疗程结局 |

## 状态与请求

[账号中心](src/pages/Profile/AccountCenter.tsx)在个人资料内展示绑定和会话，不按联系方式认领账号。退出全部设备后需重新认证。

[HTTP 客户端](src/services/httpClient.ts)按认证模式处理请求：OIDC 使用同源 Cookie 和写入 CSRF 头，legacy 使用本地令牌。患者切换时取消过期读取，禁止沿用上一人的内容。病历正文不写浏览器持久草稿。断网后以同一基版、相同内容和请求号重试；冲突不能自动重放覆盖。

[通用 API](src/services/api.ts)、[医护方案](src/services/rehabClinicalWorkbench.ts)与[正式发布投影](src/services/rehabPublications.ts)各自处理所属契约，页面也可调用统一客户端。新类型遵守[类型边界](src/types/README.md)。

## 安装与验证

在 frontend 目录使用 `npm ci`。仓库根启动脚本负责前后端联合运行；单独开发可在后端可用时用 `npm run dev`。构建和测试：

```bash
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

Set `REHAB_PLAYWRIGHT_MODULE` if Playwright is installed outside this package. Check that the browser test ran without skips, then open the generated `index.html`. It shows three priority views and links to all 18 screenshots. Without `REHAB_AUTH_REVIEW_DIR`, the same browser checks run without saving screenshots.
