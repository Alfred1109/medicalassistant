"""
通知域契约测试（WS01 盘点后续诚实化）

覆盖：
- NotificationService 落库/未读计数/已读/删除的真实语义（FakeDB 桩）
- 通知归属校验：非收件人不能已读/删除他人通知
- 通知 REST 契约（GET 列表 / unread/count / PUT read）
- 真实业务事件触发点（communication_service）：
  离线消息 → 通知；在线收件人 → 不产生通知；
  新会话建立 → 通知受邀方；消息撤回 → 通知另一方
- WS /ws/notifications 契约：连接即推真实未读数；离线消息触发实时推送
"""
import asyncio
import os
import re
import unittest
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
from bson import ObjectId
from fastapi.testclient import TestClient

from app.core.auth import get_current_user
from app.db.mongodb import get_database
from app.main import app
from app.services.communication_service import CommunicationService
from app.services.notification_service import NotificationService
from app.schemas.user import UserResponse
from app.schemas.followup import FollowUpRecordResponse
from app.core.followup_semantics import FollowUpStatus

OBJECT_ID_PATTERN = re.compile(r"^[0-9a-f]{24}$")


# ---------------------------------------------------------------------------
# 内存版 Mongo 桩（与 test_communication_contract.py 同款最小实现，此处
# 补充通知域用到的 delete_one / delete_many / insert_many）
# ---------------------------------------------------------------------------

def _field_matches(doc, key, expected):
    value = doc
    for part in key.split("."):
        if not isinstance(value, dict) or part not in value:
            value = None
            break
        value = value[part]
    if isinstance(expected, dict) and any(op.startswith("$") for op in expected):
        for op, operand in expected.items():
            if op == "$ne" and value == operand:
                return False
            if op == "$in" and value not in operand:
                return False
            if op == "$gt" and not (value is not None and value > operand):
                return False
            if op == "$gte" and not (value is not None and value >= operand):
                return False
            if op == "$lt" and not (value is not None and value < operand):
                return False
        return True
    if value == expected:
        return True
    return str(value) == str(expected)


def _matches(doc, query):
    for key, expected in query.items():
        if key == "$or":
            if not any(_matches(doc, sub) for sub in expected):
                return False
        elif key == "$and":
            if not all(_matches(doc, sub) for sub in expected):
                return False
        else:
            if not _field_matches(doc, key, expected):
                return False
    return True


class FakeCursor:
    def __init__(self, docs):
        self._docs = list(docs)

    def sort(self, field, direction):
        self._docs.sort(
            key=lambda d: d.get(field) or datetime.min,
            reverse=direction < 0,
        )
        return self

    def skip(self, n):
        self._docs = self._docs[n:]
        return self

    def limit(self, n):
        self._docs = self._docs[:n]
        return self

    async def to_list(self, length=None):
        return list(self._docs)

    def __aiter__(self):
        return self

    async def __anext__(self):
        if not self._docs:
            raise StopAsyncIteration
        return self._docs.pop(0)


