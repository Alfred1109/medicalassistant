"""
通信服务
处理系统内消息通信、聊天对话和多端同步
"""
from typing import Dict, List, Any, Optional, Union
from datetime import datetime
from motor.motor_asyncio import AsyncIOMotorClient
from bson import ObjectId
from pymongo.errors import DuplicateKeyError
import asyncio
import logging
import os
import uuid
import weakref
from pathlib import Path
from types import SimpleNamespace

from app.core.exceptions import AppBaseException
from app.core.utc_time import format_utc_timestamp
from app.core.patient_identity import identity_key, load_identity_groups, resolve_unique_account
from app.core.patient_access import (
    assigned_scope_ids,
    ensure_self_patient_access,
    linked_account_id,
    load_patient_doc,
    patient_domain_mode,
)
from app.db.transactions import run_transaction
from app.patients.legacy import LegacyPatientIdentityError
from app.patients.repository import ClinicalPatientRepository
from app.services.notification_service import NotificationService
from app.services.conversation_policy import (
    ConversationPolicy,
    REASON_ACCOUNT_INVALID,
    participant_ids,
)

# 配置日志
logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# 会话附件（T76）：HTTP 上传返回引用 → 消息发送时校验引用归属 → 落库后绑定。
# 附件不进 WebSocket 协议：上传经 REST（POST /api/communications/.../attachments），
# 发送消息时在既有 attachments 参数里引用（id），下载走 REST GET。
#
# 存储对齐 patient_feedback_media 的本地文件模式（服务内文件 + 元数据集合）；
# 本地存储路径配置化（COMMUNICATION_MEDIA_DIR 环境变量，缺省 backend/data/
# communication-attachments）。
# ---------------------------------------------------------------------------
COMMUNICATION_MEDIA_DIR = Path(os.getenv(
    "COMMUNICATION_MEDIA_DIR",
    str(Path(__file__).resolve().parents[2] / "data" / "communication-attachments")))
ATTACHMENTS_COLLECTION = "communication_attachments"

# 上传角色门槛：医护与患者会话参与者（admin 不参与会话沟通）
ATTACHMENT_UPLOAD_ROLES = ("doctor", "health_manager", "patient")
# 图片 ≤5MB；文件 ≤10MB；类型白名单（与 rehab_feedback 的 MEDIA_TYPES 同风格）
ATTACHMENT_IMAGE_TYPES = {
    "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif",
}
ATTACHMENT_FILE_TYPES = {
    "application/pdf": ".pdf", "text/plain": ".txt", "text/csv": ".csv",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.ms-excel": ".xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.ms-powerpoint": ".ppt",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
    "application/zip": ".zip",
    "video/mp4": ".mp4",
}
MAX_IMAGE_ATTACHMENT_BYTES = 5 * 1024 * 1024
MAX_FILE_ATTACHMENT_BYTES = 10 * 1024 * 1024


class CommunicationAttachmentError(ValueError):
    """附件域错误基类（ValueError 子类：兼容 send_message 既有 ValueError 语义）。"""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


class CommunicationAttachmentAccessError(CommunicationAttachmentError):
    """附件访问/归属错误（非参与者、引用他人附件等）。"""

    def __init__(self, message: str, status_code: int = 403):
        super().__init__(message, status_code)


class CommunicationAttachmentInvalidError(CommunicationAttachmentError):
    """附件无效（类型/大小不合法、附件不存在、已被其他消息引用等）。"""

    def __init__(self, message: str, status_code: int = 422):
        super().__init__(message, status_code)

# ---------------------------------------------------------------------------
# D2 修复（T48）：send_message 授权→落库段事务化
#
# 事务边界（真实事务，参照 device_service / db/transactions.py 的 run_transaction
# 惯例，snapshot 读 + majority 写）：
# - 事务内：ConversationPolicy.authorize 复核（同一规则对象、session 透传，
#   为事务快照的首读）→ messages.insert_one → conversations.update_one
#   （会话摘要）。授权复核与两条写入在同一原子单元：复核不通过（连接期内
#   并发停用账号 / 移出会话）即抛错整体回滚，消息与摘要都不落。
# - 事务外（有意保留）：离线通知（NotificationService.create_notification）。
#   该副作用除 notifications 落库外还承担邮件发送（外部副作用——事务回调可能
#   被驱动因瞬时冲突整体重试，外部副作用进事务会造成重复投递）与 WS 实时
#   推送，且不接受 session 参数（notification_service 属冻结面）；保持其既有
#   best-effort 语义（失败仅告警，不影响已提交的消息，与修复前一致）。事务
#   回滚时执行流根本不会到达通知，通知同样不落。
# - 残余窗口（如实记录）：MongoDB 事务为快照隔离；撤权写（users.is_active，
#   directory/records.set_account_active，非事务单语句）与消息事务无共享写
#   载体、不构成写冲突——撤权若在事务快照建立之后、提交之前落地，本次消息
#   仍会提交（快照内 is_active 仍为 True）。残余窗口上界为事务自身时长
#   （复核+两写+提交，约三次往返），远小于修复前「授权→ensure_indexes→
#   落库」的多读多写窗口；完全消除需撤权路径与消息事务共享栅栏载体
#   （fences.py AccountFenceStore），撤权入口 directory/records.py 属冻结面，
#   不在本次范围。
#
# 无事务部署取舍（架构记录「不支持事务时拒绝 vs 通信域现状」）：
# - standalone / 无事务会话的部署按现状降级为顺序写（授权仍逐帧实时查库，
#   缺陷窗口与修复前一致），不拒绝服务——消息收发是通信域基本可用性；幂等
#   唯一索引兜底与既有错误语义保持不变。
# - 事务能力探测按 client 缓存（WeakKeyDictionary）：hello 的 setName /
#   msg=mongos 形态在进程存续期不变（standalone 转副本集需重启 mongod 并
#   重建连接）；探测失败不缓存、按不支持处理（降级保可用）。
# ---------------------------------------------------------------------------

# 事务能力探测缓存：client → 是否支持多文档事务（副本集/分片）
_transaction_capable_clients: "weakref.WeakKeyDictionary[Any, bool]" = weakref.WeakKeyDictionary()


def _cache_transaction_support(client, supported: Optional[bool]) -> Optional[bool]:
    """按 client 读写探测缓存；client 不可弱引用（替身）时视为无缓存。"""
    try:
        if supported is None:
            return _transaction_capable_clients.get(client)
        _transaction_capable_clients[client] = supported
    except TypeError:
        return None
    return supported


async def _transactions_supported(db) -> bool:
    """探测 db 所属 client 是否支持多文档事务（副本集 / mongos）。"""
    client = getattr(db, "client", None)
    if client is None:
        return False
    cached = _cache_transaction_support(client, None)
    if cached is not None:
        return cached
    try:
        hello = await client.admin.command("hello")
        supported = bool(hello.get("setName")) or hello.get("msg") == "mongos"
    except Exception:
        # 探测失败（含无 admin 句柄的测试替身）：按不支持处理且不缓存，
        # 下次写入重新探测。
        return False
    _cache_transaction_support(client, supported)
    return supported

