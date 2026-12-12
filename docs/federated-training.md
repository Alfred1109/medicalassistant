# 联邦训练与同态计算

## 研究与临床隔离

[随访助手](llm-configuration.md)不是联邦训练协调器。审核通过的研究结果不会自动成为可执行处方；病历版本、自报和清单备注也不会因患者已关联疗程而自动进入训练 CSV。跨中心临床共享与研究数据使用授权分别核实。

研究节点在各中心读取本地 CSV，用相同权重分别计算二分类逻辑回归的全批量梯度。协调方在 Paillier 密文上求和，保管方独立验签、重算聚合并签发下一轮权重。CSV 始终在训练或评估命令所在的节点读取。研究人员可通过网页审核和导出获准结果，各中心与保管方可用 HTTPS 节点程序自动交换签名消息，也可离线交接文件。各中心自行准备获授权的本地数据。

## 数据和建模约定

每行一个样本，标签为 0 或 1。任务清单指定特征列、顺序和标签列。各中心事先按同一规则处理特征并缩放到 [-1, 1]；缺列、必需值缺失、非有限数、越界值和不足最小样本数都会报错。没有缺失值插补或自动单位换算。示例字段和阈值仅供工程复现，正式研究需确认任务、合法数据来源、中心、标签、预处理、独立留出策略和可公开的指标。

算法从零权重开始，权重首项为截距。各节点对梯度和按一百万倍定点量化，每轮加密总样本数、各维梯度和与正确分类计数。保管方解出的梯度和除以联合总样本数，以清单规定的学习率执行一次下降。中心大小不同会按样本量加权。训练回执的正确数对应**本轮更新前**的模型。显式授权时可用最终模型在各中心的本地留出集上再做一次加密评估，仅签发联合样本数和正确数。单中心样本量门槛由研究负责人设置。实现允许的最小值 2 只是技术下界。

## 安装与复现

在项目的 `backend` 目录执行以下命令。依赖仅供参与研究的环境安装。端到端测试自动建立授权方、两个中心、协调方、保管方的独立工作目录和进程，使用临时合成数据、独立训练集和留出集。

```bash
.venv/bin/python -m pip install -r requirements-federated.txt
.venv/bin/python -m pytest -q tests/test_federated_workflow.py
.venv/bin/python -m scripts.federated --help
```

## 在各角色主机执行

以下命令中的 `fl` 表示安装该模块的 Python 环境中运行 `python -m scripts.federated`。将代码加入该环境的 Python 搜索路径，角色工作目录建在各自私有、受备份策略保护的位置。各角色只传递步骤指定的公钥、任务、密文贡献及签名结果。通过机构批准的认证传输渠道交接文件，并独立核实各角色的公钥指纹。

1. 授权方、东中心和西中心分别执行 `fl identity --key identity.json` 和 `fl public --key identity.json --out public.json`。将各自的公钥按角色标明为 `authority.pub.json`、`east.pub.json` 和 `west.pub.json`。私钥只在建立它的角色使用。
2. 保管方在自己拥有的目录执行 `fl vault-init --vault vault.sqlite --authority authority.pub.json --out custodian.pub.json`，将公钥文件交给授权方。保管库固定信任该授权公钥。若导出中断，可用 `vault-public` 重新导出。
3. 授权方签发清单。下例将最晚授权时间作为参数传入，数据负责人按本次任务规定 UTC 时刻。示例授权两轮训练及一次最终留出集评估。

```bash
fl authorize --key identity.json --task research-01 \
  --features feature_x feature_y --label target \
  --center east=east.pub.json --center west=west.pub.json \
  --custodian custodian.pub.json --rounds 2 --rate 0.7 --min-rows 10 \
  --allow-evaluation --expires-at "$EXPIRY_UTC" --out task.json
fl fingerprint --manifest task.json
```

4. 各中心核对任务内容和当地批准的任务指纹。每个中心用自己的身份和本地 CSV 执行下例，将其密文文件交给协调方。东中心使用 `CENTER_ID=east`，西中心使用 `CENTER_ID=west`。指纹由各中心从经核实的审批记录取得。

```bash
fl train --key identity.json --center "$CENTER_ID" --authority authority.pub.json \
  --manifest task.json --approve-manifest "$APPROVED_HASH" --data train.csv --out update-1.json
```

5. 协调方收齐两份贡献，保管方随后单独运行签发命令：

```bash
fl aggregate --authority authority.pub.json --manifest task.json \
  --inputs east-1.json west-1.json --out aggregate-1.json
fl release --vault vault.sqlite --manifest task.json --bundle aggregate-1.json --out model-1.json
```

6. 将签发的模型返回各中心与协调方。第二轮的 `train`、`aggregate` 和 `release` 都增加 `--previous model-1.json`，分别使用新的输出文件名，得到 `model-2.json`。留出评估使用 `evaluate` 代替 `train`，将输入改为本中心独立的 `holdout.csv`，三个命令均传入 `--previous model-2.json`。评估回执中的 `correct / n` 是联合留出准确率。模型交接后，用 `fl verify-results --authority authority.pub.json --manifest task.json --receipts model-1.json model-2.json evaluation.json` 对照任务和签名链。

## 掉线、撤销与密钥保管