class FakeCollection:
    def __init__(self):
        self.docs = []
        self.indexes = {}

    async def create_index(self, keys, **options):
        from pymongo.errors import OperationFailure
        name = options.get("name", "test-index")
        definition = (tuple(keys), dict(options))
        if name in self.indexes and self.indexes[name] != definition:
            raise OperationFailure("index options conflict", code=85)
        if options.get("unique"):
            seen = set()
            for row in self.docs:
                if options.get("partialFilterExpression") and "client_message_id" not in row:
                    continue
                value = tuple(row.get(key) for key, _ in keys)
                if value in seen:
                    raise OperationFailure("duplicate historical messages", code=11000)
                seen.add(value)
        self.indexes[name] = definition
        return name

    async def find_one(self, query, projection=None, **kwargs):
        # projection 形参对齐真实 Mongo 契约（如通知邮件路径的 {"email": 1}）；
        # 桩不做投影裁剪，断言只关心是否命中文档。
        for doc in self.docs:
            if _matches(doc, query):
                return dict(doc)
        return None

    async def insert_one(self, doc):
        from pymongo.errors import DuplicateKeyError
        stored = dict(doc)
        for keys, options in self.indexes.values():
            if not options.get("unique") or (options.get("partialFilterExpression") and "client_message_id" not in stored):
                continue
            for row in self.docs:
                if options.get("partialFilterExpression") and "client_message_id" not in row:
                    continue
                if all(row.get(key) == stored.get(key) for key, _ in keys):
                    raise DuplicateKeyError("duplicate message key")
        self.docs.append(stored)
        return SimpleNamespace(inserted_id=stored.get("_id"))

    async def insert_many(self, docs):
        for doc in docs:
            self.docs.append(dict(doc))
        return SimpleNamespace(
            inserted_ids=[doc.get("_id") for doc in docs]
        )

    async def update_one(self, query, update):
        modified = 0
        matched = 0
        for doc in self.docs:
            if _matches(doc, query):
                matched += 1
                if any(doc.get(key) != value for key, value in update.get("$set", {}).items()):
                    modified += 1
                doc.update(update.get("$set", {}))
        return SimpleNamespace(modified_count=modified, matched_count=matched)

    async def update_many(self, query, update):
        modified = 0
        for doc in self.docs:
            if _matches(doc, query):
                doc.update(update.get("$set", {}))
                modified += 1
        return SimpleNamespace(modified_count=modified)

    async def delete_one(self, query):
        before = len(self.docs)
        self.docs = [d for d in self.docs if not _matches(d, query)]
        return SimpleNamespace(deleted_count=before - len(self.docs))

    async def delete_many(self, query):
        before = len(self.docs)
        self.docs = [d for d in self.docs if not _matches(d, query)]
        return SimpleNamespace(deleted_count=before - len(self.docs))

    async def count_documents(self, query):
        return sum(1 for doc in self.docs if _matches(doc, query))

    def find(self, query, projection=None, **kwargs):
        return FakeCursor([dict(doc) for doc in self.docs if _matches(doc, query)])


class FakeDB:
    def __init__(self):
        self.conversations = FakeCollection()
        self.messages = FakeCollection()
        self.users = FakeCollection()
        self.notifications = FakeCollection()

    def __getattr__(self, name):
        collection = FakeCollection()
        setattr(self, name, collection)
        return collection

    def __getitem__(self, name):
        return self.__getattr__(name)


def make_user(name, role):
    return {"_id": ObjectId(), "name": name, "role": role, "is_active": True}


def seed_conversation(db, user_a, user_b):
    conversation_id = str(ObjectId())
    db.conversations.docs.append({
        "_id": ObjectId(conversation_id),
        "participant1_id": str(user_a["_id"]),
        "participant2_id": str(user_b["_id"]),
        "type": "chat",
        "status": "active",
        "created_at": datetime.utcnow(),
        "last_message_time": datetime.utcnow(),
        "last_message_preview": "",
        "metadata": {},
    })
    return conversation_id


def seed_message(db, conversation_id, sender, recipient, content="hello"):
    message_id = str(ObjectId())
    db.messages.docs.append({
        "_id": ObjectId(message_id),
        "conversation_id": conversation_id,
        "sender_id": str(sender["_id"]),
        "recipient_id": str(recipient["_id"]),
        "content": content,
        "type": "text",
        "timestamp": datetime.utcnow(),
        "read": False,
        "deleted": False,
        "attachments": [],
        "metadata": {},
    })
    return message_id


async def _drain_tasks():
    """让 create_notification 里 create_task 的推送协程跑完，避免悬空任务。"""
    for _ in range(3):
        await asyncio.sleep(0)


# ---------------------------------------------------------------------------
# 落库 / 未读计数 / 已读 / 删除 的真实语义
# ---------------------------------------------------------------------------

