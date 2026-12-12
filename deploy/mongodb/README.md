# 本地 MongoDB 副本集

[病历、疗程与发布](../../docs/structure.md)共用副本集事务。首录时版本和当前指针必须同时成功；跟踪摘要与变化事件也应原子更新。验证事务不能只看进程存活，按[后端验证](../../backend/docs/develop.md)检查并发及重放。加密备份还原后按[恢复清单](../../docs/backup-restore-plan.md)核对新集合，业务 JSON 导出不含完整版本链。

用于本项目的独立本地开发数据库，支持多文档事务。单节点副本集提供事务能力，**不提供高可用**。宿主机发布端口绑定回环地址；`mongod --bind_ip_all` 仍监听容器网络，同一 Docker 网络中的容器可无认证访问，不能把回环端口发布视为完整网络隔离。该配置适用于受控本机开发；正式部署需另行配置账号、网络隔离、备份和副本集成员。

部署与运维要点整合见 [部署运维检查单](../../docs/deploy-ops-checklist.md)（含 nofile ulimit 教训、备份恢复与红线清单）。

## 新建数据库

```bash
./deploy/mongodb/start.sh
```

默认使用 `mongo:7.0.16`、独立 Compose 项目 `rehabman-mongodb`、命名卷 `rehabman-mongodb_data`，端口 `127.0.0.1:37021`。端口冲突时启动失败，不会停止占用端口的服务。可在首次启动时以 `REHAB_MONGO_PORT=其他端口` 指定端口；后续启停保持相同设置。

应用连接设置：

```dotenv
MONGODB_URL=mongodb://127.0.0.1:37021/?replicaSet=rehab_rs&directConnection=true
MONGODB_DB_NAME=rehabman_dev
```

`directConnection=true` 用于本机映射端口；容器内成员地址是 `127.0.0.1:27017`。此 URI 不适用于跨机器部署。应用仍用仓库根目录 `./start.sh`、`./stop.sh` 启停；应用脚本不管理数据库生命周期。

```bash
./deploy/mongodb/stop.sh
```

停止保留数据卷。重启时初始化脚本核对既有副本集配置，匹配则复用，遇到不同配置拒绝重配。

## 验证

```bash
docker compose -f deploy/mongodb/compose.yml exec -T mongo mongosh --quiet --eval 'db.hello()'
```

必须同时看到 `setName: 'rehab_rs'` 和 `isWritablePrimary: true`。`ping` 成功只证明可连接，不证明事务能力。业务验收还需运行真实副本集上的事务提交、回滚、并发和幂等测试。

在新建、仅含合成测试数据的本地实例上运行随访事务测试：

```bash
cd backend
DEBUG=false REHAB_TEST_REPLICA_URI='mongodb://127.0.0.1:37021/?replicaSet=rehab_rs&directConnection=true' \
  .venv/bin/python -m pytest tests/test_followup_transactions_mongo.py -q
```

测试为每个用例新建 `rehab_txn_` 前缀随机库，结束后删除。不要指向业务实例。缺少该环境变量时，真实数据库测试会明确跳过；普通内存测试通过不能替代这些结果。

## 既有数据库接入边界

本配置创建新实例，不转换或挂载已有 MongoDB 数据目录。既有数据库迁移应先核实拓扑和实际路径，在受控数据副本上演练备份恢复及兼容性，再安排停写、最终备份、迁移与业务验证。不可直接把其他实例的数据目录挂到此配置，也不可因需要事务而在应用中降级为非事务写入。

## 独立备份定时器

systemd 在应用进程之外执行副本集全库归档。启用前由运维确认备份时间、加密存放位置、保留策略和告警接收方式。此定时器需要现场填入时刻，归档和 manifest 由指定存储卷负责加密保管。 [备份服务](./rehabman-mongodb-backup.service) [定时器](./rehabman-mongodb-backup.timer)