async def require_message_write_storage(db):
    """落库前声明幂等唯一索引（逐次调用，评估后保持不缓存，T48）。

    T23 曾记录本调用位于授权→落库窗口内。评估结论：维持逐次调用——
    app/db/indexes.py 的冻结契约明确「No process cache: databases/index
    state may change. History is never repaired.」，且幂等唯一索引是并发
    恰好一封的 DB 层兜底：缓存成功会静默放过中途被删除的索引，破坏该
    契约（契约测试 test_every_write_checks_database_index_before_persist
    亦逐次断言）。逐次 create_index 对已存在索引是单次 no-op 往返；
    D2 事务化后授权→落库窗口内已有事务内复核兜底，本调用不再承担
    撤权窗口的收敛职责，无需为此缓存。
    """
    from app.db.indexes import ensure_communication_indexes, CommunicationStorageUnavailable
    from app.core.exceptions import AppBaseException
    try:
        await ensure_communication_indexes(db, for_write=True)
    except CommunicationStorageUnavailable as error:
        raise AppBaseException("消息存储暂不可写，请稍后重试", status_code=503,
                               error_code="MESSAGE_STORAGE_UNAVAILABLE") from error


class CommunicationService:
    """通信服务类"""

    # 统一契约基准（WS01）：时间一律使用 UTC（datetime.utcnow，与全库其余模型一致）。
    # 历史文档中的 timestamp 为服务器本地时区（datetime.now 时代写入），不做回写；
    # 消息读取/分页/离线同步一律改按 _id（ObjectId 单调，真实插入时刻有序），
    # 彻底免疫历史时区漂移，见 get_messages / sync_offline_messages。
    @staticmethod
    def _server_seq(oid: ObjectId) -> str:
        """D7 事件信封 server_seq：ObjectId 12 字节的 24 字符小写 hex 字符串。

        复用 _id 单调游标基建（ObjectId 按生成时刻单调递增）：插入型事件
        （message）取落库文档 _id（重放稳定）；非插入型事件（read_receipt /
        delete_message）取发射时刻新生 ObjectId（同进程内单调）。跨 worker
        全序属 D11/WS04 范畴。

        编码选型（T45/D1 修复）：历史实现直接返回 ObjectId 12 字节大端整数
        （约 2^92），超出 BSON int64 上限——bus 模式下携带 server_seq 的聊天帧
        publish_event 必然抛 "MongoDB can only handle up to 8-byte ints"，
        send_chat_message 捕获后退回本进程直投，跨 worker 聊天实时分发实际
        失效且被回退掩盖。改为 24 字符 hex 字符串的理由：
        - BSON/JSON 双可编码：帧 dict 原样可存 ws_events（ws_event_bus 冻结
          契约：帧载荷按调用方传入的 dict 逐字存储），local 模式直投路径
          send_json 也无需转码；bson.binary.Binary 会被 json.dumps 拒绝，
          破坏直投路径与客户端帧形状，故弃用；
        - 无损往返：24 hex ↔ 12 字节，decode_server_seq 精确还原 ObjectId；
        - 定宽小写 hex 的字典序即数值序，单调比较语义保留；
        - 与帧内既有 id 字段（24 hex 字符串）形态一致。
        消费端经 decode_server_seq 还原。ws_events 存量帧不可能携带旧 int
        形态 server_seq（发布即 BSON 编码失败、从未入库），无迁移需求。
        """
        return oid.binary.hex()

    @staticmethod
    def decode_server_seq(value) -> Optional[ObjectId]:
        """还原 server_seq 为 ObjectId（与 _server_seq 的编码说明配对）。

        - 现行表示：24 字符 hex 字符串（_server_seq 的输出）；
        - 防御分支：int 形态（12 字节大端整数）等价还原——bus 存量帧不可能
          携带该形态（int 约 2^92 发布即失败、从未入库），此分支仅防御未来
          异构生产者，行为不变。
        非法输入返回 None（调用方按"无序号帧"处置，不抛错）。
        """
        if isinstance(value, str) and len(value) == 24:
            try:
                return ObjectId(value)
            except Exception:
                return None
        if isinstance(value, int) and not isinstance(value, bool) and 0 <= value < (1 << 96):
            return ObjectId(value.to_bytes(12, "big"))
        return None

    @staticmethod
    async def _participant_profile(db: AsyncIOMotorClient, identifier) -> Optional[Dict[str, Any]]:
        """会话对方资料读取（第一波段行为等价）。

        会话成员 ID 仍是账号身份（app/patients/README.md：会话成员/审计操作人
        继续用账号 ID，不批量重写为患者 ID），对方可能是医护或患者账号，因此
        不走 load_patient_doc 的患者角色过滤，而是复用患者适配器同源的 legacy
        身份分组读取：ObjectId/字符串双字面兼容；同键多文档与适配器一致
        fail-closed（PATIENT_IDENTITY_AMBIGUOUS），不静默挑选。
        canonical 波段改为经 patient_account_links 解析账号↔患者实体。
        """
        value = str(identifier) if identifier else ""
        if not value:
            return None
        groups = await load_identity_groups(db, [value])
        documents = groups.get(identity_key(value), [])
        if len(documents) > 1:
            raise LegacyPatientIdentityError()
        return documents[0] if documents else None

    @staticmethod
    async def get_care_contacts(db, user_id: str, user_role: str, *, session=None) -> List[Dict[str, str]]:
        """Return only the current, explicitly assigned patient/staff contacts.

        Account IDs remain the conversation identity. Patient entity IDs are
        resolved through the patient access kernel; canonical patient contacts
        require a verified, reverse-checked account link. No name matching or
        same-ID inference is used in canonical mode.
        """
        if user_role not in {"patient", "doctor", "health_manager"}:
            raise AppBaseException("当前账号不支持医患沟通", status_code=403,
                                   error_code="COMMUNICATION_ROLE_FORBIDDEN")

        actor = await resolve_unique_account(db, user_id, session=session)
        if (not actor or actor.get("role") != user_role
                or actor.get("is_active", True) is not True
                or str(actor.get("_id")) != str(user_id)):
            raise AppBaseException("当前账号不可用", status_code=403,
                                   error_code="COMMUNICATION_ACCOUNT_UNAVAILABLE")

        contacts: Dict[str, Dict[str, str]] = {}
        if user_role == "patient":
            patient_actor = SimpleNamespace(id=actor["_id"], role=user_role)
            patient_id = await ensure_self_patient_access(db, patient_actor, session=session)
            patient = await load_patient_doc(db, patient_id, session=session)
            assignments = (
                ("doctor", patient.get("practitioners") or []),
                ("health_manager", patient.get("health_managers") or []),
            )
            identifiers = [str(value) for _, values in assignments for value in values if value]
            groups = await load_identity_groups(db, identifiers, session=session)
            for role, values in assignments:
                for identifier in values:
                    if not identifier:
                        continue
                    key = identity_key(identifier)
                    documents = groups.get(key, [])
                    if len(documents) > 1:
                        raise AppBaseException("联系人账号标识存在歧义，已拒绝展示", status_code=503,
                                               error_code="COMMUNICATION_CONTACT_AMBIGUOUS")
                    if not documents:
                        continue
                    account = documents[0]
                    if (account.get("role") != role or account.get("is_active", True) is not True):
                        continue
                    account_id = str(account["_id"])
                    name = account.get("name") or account.get("email")
                    contacts[account_id] = {
                        "id": account_id,
                        "name": name.strip() if isinstance(name, str) and name.strip() else role,
                        "role": role,
                    }
        else:
            patient_ids = await assigned_scope_ids(db, user_id, user_role, session=session)
            mode = await patient_domain_mode(db, session=session)
            # domain-dispatch: 迁移完成后可删
            if mode == "canonical":
                repository = ClinicalPatientRepository(db)
                patients_by_account = {}
                for patient_id in patient_ids:
                    account_id = await linked_account_id(db, patient_id, session=session)
                    if not account_id:
                        continue
                    # resolve_self verifies source/audit/reverse account and active patient.
                    patient = await repository.resolve_self(account_id, session=session)
                    if patient and str(patient.get("patient_id")) == str(patient_id):
                        patients_by_account[str(account_id)] = str(patient_id)
            else:
                patients_by_account = {str(value): str(value) for value in patient_ids}

            account_ids = list(patients_by_account)
            groups = await load_identity_groups(db, account_ids, session=session)
            for identifier in account_ids:
                documents = groups.get(identity_key(identifier), [])
                if len(documents) > 1:
                    raise AppBaseException("患者账号标识存在歧义，已拒绝展示", status_code=503,
                                           error_code="COMMUNICATION_CONTACT_AMBIGUOUS")
                if not documents:
                    continue
                account = documents[0]
                if account.get("role") != "patient" or account.get("is_active", True) is not True:
                    continue
                account_id = str(account["_id"])
                name = account.get("name") or account.get("email")
                contacts[account_id] = {
                    "id": account_id,
                    "name": name.strip() if isinstance(name, str) and name.strip() else "patient",
                    "role": "patient",
                    "patient_id": patients_by_account[identifier],
                }

        return sorted(contacts.values(), key=lambda item: (item["name"].casefold(), item["id"]))

    @staticmethod
    async def _notify_conversation_created(db, conversation_id, sender_id, sender,
                                           recipient_id, sender_role):
        await NotificationService.create_notification(
            db=db,
            title="新会话",
            content=f"{(sender or {}).get('name', 'Unknown')} 发起了沟通会话，可以开始交流。",
            sender_id=sender_id,
            sender_name=(sender or {}).get("name", "Unknown"),
            sender_role=sender_role or (sender or {}).get("role", "unknown"),
            recipient_id=recipient_id,
            notification_type="message",
            priority="normal",
            related_entity_id=conversation_id,
            related_entity_type="conversation",
        )

    @staticmethod
    async def create_authorized_conversation(db, user_id: str, user_role: str,
                                             participant_id: str, conversation_type: str = "chat") -> Dict[str, Any]:
        """Create or reuse a conversation only between current assigned contacts.

        The actor, active identity link/assignment and insert share one Mongo
        transaction. Relationship checks write fences to the same account,
        patient and verified-link documents changed by revocation, so concurrent
        revocation aborts and retries this transaction before creation can commit.
        """
        if conversation_type != "chat":
            raise AppBaseException("当前仅支持普通沟通会话", status_code=422,
                                   error_code="COMMUNICATION_TYPE_UNSUPPORTED")
        if not isinstance(participant_id, str) or not participant_id.strip():
            raise AppBaseException("请选择有效联系人", status_code=422,
                                   error_code="COMMUNICATION_CONTACT_REQUIRED")
        participant_id = participant_id.strip()

        async def transaction(session):
            contacts = await CommunicationService.get_care_contacts(
                db, user_id, user_role, session=session)
            target = next((item for item in contacts if item["id"] == participant_id), None)
            if target is None:
                raise AppBaseException("对方不是当前授权联系人", status_code=403,
                                       error_code="COMMUNICATION_CONTACT_FORBIDDEN")

            allowed = await ConversationPolicy._authorize_patient_staff_pair(
                db, {"participant1_id": user_id, "participant2_id": participant_id},
                session=session, write_fences=True)
            if not allowed:
                raise AppBaseException("医患归属或账号关联已变化，请刷新联系人", status_code=403,
                                       error_code="COMMUNICATION_CONTACT_FORBIDDEN")

            pair_filter = {"type": conversation_type, "$or": [
                {"participant1_id": user_id, "participant2_id": participant_id},
                {"participant1_id": participant_id, "participant2_id": user_id},
            ]}
            existing = await db.conversations.find_one(pair_filter, session=session)
            if existing:
                return {"id": str(existing["_id"]), "created": False}

            now = datetime.utcnow()
            conversation = {
                "_id": ObjectId(),
                "participant1_id": user_id,
                "participant2_id": participant_id,
                "type": conversation_type,
                "status": "active",
                "created_at": now,
                "last_message_time": now,
                "last_message_preview": "",
                "metadata": {},
                "communication_scope": "patient_staff",
                "participant_roles": {user_id: user_role,
                                      participant_id: target["role"]},
            }
            await db.conversations.insert_one(conversation, session=session)
            return {"id": str(conversation["_id"]), "created": True}

        result = await run_transaction(
            db, transaction,
            error_code="COMMUNICATION_TRANSACTION_UNAVAILABLE",
            error_message="安全创建会话未能确认提交，请重试；数据库必须支持副本集事务",
        )
        if result["created"]:
            try:
                sender = await resolve_unique_account(db, user_id)
                await CommunicationService._notify_conversation_created(
                    db, result["id"], user_id, sender, participant_id, user_role)
            except Exception as error:
                logger.warning(f"新会话通知创建失败: {error}")
        return {"id": result["id"]}

    @staticmethod
    async def is_conversation_participant(
        db: AsyncIOMotorClient,
        conversation_id: str,
        user_id: str,
    ) -> bool:
        """校验 user_id 是否为会话参与者（WS 入房/入站与 HTTP 复用同一判定）。

        无效的 conversation_id / user_id 一律视为非成员，不抛异常，
        供 WebSocket 层在握手阶段安全调用。
        成员判定统一走 ConversationPolicy 的成员层（D1 兼容读两种成员形态）。
        """
        if not ObjectId.is_valid(conversation_id) or not ObjectId.is_valid(user_id):
            return False
        conversation = await db.conversations.find_one({"_id": ObjectId(conversation_id)})
        if not conversation:
            return False
        return user_id in participant_ids(conversation)

    @staticmethod
    def _format_message(message: Dict[str, Any]) -> Dict[str, Any]:
        """将 messages 集合文档格式化为对外响应（唯一真实结构：participant1/2 + read/deleted）"""
        formatted = {
            "id": str(message["_id"]),
            "conversation_id": message["conversation_id"],
            "sender_id": message["sender_id"],
            "recipient_id": message["recipient_id"],
            "content": message["content"],
            "type": message["type"],
            "timestamp": format_utc_timestamp(message["timestamp"]),
            "read": message.get("read", False),
            "deleted": message.get("deleted", False),
            "attachments": message.get("attachments", []),
            "metadata": message.get("metadata", {}),
        }
        if message.get("client_message_id"):
            formatted["client_message_id"] = message["client_message_id"]
        return formatted

    @staticmethod
    async def get_conversations(
        db: AsyncIOMotorClient,
        user_id: str,
        limit: int = 20,
        skip: int = 0,
        status: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        """获取用户的对话列表"""
        query = {
            "$or": [
                {"participant1_id": user_id},
                {"participant2_id": user_id}
            ]
        }

        if status:
            query["status"] = status

        cursor = db.conversations.find(query)
        cursor = cursor.sort("last_message_time", -1).skip(skip).limit(limit)

        conversations = await cursor.to_list(length=limit)
        for conversation in conversations:
            conversation["id"] = str(conversation["_id"])
            del conversation["_id"]
            conversation.update(await ConversationPolicy.send_capability(
                db, conversation["id"], user_id))

            # 添加未读消息数量
            if conversation["participant1_id"] == user_id:
                other_user_id = conversation["participant2_id"]
                conversation["unread_count"] = await CommunicationService.get_unread_messages_count(
                    db, conversation["id"], user_id
                )
            else:
                other_user_id = conversation["participant1_id"]
                conversation["unread_count"] = await CommunicationService.get_unread_messages_count(
                    db, conversation["id"], user_id
                )

            # 获取对话对象的基本信息（经 legacy 身份分组读取，双字面兼容）
            other_user = await CommunicationService._participant_profile(db, other_user_id)
            if other_user:
                conversation["other_user"] = {
                    "id": str(other_user["_id"]),
                    "name": other_user.get("name", "Unknown"),
                    "role": other_user.get("role", "unknown"),
                    "avatar": other_user.get("avatar", None),
                }

        return conversations

    @staticmethod
    async def get_conversation(
        db: AsyncIOMotorClient,
        conversation_id: str,
        user_id: str,
    ) -> Optional[Dict[str, Any]]:
        """获取特定对话详情"""
        # ConversationPolicy（D3，默认采纳待评审追认 2026-11-09）：
        # 出站读与入房/入站同一规则——有效账号 + 会话参与者。
        decision = await ConversationPolicy.authorize(
            db, conversation_id, user_id, layer="outbound")
        if not decision.allowed or decision.conversation is None:
            return None
        conversation = decision.conversation

        conversation["id"] = str(conversation["_id"])
        del conversation["_id"]
        conversation.update(await ConversationPolicy.send_capability(
            db, conversation["id"], user_id))

        # 获取对话参与者信息（经 legacy 身份分组读取，双字面兼容）
        participant1 = await CommunicationService._participant_profile(db, conversation["participant1_id"])
        participant2 = await CommunicationService._participant_profile(db, conversation["participant2_id"])

        if participant1:
            conversation["participant1"] = {
                "id": str(participant1["_id"]),
                "name": participant1.get("name", "Unknown"),
                "role": participant1.get("role", "unknown"),
                "avatar": participant1.get("avatar", None),
            }

        if participant2:
            conversation["participant2"] = {
                "id": str(participant2["_id"]),
                "name": participant2.get("name", "Unknown"),
                "role": participant2.get("role", "unknown"),
                "avatar": participant2.get("avatar", None),
            }

        # 添加未读消息数量
        conversation["unread_count"] = await CommunicationService.get_unread_messages_count(
            db, conversation["id"], user_id
        )

        return conversation

    @staticmethod
    async def create_conversation(
        db: AsyncIOMotorClient,
        participant1_id: str,
        participant2_id: str,
        conversation_type: str = "chat"
    ) -> str:
        """创建新对话"""
        # 检查是否已存在相同参与者的对话
        existing = await db.conversations.find_one({
            "$or": [
                {
                    "participant1_id": participant1_id,
                    "participant2_id": participant2_id
                },
                {
                    "participant1_id": participant2_id,
                    "participant2_id": participant1_id
                }
            ],
            "type": conversation_type
        })

        if existing:
            return str(existing["_id"])

        # 保存可确认的创建时角色，令后续角色变更不会使医患会话退化为
        # 普通会话。此处只添加分类证据，不改变传统 Web 端的创建权限/流程。
        from app.core.patient_identity import resolve_unique_account
        first_account = await resolve_unique_account(db, participant1_id)
        second_account = await resolve_unique_account(db, participant2_id)
        participant_roles = {}
        communication_scope = None
        if first_account and second_account:
            participant_roles = {
                str(first_account["_id"]): first_account.get("role"),
                str(second_account["_id"]): second_account.get("role"),
            }
            roles = list(participant_roles.values())
            if ("patient" in roles
                    and any(role in {"doctor", "health_manager"} for role in roles)):
                communication_scope = "patient_staff"

        # 创建新对话（时间统一 UTC）
        now = datetime.utcnow()
        conversation = {
            "_id": ObjectId(),
            "participant1_id": participant1_id,
            "participant2_id": participant2_id,
            "type": conversation_type,
            "status": "active",
            "created_at": now,
            "last_message_time": now,
            "last_message_preview": "",
            "metadata": {}
        }
        if participant_roles:
            conversation["participant_roles"] = participant_roles
        if communication_scope:
            conversation["communication_scope"] = communication_scope

        result = await db.conversations.insert_one(conversation)
        conversation_id = str(result.inserted_id)

        # 真实业务事件触发点：新会话建立 → 通知受邀参与者（participant2）。
        # 通知失败不影响会话创建（notification_service 内部已兜底 WS 推送失败）。
        try:
            # Keep notification after persistence: it also emits external WS/mail
            # effects and must not run inside the transaction callback.
            sender = await db.users.find_one({"_id": ObjectId(participant1_id)})
            await CommunicationService._notify_conversation_created(
                db, conversation_id, participant1_id, sender, participant2_id, None)
        except Exception as e:
            logger.warning(f"新会话通知创建失败: {str(e)}")

        return conversation_id

    @staticmethod
    async def get_messages(
        db: AsyncIOMotorClient,
        conversation_id: str,
        user_id: str,
        limit: int = 50,
        before_id: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        """获取对话中的消息"""
        # ConversationPolicy（D3）：出站读与入房/入站同一规则
        decision = await ConversationPolicy.authorize(
            db, conversation_id, user_id, layer="outbound")
        if not decision.allowed:
            return []

        # 构建查询
        # D6 删除语义（默认采纳待评审追认 2026-11-09）：软删除消息对双方
        # 会话内不可见（$ne True 兼容无 deleted 字段的历史文档）。
        query = {"conversation_id": conversation_id, "deleted": {"$ne": True}}
        if before_id and ObjectId.is_valid(before_id):
            # 获取指定消息之前的消息（向上加载历史消息）。
            # 分页游标用消息 _id（ObjectId 单调递增，与插入时间有序一致）做 $lt
            # 比较：新写入已统一 UTC，但历史文档 timestamp 是本地时区时代写入，
            # 按 timestamp 分页在切换交界处会排序漂移；_id 永远按真实插入时刻
            # 生成，天然免疫该漂移。前端以响应里的 id 字符串回传即可。
            query["_id"] = {"$lt": ObjectId(before_id)}

        # 获取消息（按 _id 降序取最近 limit 条）
        cursor = db.messages.find(query)
        cursor = cursor.sort("_id", -1).limit(limit)

        messages = await cursor.to_list(length=limit)
        messages.reverse()  # 将消息按时间正序排列

        # 保留读取即已读行为，并复用显式标读的授权、落库和事件路径。
        incoming_ids = [str(message["_id"]) for message in messages
                        if message.get("recipient_id") == user_id and not message.get("read", False)]
        if incoming_ids:
            await CommunicationService._mark_messages_as_read(db, conversation_id, user_id, incoming_ids)
            refreshed = {str(doc["_id"]): doc async for doc in db.messages.find(
                {"_id": {"$in": [ObjectId(mid) for mid in incoming_ids]}})}
            messages = [refreshed.get(str(message["_id"]), message) for message in messages]

        for message in messages:
            message["id"] = str(message.pop("_id"))
            message["timestamp"] = format_utc_timestamp(message["timestamp"])
            if isinstance(message.get("read_at"), datetime):
                message["read_at"] = format_utc_timestamp(message["read_at"])

        return messages

    # ------------------------------------------------------------------
    # 会话附件（T76）
    # ------------------------------------------------------------------

    @staticmethod
    def _attachment_url(attachment_id: str) -> str:
        return f"/api/communications/attachments/{attachment_id}"

    @staticmethod
    async def save_attachment(
        db: AsyncIOMotorClient,
        conversation_id: str,
        uploader: Any,
        content: bytes,
        content_type: str,
        filename: str,
    ) -> Dict[str, Any]:
        """保存会话附件（HTTP 上传入口，先传后引）。

        授权：会话参与者 + 有效账号（ConversationPolicy，与发消息同规则）+
        角色门槛（医护/患者）；校验：类型白名单 + 大小限制（图片 ≤5MB，
        文件 ≤10MB）。返回的引用含 id/url/名称/大小/类型，前端随消息的
        attachments 参数原样回传，发送时经 _resolve_attachment_refs 校验归属。
        """
        uploader_id = str(getattr(uploader, "id", "") or "")
        decision = await ConversationPolicy.authorize(
            db, conversation_id, uploader_id, layer="inbound")
        if not decision.allowed:
            raise CommunicationAttachmentAccessError(
                "发送者账号不可用" if decision.reason == REASON_ACCOUNT_INVALID
                else "当前医患管理关系不能发送附件" if decision.care_relationship
                else "用户不是对话参与者")
        if getattr(uploader, "role", None) not in ATTACHMENT_UPLOAD_ROLES:
            raise CommunicationAttachmentAccessError("当前角色不能上传会话附件")

        content_type = (content_type or "").split(";", 1)[0].strip().lower()
        if content_type in ATTACHMENT_IMAGE_TYPES:
            kind, suffix, limit = "image", ATTACHMENT_IMAGE_TYPES[content_type], MAX_IMAGE_ATTACHMENT_BYTES
        elif content_type in ATTACHMENT_FILE_TYPES:
            kind, suffix, limit = "file", ATTACHMENT_FILE_TYPES[content_type], MAX_FILE_ATTACHMENT_BYTES
        else:
            raise CommunicationAttachmentInvalidError("不支持的附件类型，请上传图片或常见文档")
        if not content or len(content) > limit:
            raise CommunicationAttachmentInvalidError(
                f"附件超出限制：图片不超过 {MAX_IMAGE_ATTACHMENT_BYTES // (1024 * 1024)}MB，"
                f"文件不超过 {MAX_FILE_ATTACHMENT_BYTES // (1024 * 1024)}MB")

        attachment_id = uuid.uuid4().hex
        COMMUNICATION_MEDIA_DIR.mkdir(parents=True, exist_ok=True)
        (COMMUNICATION_MEDIA_DIR / f"{attachment_id}{suffix}").write_bytes(content)
        name = (filename or "").replace("\\", "/").rsplit("/", 1)[-1]
        name = ("".join(char for char in name if char.isprintable()).strip() or "附件")[:120]
        row = {
            "_id": attachment_id,
            "conversation_id": conversation_id,
            "uploader_id": uploader_id,
            "kind": kind,
            "content_type": content_type,
            "name": name,
            "suffix": suffix,
            "size": len(content),
            "bound_message_id": None,
            "created_at": datetime.utcnow(),
        }
        await db[ATTACHMENTS_COLLECTION].insert_one(row)
        return {
            "id": attachment_id,
            "conversation_id": conversation_id,
            "kind": kind,
            "content_type": content_type,
            "name": name,
            "size": len(content),
            "url": CommunicationService._attachment_url(attachment_id),
        }

    @staticmethod
    async def open_attachment(
        db: AsyncIOMotorClient,
        attachment_id: str,
        user_id: str,
    ):
        """上传者可预览附件草稿，其他成员只能读取已发送的附件。"""
        if not isinstance(attachment_id, str) or len(attachment_id) != 32:
            raise CommunicationAttachmentInvalidError("附件不存在", status_code=404)
        row = await db[ATTACHMENTS_COLLECTION].find_one({"_id": attachment_id})
        if not row:
            raise CommunicationAttachmentInvalidError("附件不存在", status_code=404)
        decision = await ConversationPolicy.authorize(
            db, row["conversation_id"], str(user_id), layer="outbound")
        if not decision.allowed:
            raise CommunicationAttachmentAccessError("无权访问该附件")
        if str(row.get("uploader_id")) != str(user_id):
            # The persisted message is authoritative even if the post-send
            # bound_message_id update failed. Deleted messages expose no attachment.
            published = await db.messages.find_one({
                "conversation_id": row["conversation_id"],
                "sender_id": row["uploader_id"],
                "deleted": {"$ne": True},
                "attachments.id": attachment_id,
            }, {"_id": 1})
            if not published:
                raise CommunicationAttachmentInvalidError("附件不存在", status_code=404)
        path = COMMUNICATION_MEDIA_DIR / f"{attachment_id}{row.get('suffix') or ''}"
        if not path.is_file():
            raise CommunicationAttachmentInvalidError("附件文件不存在", status_code=404)
        return path, row["content_type"], row.get("name") or "附件"

    @staticmethod
    async def _resolve_attachment_refs(
        db: AsyncIOMotorClient,
        conversation_id: str,
        sender_id: str,
        attachments: List[Any],
        client_message_id: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """消息发送前的附件引用校验与富化（T76）。

        归属规则：只能引用本人上传、且属于当前会话的附件；已被其他消息
        绑定的附件拒绝（幂等重放窗口放行——同一 client_message_id 的重复
        投递命中 DB 唯一索引返回既有消息，附件绑定随首投生效）。富化后的
        引用（id/kind/content_type/name/size/url）随消息落库，读取端据此渲染。
        """
        resolved: List[Dict[str, Any]] = []
        for entry in attachments or []:
            attachment_id = None
            if isinstance(entry, dict):
                attachment_id = entry.get("id") or entry.get("attachment_id")
            attachment_id = str(attachment_id) if attachment_id else None
            if not attachment_id:
                raise CommunicationAttachmentInvalidError("附件引用缺少 id")
            row = await db[ATTACHMENTS_COLLECTION].find_one({"_id": attachment_id})
            if not row:
                raise CommunicationAttachmentInvalidError("附件不存在或已失效，请重新上传")
            if row.get("uploader_id") != sender_id:
                raise CommunicationAttachmentAccessError("只能引用自己上传的附件")
            if row.get("conversation_id") != conversation_id:
                raise CommunicationAttachmentAccessError("附件不属于当前会话")
            bound_message_id = row.get("bound_message_id")
            if bound_message_id:
                bound_doc = None
                if ObjectId.is_valid(str(bound_message_id)):
                    bound_doc = await db.messages.find_one({"_id": ObjectId(str(bound_message_id))})
                replay = (
                    bound_doc is not None
                    and str(bound_doc.get("conversation_id")) == conversation_id
                    and str(bound_doc.get("sender_id")) == sender_id
                    and bool(client_message_id)
                    and bound_doc.get("client_message_id") == client_message_id
                )
                if not replay:
                    raise CommunicationAttachmentInvalidError(
                        "附件已被其他消息使用，请重新上传", status_code=409)
            resolved.append({
                "id": attachment_id,
                "kind": row.get("kind") or "file",
                "content_type": row.get("content_type"),
                "name": row.get("name") or "附件",
                "size": row.get("size"),
                "url": CommunicationService._attachment_url(attachment_id),
            })
        return resolved

    @staticmethod
    async def _bind_attachments(db: AsyncIOMotorClient, attachments: List[Dict[str, Any]],
                                message_id: ObjectId) -> None:
        """提交后置 best-effort：把本次引用的附件绑定到消息 id（防重复引用）。

        仅更新仍处于未绑定状态的附件（bound_message_id=None）；失败仅告警，
        不影响已落库消息（与 WS 广播/通知的副作用语义一致）。事务回滚时
        执行流不会到达此处。
        """
        if not attachments:
            return
        try:
            await db[ATTACHMENTS_COLLECTION].update_many(
                {"_id": {"$in": [a["id"] for a in attachments]}, "bound_message_id": None},
                {"$set": {"bound_message_id": str(message_id)}})
        except Exception as e:  # noqa: BLE001 — best-effort 副作用
            logger.warning(f"附件绑定消息失败: {e}")

    @staticmethod
    async def send_message(
        db: AsyncIOMotorClient,
        conversation_id: str,
        sender_id: str,
        content: str,
        message_type: str = "text",
        attachments: Optional[List[Dict[str, Any]]] = None,
        metadata: Optional[Dict[str, Any]] = None,
        client_message_id: Optional[str] = None
    ) -> Dict[str, Any]:
        """发送新消息。

        client_message_id 为可选幂等键（WS01/WS03）：HTTP 与 WS 入站共用。
        同一发送者在同一会话内重复投递同一 client_message_id 时，直接返回
        既有消息（不重复落库、不重复广播）。快路径为应用层先查后插；并发
        窗口内的重复投递由 DB 层 (conversation_id, sender_id, client_message_id)
        partial unique 索引（见 app/db/indexes.py）以 DuplicateKeyError 拦截，
        捕获后重查返回既有消息，语义与快路径一致（不重复产生副作用）。
        事务路径内撞唯一索引同样收敛为重查返回既有消息（见
        _send_message_transaction），幂等兜底不被事务化破坏。

        D2 事务化（T48）：逐帧授权通过后，事务内再以同一规则做授权复核 +
        消息插入 + 会话摘要更新（原子提交，见模块级事务边界注释）；无事务
        部署按现状降级为顺序写。
        """
        # ConversationPolicy（D3，默认采纳待评审追认 2026-11-09）：
        # HTTP/WS 入站共用同一校验语义——有效账号 + 会话参与者。
        # 账号停用（连接期内撤权）与非成员均拒绝；WS 层把 ValueError
        # 统一映射为 NOT_CONVERSATION_PARTICIPANT + 4403 断连。
        decision = await ConversationPolicy.authorize(
            db, conversation_id, sender_id, layer="inbound")
        if not decision.allowed or decision.conversation is None:
            if decision.reason == REASON_ACCOUNT_INVALID:
                raise ValueError("发送者账号不可用")
            raise ValueError("用户不是对话参与者")
        conversation = decision.conversation

        await require_message_write_storage(db)

        # 幂等去重：重复投递返回既有消息
        if client_message_id:
            existing = await db.messages.find_one({
                "conversation_id": conversation_id,
                "sender_id": sender_id,
                "client_message_id": client_message_id,
            })
            if existing:
                return CommunicationService._format_message(existing)

        # 附件引用校验（T76）：只能引用本人上传且属于当前会话的附件；
        # 校验通过后以富化引用（含 url/名称/大小）替换入参落库。
        if attachments:
            attachments = await CommunicationService._resolve_attachment_refs(
                db, conversation_id, sender_id, attachments, client_message_id)

        # 确定接收者ID（D1 兼容读：participants 数组形态取另一成员；
        # 现行写入仍为双人单聊形态，群聊写入未启用，迁移属 WS01-c）
        other_members = [member for member in participant_ids(conversation) if member != sender_id]
        recipient_id = other_members[0] if other_members else None

        # 创建消息（时间统一 UTC）
        now = datetime.utcnow()
        message = {
            "_id": ObjectId(),
            "conversation_id": conversation_id,
            "sender_id": sender_id,
            "recipient_id": recipient_id,
            "content": content,
            "type": message_type,
            "timestamp": now,
            "read": False,
            "deleted": False,
            "attachments": attachments or [],
            "metadata": metadata or {}
        }
        if client_message_id:
            message["client_message_id"] = client_message_id

        if await _transactions_supported(db):
            # 事务路径：授权复核 + 插入 + 摘要原子提交；并发窗口撞唯一索引
            # 时返回既有消息（幂等回放），不再走下方落库后置段。
            replay = await CommunicationService._send_message_transaction(
                db, conversation_id, sender_id, message)
            if replay is not None:
                return replay
        else:
            if decision.care_relationship:
                raise AppBaseException(
                    "医患消息写入需要可用的 MongoDB 副本集事务", status_code=503,
                    error_code="COMMUNICATION_TRANSACTION_UNAVAILABLE")
            # 降级路径（standalone / 无事务替身）：修复前现状顺序写。
            # 取舍见模块级注释——授权已逐帧实时查库，索引幂等兜底不变。
            # DuplicateKeyError：并发投递通过了先查后插的检查窗口，被唯一索引
            # 兜底拦截——重查返回既有消息，等价于幂等快路径（不更新会话摘要、
            # 不广播、不发通知，避免重复副作用）。
            try:
                await db.messages.insert_one(message)
            except DuplicateKeyError:
                existing = await db.messages.find_one({
                    "conversation_id": conversation_id,
                    "sender_id": sender_id,
                    "client_message_id": client_message_id,
                })
                if existing:
                    return CommunicationService._format_message(existing)
                raise

            # 更新对话最后消息信息
            await db.conversations.update_one(
                {"_id": ObjectId(conversation_id)},
                {
                    "$set": {
                        "last_message_time": now,
                        "last_message_preview": content[:50] + ("..." if len(content) > 50 else "")
                    }
                }
            )

        # 接收者以事务内复核到的会话文档为准（成员模型变更与写入同帧生效）
        recipient_id = message["recipient_id"]

        # 附件绑定（T76，提交后置 best-effort）：事务回滚时执行流不会到达此处；
        # 幂等重放路径（事务 replay / DuplicateKeyError）已在上方 return，不会重复绑定。
        await CommunicationService._bind_attachments(db, attachments, message["_id"])

        # 准备返回的消息格式（广播载荷与响应共用，携带真实服务端 id/时间戳）
        message_response = CommunicationService._format_message(message)

        # 通过WebSocket推送消息（如果有连接管理器）。
        # 本段是提交后置段（T48/D2）：事务已提交 / 降级路径已落库之后才执行，
        # 全部为 best-effort 副作用（WS 广播 + 离线通知），失败仅告警不回滚
        # 消息——与修复前语义一致。
        try:
            from app.realtime.ws_manager import resolve_connection_manager
            manager = resolve_connection_manager()

            # 向聊天室发送消息（D7：事件信封携带 server_seq，
            # 取落库文档 _id 的 hex 编码——BSON 可编码（T45/D1 修复），重放稳定）
            await manager.send_chat_message(
                {
                    "type": "message",
                    "message": message_response,
                    "server_seq": CommunicationService._server_seq(message["_id"]),
                },
                conversation_id
            )

            # 如果接收者不在线，发送通知
            active_users = manager.get_active_users_in_chat(conversation_id)
            if recipient_id not in active_users:
                # 账号层读取：发送者是审计操作人账号，仅取通知展示用的 name/role，
                # 保留直查语义（同 create_conversation）。
                sender = await db.users.find_one({"_id": ObjectId(sender_id)})

                if sender:
                    # 创建通知
                    await NotificationService.create_notification(
                        db=db,
                        title="新消息",
                        content=f"{sender.get('name', 'Unknown')} 发送了新消息: {content[:30]}...",
                        sender_id=sender_id,
                        sender_name=sender.get("name", "Unknown"),
                        sender_role=sender.get("role", "unknown"),
                        recipient_id=recipient_id,
                        notification_type="message",
                        priority="normal",
                        related_entity_id=conversation_id,
                        related_entity_type="conversation"
                    )
        except Exception as e:
            logger.warning(f"通过WebSocket推送消息失败: {str(e)}")

        return message_response

    @staticmethod
    async def _send_message_transaction(
        db: AsyncIOMotorClient,
        conversation_id: str,
        sender_id: str,
        message: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        """D2（T48）事务段：授权复核 + 消息插入 + 会话摘要（原子提交）。

        run_transaction（snapshot 读 / majority 写）回调内按序执行：
        1. ConversationPolicy.authorize 复核（session 透传，快照首读）——
           授权通过到落库之间的并发停用/移出会话在此被拒并整体回滚；
        2. messages.insert_one；
        3. conversations.update_one 会话摘要。
        回调只做 DB 写入、无外部副作用：驱动对瞬时冲突（WriteConflict）会
        整体重试回调，消息 _id/时间戳在事务外预生成、重试复用同一 _id
        （重试只发生在事务未提交的路径上，不会重复落库）。

        返回 None 表示正常落库；并发窗口内撞 (conversation_id, sender_id,
        client_message_id) 唯一索引时事务中止（DuplicateKeyError 经
        run_transaction 保留在 __cause__），此处重查返回既有消息（与幂等
        快路径同语义：不重复广播、不重复通知）。事务不可确认提交时向上抛
        AppBaseException（MESSAGE_TRANSACTION_UNAVAILABLE），由调用方按既有
        落库失败语义处置（WS 错误帧 / HTTP 503），同键重试天然幂等。
        """
        async def transaction(session):
            recheck = await ConversationPolicy.authorize(
                db, conversation_id, sender_id, layer="inbound", session=session)
            if not recheck.allowed or recheck.conversation is None:
                if recheck.reason == REASON_ACCOUNT_INVALID:
                    raise ValueError("发送者账号不可用")
                raise ValueError("用户不是对话参与者")
            other_members = [
                member for member in participant_ids(recheck.conversation)
                if member != sender_id
            ]
            message["recipient_id"] = other_members[0] if other_members else None
            await db.messages.insert_one(message, session=session)
            preview = message["content"]
            await db.conversations.update_one(
                {"_id": ObjectId(conversation_id)},
                {
                    "$set": {
                        "last_message_time": message["timestamp"],
                        "last_message_preview": preview[:50] + ("..." if len(preview) > 50 else "")
                    }
                },
                session=session)

        try:
            await run_transaction(
                db, transaction,
                error_code="MESSAGE_TRANSACTION_UNAVAILABLE",
                error_message="消息事务未能确认提交，请重试；数据库必须支持副本集事务")
            return None
        except AppBaseException as exc:
            # 并发窗口幂等兜底：另一事务已提交同键消息 → 本事务撞唯一索引中止。
            if isinstance(getattr(exc, "__cause__", None), DuplicateKeyError) \
                    and message.get("client_message_id"):
                existing = await db.messages.find_one({
                    "conversation_id": conversation_id,
                    "sender_id": sender_id,
                    "client_message_id": message["client_message_id"],
                })
                if existing:
                    return CommunicationService._format_message(existing)
            raise

    @staticmethod
    async def get_unread_messages_count(
        db: AsyncIOMotorClient,
        conversation_id: str,
        user_id: str
    ) -> int:
        """获取指定对话中用户未读消息数量"""
        count = await db.messages.count_documents({
            "conversation_id": conversation_id,
            "recipient_id": user_id,
            "read": False,
            "deleted": False
        })
        return count

    @staticmethod
    async def get_total_unread_messages_count(
        db: AsyncIOMotorClient,
        user_id: str
    ) -> int:
        """获取用户所有对话的未读消息总数"""
        count = await db.messages.count_documents({
            "recipient_id": user_id,
            "read": False,
            "deleted": False
        })
        return count

    @staticmethod
    async def _mark_messages_as_read(
        db: AsyncIOMotorClient,
        conversation_id: str,
        user_id: str,
        message_ids: Optional[List[str]] = None,
    ) -> int:
        """所有已读入口的统一授权、持久化与事件路径。"""
        # ConversationPolicy（D3）：出站写与入房/入站同一规则
        decision = await ConversationPolicy.authorize(
            db, conversation_id, user_id, layer="outbound")
        if not decision.allowed:
            raise ValueError("用户不是该会话参与者")
        unread_filter = {
            "conversation_id": conversation_id,
            "recipient_id": user_id,
            "read": False,
        }
        if message_ids is not None:
            unread_filter["_id"] = {"$in": [ObjectId(mid) for mid in message_ids]}
        marked_ids = [doc["_id"] async for doc in db.messages.find(unread_filter)]
        if not marked_ids:
            return 0
        now = datetime.utcnow()
        result = await db.messages.update_many(
            {**unread_filter, "_id": {"$in": marked_ids}},
            {"$set": {"read": True, "read_at": now}},
        )
        if result.modified_count == 0:
            return 0
        # 精确取回本次写入，排除被并发请求先标读的文档。
        persisted_ids = [str(doc["_id"]) async for doc in db.messages.find({
            "_id": {"$in": marked_ids}, "read": True, "read_at": now,
        })]
        if persisted_ids:
            try:
                from app.realtime.ws_manager import resolve_connection_manager
                await resolve_connection_manager().send_chat_message({
                    "type": "read_receipt",
                    "conversation_id": conversation_id,
                    "reader_id": user_id,
                    "message_ids": persisted_ids,
                    "read_at": format_utc_timestamp(now),
                    # D7：非插入型事件用发射时刻新生 ObjectId 的 hex 编码
                    "server_seq": CommunicationService._server_seq(ObjectId()),
                }, conversation_id)
            except Exception as e:
                logger.warning(f"推送已读状态失败: {str(e)}")
        return result.modified_count

    @staticmethod
    async def mark_message_as_read(db: AsyncIOMotorClient, message_id: str, user_id: str) -> bool:
        """接收者且仍为会话成员才能标读；重试保留首次已读时间。"""
        if not ObjectId.is_valid(message_id):
            return False
        message = await db.messages.find_one({"_id": ObjectId(message_id), "recipient_id": user_id})
        if not message:
            return False
        await CommunicationService._mark_messages_as_read(
            db, message["conversation_id"], user_id, [message_id])
        return True

    @staticmethod
    async def mark_conversation_as_read(db: AsyncIOMotorClient, conversation_id: str, user_id: str) -> int:
        """标记会话中发给当前成员的未读消息；返回实际修改数量。"""
        return await CommunicationService._mark_messages_as_read(db, conversation_id, user_id)

    @staticmethod
    async def delete_message(
        db: AsyncIOMotorClient,
        message_id: str,
        user_id: str
    ) -> bool:
        """删除消息（D6 冻结语义：软删除，默认采纳待评审追认 2026-11-09）。

        会话任一参与者均可软删除（发送者撤回 / 接收者删除）：
        - 双方会话内不可见：get_messages / sync_offline_messages 过滤已删文档；
        - 不硬删：文档原样保留 content 等原始字段，附 deleted / deleted_at /
          deleted_by 审计字段，原文按 id 引用仍可解析（引用完整性不破坏）。
        """
        if not ObjectId.is_valid(message_id):
            return False
        message = await db.messages.find_one({
            "_id": ObjectId(message_id),
            "deleted": {"$ne": True},  # 已删除消息不可重复删除
        })

        if not message:
            return False

        # ConversationPolicy（D3）：删除是入站写，须为有效账号 + 会话参与者
        decision = await ConversationPolicy.authorize(
            db, message["conversation_id"], user_id, layer="inbound")
        if not decision.allowed:
            return False

        result = await db.messages.update_one(
            {"_id": ObjectId(message_id), "deleted": {"$ne": True}},
            {"$set": {
                "deleted": True,
                "deleted_at": datetime.utcnow(),
                "deleted_by": user_id,
            }}
        )

        # 通过WebSocket推送消息删除通知（D7：信封携带 server_seq）
        if result.modified_count > 0:
            try:
                from app.realtime.ws_manager import resolve_connection_manager
                manager = resolve_connection_manager()

                # 发送消息删除通知
                await manager.send_chat_message(
                    {
                        "type": "delete_message",
                        "message_id": message_id,
                        "user_id": user_id,
                        "server_seq": CommunicationService._server_seq(ObjectId()),
                    },
                    message["conversation_id"]
                )
            except Exception as e:
                logger.warning(f"推送消息删除通知失败: {str(e)}")

        # 真实业务事件触发点：消息撤回（软删除）→ 通知对话另一方。
        # 通知失败不影响删除本身。
        if result.modified_count > 0:
            try:
                conversation = await db.conversations.find_one(
                    {"_id": ObjectId(message["conversation_id"])}
                )
                if conversation:
                    other_id = (
                        conversation["participant2_id"]
                        if user_id == conversation["participant1_id"]
                        else conversation["participant1_id"]
                    )
                    # 账号层读取：撤回操作人是审计操作人账号，仅取通知展示用的
                    # name/role，保留直查语义（同 create_conversation）。
                    sender = await db.users.find_one({"_id": ObjectId(user_id)})
                    await NotificationService.create_notification(
                        db=db,
                        title="消息已撤回",
                        content=f"{(sender or {}).get('name', '对方')} 撤回了一条消息。",
                        sender_id=user_id,
                        sender_name=(sender or {}).get("name", "Unknown"),
                        sender_role=(sender or {}).get("role", "unknown"),
                        recipient_id=str(other_id),
                        notification_type="message",
                        priority="low",
                        related_entity_id=str(message["conversation_id"]),
                        related_entity_type="conversation"
                    )
            except Exception as e:
                logger.warning(f"撤回通知创建失败: {str(e)}")

        return result.modified_count > 0

    @staticmethod
    async def sync_offline_messages(
        db: AsyncIOMotorClient,
        user_id: str,
        last_sync_time: datetime
    ) -> List[Dict[str, Any]]:
        """同步用户离线期间的新消息"""
        # 查找用户参与的所有对话
        conversations = await db.conversations.find({
            "$or": [
                {"participant1_id": user_id},
                {"participant2_id": user_id}
            ]
        }).to_list(length=100)  # 限制同步的对话数量

        conversation_ids = [str(conv["_id"]) for conv in conversations]

        # 查询离线期间的新消息：与 get_messages 一致改按 _id 比较（ObjectId
        # 单调，from_datetime 把 last_sync_time 视为 UTC 生成游标），历史文档
        # timestamp 为本地时区时代写入，按 timestamp 比较会在切换交界处漂移。
        cursor_id = ObjectId.from_datetime(last_sync_time)
        # D6：软删除消息对双方不可见，离线同步同样过滤（$ne True 兼容历史文档）
        query = {
            "conversation_id": {"$in": conversation_ids},
            "recipient_id": user_id,
            "_id": {"$gt": cursor_id},
            "deleted": {"$ne": True}
        }

        cursor = db.messages.find(query).sort("_id", 1)
        offline_messages = await cursor.to_list(length=1000)  # 限制同步的消息数量

        # 格式化消息
        messages = []
        for message in offline_messages:
            messages.append({
                "id": str(message["_id"]),
                "conversation_id": message["conversation_id"],
                "sender_id": message["sender_id"],
                "recipient_id": message["recipient_id"],
                "content": message["content"],
                "type": message["type"],
                "timestamp": format_utc_timestamp(message["timestamp"]),
                "read": message["read"],
                "deleted": message["deleted"],
                "attachments": message["attachments"],
                "metadata": message["metadata"]
            })

        return messages