class NotificationServiceContractTests(unittest.IsolatedAsyncioTestCase):
    async def test_create_notification_persists_shape_and_returns_id(self):
        db = FakeDB()
        sender = make_user("Alice", "doctor")
        recipient = make_user("Bob", "patient")

        notification_id = await NotificationService.create_notification(
            db=db,
            title="新消息",
            content="Alice 发送了新消息: hello",
            sender_id=str(sender["_id"]),
            sender_name="Alice",
            sender_role="doctor",
            recipient_id=str(recipient["_id"]),
            notification_type="message",
            priority="normal",
            related_entity_id=str(ObjectId()),
            related_entity_type="conversation",
        )
        await _drain_tasks()

        self.assertRegex(notification_id, OBJECT_ID_PATTERN)
        self.assertEqual(len(db.notifications.docs), 1)
        doc = db.notifications.docs[0]
        self.assertEqual(doc["recipient_id"], str(recipient["_id"]))
        self.assertEqual(doc["sender_id"], str(sender["_id"]))
        self.assertEqual(doc["read"], False)  # 新通知必为未读
        self.assertEqual(doc["notification_type"], "message")
        self.assertEqual(doc["priority"], "normal")
        self.assertIsInstance(doc["time"], datetime)

    async def test_unread_count_tracks_read_state(self):
        db = FakeDB()
        bob = make_user("Bob", "patient")
        for _ in range(2):
            await NotificationService.create_notification(
                db=db, title="t", content="c",
                sender_id=str(ObjectId()), sender_name="x", sender_role="doctor",
                recipient_id=str(bob["_id"]),
            )
        await _drain_tasks()

        self.assertEqual(await NotificationService.get_unread_count(db, str(bob["_id"])), 2)

        first_id = str(db.notifications.docs[0]["_id"])
        self.assertTrue(
            await NotificationService.mark_as_read(db, first_id, str(bob["_id"]))
        )
        self.assertEqual(await NotificationService.get_unread_count(db, str(bob["_id"])), 1)

        modified = await NotificationService.mark_all_as_read(db, str(bob["_id"]))
        self.assertEqual(modified, 1)
        self.assertEqual(await NotificationService.get_unread_count(db, str(bob["_id"])), 0)

    async def test_unread_count_is_per_recipient(self):
        db = FakeDB()
        bob = make_user("Bob", "patient")
        carol = make_user("Carol", "patient")
        await NotificationService.create_notification(
            db=db, title="t", content="c",
            sender_id=str(ObjectId()), sender_name="x", sender_role="doctor",
            recipient_id=str(bob["_id"]),
        )
        await _drain_tasks()

        self.assertEqual(await NotificationService.get_unread_count(db, str(bob["_id"])), 1)
        self.assertEqual(await NotificationService.get_unread_count(db, str(carol["_id"])), 0)

    async def test_non_recipient_cannot_mark_read_or_delete(self):
        db = FakeDB()
        bob = make_user("Bob", "patient")
        mallory = make_user("Mallory", "doctor")
        notification_id = await NotificationService.create_notification(
            db=db, title="t", content="c",
            sender_id=str(ObjectId()), sender_name="x", sender_role="doctor",
            recipient_id=str(bob["_id"]),
        )
        await _drain_tasks()

        self.assertFalse(
            await NotificationService.mark_as_read(db, notification_id, str(mallory["_id"]))
        )
        self.assertFalse(
            await NotificationService.delete_notification(db, notification_id, str(mallory["_id"]))
        )
        # 通知未被修改/删除
        self.assertEqual(len(db.notifications.docs), 1)
        self.assertEqual(db.notifications.docs[0]["read"], False)
        # 收件人本人可以已读+删除
        self.assertTrue(
            await NotificationService.mark_as_read(db, notification_id, str(bob["_id"]))
        )
        self.assertTrue(
            await NotificationService.delete_notification(db, notification_id, str(bob["_id"]))
        )
        self.assertEqual(len(db.notifications.docs), 0)

    async def test_clear_all_only_clears_own_notifications(self):
        db = FakeDB()
        bob = make_user("Bob", "patient")
        carol = make_user("Carol", "patient")
        for recipient in (bob, carol):
            await NotificationService.create_notification(
                db=db, title="t", content="c",
                sender_id=str(ObjectId()), sender_name="x", sender_role="doctor",
                recipient_id=str(recipient["_id"]),
            )
        await _drain_tasks()

        deleted = await NotificationService.clear_all_notifications(db, str(bob["_id"]))
        self.assertEqual(deleted, 1)
        remaining_ids = [str(d["_id"]) for d in db.notifications.docs]
        self.assertEqual(len(remaining_ids), 1)
        self.assertEqual(
            remaining_ids[0],
            str(db.notifications.docs[0]["_id"]),
        )
        # 剩余的是 Carol 的
        self.assertEqual(db.notifications.docs[0]["recipient_id"], str(carol["_id"]))

    async def test_get_notifications_returns_json_safe_list(self):
        db = FakeDB()
        bob = make_user("Bob", "patient")
        other = make_user("Carol", "patient")
        for recipient in (bob, other):
            await NotificationService.create_notification(
                db=db, title="t", content="c",
                sender_id=str(ObjectId()), sender_name="x", sender_role="doctor",
                recipient_id=str(recipient["_id"]),
            )
        await _drain_tasks()

        result = await NotificationService.get_notifications(db, str(bob["_id"]))
        self.assertEqual(len(result), 1)
        self.assertRegex(result[0]["id"], OBJECT_ID_PATTERN)
        self.assertNotIn("_id", result[0])
        self.assertEqual(result[0]["recipient_id"], str(bob["_id"]))

        # read 筛选：全部未读时 read=True 查询应为空
        result_read = await NotificationService.get_notifications(
            db, str(bob["_id"]), read=True
        )
        self.assertEqual(result_read, [])


