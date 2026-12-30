"""
通知服务
处理系统通知的创建、获取和管理
"""
from typing import Dict, List, Any, Optional
from datetime import datetime, timezone
from motor.motor_asyncio import AsyncIOMotorClient
from bson import ObjectId
import asyncio
import logging
import os
import smtplib
from email.message import EmailMessage

# 配置日志
logger = logging.getLogger(__name__)

# 按 UTC 存储时间的通知生产者（提醒链路）。其余生产者的 naive 时间来源
# 不明（历史 datetime.now()），不得静默按 UTC 重新解释。
_UTC_STORED_PRODUCERS = {("followup", "system:followup-reminders"), ("task", "system:training-review")}


def _stores_utc(notification: Dict[str, Any]) -> bool:
    """该通知是否来自按 UTC 存储时间的生产者。"""
    return ((notification.get("notification_type"), notification.get("sender_id"))
            in _UTC_STORED_PRODUCERS)


def _notification_time(notification: Dict[str, Any]) -> str:
    """通知时间的 ISO 表达：UTC 生产者补出时区，其余保持 naive 原样。"""
    value = notification.get("time")
    if not isinstance(value, datetime):
        return ""
    if value.tzinfo is None and _stores_utc(notification):
        return value.replace(tzinfo=timezone.utc).isoformat()
    return value.isoformat()


def _new_document(title: str, content: str, sender_id: str, sender_name: str,
                   sender_role: str, recipient_id: str, notification_type: str,
                   priority: str, related_entity_id: Optional[str],
                   related_entity_type: Optional[str], time: datetime) -> Dict[str, Any]:
    """通知文档的唯一构造点（字段结构对所有生产者一致）。"""
    return {
        "_id": ObjectId(),
        "title": title,
        "content": content,
        "sender_id": sender_id,
        "sender_name": sender_name,
        "sender_role": sender_role,
        "recipient_id": recipient_id,
        "time": time,
        "read": False,
        "notification_type": notification_type,
        "priority": priority,
        "related_entity_id": related_entity_id,
        "related_entity_type": related_entity_type
    }


def _notification_payload(notification: Dict[str, Any]) -> Dict[str, Any]:
    """前端消费的实时通知负载（与列表接口字段同构）。"""
    return {
        "id": str(notification["_id"]),
        "title": notification["title"],
        "content": notification["content"],
        "sender_id": notification["sender_id"],
        "sender_name": notification["sender_name"],
        "sender_role": notification["sender_role"],
        "time": _notification_time(notification),
        "notification_type": notification["notification_type"],
        "priority": notification["priority"],
        "related_entity_id": notification["related_entity_id"],
        "related_entity_type": notification["related_entity_type"]
    }


EVENT_PREFERENCES = {
    "message": "notifyOnMessage",
    "appointment": "notifyOnAppointment",
    "task": "notifyOnTask",
    "health_alert": "notifyOnHealthAlert",
    "followup": "notifyOnFollowUp",
}


async def _delivery_preferences(db, recipient_id):
    try:
        row = await db.user_preferences.find_one({"_id": str(recipient_id)}) or {}
        preferences = row.get("notifications")
        return preferences if isinstance(preferences, dict) else {}
    except Exception:
        logger.warning("无法读取通知投递偏好")
        return {}


_BUSINESS_INBOX_FILTER = {
    "notification_type": {"$ne": "message"},
    "related_entity_type": {"$ne": "conversation"},
}

_BUSINESS_PREVIEWS = {
    "followup": ("随访提醒", "打开查看本次随访的最新安排。"),
    "health_alert": ("健康预警", "打开查看预警详情与处置状态。"),
}


