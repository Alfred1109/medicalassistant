# 后端开发与验证

先读[运行环境](../README.md)及[接口契约](structure.md)。从路由定位负责规则的用例，不在 Web、小程序或模型提示词里复制授权、处方或结案判断。

## 按变更选择验证

在 backend 目录、已安装测试依赖的项目虚拟环境中执行。使用本机临时副本集，先确认端口和副本集名与[本地配置](../../deploy/mongodb/README.md)一致。不要把测试变量指向业务库。

```bash
.venv/bin/python -m pytest -q -rs tests/test_patient_reference_audit.py tests/test_llm_configuration.py
uri='mongodb://127.0.0.1:37021/?directConnection=true&replicaSet=rehab_rs'
REHAB_TEST_PUBLICATION_MONGO_URI="$uri" REHAB_TEST_CANONICAL_PUBLICATION_URI="$uri" \
  .venv/bin/python -m pytest -q -rs tests/test_rehab_publications.py tests/test_rehab_canonical_publication_loop.py
```

| 变更 | 应检查的反例 |
| --- | --- |
| 病历 | 空主诉、未来日期、过敏详情冲突、管理师冒用本人接诊、跨项目或停用、并发赢家及同请求重试 |
| 患者与疗程 | 无账号患者、多个方案、引用改版、停用或撤权、同一患者错误复用另一方案依据 |
| 随访助手 | 乱序合法、增删代码非法、不可用降级、他人或草稿资料不返回、病历修订后拒绝旧核对 |
| 跟踪与队列 | 重启不重复记事件、按权限分页、已核对移除、暂停与结束、未获授权时不暴露下一页记录 |
| 真实业务链 | 发布后患者才能查看、患者不能读医护病历、回收答卷重新确认、训练验收后方可结案 |

完整本机联调需按[闭环测试](../tests/test_single_patient_closed_loop.py)准备相邻问卷工程、TLS 和隔离数据库，再执行 `REHAB_TEST_CLOSED_LOOP=1 .venv/bin/python -m pytest -q -rs tests/test_single_patient_closed_loop.py`。区分未启用、跳过、模拟外部返回及实测成功。常规全套和浏览器测试见[仓库入口](../../README.md)。

同一双应用演练还校验初评与复评对照、患者不能生成医护草稿、训练核验使旧协作意见失效、重新分析及重复采纳只返回同一回执。默认在报告和全程协作路径禁用外部模型，校验规则回退。若要验证实际模型，在本机已有兼容模型服务时运行：

```bash
AGENT_DISABLE_REASONING=true REHAB_TEST_CLOSED_LOOP=1 REHAB_TEST_LOOPBACK_MODEL=qwen3.8:27b-fast \
  .venv/bin/python -m pytest -q -rs tests/test_single_patient_closed_loop.py
```

模型名称可替换；以上示例要求提供方支持关闭推理。演练固定请求本机 127.0.0.1:11434 的 OpenAI 兼容接口，使用合成病例和测试凭据，不读取正式服务凭据发起模型请求。指定模型时报告和两次全程协作必须返回模型结果，降级不能算作通过。随访准备清单仍单独模拟离线。