# ---------------------------------------------------------------------------
# 邮件投递的账号层契约（_maybe_send_email）
# ---------------------------------------------------------------------------

class NotificationDeliveryPreferenceTests(unittest.IsolatedAsyncioTestCase):
    async def test_event_and_channel_preferences_keep_inbox_and_control_alerts(self):
        db = FakeDB()
        recipient = str(ObjectId())
        preferences = {"notifyOnMessage": False, "enableSystem": False, "enablePush": True, "enableEmail": True}
        db.user_preferences.docs.append({"_id": recipient, "notifications": preferences})
        manager = SimpleNamespace(send_notification=AsyncMock(), send_personal_message=AsyncMock())

        async def notify():
            await NotificationService.create_notification(
                db, "Message", "New message", str(ObjectId()), "Test", "doctor",
                recipient, notification_type="message")
            await _drain_tasks()

        with patch("app.realtime.ws_manager.resolve_connection_manager", return_value=manager), \
                patch("app.services.notification_service._maybe_send_email", new_callable=AsyncMock) as email:
            await notify()
            email.assert_not_awaited()
            manager.send_notification.assert_not_awaited()
            manager.send_personal_message.assert_awaited_once_with({"type": "notification_count", "count": 1}, recipient)

            preferences.update(notifyOnMessage=True, enableEmail=False)
            await notify()
            payload, target = manager.send_notification.await_args.args
            self.assertEqual(target, recipient)
            self.assertEqual((payload["show_system"], payload["show_browser"]), (False, True))
            self.assertEqual(len(db.notifications.docs), 2)


class NotificationEmailContractTests(unittest.IsolatedAsyncioTestCase):
    """_maybe_send_email 是账号层读取（T11 盘点）：收件人 email 来自其账号文档，
    开关来自 user_preferences 账号偏好；不做患者角色过滤，医护账号同样投递。"""

    MAIL_ENV = {"MAIL_SERVER": "smtp.test", "MAIL_USERNAME": "u",
                "MAIL_PASSWORD": "p", "MAIL_DEFAULT_SENDER": "s"}

    async def _deliver(self, db, recipient_id):
        sent = []

        def fake_smtp(address, title, content):  # _send_smtp 经 asyncio.to_thread 同步调用
            sent.append(address)

        with patch.dict(os.environ, self.MAIL_ENV), \
                patch("app.services.notification_service._send_smtp", new=fake_smtp):
            await NotificationService.create_notification(
                db=db, title="t", content="c",
                sender_id=str(ObjectId()), sender_name="x", sender_role="doctor",
                recipient_id=recipient_id,
            )
            await _drain_tasks()
        return sent

    async def test_email_uses_recipient_account_address_without_role_filter(self):
        for role in ("patient", "doctor"):
            with self.subTest(role=role):
                db = FakeDB()
                account_id = str(ObjectId())
                db.user_preferences.docs.append(
                    {"_id": account_id, "notifications": {"enableEmail": True}})
                db.users.docs.append(
                    {"_id": ObjectId(account_id), "role": role,
                     "email": f"{role}@example.com"})
                # 他人账号在场，验证取的是收件人本人账号的 email
                db.users.docs.append(
                    {"_id": ObjectId(), "role": "patient", "email": "other@example.com"})

                self.assertEqual(await self._deliver(db, account_id),
                                 [f"{role}@example.com"])

    async def test_email_skipped_when_prefs_disabled_or_account_missing(self):
        db = FakeDB()
        account_id = str(ObjectId())
        db.user_preferences.docs.append(
            {"_id": account_id, "notifications": {"enableEmail": False}})
        db.users.docs.append(
            {"_id": ObjectId(account_id), "role": "patient", "email": "bob@example.com"})
        self.assertEqual(await self._deliver(db, account_id), [])

        # 偏好开启但账号文档缺失 → 不投递
        db2 = FakeDB()
        other_id = str(ObjectId())
        db2.user_preferences.docs.append(
            {"_id": other_id, "notifications": {"enableEmail": True}})
        self.assertEqual(await self._deliver(db2, other_id), [])


# ---------------------------------------------------------------------------
# 通知 REST 契约（/api/notifications）
# ---------------------------------------------------------------------------