1. 准备专用系统用户和同名组 `rehabman-backup`，以及该账号可读、由运维维护的独立后端工具目录。工具目录包含本仓库的 `scripts` 和可运行的 `.venv/bin/python`。宿主机需安装 systemd 247+ 和 MongoDB Database Tools 100.3.0+。 [systemd 凭据说明](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#Credentials) [mongodump 配置文件说明](https://www.mongodb.com/docs/database-tools/mongodump/#std-option-mongodump.--config)
2. 在批准的存储卷新建备份目录，属主 `rehabman-backup`、权限 `0700`。以 root-only 文件 `/etc/rehabman/mongodb-backup.uri`（属主 root、权限 `0600`）配置一行本机副本集 URI，使用获授权的备份凭据。备份服务用 `LoadCredential` 注入，运行入口在私有 `/run` 目录为备份工具生成 `0600` 副本，任务结束后清理。Python 驱动和 `mongodump` 均使用同一 URI。进程参数及归档清单不包含凭据值。
3. 从仓库根目录安装服务、定时器及其运行入口。

   ```bash
   sudo install -D -m 0755 deploy/mongodb/run-scheduled-backup.sh /usr/local/libexec/rehabman-mongodb-backup
   sudo install -m 0644 deploy/mongodb/rehabman-mongodb-backup.service /etc/systemd/system/
   sudo install -m 0644 deploy/mongodb/rehabman-mongodb-backup-failed.service /etc/systemd/system/
   sudo install -m 0644 deploy/mongodb/rehabman-mongodb-backup.timer /etc/systemd/system/
   sudo systemctl edit rehabman-mongodb-backup.service
   ```

   为服务填写以下 drop-in，将示例绝对路径替换为现场批准的路径。若备份卷由单独的挂载单元管理，`RequiresMountsFor=` 应指向备份目录。

   ```ini
   [Unit]
   RequiresMountsFor=/srv/rehabman-backups

   [Service]
   Environment=REHABMAN_BACKUP_BACKEND=/srv/rehabman-backup/backend
   Environment=REHABMAN_BACKUP_DIR=/srv/rehabman-backups
   ReadWritePaths=/srv/rehabman-backups
   ```

   默认单次最长运行两小时。用隔离归档实测时长核对上限，可在同一个 `[Service]` 下调整 `TimeoutStartSec=`。

4. 创建定时器 drop-in，在 `[Timer]` 下设置批准的 `OnCalendar=`。用 `systemd-analyze calendar` 核对表达式及其时区。启用前手动执行一次服务，并对新归档做隔离恢复和 manifest 对账。

   ```bash
   sudo install -d -m 0755 /etc/systemd/system/rehabman-mongodb-backup.timer.d
   sudoedit /etc/systemd/system/rehabman-mongodb-backup.timer.d/10-schedule.conf
   sudo systemctl daemon-reload
   sudo systemd-analyze verify rehabman-mongodb-backup.service rehabman-mongodb-backup-failed.service rehabman-mongodb-backup.timer
   sudo systemctl start rehabman-mongodb-backup.service
   sudo journalctl -u rehabman-mongodb-backup.service -n 30 --no-pager
   ```

5. 每次执行先在备份卷内的私有 `.backup-*/` 目录写入归档和 manifest。两个文件写入成功后，以同卷重命名发布为 `backup-<UTC 时间>-<随机后缀>/`。恢复与保留规则只选择 `backup-*/` 下成对归档；进程被强制结束后留下的 `.backup-*/` 由运维核实后处理。清单在归档完成后读取源库计数，启用前的对账演练宜安排在停写窗口，以便区分业务写入引入的差异和恢复本身的差异。归档与实际恢复对账后再启用定时器。 [运维检查单的灾难恢复章节](../../docs/deploy-ops-checklist.md#四灾难恢复)

   ```bash
   sudo systemctl enable --now rehabman-mongodb-backup.timer
   systemctl list-timers --all rehabman-mongodb-backup.timer
   ```

### 失败告警和成功记录

每次发布完整归档后，运行服务记录 `REHABMAN_BACKUP_OK`。服务启动失败、运行失败或超时，systemd 调用告警服务，记录 `err` 优先级的 `REHABMAN_BACKUP_FAILED`。该告警只携带固定事件名。将日志转发至批准的运维接收端，并按批准的恢复点目标监测最后一次成功时间，覆盖机器离线或定时器停用的情形。

```bash
sudo journalctl -u rehabman-mongodb-backup.service --grep='^REHABMAN_BACKUP_OK$'
sudo journalctl -t rehabman-mongodb-backup-alert -p err --grep='^REHABMAN_BACKUP_FAILED$'
```

在隔离环境使用有效凭据演练一次成功，再使用无效的测试凭据重跑。第二次应出现失败事件，上一份归档应仍可恢复。已有运维日志转发时，核对接收端也收到测试告警。停止后续调度可执行 `sudo systemctl disable --now rehabman-mongodb-backup.timer`。历史归档依批准的保留规则处置。

## 本轮隔离验证

2026-12-01 在本机 systemd 259 和两个独立的 MongoDB 7.0.16 容器副本集上实测。定时器触发备份，产出一对归档和 manifest 并记录成功。用 `mongorestore --oplogReplay` 恢复至第二个副本集，1 个库、1 个集合、2 个索引及 2 条合成记录核对通过。改用无效的测试凭据和模拟 `mongodump` 卡住，分别触发失败与超时告警，原归档均保留。备份与恢复专项共 23 项通过。生产环境仍须安装单元并核对实际告警接收。

### 119.45 同机加密归档

119.45 的 `rehabman-mongodb-backup.timer` 每天北京时间 03:30 调用备份服务。服务继续使用本目录的 systemd 单元，通过 [同机加密入口](./run-encrypted-backup.sh) 调用原归档脚本。原脚本安装为 `/usr/local/libexec/rehabman-mongodb-dump`，加密入口安装为 `/usr/local/libexec/rehabman-mongodb-backup`。服务 drop-in 提供 `REHABMAN_BACKUP_BACKEND=/opt/rehabman-backup`、专用 Python 依赖目录、归档密钥凭据和 `/var/backups/rehabman` 的写入权限。

明文归档及清单暂存在 systemd 的私有 `/run` 目录，加密完成后发布到 `/var/backups/rehabman/backup-*.tar.gpg`。密钥由主机管理员保存在 root 专用目录，通过 systemd 凭据交给服务。恢复时在私有内存目录解密，核对清单中的 SHA-256，再向独立回环副本集执行 `mongorestore --oplogReplay` 并运行 `scripts.verify_restore` 对账。同机存储可用于数据库恢复，主机或磁盘整体丢失时需要另外的备份副本。

通过 `REHABMAN_ENCRYPTED_BACKUP_OK` 确认密文已发布，通过 `REHABMAN_BACKUP_FAILED` 查阅本机失败告警。当前不自动删除归档。现场恢复结果见 [119.45 测试数据与运维复验](../../docs/goal-acceptance-2026-12-01.md#11945-测试数据与运维复验12-月-6-日洛杉矶时间)。

2026-11-08 在独立 `mongo:7.0.16` 临时容器、tmpfs 数据和合成库中验证了 `hello` 返回副本集主节点、真实事务提交以及异常后的全量回滚；随访真实数据库测试 8 项通过（副本集 7 项、standalone 1 项）。standalone 临时实例上的取消并改期返回 `503 / FOLLOWUP_TRANSACTION_UNAVAILABLE`，原节点、节点总数与时间线均未改变。另以本目录配置和独立临时 Compose 项目实测首次启动、重复启动、主节点选举、跨集合事务回滚及停止流程，并清理该测试项目容器、卷和网络。测试结论不代表现有业务数据库已迁移或正式部署完成。