class NotificationService:
    """通知服务类"""
    
    @staticmethod
    async def get_notifications(
        db: AsyncIOMotorClient, 
        user_id: str,
        limit: int = 20,
        skip: int = 0,
        notification_type: Optional[str] = None,
        read: Optional[bool] = None,
        *,
        business_only: bool = False,
    ) -> List[Dict[str, Any]]:
        """获取用户的通知列表"""
        query = {"recipient_id": user_id}
        
        # 添加可选筛选条件
        if notification_type:
            query["notification_type"] = notification_type
        if read is not None:
            query["read"] = read
        if business_only:
            query = {"$and": [query, _BUSINESS_INBOX_FILTER]}
        
        # 查询数据库
        cursor = db.notifications.find(query)
        
        # 排序和分页
        cursor = cursor.sort("time", -1).skip(skip).limit(limit)
        
        # 转换为列表
        notifications = await cursor.to_list(length=limit)
        for notification in notifications:
            notification["id"] = str(notification["_id"])
            del notification["_id"]
            # Only this new producer has an established UTC storage contract.
            # Historical datetime.now() notifications have unknown timezone
            # provenance and must not be silently reinterpreted as UTC.
            created_at = notification.get("time")
            if (_stores_utc(notification) and isinstance(created_at, datetime)
                    and created_at.tzinfo is None):
                notification["time"] = created_at.replace(tzinfo=timezone.utc)
            if business_only:
                # The destination checks the current care relationship before showing the record.
                preview = _BUSINESS_PREVIEWS.get(notification.get("related_entity_type"))
                if preview:
                    notification["title"], notification["content"] = preview
        
        return notifications
    
    @staticmethod
    async def get_unread_count(db: AsyncIOMotorClient, user_id: str, *, business_only: bool = False) -> int:
        """获取用户未读通知数量"""
        query = {"recipient_id": user_id, "read": False}
        if business_only:
            query.update(_BUSINESS_INBOX_FILTER)
        return await db.notifications.count_documents(query)
    
    @staticmethod
    async def mark_as_read(db: AsyncIOMotorClient, notification_id: str, user_id: str) -> bool:
        """将特定通知标记为已读"""
        if not ObjectId.is_valid(notification_id):
            return False
        # Recipient ownership and mutation share one query. Opening a read
        # notification again is a successful idempotent operation.
        result = await db.notifications.update_one(
            {"_id": ObjectId(notification_id), "recipient_id": user_id},
            {"$set": {"read": True}}
        )
        return result.matched_count > 0
    
    @staticmethod
    async def mark_all_as_read(db: AsyncIOMotorClient, user_id: str) -> int:
        """将用户所有通知标记为已读"""
        result = await db.notifications.update_many(
            {"recipient_id": user_id, "read": False},
            {"$set": {"read": True}}
        )
        
        return result.modified_count
    
    @staticmethod
    async def delete_notification(db: AsyncIOMotorClient, notification_id: str, user_id: str) -> bool:
        """删除特定通知"""
        if not ObjectId.is_valid(notification_id):
            return False
        result = await db.notifications.delete_one({"_id": ObjectId(notification_id), "recipient_id": user_id})
        
        return result.deleted_count > 0
    
    @staticmethod
    async def clear_all_notifications(db: AsyncIOMotorClient, user_id: str) -> int:
        """清空用户所有通知"""
        result = await db.notifications.delete_many({"recipient_id": user_id})
        
        return result.deleted_count
    
    @staticmethod
    async def create_notification(
        db: AsyncIOMotorClient,
        title: str,
        content: str,
        sender_id: str,
        sender_name: str,
        sender_role: str,
        recipient_id: str,
        notification_type: str = "general",
        priority: str = "normal",
        related_entity_id: Optional[str] = None,
        related_entity_type: Optional[str] = None,
        *,
        time: Optional[datetime] = None,
        session: Optional[Any] = None
    ) -> str:
        """创建新通知（系统内唯一的通知生产者）

        time：通知时间戳，缺省为当前本地时间（既有生产者语义不变）。随事务
        落库的生产者必须显式传入与自身存储契约一致的时间（提醒链路传 UTC）。
        session：随调用方事务提交/回滚。为 None 时本方法负责投递（可选邮件
        + 实时推送）；随事务落库时只写库，投递由调用方在事务提交后调用
        deliver_notification，避免事务回滚后仍推出已撤销的通知。
        """
        notification = _new_document(
            title, content, sender_id, sender_name, sender_role, recipient_id,
            notification_type, priority, related_entity_id, related_entity_type,
            time or datetime.now())

        if session is None:
            result = await db.notifications.insert_one(notification)
            await NotificationService._deliver(db, notification)
        else:
            result = await db.notifications.insert_one(notification, session=session)

        return str(result.inserted_id)

    @staticmethod
    async def deliver_notification(db: AsyncIOMotorClient, notification_id: str, *, email=True) -> bool:
        """投递已落库的通知（可选邮件 + 实时推送）。

        随事务落库的通知在事务提交后调用本方法投递；通知不存在（已被删除）
        时返回 False，不抛错——投递失败不影响已落库的通知本身。
        """
        if not ObjectId.is_valid(notification_id):
            return False
        notification = await db.notifications.find_one({"_id": ObjectId(notification_id)})
        if not notification:
            return False
        await NotificationService._deliver(db, notification, email=email)
        return True

    @staticmethod
    async def _deliver(db: AsyncIOMotorClient, notification: Dict[str, Any], *, email=True) -> None:
        """始终更新未读计数。提醒渠道和类型遵守收件人的偏好。"""
        recipient_id = notification["recipient_id"]
        preferences = await _delivery_preferences(db, recipient_id)
        event_preference = EVENT_PREFERENCES.get(notification["notification_type"])
        event_enabled = preferences.get(event_preference) is not False
        show_system = event_enabled and preferences.get("enableSystem") is not False
        show_browser = event_enabled and preferences.get("enablePush") is True
        if event_enabled and email and preferences.get("enableEmail") is True:
            await _maybe_send_email(db, recipient_id, notification["title"], notification["content"])

        try:
            from app.realtime.ws_manager import resolve_connection_manager
            connection_manager = resolve_connection_manager()

            if show_system or show_browser:
                payload = _notification_payload(notification)
                payload.update(show_system=show_system, show_browser=show_browser)
                asyncio.create_task(connection_manager.send_notification(payload, recipient_id))

            # 更新未读通知计数
            unread_count = await NotificationService.get_unread_count(db, recipient_id)
            asyncio.create_task(connection_manager.send_personal_message(
                {
                    "type": "notification_count",
                    "count": unread_count
                },
                recipient_id
            ))
        except Exception as e:
            logger.warning(f"通知实时推送失败: {str(e)}")
    
    @staticmethod
    async def create_batch_notifications(
        db: AsyncIOMotorClient,
        title: str,
        content: str,
        sender_id: str,
        sender_name: str,
        sender_role: str,
        recipient_ids: List[str],
        notification_type: str = "general",
        priority: str = "normal",
        related_entity_id: Optional[str] = None,
        related_entity_type: Optional[str] = None
    ) -> List[str]:
        """批量创建通知给多个用户

        注（审计 2026-11-08）：当前代码库内无任何调用方（现存真实触发点为
        communication_service.py 的离线消息/新会话/消息撤回三处，均为单收件人）。
        本方法为真实落库+推送实现，非假数据入口，保留供未来批量场景接入。
        """
        if not recipient_ids:
            return []

        notifications = []
        notification_ids = []

        for recipient_id in recipient_ids:
            notification = _new_document(
                title, content, sender_id, sender_name, sender_role, recipient_id,
                notification_type, priority, related_entity_id, related_entity_type,
                datetime.now())
            notifications.append(notification)
            notification_ids.append(str(notification["_id"]))

        if notifications:
            await db.notifications.insert_many(notifications)

            for notification in notifications:
                await NotificationService._deliver(db, notification, email=False)

        return notification_ids