class NotificationRouterContractTests(unittest.IsolatedAsyncioTestCase):
    def tearDown(self):
        app.dependency_overrides.clear()

    async def test_read_delete_and_clear_only_affect_current_recipient_for_each_role(self):
        for role in ("patient", "doctor", "health_manager", "admin"):
            db = FakeDB()
            recipient = str(ObjectId())
            own_id, other_id = ObjectId(), ObjectId()
            db.notifications.docs = [
                {"_id": own_id, "recipient_id": recipient, "read": False},
                {"_id": other_id, "recipient_id": str(ObjectId()), "read": False},
            ]
            app.dependency_overrides[get_database] = lambda: db
            actor = UserResponse(id=recipient, name="synthetic", email="actor@example.com",
                                 role=role, is_active=True, createdAt=datetime.utcnow(), updatedAt=datetime.utcnow())
            app.dependency_overrides[get_current_user] = lambda: actor
            async with httpx.AsyncClient(app=app, base_url="http://test") as client:
                for _ in range(2):
                    response = await client.put(f"/api/notifications/{own_id}/read")
                    self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual((await client.put(f"/api/notifications/{other_id}/read")).status_code, 404)
                self.assertEqual((await client.delete(f"/api/notifications/{other_id}")).status_code, 404)
                self.assertEqual((await client.put("/api/notifications/invalid/read")).status_code, 404)
                self.assertEqual((await client.delete("/api/notifications/invalid")).status_code, 404)
                cleared = await client.delete("/api/notifications/clear-all")
                self.assertEqual(cleared.status_code, 200, cleared.text)
                self.assertEqual([row["_id"] for row in db.notifications.docs], [other_id])
                self.assertFalse(db.notifications.docs[0]["read"])
                self.assertEqual((await client.delete("/api/notifications/clear-all")).status_code, 200)

    async def test_new_reminder_times_are_explicit_utc_without_reinterpreting_legacy(self):
        db = FakeDB()
        recipient = str(ObjectId())
        for kind, sender in (("followup", "system:followup-reminders"), ("message", "doctor"),
                             ("followup", "unknown-producer")):
            db.notifications.docs.append({"_id": ObjectId(), "recipient_id": recipient, "read": False,
                "time": datetime(2026, 11, 9, 0, 30), "notification_type": kind, "sender_id": sender,
                "sender_name": "synthetic", "sender_role": "system", "title": "test", "content": "test"})
        app.dependency_overrides[get_database] = lambda: db
        actor = UserResponse(id=recipient, name="synthetic", email="actor@example.com", role="patient",
                             is_active=True, createdAt=datetime.utcnow(), updatedAt=datetime.utcnow())
        app.dependency_overrides[get_current_user] = lambda: actor
        async with httpx.AsyncClient(app=app, base_url="http://test") as client:
            response = await client.get("/api/notifications/")
            self.assertEqual(response.status_code, 200)
            rows = response.json()
            self.assertTrue(rows[0]["time"].endswith(("Z", "+00:00")))
            self.assertEqual(rows[1]["time"], "2026-11-09T00:30:00")
            self.assertEqual(rows[2]["time"], "2026-11-09T00:30:00")

    async def test_list_unread_count_and_mark_read_endpoints(self):
        db = FakeDB()
        bob = make_user("Bob", "patient")
        for _ in range(2):
            await NotificationService.create_notification(
                db=db, title="t", content="c",
                sender_id=str(ObjectId()), sender_name="x", sender_role="doctor",
                recipient_id=str(bob["_id"]),
            )
        await _drain_tasks()
        app.dependency_overrides[get_database] = lambda: db

        async def fake_current_user():
            return UserResponse(id=str(bob["_id"]), name=bob["name"], email="bob@example.com",
                role=bob["role"], is_active=True, createdAt=datetime.utcnow(), updatedAt=datetime.utcnow())

        app.dependency_overrides[get_current_user] = fake_current_user
        # follow_redirects：路由为 "/notifications/"，前端实际请求 /notifications 靠 307 跟随
        async with httpx.AsyncClient(
            app=app, base_url="http://test", follow_redirects=True
        ) as client:
            listing = await client.get("/api/notifications")
            self.assertEqual(listing.status_code, 200)
            body = listing.json()
            self.assertEqual(len(body), 2)
            self.assertRegex(body[0]["id"], OBJECT_ID_PATTERN)
            self.assertEqual(body[0]["read"], False)

            count = await client.get("/api/notifications/unread/count")
            self.assertEqual(count.status_code, 200)
            self.assertEqual(count.json(), 2)

            first_id = body[0]["id"]
            marked = await client.put(f"/api/notifications/{first_id}/read")
            self.assertEqual(marked.status_code, 200)
            repeated = await client.put(f"/api/notifications/{first_id}/read")
            self.assertEqual(repeated.status_code, 200)
            self.assertEqual(
                (await client.get("/api/notifications/unread/count")).json(), 1
            )

            # 非本人通知 → 404
            stranger_doc_id = str(ObjectId())
            missing = await client.put(f"/api/notifications/{stranger_doc_id}/read")
            self.assertEqual(missing.status_code, 404)

            mark_all = await client.put("/api/notifications/read-all")
            self.assertEqual(mark_all.status_code, 200)
            self.assertEqual(
                (await client.get("/api/notifications/unread/count")).json(), 0
            )

            deleted = await client.delete(f"/api/notifications/{first_id}")
            self.assertEqual(deleted.status_code, 200)
            self.assertEqual(len(db.notifications.docs), 1)

    async def test_business_inbox_excludes_private_messages_and_shields_alert_preview(self):
        db = FakeDB()
        recipient, stranger = str(ObjectId()), str(ObjectId())
        alert_id = ObjectId()
        rows = [
            (alert_id, recipient, "health_alert", "health_alert", False),
            (ObjectId(), recipient, "followup", "followup", True),
            (ObjectId(), recipient, "message", "conversation", False),
            (ObjectId(), recipient, "general", "conversation", False),
            (ObjectId(), stranger, "followup", "followup", False),
        ]
        for identifier, owner, kind, related, read in rows:
            db.notifications.docs.append({
                "_id": identifier, "recipient_id": owner, "notification_type": kind,
                "related_entity_type": related, "related_entity_id": str(ObjectId()),
                "sender_id": "system", "sender_name": "synthetic", "sender_role": "system",
                "title": "original title", "content": "original detail", "read": read,
                "time": datetime(2026, 11, 20),
            })
        actor = UserResponse(id=recipient, name="synthetic", email="actor@example.com", role="doctor",
                             is_active=True, createdAt=datetime.utcnow(), updatedAt=datetime.utcnow())
        app.dependency_overrides[get_database] = lambda: db
        app.dependency_overrides[get_current_user] = lambda: actor
        async with httpx.AsyncClient(app=app, base_url="http://test") as client:
            default = await client.get("/api/notifications/")
            self.assertEqual(default.status_code, 200, default.text)
            self.assertEqual(len(default.json()), 4)
            self.assertEqual(default.json()[0]["content"], "original detail")
            count_path = "/api/notifications/unread/count?business_only=true"
            listing = await client.get("/api/notifications/?business_only=true")
            self.assertEqual(listing.status_code, 200, listing.text)
            self.assertEqual([item["title"] for item in listing.json()], ["健康预警", "随访提醒"])
            self.assertEqual((await client.get(count_path)).json(), 1)
            filtered = await client.get("/api/notifications/?business_only=true&type=message")
            self.assertEqual(filtered.json(), [])
            response = await client.put(f"/api/notifications/{alert_id}/read")
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual((await client.get(count_path)).json(), 0)
            self.assertEqual((await client.get("/api/notifications/unread/count")).json(), 2)


