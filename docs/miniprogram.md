# 微信小程序与康复主链

当前运行端是[原生微信小程序](../miniprogram-f300/README.md)，不是早期规划中的 Taro 或 NutUI 应用。与 Web 共享服务端事实及[跨端契约](../shared/contracts.mjs)，不共享 React 页面。系统关系见[架构说明](structure.md)。

## 角色与数据

- 患者从首页进入问卷、随访、知情同意、宣教、已发布训练与设备采集。登录身份必须能解析到有权访问的患者，不能凭姓名或同 ID 切换档案。
- 医护从患者详情进入[训练页](../miniprogram-f300/miniprogram/pages/clinical/training/index.js)，查看目标、复核日期和上次跟踪摘要。摘要只读；跨患者待办、病历版本录入和清单核对走[Web 工作台](../frontend/README.md)。
- 管理入口不等于医生签认权限。F300 经 SDK 获取的读数与患者自报、临床核验分开记录，测量过程、重试和设备限制见[采集说明](../miniprogram-f300/README.md)。

## 连接与恢复

[请求适配](../miniprogram-f300/miniprogram/services/api.js)按服务端模式恢复凭据。[首页](../miniprogram-f300/miniprogram/pages/index/index.js)重新核对身份后再进入工作区。PKCE verifier、可恢复的 mini 凭据、运行内待上传数据是三种不同生命周期；没有跨进程持久化采集草稿的保证。会话失效后先重新核对账号、角色与患者，不把未完成任务移交给新账号。

从仓库根运行 `node --test miniprogram-f300/tests/*.test.cjs shared/tests/*.test.*`。Node 页面测试不能证明微信运行时、WebView 回跳、蓝牙、固件或实测波形质量；真机须另记型号、固件、断线重连及上传归属结果。