- 固定名单内所有中心的签名贡献齐备才能发布。节点暂时离线时保留已经生成的文件，恢复后补交。每次加密使用新随机数；重试已发布轮次时重用原始贡献和原聚合包。每轮只记录一份发布回执，重复导出相同包会得到相同结果，不同包会被拒绝。
- 任务以研究身份密钥授权，临床系统的管理员、患者账号和现有中心共享审批不会自动取得研究权限。每个中心核对本地任务指纹。已签发贡献绑定任务、参与方、上轮签名结果和本地数据指纹。保管方逐中心检查后续训练是否仍用同一批样本，留出集是否完整复用了训练集。行重排、列顺序及等价数值写法不会改变指纹。部分样本重叠、同一患者的不同访视和标签质量须由中心执行研究入排标准时核实。
- `fl revoke --vault vault.sqlite` 永久停止该库继续发布，包含已提交包的再次导出。已分发的签名模型仍在接收方手中。中心或密钥变更时撤销旧任务，使用新库、新密钥、新名单重新授权。协调方不能从名单中临时移除失联中心。
- 保管库同时保存密钥和每轮签发收据，须位于受保护的加密卷或与机构密钥管理相匹配的隔离环境，当前文件没有应用层加密。只运行一个可写保管库实例。备份须用 SQLite 一致性备份或离线快照，连同撤销状态及最新收据一起保护。恢复时先核对最新已签发轮次、回执摘要及独立撤销记录；无法确认最新状态时换库换钥。旧库被复制或回滚会破坏单次发布保证。
- 信任边界包括授权方、如实执行协议的中心、遵守解密流程的保管方。协调方只持公钥和密文。保管方拥有完整解密密钥并能接触节点密文，受信软件只解密经检查的联合结果。该方案不提供阈值解密、差分隐私、恶意贡献的零知识证明或硬件隔离。发布权重和准确数会透露聚合信息；尤其两中心参与时，一方结合自身贡献可推断另一方的合计。实际中心数、最小人数、许可输出及合谋边界需在机构授权中明确。

## 依赖

实现使用 3072 位加法同态 Paillier 和 Ed25519 签名。研究依赖单独固定。Paillier 库的发布许可为 GPLv3，机构打包分发前需核对适用条件。[CSIRO Data61 发布说明](https://pypi.org/project/phe/1.5.0/) · [同态运算与库的安全说明](https://python-paillier.readthedocs.io/en/stable/)

## 网页审核和中心 HTTPS 交换

康复 Web 的「联邦研究」工作台位于 `/app/research`。协调后端需安装研究依赖，配置 `FEDERATED_AUTHORITY_PUBLIC`（授权方 Ed25519 Base64 公钥）和 `FEDERATED_RESEARCH_USERS`（获准查看该授权方研究任务的本地医护或管理账号 ID，逗号分隔）。批准发布需要另一位已登记研究人员。密钥保管方与各中心保留各自的私钥，网页与协调服务只接收签名任务、密文和获准的汇总材料。

1. 按前述步骤建立各中心与保管方的密钥，签发任务并独立分发清单、授权公钥及经当地批准的指纹。在网页导入签名任务。网页显示任务哈希对应的参与中心、输入列和进度。每个协调实例使用一个受信授权方。
2. 各中心在持有本地 CSV 的主机执行以下命令。传入 `--site-limitations` 代表中心同意将本中心留出集样本数、正确数和去标识化的偏差或局限说明提交给获授权的审阅人。这里使用的路径均是本中心路径；原始病例、行和身份字段不进入交换接口。无此同意时仍可执行训练和联合评估；带留出评价的任务将等待各中心说明，无法发布。
3. 保管方在单独的主机执行第二条命令。双方主动通过 HTTPS 轮询，验证服务器证书。私有 CA 可用 `--ca` 指定；未提供时使用系统信任库。中心验证模型签名，保管方重新验证各贡献、数据指纹、聚合值及模型前驱。连接中断可在有效期内原样重跑命令，后台进度和保管库收据决定续跑位置。

```bash
python -m scripts.research_node center --api "$COORDINATOR_HTTPS_API" \
  --manifest task.json --authority authority.pub.json --approve-manifest "$APPROVED_HASH" \
  --center east --key identity.json --data train.csv --holdout holdout.csv \
  --site-limitations "$APPROVED_SITE_LIMITATIONS" --wait-seconds 3600

python -m scripts.research_node custodian --api "$COORDINATOR_HTTPS_API" \
  --manifest task.json --vault vault.sqlite --wait-seconds 3600
```

协调地址包含 API 前缀，例如部署在 `/medical` 下时使用 `https://机构域名/medical/api`。节点只向该地址发送短时签名请求。普通网页写操作继续使用会话和 CSRF 校验。研究任务表保存在康复端 MongoDB；集中协调者持有各中心主动提供的评估汇总。已批准任务名单内的研究人员可审阅这些资料，因此应按实际研究授权配置独立协调环境和接收人。

4. 审阅人刷新任务，查看各轮签名模型对应的评价和每个中心的局限。带留出集的任务要求各中心计数之和与最终签名联合结果一致。审阅人填写依据，选择允许导出的模型、联合指标或分中心结果，批准后下载 JSON。服务端记录审阅账号、时间、版本、决定及所选字段，下载内容只含批准字段与溯源信息。拒绝发布和停止任务均需填写原因。网页停止会阻止后续在线交换；保管人另行执行 `revoke` 关闭该库的离线签发能力。

工程验收使用本机 TLS 服务、两个独立中心进程和一个保管进程，以及临时 MongoDB 数据库。自动传输、中心评价、双人审核和按字段导出经真实 HTTPS 核验。浏览器测试使用独立接口夹具验证导入和下载。现场跨机构连通性、数据授权和科研结论需由参与方验收。