# ---------------------------------------------------------------------------
# 真实业务事件触发点（communication_service）
# ---------------------------------------------------------------------------

class UtcSerializationContractTests(unittest.TestCase):
    def test_chat_and_followup_utc_datetimes_have_explicit_designator(self):
        from app.services.communication_service import CommunicationService

        naive_utc = datetime(2026, 11, 21, 2, 3, 4)
        message = CommunicationService._format_message({
            "_id": ObjectId(), "conversation_id": str(ObjectId()),
            "sender_id": str(ObjectId()), "recipient_id": str(ObjectId()),
            "content": "hello", "type": "text", "timestamp": naive_utc,
        })
        self.assertEqual(message["timestamp"], "2026-11-21T02:03:04Z")

        followup = FollowUpRecordResponse(
            id=str(ObjectId()), patient_id=str(ObjectId()), follow_up_type="phone",
            scheduled_date=naive_utc, provider_id=str(ObjectId()), description="",
            created_by=str(ObjectId()), status=FollowUpStatus.SCHEDULED,
            created_at=naive_utc, updated_at=naive_utc,
        )
        serialized = followup.model_dump(mode="json")
        self.assertEqual(serialized["scheduled_date"], "2026-11-21T02:03:04Z")
        self.assertEqual(serialized["created_at"], "2026-11-21T02:03:04Z")