def _send_smtp(recipient: str, title: str, content: str) -> None:
    message = EmailMessage()
    message["Subject"] = title[:200]
    message["From"] = os.environ["MAIL_DEFAULT_SENDER"]
    message["To"] = recipient
    message.set_content(content[:4000])
    port = int(os.getenv("MAIL_PORT") or "465")
    use_ssl = os.getenv("MAIL_USE_SSL", "1") in {"1", "true", "True"}
    if use_ssl:
        with smtplib.SMTP_SSL(os.environ["MAIL_SERVER"], port, timeout=20) as smtp:
            smtp.login(os.environ["MAIL_USERNAME"], os.environ["MAIL_PASSWORD"])
            smtp.send_message(message)
        return
    with smtplib.SMTP(os.environ["MAIL_SERVER"], port, timeout=20) as smtp:
        if os.getenv("MAIL_USE_TLS", "0") in {"1", "true", "True"}:
            smtp.starttls()
        smtp.login(os.environ["MAIL_USERNAME"], os.environ["MAIL_PASSWORD"])
        smtp.send_message(message)


async def _maybe_send_email(db, recipient_id: str, title: str, content: str) -> None:
    """Send only when this account turned email on and local mail settings exist.

    账号层读取（T11 盘点 2026-11-14）：recipient_id 是账号身份（notifications
    的 recipient_id 即账号 ID，见 app/patients/README.md：账号身份不批量重写），
    此处 user_preferences 开关与 users.email 都是收件人账号的投递属性，不是
    患者资料读取，不走患者适配器、无患者角色过滤（医护账号同样收邮件）。
    canonical 波段 email 若随账号链接迁移，属账号域改造，与本服务无关。
    """
    if not os.getenv("MAIL_SERVER") or not os.getenv("MAIL_USERNAME") or not os.getenv("MAIL_PASSWORD"):
        return
    try:
        query = {"_id": ObjectId(recipient_id)} if ObjectId.is_valid(str(recipient_id)) else {"_id": recipient_id}
        user = await db.users.find_one(query, {"email": 1})
        address = (user or {}).get("email")
        if not address or not os.getenv("MAIL_DEFAULT_SENDER"):
            return
        await asyncio.to_thread(_send_smtp, address, title, content)
    except Exception:
        logger.warning("通知邮件没有发出")