class NotificationTriggerTests(unittest.IsolatedAsyncioTestCase):
    async def test_offline_recipient_message_creates_notification(self):
        db = FakeDB()
        alice = make_user("Alice", "doctor")
        bob = make_user("Bob", "doctor")
        db.users.docs.extend([dict(alice), dict(bob)])  # 通知内容需回查发送者
        conversation_id = seed_conversation(db, alice, bob)

        await CommunicationService.send_message(
            db, conversation_id, str(alice["_id"]), "offline hello"
        )
        await _drain_tasks()

        self.assertEqual(len(db.notifications.docs), 1)
        doc = db.notifications.docs[0]
        self.assertEqual(doc["recipient_id"], str(bob["_id"]))
        self.assertEqual(doc["sender_id"], str(alice["_id"]))
        self.assertEqual(doc["notification_type"], "message")
        self.assertEqual(doc["related_entity_id"], conversation_id)
        self.assertEqual(doc["related_entity_type"], "conversation")

    async def test_online_recipient_gets_no_notification(self):
        from app.api.websockets import get_connection_manager

        db = FakeDB()
        alice = make_user("Alice", "doctor")
        bob = make_user("Bob", "doctor")
        conversation_id = seed_conversation(db, alice, bob)

        # bob "在线"（挂在聊天室里，无需真实 socket）
        # ConversationPolicy(D3)「有效账号」层查询 db.users，与 create_conversation 测试同样播种。
        db.users.docs.extend([dict(alice), dict(bob)])

        manager = get_connection_manager()
        manager.chat_rooms.setdefault(conversation_id, {})[str(bob["_id"])] = {
            "stub": None
        }
        try:
            await CommunicationService.send_message(
                db, conversation_id, str(alice["_id"]), "online hello"
            )
        finally:
            manager.chat_rooms.pop(conversation_id, None)
        await _drain_tasks()

        self.assertEqual(len(db.notifications.docs), 0)

    async def test_create_conversation_notifies_invitee_once(self):
        db = FakeDB()
        alice = make_user("Alice", "doctor")
        bob = make_user("Bob", "doctor")
        db.users.docs.extend([dict(alice), dict(bob)])

        conversation_id = await CommunicationService.create_conversation(
            db, str(alice["_id"]), str(bob["_id"])
        )
        await _drain_tasks()

        self.assertEqual(len(db.notifications.docs), 1)
        doc = db.notifications.docs[0]
        self.assertEqual(doc["recipient_id"], str(bob["_id"]))
        self.assertEqual(doc["sender_id"], str(alice["_id"]))
        self.assertEqual(doc["sender_name"], "Alice")
        self.assertEqual(doc["sender_role"], "doctor")
        self.assertEqual(doc["notification_type"], "message")
        self.assertEqual(doc["related_entity_type"], "conversation")
        self.assertEqual(doc["related_entity_id"], conversation_id)

        # 复用既有会话（幂等早退）不重复通知
        again = await CommunicationService.create_conversation(
            db, str(alice["_id"]), str(bob["_id"])
        )
        self.assertEqual(again, conversation_id)
        self.assertEqual(len(db.notifications.docs), 1)

    async def test_delete_message_notifies_other_party(self):
        db = FakeDB()
        alice = make_user("Alice", "doctor")
        bob = make_user("Bob", "doctor")
        conversation_id = seed_conversation(db, alice, bob)
        message_id = seed_message(db, conversation_id, alice, bob)
        # ConversationPolicy(D3)「有效账号」层查询 db.users，与 create_conversation 测试同样播种。
        db.users.docs.extend([dict(alice), dict(bob)])

        self.assertTrue(
            await CommunicationService.delete_message(
                db, message_id, str(alice["_id"])
            )
        )
        await _drain_tasks()

        self.assertEqual(len(db.notifications.docs), 1)
        doc = db.notifications.docs[0]
        self.assertEqual(doc["recipient_id"], str(bob["_id"]))
        self.assertEqual(doc["sender_id"], str(alice["_id"]))
        self.assertEqual(doc["title"], "消息已撤回")
        self.assertEqual(doc["related_entity_id"], conversation_id)

        # D6 冻结语义（2026-11-09）：会话任一参与者均可软删除——接收者 bob 删除，
        # 另一方 alice 收到通知。
        message_id2 = seed_message(db, conversation_id, alice, bob)
        self.assertTrue(
            await CommunicationService.delete_message(
                db, message_id2, str(bob["_id"])
            )
        )
        await _drain_tasks()
        self.assertEqual(len(db.notifications.docs), 2)
        self.assertEqual(db.notifications.docs[1]["recipient_id"], str(alice["_id"]))
        self.assertEqual(db.notifications.docs[1]["sender_id"], str(bob["_id"]))
        self.assertEqual(db.notifications.docs[1]["title"], "消息已撤回")

        # 非会话参与者删除 → 拒绝且不产生通知
        charlie = make_user("Charlie", "doctor")
        message_id3 = seed_message(db, conversation_id, alice, bob)
        self.assertFalse(
            await CommunicationService.delete_message(
                db, message_id3, str(charlie["_id"])
            )
        )
        self.assertEqual(len(db.notifications.docs), 2)


# ---------------------------------------------------------------------------
# WS 契约（/ws/notifications）
# ---------------------------------------------------------------------------

_ws_routes_registered = False


def _ensure_ws_routes():
    global _ws_routes_registered
    if not _ws_routes_registered:
        from app.api.websockets import setup_websockets
        setup_websockets(app)
        _ws_routes_registered = True


class WebSocketNotificationContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        _ensure_ws_routes()

    def setUp(self):
        self.client = TestClient(app)
        self.db = FakeDB()
        self.alice = make_user("Alice", "doctor")
        self.bob = make_user("Bob", "doctor")
        self.db.users.docs.extend([dict(self.alice), dict(self.bob)])
        self.conversation_id = seed_conversation(self.db, self.alice, self.bob)
        app.dependency_overrides[get_database] = lambda: self.db

    def tearDown(self):
        app.dependency_overrides.pop(get_database, None)

    def _connect(self, user, path):
        ws_patch = patch(
            "app.api.websockets.get_current_user_ws",
            new=AsyncMock(return_value=user),
        )
        ws_patch.start()
        session = self.client.websocket_connect(f"{path}?token=stub")

        class _Session:
            def __enter__(self):
                return session.__enter__()

            def __exit__(self, *exc):
                try:
                    return session.__exit__(*exc)
                finally:
                    ws_patch.stop()

        return _Session()

    def test_connect_pushes_real_unread_count(self):
        # bob 有 2 条未读通知
        for _ in range(2):
            self.db.notifications.docs.append({
                "_id": ObjectId(),
                "title": "t",
                "content": "c",
                "sender_id": str(self.alice["_id"]),
                "sender_name": "Alice",
                "sender_role": "doctor",
                "recipient_id": str(self.bob["_id"]),
                "time": datetime.utcnow(),
                "read": False,
                "notification_type": "message",
                "priority": "normal",
                "related_entity_id": None,
                "related_entity_type": None,
            })

        with self._connect(self.bob, "/ws/notifications") as ws:
            frame = ws.receive_json()
            self.assertEqual(frame["type"], "notification_count")
            # 首帧计数与库中真实未读数一致
            self.assertEqual(frame["count"], 2)

    def test_offline_message_pushes_notification_frame_in_realtime(self):
        with self._connect(self.bob, "/ws/notifications") as notif_ws, \
                self._connect(self.alice, f"/ws/chat/{self.conversation_id}") as chat_ws:
            # bob 在通知通道不在聊天室 → 离线，触发通知
            chat_ws.send_json({"type": "message", "content": "push me"})
            # alice 侧先收到聊天室广播
            while True:
                frame = chat_ws.receive_json()
                if frame["type"] == "message":
                    break

            # bob 先收到连接时的初始未读计数帧（此刻为 0），跳过
            initial = notif_ws.receive_json()
            self.assertEqual(initial["type"], "notification_count")

            # bob 收到实时通知帧（形状：{type:"notification", data:{...}}）
            notification_frame = notif_ws.receive_json()
            self.assertEqual(notification_frame["type"], "notification")
            data = notification_frame["data"]
            self.assertEqual(data["title"], "新消息")
            self.assertEqual(data["sender_id"], str(self.alice["_id"]))
            self.assertEqual(data["related_entity_id"], self.conversation_id)

            # 随后是刷新后的未读计数帧
            count_frame = notif_ws.receive_json()
            self.assertEqual(count_frame["type"], "notification_count")
            self.assertEqual(count_frame["count"], 1)

        # 落库验证
        self.assertEqual(len(self.db.notifications.docs), 1)
        self.assertEqual(
            self.db.notifications.docs[0]["recipient_id"], str(self.bob["_id"])
        )


if __name__ == "__main__":
    unittest.main()
