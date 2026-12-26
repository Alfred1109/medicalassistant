"""单患者跨系统闭环演练（T32）：建档→授权→关联→随访→填报→审阅→发布→反馈→撤权。

两个互补测试类，合成数据、隔离环境、可重复：

- SinglePatientClosedLoopLocalTests：纯 ASGI/测试客户端 + 内存假件，默认套件
  运行，不需要 Mongo/浏览器/真实源端。康复端全链路走真实代码；源端集成 API
  以 httpx.MockTransport 模拟（沿用 test_integration_forms_contract 的假远端），
  浏览器填报环节只覆盖康复端启动半程（launch 凭证校验）。发布/反馈域
  （T32 缺口 4）同样在本类覆盖：副本集探针、事务、聚合均在假件层注入，
  服务零改动（ClosedLoopTransactionClient.admin / FakeTransactionClient /
  ClosedLoopCollection.aggregate）。
- SinglePatientClosedLoopSourceTests：继承 test_oidc_fill_interop 的隔离双应用
  夹具（真实源端进程 + 自签 TLS + 单节点副本集 Mongo + 真实 OIDC 登录/consent），
  以 REHAB_TEST_CLOSED_LOOP=1 显式开启；无该变量时整体 skip，不占默认套件。

已知开放缺口的对应处置（docs/embed-credential-contract-gap.md「2026-11-14 复核
状态」条目）：
- 创建超时幂等对账（缺口 2）：创建路径未演练超时分支，不在本测试发明对账语义。
- 跨端撤权恢复类边界（缺口 3）：只断言已实现的拒绝语义（撤销 link/binding 后
  既有任务 confirm 拒绝、新任务创建拒绝），不演练“恢复授权后旧会话处置”。
- outbox/API04 事件推送（缺口 5）：源端确认状态为纯轮询，confirm 即轮询核实。
"""

import json
import os
import tempfile
import unittest
from contextlib import ExitStack
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urljoin, urlsplit
from uuid import uuid4
from zoneinfo import ZoneInfo

import httpx
from pydantic import SecretStr
from bson import ObjectId

from followup_transaction_fake import FakeTransactionClient
from statistics_fixture import count_groups
from tests import test_integration_forms_contract as contract
from tests import test_oidc_fill_interop as fill_base

from app.core.config import settings
from app.db.mongodb import get_database
from app.main import app
from app.services.user_service import UserService


# ---------------------------------------------------------------------------
# 内存假件：覆盖闭环用到的集合读写形状（含事务快照回滚）
# ---------------------------------------------------------------------------


def _matches(doc, query):
    """contract._doc_matches 的闭环扩展：补 $nin/$type/$or（patient_list 门控用）。

    $in/$ne/点路径语义逐字沿用 contract._doc_matches；不含已知运算符的
    dict 值维持「不约束」的原行为，保证既有闭环步骤零变化。
    """
    for key, value in query.items():
        if key == "$or":
            if not any(_matches(doc, branch) for branch in value):
                return False
            continue
        current = doc
        for part in key.split("."):
            if not isinstance(current, dict) or part not in current:
                current = None
                break
            current = current[part]
        if isinstance(value, dict):
            if "$in" in value and not (any(item in value["$in"] for item in current)
                                       if isinstance(current, list) else current in value["$in"]):
                return False
            if "$ne" in value and current == value["$ne"]:
                return False
            if "$nin" in value and current in value["$nin"]:
                return False
            if "$type" in value and (value["$type"] != "string" or not isinstance(current, str)):
                return False
            continue
        if current != value:
            return False
    return True


class _UnsupportedPipeline(Exception):
    """假件未建模的聚合管道阶段：整体回退为空结果（与旧假件行为一致）。"""


def _apply_update(doc, update):
    for key, value in (update.get("$set") or {}).items():
        target = doc
        parts = key.split(".")
        for part in parts[:-1]:
            target = target.setdefault(part, {})
        target[parts[-1]] = deepcopy(value)
    for key, value in (update.get("$inc") or {}).items():
        doc[key] = doc.get(key, 0) + value
    for key, value in (update.get("$addToSet") or {}).items():
        items = doc.setdefault(key, [])
        if value not in items:
            items.append(value)
    for key, value in (update.get("$push") or {}).items():
        doc.setdefault(key, []).append(deepcopy(value))


class ClosedLoopCursor:
    """模拟 motor find 游标：sort/skip/limit/to_list 与异步迭代。"""

    def __init__(self, docs):
        self._docs = list(docs)
        self._skip = 0
        self._limit = None

    @staticmethod
    def _sort_key(field):
        # 假值（如 position=0）不再并入「缺失」桶：既有闭环无此混排场景，
        # 新增发布/反馈步骤的数值排序依赖真实值。
        def key(doc):
            value = doc.get(field)
            return (value is None, value if value is not None else "")
        return key

    def sort(self, spec, direction=1):
        if isinstance(spec, list):
            for field, order in reversed(spec):
                self._docs.sort(key=self._sort_key(field), reverse=order < 0)
        else:
            self._docs.sort(key=self._sort_key(spec), reverse=direction < 0)
        return self

    def skip(self, n):
        self._skip = n
        return self

    def limit(self, n):
        self._limit = n
        return self

    async def to_list(self, length=None):
        end = None if self._limit is None else self._skip + self._limit
        rows = self._docs[self._skip:end]
        return list(rows if length is None else rows[:length])

    def __aiter__(self):
        end = None if self._limit is None else self._skip + self._limit
        self._iter = iter(self._docs[self._skip:end])
        return self

    async def __anext__(self):
        try:
            return next(self._iter)
        except StopIteration:
            raise StopAsyncIteration


class ClosedLoopCollection:
    """内存集合：insert/find/find_one/update_one/find_one_and_update/count。"""

    def __init__(self, collections):
        self.docs = {}
        self.indexes = {}
        self.collections = collections

    async def insert_one(self, doc, *args, **kwargs):
        doc = deepcopy(dict(doc))
        _id = doc.get("_id") or ObjectId()
        doc["_id"] = _id
        if _id in self.docs:
            from pymongo.errors import DuplicateKeyError
            raise DuplicateKeyError("duplicate key")
        self.docs[_id] = doc
        return SimpleNamespace(inserted_id=_id)

    async def find_one(self, query, *args, **kwargs):
        cursor = self.find(query, *args, **kwargs)
        if kwargs.get("sort"):
            cursor.sort(kwargs["sort"])
        rows = await cursor.to_list(1)
        return rows[0] if rows else None

    def find(self, query=None, projection=None, **kwargs):
        return ClosedLoopCursor(
            [deepcopy(d) for d in self.docs.values() if _matches(d, query or {})])

    async def insert_many(self, docs, *args, **kwargs):
        inserted_ids = []
        for doc in docs:
            result = await self.insert_one(doc, *args, **kwargs)
            inserted_ids.append(result.inserted_id)
        return SimpleNamespace(inserted_ids=inserted_ids)

    async def update_one(self, query, update, **kwargs):
        for doc in self.docs.values():
            if _matches(doc, query or {}):
                _apply_update(doc, update)
                return SimpleNamespace(modified_count=1, matched_count=1)
        return SimpleNamespace(modified_count=0, matched_count=0)

    async def find_one_and_update(self, query, update, **kwargs):
        for doc in self.docs.values():
            if _matches(doc, query or {}):
                _apply_update(doc, update)
                return deepcopy(doc)
        return None

    async def count_documents(self, query, **kwargs):
        return sum(1 for doc in self.docs.values() if _matches(doc, query or {}))

    async def delete_many(self, query, **kwargs):
        removed = [key for key, doc in self.docs.items() if _matches(doc, query or {})]
        for key in removed:
            del self.docs[key]
        return SimpleNamespace(deleted_count=len(removed))

    def aggregate(self, pipeline, **kwargs):
        """最小聚合执行器：$match/$sort/方案状态分组/$facet($skip/$limit/$count)。

        覆盖反馈列表（$facet 分页/计数）所需形状；未建模的阶段回退为空
        结果，与旧假件行为一致（quality_process_snapshot 等仍得到 {}）。
        """
        if (len(pipeline) == 2 and "$match" in pipeline[0]
                and set(pipeline[1].get("$group", {})) == {"_id", "total", "active", "completed"}):
            return ClosedLoopCursor(count_groups(pipeline, self.docs.values(), _matches, dict.get))
        try:
            rows = [deepcopy(doc) for doc in self.docs.values()]
            for stage in pipeline:
                if "$match" in stage:
                    rows = [doc for doc in rows if _matches(doc, stage["$match"])]
                elif "$sort" in stage:
                    for field, order in reversed(list(stage["$sort"].items())):
                        rows.sort(key=ClosedLoopCursor._sort_key(field), reverse=order < 0)
                elif "$facet" in stage:
                    rows = [self._facet(rows, stage["$facet"])]
                else:
                    raise _UnsupportedPipeline(stage)
            return ClosedLoopCursor(rows)
        except _UnsupportedPipeline:
            return ClosedLoopCursor([])

    def _facet(self, rows, facets):
        from app.services.rehab_feedback_snapshot import snapshot_feedback_type

        result = {}
        for name, sub_pipeline in facets.items():
            if name == "overview_days":
                expected = [{"$match": {"performed_at": {"$type": "date"}}},
                    {"$group": {"_id": {"$dateToString": {"date": "$performed_at", "format": "%Y-%m-%d",
                                                              "timezone": "Asia/Shanghai"}}, "count": {"$sum": 1}}},
                    {"$sort": {"_id": -1}}, {"$limit": 7}]
                if sub_pipeline != expected:
                    raise _UnsupportedPipeline(sub_pipeline)
                counts = {}
                for row in rows:
                    stamp = row.get("performed_at")
                    if isinstance(stamp, datetime):
                        if stamp.tzinfo is None:
                            stamp = stamp.replace(tzinfo=timezone.utc)
                        day = stamp.astimezone(ZoneInfo("Asia/Shanghai")).date().isoformat()
                        counts[day] = counts.get(day, 0) + 1
                result[name] = [{"_id": day, "count": counts[day]} for day in sorted(counts, reverse=True)[:7]]
                continue
            if name == "overview_reviews":
                # Resolve the exact frozen version and item, never the mutable
                # event type hint. Fail closed if this branch changes shape.
                stages = snapshot_feedback_type()
                pending = {"$or": [{"$eq": ["$clinical_review.status", "pending"]},
                    {"$eq": [{"$ifNull": ["$clinical_review", None]}, None]},
                    {"$eq": ["$clinical_review", {}]}]}
                group = {"$group": {"_id": None,
                    "pending": {"$sum": {"$cond": [pending, 1, 0]}},
                    "return_for_supplement": {"$sum": {"$cond": [
                        {"$eq": ["$clinical_review.status", "return_for_supplement"]}, 1, 0]}},
                    "verified": {"$sum": {"$cond": [
                        {"$eq": ["$clinical_review.status", "verified"]}, 1, 0]}}}}
                if (sub_pipeline[:len(stages)] != stages or len(sub_pipeline) != len(stages) + 2
                        or sub_pipeline[-2] != {"$match": {"_feedback_type": "exercise",
                            "execution_status": {"$in": ["completed", "partial"]}}}
                        or sub_pipeline[-1] != group):
                    raise _UnsupportedPipeline(sub_pipeline)
                counts = {"pending": 0, "return_for_supplement": 0, "verified": 0}
                versions = self.collections.get("rehab_plan_versions")
                for row in rows:
                    if row.get("execution_status") not in {"completed", "partial"}:
                        continue
                    version_id = row.get("version_id")
                    version = (versions.docs.get(ObjectId(version_id)) if versions and
                               isinstance(version_id, str) and ObjectId.is_valid(version_id) else None)
                    if not version or any((version.get("plan_id") != row.get("plan_id"),
                            version.get("patient_id") != row.get("patient_id"),
                            version.get("workflow") != "patient_publication",
                            version.get("status") not in {"published", "withdrawn"})):
                        continue
                    items = [item for item in version.get("items_snapshot", [])
                             if item.get("item_id") == row.get("prescription_item_id")]
                    if len(items) != 1 or items[0].get("intervention_type") != "exercise":
                        continue
                    review = row.get("clinical_review") or {}
                    state = review.get("status", "pending")
                    if state in counts:
                        counts[state] += 1
                result[name] = [{"_id": None, **counts}] if sum(counts.values()) else []
                continue
            items = rows
            for stage in sub_pipeline:
                if "$skip" in stage:
                    items = items[stage["$skip"]:]
                elif "$limit" in stage:
                    items = items[:stage["$limit"]]
                elif "$count" in stage:
                    items = [{"total": len(items)}] if items else []
                else:
                    raise _UnsupportedPipeline(stage)
            result[name] = items
        return result

    async def create_index(self, keys, *args, **kwargs):
        # 记录索引规格：ensure_feedback_indexes 的 index_information 复核需要。
        if isinstance(keys, str):
            keys = [(keys, 1)]
        spec = {"key": [tuple(pair) for pair in keys]}
        if kwargs.get("unique"):
            spec["unique"] = True
        for flag in ("sparse", "partialFilterExpression"):
            if kwargs.get(flag):
                spec[flag] = kwargs[flag]
        name = kwargs.get("name") or "_".join(
            f"{field}_{direction}" for field, direction in spec["key"])
        self.indexes[name] = spec
        return name

    async def index_information(self):
        return {name: dict(spec) for name, spec in self.indexes.items()}


class ClosedLoopTransactionClient(FakeTransactionClient):
    """事务假件 + 副本集探针载体：ensure_storage 的 hello/setName 探测注入点。

    hello=None（或无 setName）时探针 fail-closed，事务会话仍可用，便于在
    无 Mongo 载体下覆盖「副本集门控」两条分支。
    """

    def __init__(self, database, hello=None):
        super().__init__(database)
        self.admin = SimpleNamespace(command=AsyncMock(return_value=dict(hello or {})))


class ClosedLoopDatabase:
    """dict 载体内存库：patient_domain_state 为空 → 患者域自动 legacy。"""

    def __init__(self):
        self._collections = {}
        self.hello = {"setName": "closed_loop_rs", "logicalSessionTimeoutMinutes": 30}
        self.command = AsyncMock(return_value=self.hello)

    @property
    def client(self):
        # ClosedLoopTransactionClient 持有的是活动 dict 引用：事务期间新建的
        # 集合也会进入快照/回滚范围。
        return ClosedLoopTransactionClient(self._collections, hello=self.hello)

    def __getitem__(self, name):
        return self._collections.setdefault(name, ClosedLoopCollection(self._collections))

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        return self._collections.setdefault(name, ClosedLoopCollection(self._collections))

    async def list_collection_names(self):
        return list(self._collections)


class ClosedLoopRemote(contract.FakeRemote):
    """在 forms contract 假远端上补充 launch 端点（康复端启动半程）。"""

    def __init__(self):
        super().__init__()
        self.session_body["expires_at"] = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if request.method == "POST" and path == f"/integration/v1/fill-sessions/{contract.SESSION_UUID}/launch":
            return httpx.Response(200, json={
                "session_uuid": contract.SESSION_UUID,
                "action": f"https://form.example/integration/embed/{contract.SESSION_UUID}",
                "token": "b" * 24, "mode": "launch",
                "expires_at": (datetime.now(timezone.utc) + timedelta(minutes=5))
                    .isoformat().replace("+00:00", "Z")})
        return super().handler(request)


# ---------------------------------------------------------------------------
# 类 1：纯 ASGI/内存闭环（默认套件）
# ---------------------------------------------------------------------------


class SinglePatientClosedLoopLocalTests(unittest.IsolatedAsyncioTestCase):
    """无 Mongo/浏览器依赖的单患者闭环主链 + 撤权拒绝语义。"""

    def setUp(self):
        self.fixtures = ExitStack()
        self.addCleanup(self.fixtures.close)
        self.fixtures.enter_context(patch.dict(
            os.environ, {"FORM_PLATFORM_FILL_ENABLED": "true"}))

        async def passthrough_csrf(middleware, request, call_next):
            return await call_next(request)

        for target, kwargs in (
            ("app.integrations.identity.access.IdentityCsrfMiddleware.dispatch",
             {"new": passthrough_csrf}),
            ("app.integrations.identity.access.unified_authentication",
             {"return_value": True}),
            ("app.integrations.identity.service.OidcClient.fill_delegation",
             {"new": AsyncMock(side_effect=lambda sid, actor: contract.synthetic_delegation(actor))}),
            ("app.integrations.identity.service.FillDelegation.revalidate", {"new": AsyncMock()}),
            ("app.integrations.identity.service.FillDelegation.lock", {"new": AsyncMock()}),
        ):
            self.fixtures.enter_context(patch(target, **kwargs))

        self.operator = contract.make_operator()
        # 1) 建档：legacy 模式患者=users 文档，直接落库并授权责任医护
        self.patient_doc = contract.make_patient_doc()
        self.patient_doc["is_active"] = True
        self.database = ClosedLoopDatabase()
        self.database.users.docs[ObjectId(contract.PATIENT_ID)] = deepcopy(self.patient_doc)
        self.remote = ClosedLoopRemote()
        self.source = contract.make_remote_client(self.remote)

        async def fake_actor():
            return self.operator

        async def fake_database():
            yield self.database

        self.get_user_mock = AsyncMock(return_value=self.operator)
        lookup = patch.object(UserService, "get_user_by_id", new=self.get_user_mock)
        lookup.start()
        self.addCleanup(lookup.stop)
        # 随访路由用 get_current_user，集成路由用 get_current_active_user：
        # 两个依赖键都按同一合成操作者覆盖（沿两条既有测试的做法）。
        from app.core.auth import get_current_active_user, get_current_user
        app.dependency_overrides[get_current_active_user] = fake_actor
        app.dependency_overrides[get_current_user] = fake_actor
        app.dependency_overrides[get_database] = fake_database
        from app.integrations.forms.router import get_form_platform_client
        app.dependency_overrides[get_form_platform_client] = lambda: self.source
        app.middleware_stack = None
        self.client = httpx.AsyncClient(app=app, base_url="http://closed-loop-local")

    async def asyncTearDown(self):
        await self.client.aclose()
        app.dependency_overrides.clear()
        app.middleware_stack = None

    async def test_single_patient_closed_loop_local(self):
        db = self.database
        admin_actor = SimpleNamespace(id=str(ObjectId()), role="admin")
        followup_payload = {
            "patient_id": contract.PATIENT_ID, "provider_id": self.operator.id,
            "follow_up_type": "phone",
            "scheduled_date": (datetime.utcnow() + timedelta(days=2)).isoformat(),
            "description": "闭环演练随访节点"}

        # 步骤 1-2：legacy 建档即 users 文档 + 医护授权（practitioners 归属）
        patient = await db.users.find_one(
            {"_id": ObjectId(contract.PATIENT_ID), "role": "patient"})
        self.assertTrue(patient["is_active"])
        self.assertIn(self.operator.id, {str(x) for x in patient["practitioners"]})

        # 步骤 3：人工身份关联（verified patient link）+ 问卷表单绑定审核。
        # 走真实 service（bind_reviewed_patient/bind_form），远端为 MockTransport。
        bind_actor = SimpleNamespace(id=str(ObjectId()), role="admin")
        link = await bind_reviewed_patient(db, self.source, bind_actor,
            link_request())
        version = await form_version(self.source, 1, 4)
        binding = await bind_form(db, self.source, bind_actor, binding_request(version))
        self.assertEqual(link["status"], "verified")
        self.assertEqual(binding["status"], "active")
        link_id = (await db.external_patient_links.find_one(
            {"local_patient_id": contract.PATIENT_ID}))["_id"]

        # 步骤 4：随访节点创建（医护 → 患者授权校验经 ensure_followup_patient_access）
        node = await self.client.post("/api/health-records/followups",
                                      json=followup_payload, headers=self.auth())
        self.assertEqual(node.status_code, 200, node.text)
        self.assertEqual(node.json()["status"], "scheduled")
        self.assertEqual(node.json()["mutation_version"], 0)
        node_id = node.json()["id"]

        # 步骤 5：关联填报任务创建（已审核上下文：link verified + binding active）
        payload = contract_fill_payload(binding["id"], followup_visit_id=node_id)
        created = await self.client.post("/api/integrations/forms/fill-tasks",
                                         json=payload, headers=self.auth())
        self.assertEqual(created.status_code, 200, created.text)
        body = created.json()
        self.assertEqual(body["status"], "session_created")
        self.assertEqual(body["session"]["sessionUuid"], contract.SESSION_UUID)
        self.assertNotIn("embedToken", body)
        self.assertNotIn("token", body)
        task_id = body["id"]
        stored = await db.integration_fill_tasks.find_one({"_id": ObjectId(task_id)})
        self.assertEqual(stored["operator"]["remote_user_id"], 7)
        self.assertEqual(stored["followup_visit_id"], node_id)

        # 步骤 6（康复端启动半程）：launch 短期凭证校验；浏览器消费/填报由
        # 带门控的全链路类覆盖（MockTransport 无法模拟源端浏览器表单流）。
        launched = await self.client.post(
            f"/api/integrations/forms/fill-tasks/{task_id}/launch", headers=self.auth())
        self.assertEqual(launched.status_code, 200, launched.text)
        opening = launched.json()
        self.assertEqual(opening["mode"], "launch")
        self.assertEqual(opening["sessionUuid"], contract.SESSION_UUID)
        self.assertIn(f"/integration/embed/{contract.SESSION_UUID}", opening["action"])

        # 步骤 7（源端填报模拟）：MockTransport 无法承载浏览器填报，故按已提交
        # 语义翻转远端会话/答卷状态（等价于受试者已提交），再走康复端核实。
        self.remote.session_body["status"] = "submitted"
        self.remote.session_body["response_id"] = contract.RESPONSE_ID
        confirmed = await self.client.post(
            f"/api/integrations/forms/fill-tasks/{task_id}/confirm", headers=self.auth())
        self.assertEqual(confirmed.status_code, 200, confirmed.text)
        self.assertEqual(confirmed.json()["status"], "confirmed")
        node_now = await self.client.get(
            f"/api/health-records/followups/{node_id}", headers=self.auth())
        self.assertEqual(node_now.status_code, 200, node_now.text)
        self.assertEqual(node_now.json()["status"], "in_review")
        self.assertEqual(node_now.json()["effective_response"]["task_id"], task_id)
        # 创建联动（$addToSet fill_task_ids）已 +1，confirm 回写再 +1
        self.assertEqual(node_now.json()["mutation_version"], 2)

        # 步骤 8：随访审阅批准 → completed（唯一置 completed 路径）
        reviewed = await self.client.post(
            f"/api/health-records/followups/{node_id}/review",
            json={"expected_version": node_now.json()["mutation_version"],
                  "decision": "approved", "comment": "闭环演练审阅通过"},
            headers=self.auth())
        self.assertEqual(reviewed.status_code, 200, reviewed.text)
        self.assertEqual(reviewed.json()["status"], "completed")

        # 步骤 9（撤权演练 A）：表单绑定撤销 → 既有任务复核拒绝、新任务拒绝。
        node2 = await self.client.post("/api/health-records/followups", json=dict(
            followup_payload, description="撤权演练第二节点"), headers=self.auth())
        self.assertEqual(node2.status_code, 200, node2.text)
        task2 = await self.client.post("/api/integrations/forms/fill-tasks", json=dict(
            payload, followup_visit_id=node2.json()["id"]), headers=self.auth())
        self.assertEqual(task2.status_code, 200, task2.text)
        revoked_binding = await revoke_form_binding(
            binding["id"], binding_revoke_request(), admin_actor, db)
        self.assertEqual(revoked_binding["status"], "revoked")
        rejected = await self.client.post(
            f"/api/integrations/forms/fill-tasks/{task2.json()['id']}/confirm",
            headers=self.auth())
        self.assertEqual(rejected.status_code, 409, rejected.text)
        self.assertEqual(rejected.json()["detail"]["error"], "TASK_REVIEW_REVOKED")
        blocked = await self.client.post("/api/integrations/forms/fill-tasks",
                                         json=dict(payload, followup_visit_id=node2.json()["id"]),
                                         headers=self.auth())
        self.assertEqual(blocked.status_code, 409, blocked.text)
        self.assertEqual(blocked.json()["detail"]["error"], "REVIEWED_CONTEXT_REQUIRED")

        # 步骤 10（撤权演练 B）：患者关联撤销 → 新任务创建拒绝（跨端恢复类
        # 边界见缺口文档条目 3，不在此发明恢复语义）。
        revoked_link = await revoke_patient_link(
            str(link_id), link_revoke_request(), admin_actor, db)
        self.assertEqual(revoked_link["status"], "revoked")
        node3 = await self.client.post("/api/health-records/followups", json=dict(
            followup_payload, description="撤权演练第三节点"), headers=self.auth())
        self.assertEqual(node3.status_code, 200, node3.text)
        blocked_again = await self.client.post("/api/integrations/forms/fill-tasks", json=dict(
            payload, followup_visit_id=node3.json()["id"]), headers=self.auth())
        self.assertEqual(blocked_again.status_code, 409, blocked_again.text)
        self.assertEqual(blocked_again.json()["detail"]["error"], "REVIEWED_CONTEXT_REQUIRED")

    async def test_rehab_publication_feedback_local_closed_loop(self):
        """T32 缺口 4：发布/反馈域在无 Mongo 载体下的闭环。

        副本集探针、事务、聚合均在假件层注入（服务零改动）：探针经
        ClosedLoopTransactionClient.admin、事务经 FakeTransactionClient、
        聚合经 ClosedLoopCollection.aggregate。步骤：副本集门控负例 →
        发布草稿 → 草稿读回 → 发布版本 → 患者可见 → 媒体上传 → 反馈事件
        （幂等重放/媒体占用冲突）→ 医生聚合列表 → 撤回 → 患者不可见且
        反馈历史仍锚定已冻结版本。
        """
        db = self.database
        from app.core.exceptions import AppBaseException
        from app.schemas.rehab_feedback import PatientFeedbackCreate
        from app.services.rehab_feedback_service import RehabFeedbackService
        from app.services.rehab_publication_service import RehabPublicationService

        # 步骤 0（副本集门控负例）：hello 探针无 setName → 发布域 fail-closed
        gated = ClosedLoopDatabase()
        gated.hello = {}
        with self.assertRaises(AppBaseException) as gated_error:
            await RehabPublicationService(gated).ensure_storage()
        self.assertEqual(gated_error.exception.error_code, "REHAB_TRANSACTIONS_REQUIRED")

        # 医护账号（_authorize 的账号层载体）+ 待发布方案（含不得外泄字段）
        await db.users.insert_one(
            {"_id": ObjectId(contract.OPERATOR_ID), "role": "doctor", "is_active": True})
        plan_id = ObjectId()
        await db.rehab_plans.insert_one({"_id": plan_id, "patient_id": contract.PATIENT_ID,
            "status": "active", "content_revision": 0, "notes": "internal note",
            "metadata": {"private": "do not leak"}, "exercises": []})
        plan = str(plan_id)

        # 步骤 A：发布草稿（HTTP PUT + 事务假件快照/回滚载体 + 存储探针正例）
        saved = await self.client.put(
            f"/api/rehabilitation/publications/plans/{plan}/draft", json={
                "request_id": uuid4().hex,
                "content": {"name": "闭环康复方案", "description": "审阅后的方案内容",
                            "goal": "阶段目标", "start_date": "2026-11-20T08:00:00+08:00"},
                "items": [{"intervention_type": "exercise", "name": "闭环训练",
                           "schedule": {"sets": 2}},
                          {"intervention_type": "diet", "name": "闭环饮食",
                           "diet_fields": {"food_restrictions": ["低盐"]}}]},
            headers=self.auth())
        self.assertEqual(saved.status_code, 200, saved.text)
        draft = saved.json()["draft"]
        self.assertEqual(draft["revision"], 0)
        self.assertEqual([item["intervention_type"] for item in draft["items"]],
                         ["exercise", "diet"])
        self.assertNotIn("internal note", saved.text)

        # 步骤 B：草稿读回（读事务）→ 确认发布为不可变患者可见版本
        state = await self.client.get(
            f"/api/rehabilitation/publications/plans/{plan}/draft", headers=self.auth())
        self.assertEqual(state.status_code, 200, state.text)
        self.assertEqual(state.json()["draft"]["id"], draft["id"])
        published = await self.client.post(
            f"/api/rehabilitation/publications/plans/{plan}/publish", json={
                "request_id": uuid4().hex, "draft_id": draft["id"],
                "expected_draft_revision": draft["revision"],
                "expected_publication_id": None, "confirmed": True,
                "confirmation_note": "闭环演练发布确认"}, headers=self.auth())
        self.assertEqual(published.status_code, 200, published.text)
        shown = published.json()
        version_id = shown["version_id"]
        item_id = shown["items"][0]["item_id"]
        self.assertEqual(shown["publication_revision"], 1)
        self.assertNotIn("internal note", published.text)
        self.assertNotIn("do not leak", published.text)

        # 步骤 C：患者可见（详情 + 列表；列表门控依赖假件的 $type/$nin 匹配）
        patient = SimpleNamespace(id=contract.PATIENT_ID, role="patient")
        publication = RehabPublicationService(db)
        detail = await publication.patient_detail(plan, patient)
        self.assertEqual(detail["version_id"], version_id)
        self.assertEqual(detail["items"], shown["items"])
        listed = await publication.patient_list(patient)
        self.assertEqual(listed["total"], 1)
        self.assertEqual(listed["items"][0]["version_id"], version_id)

        # 步骤 D：媒体上传 → 反馈事件（附件领取）→ 幂等重放 → 媒体占用冲突
        feedback = RehabFeedbackService(db)
        with tempfile.TemporaryDirectory() as media_dir:
            with patch("app.services.rehab_feedback_service.MEDIA_DIR", Path(media_dir)):
                stored = await feedback.save_media(
                    plan, patient, b"closed-loop-media", "video/mp4", "闭环训练视频")
                media_id = stored["id"]
                request = PatientFeedbackCreate(
                    event_id=uuid4(), version_id=version_id,
                    prescription_item_id=item_id, execution_status="completed",
                    feelings="闭环演练的患者执行反馈",
                    performed_at=datetime.now(timezone.utc) - timedelta(minutes=1),
                    media_ids=[media_id])
                submitted = await feedback.submit(plan, request, patient)
                self.assertTrue(submitted.created)
                self.assertEqual(submitted.feedback.attachments[0].id, media_id)
                replayed = await feedback.submit(plan, request, patient)
                self.assertFalse(replayed.created)
                self.assertEqual(replayed.feedback.id, submitted.feedback.id)
                path, content_type = await feedback.open_media(plan, media_id, patient)
                self.assertEqual(content_type, "video/mp4")
                self.assertTrue(Path(path).is_file())
                with self.assertRaises(AppBaseException) as media_conflict:
                    await feedback.submit(
                        plan, request.model_copy(update={"event_id": uuid4()}), patient)
                self.assertEqual(media_conflict.exception.error_code,
                                 "REHAB_FEEDBACK_MEDIA_USED")

        # 步骤 E：医生反馈列表（聚合管道 $match/$sort/$facet 假件执行）与筛选
        doctor = SimpleNamespace(id=contract.OPERATOR_ID, role="doctor")
        seen = await feedback.list(plan, doctor)
        self.assertEqual(seen.total, 1)
        self.assertEqual(seen.overview.review_counts.pending, 1)
        self.assertEqual(sum(day.count for day in seen.overview.days), 1)
        self.assertEqual(seen.items[0].version_id, version_id)
        self.assertEqual(seen.items[0].attachments[0].id, media_id)
        self.assertEqual(
            (await feedback.list(plan, doctor, version_id=str(ObjectId()))).total, 0)

        # 步骤 F：撤回 → 患者不可见、列表清空，反馈历史仍锚定已冻结版本
        withdrawn = await self.client.post(
            f"/api/rehabilitation/publications/plans/{plan}/withdraw", json={
                "request_id": uuid4().hex, "expected_publication_id": version_id,
                "action": "withdraw", "reason": "闭环演练撤回"}, headers=self.auth())
        self.assertEqual(withdrawn.status_code, 200, withdrawn.text)
        self.assertEqual(withdrawn.json()["status"], "withdrawn")
        with self.assertRaises(AppBaseException) as hidden:
            await publication.patient_detail(plan, patient)
        self.assertEqual(hidden.exception.error_code, "REHAB_PUBLICATION_NOT_FOUND")
        self.assertEqual((await publication.patient_list(patient))["total"], 0)
        history = await feedback.list(plan, patient)
        self.assertEqual(history.total, 1)
        self.assertEqual(history.items[0].version_id, version_id)

    def auth(self):
        token = jwt_encode()
        return {"Authorization": f"Bearer {token}"}


# ---------------------------------------------------------------------------
# 类 2：隔离双应用全链路（REHAB_TEST_CLOSED_LOOP=1 显式开启）
# ---------------------------------------------------------------------------


CLOSED_LOOP_SOURCE_SCRIPT = fill_base.SCRIPT.replace(
    "db.session.add(PatientArchive(patient_id=ids['patient_a'],"
    "organization_id=ids['org'],status='active'));db.session.commit();ids['user']=uid",
    "db.session.add(PatientArchive(patient_id=ids['patient_a'],"
    "organization_id=ids['org'],status='active'));db.session.commit();ids['user']=uid\n"
    "    from app.models import User as SourceUser\n"
    "    subject_account=SourceUser(username='loop_subject',"
    "email='loop-subject@example.com',role=SourceUser.ROLE_USER,is_active=True)\n"
    "    subject_account.set_password('Synthetic-Loop-Subject-Password-42');"
    "db.session.add(subject_account);db.session.commit();ids['subject_account']=subject_account.id")

CLOSED_LOOP_SOURCE_SCRIPT = CLOSED_LOOP_SOURCE_SCRIPT.replace("server=make_server", """
@app.before_request
def synthetic_change_submission():
    action = store / 'change-submission'
    if not action.is_file():
        return
    from app.models import Response
    from app.services.record_lifecycle_service import RecordLifecycleService
    operation, response_id = action.read_text().split()
    response = db.session.get(Response, int(response_id))
    if operation == 'void':
        RecordLifecycleService.dispose_response(response, reason='Isolated closed-loop fixture')
    else:
        RecordLifecycleService.change_submission(response, action=operation,
            expected_revision=response.change_revision, reason='Isolated closed-loop fixture')
    db.session.commit()
    action.unlink()
server=make_server""")

PATIENT_SOURCE_PASSWORD = "Synthetic-Loop-Subject-Password-42"


class SinglePatientClosedLoopSourceTests(fill_base.OidcFillInterop):
    """真实源端 + 副本集 Mongo 的单患者全链路（浏览器草稿/提交/恢复）。"""

    __unittest_skip__ = os.environ.get("REHAB_TEST_CLOSED_LOOP") != "1"
    test_real_reviewed_fill_identity = None

    @classmethod
    def setUpClass(cls):
        with patch.object(fill_base, "SCRIPT", CLOSED_LOOP_SOURCE_SCRIPT):
            super().setUpClass()

    async def login_as(self, http, browser, username, password):
        """参数化的 OIDC 登录+consent（基线版本绑定在医生凭据上）。"""
        start = await http.get("/api/auth/oidc/start")
        self.assertEqual(start.status_code, 303, start.text)
        target = start.headers["location"]
        consent = await browser.get(target)
        if consent.status_code == 302:
            login_url = self.origin + consent.headers["location"]
            login = await browser.get(login_url)
            csrf = fill_base.base.Inputs(login.text).values["csrf_token"]
            self.assertEqual(
                (await browser.get(self.origin + "/auth/captcha")).status_code, 200)
            signed = await browser.post(login_url, data={
                "username": username, "password": password, "captcha": "A123",
                "csrf_token": csrf}, headers={"Referer": login_url})
            self.assertEqual(signed.status_code, 302, signed.text)
            consent = await browser.get(target)
        self.assertEqual(consent.status_code, 200, consent.text)
        allowed = await browser.post(target, data={
            "decision": "allow",
            "csrf_token": fill_base.base.Inputs(consent.text).values["csrf_token"]},
            headers={"Referer": target})
        self.assertEqual(allowed.status_code, 302, allowed.text)
        result = await http.get("/api/auth/oidc/callback?" +
                                urlsplit(allowed.headers["location"]).query)
        self.assertEqual(result.status_code, 303, result.text)
        return await http.get("/api/auth/session")

    async def test_single_patient_closed_loop_with_source_fill(self):
        with self.application() as app, \
                patch.dict(os.environ, {"FORM_PLATFORM_FILL_ENABLED": "true"}), \
                patch("app.integrations.identity.config.oidc_settings", self.config), \
                patch("app.integrations.identity.service.OidcClient", return_value=self.service):
            self.http = httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="https://rp.synthetic")
            patient_http = httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="https://rp.synthetic")
            patient_browser = httpx.AsyncClient(verify=self.context, follow_redirects=False)
            try:
                await self._run_closed_loop(patient_http, patient_browser)
            finally:
                await patient_http.aclose()
                await patient_browser.aclose()

    async def _submit_patient_intake(self, patient_id, patient_http, patient_browser, clinician_headers):
        pending = await self.login_as(patient_http, patient_browser, "loop_subject", PATIENT_SOURCE_PASSWORD)
        self.assertEqual(pending.status_code, 200, pending.text)
        await manage_binding(self.db, issuer=self.origin,
            subject=pending.json()["subject"], actor_id=str(patient_id), reviewer="closed-loop-reviewer",
            evidence_reference="review/patient-account", approved_role="patient", apply=True)
        identity = await self.login_as(patient_http, patient_browser, "loop_subject", PATIENT_SOURCE_PASSWORD)
        self.assertEqual(identity.status_code, 200, identity.text)
        self.assertEqual(identity.json()["actor_id"], str(patient_id))
        headers = {"Origin": "https://rp.synthetic", "X-CSRF-Token": patient_http.cookies.get("__Host-rehab_csrf")}
        with patch("app.clinical.workspace._report_excerpt", new=AsyncMock(return_value=(None, None))):
            report = await patient_http.post("/api/clinical/patient-reports", headers=headers,
                files={"file": ("synthetic-report.pdf", b"%PDF-1.4\n% synthetic report\n", "application/pdf")},
                data={"report_date": datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat()})
        self.assertEqual(report.status_code, 201, report.text)
        self.assertEqual(report.json()["review_status"], "pending")
        report_id = report.json()["id"]
        path = f"/api/clinical/patients/{patient_id}/intake"
        intake = await patient_http.post(path, headers=headers, json={"expected_revision": 0,
            "kidney_type": "hemodialysis", "treatment": "合成患者自报治疗情况", "access": "合成患者自报通路",
            "concerns": "记录训练感受", "goal": "按计划反馈", "report_ids": [report_id]})
        self.assertEqual(intake.status_code, 200, intake.text)
        self.assertEqual(intake.json()["status"], "pending")
        reviewed_report = await self.http.post(f"/api/clinical/reports/{report_id}/review",
            headers=clinician_headers, json={"accepted": True, "expected_version": 0, "note": "核对演练报告"})
        self.assertEqual(reviewed_report.status_code, 200, reviewed_report.text)
        reviewed_intake = await self.http.post(path + "/review", headers=clinician_headers, json={
            "expected_revision": intake.json()["revision"], "decision": "approved", "note": "核对演练入组资料"})
        self.assertEqual(reviewed_intake.status_code, 200, reviewed_intake.text)
        self.assertEqual(reviewed_intake.json()["status"], "approved")
        return headers

    async def _run_closed_loop(self, patient_http, patient_browser):
        db = self.db
        headers = {"Origin": "https://rp.synthetic"}

        # 步骤 1：康复端建档（legacy users 文档）+ 医生 OIDC 登录与人工绑定
        pending = await self.login_and_consent()
        self.assertEqual(pending.status_code, 200, pending.text)
        self.assertEqual(pending.json()["identity_state"], "pending_binding")
        actor_id = ObjectId()
        patient_id = ObjectId()
        now = datetime.utcnow()
        await db.users.insert_one({"_id": actor_id, "name": "闭环责任医生",
            "email": "loop-doctor@example.com", "role": "doctor", "is_active": True,
            "created_at": now, "updated_at": now})
        await db.users.insert_one({"_id": patient_id, "role": "patient",
            "is_active": True, "name": "演示患者 A", "email": "loop-patient@example.com",
            "practitioners": [str(actor_id)], "created_at": now, "updated_at": now})
        await manage_binding(db, issuer=self.origin, subject=pending.json()["subject"],
            actor_id=str(actor_id), reviewer="closed-loop-reviewer",
            evidence_reference="review/doctor-account", approved_role="doctor", apply=True)
        identity = await self.login_and_consent()
        self.assertEqual(identity.status_code, 200, identity.text)
        self.assertEqual(identity.json()["actor_id"], str(actor_id))
        headers["X-CSRF-Token"] = self.http.cookies.get("__Host-rehab_csrf")
        medical_record = await self.http.post("/api/health-records", headers=headers, json={
            "patient_id": str(patient_id), "created_by": str(actor_id), "record_type": "medical_record",
            "title": "演示患者 A 入组病历", "content": "合成病例的主诉、病史与评估资料。"})
        self.assertEqual(medical_record.status_code, 200, medical_record.text)
        self.assertEqual(medical_record.json()["patient_id"], str(patient_id))
        patient_headers = await self._submit_patient_intake(patient_id, patient_http, patient_browser, headers)
        source = fill_source_client(self)
        # 与基线 fill interop 相同：隔离源客户端经依赖覆盖注入（本地无部署配置）
        from app.integrations.forms.router import get_form_platform_client
        app.dependency_overrides[get_form_platform_client] = lambda: source

        # 步骤 2：人工身份关联（verified）+ 表单绑定审核
        bind_actor = SimpleNamespace(id=str(actor_id), role="admin")
        await bind_reviewed_patient(db, source, bind_actor, link_request(
            local_patient_id=str(patient_id), project_id=self.ids["project"],
            center_id=self.ids["center"], subject_id=self.ids["subject"]))
        version = await form_version(source, self.ids["project"], self.ids["questionnaire"])
        binding = await bind_form(db, source, bind_actor, binding_request(
            version, project_id=self.ids["project"], form_id=self.ids["questionnaire"]))
        link_id = (await db.external_patient_links.find_one(
            {"local_patient_id": str(patient_id)}))["_id"]

        # 步骤 3：随访节点创建
        followup_payload = {"patient_id": str(patient_id), "provider_id": str(actor_id),
            "follow_up_type": "phone",
            "scheduled_date": (datetime.utcnow() + timedelta(days=2)).isoformat(),
            "description": "闭环演练随访节点"}
        node = await self.http.post("/api/health-records/followups",
                                    json=followup_payload, headers=headers)
        self.assertEqual(node.status_code, 200, node.text)
        self.assertEqual(node.json()["status"], "scheduled")
        node_id = node.json()["id"]

        # 步骤 4：关联填报任务创建（已审核上下文 + 节点联动）
        payload = {"patient_id": str(patient_id),
            "remote_project_id": self.ids["project"], "remote_center_id": self.ids["center"],
            "remote_subject_id": self.ids["subject"],
            "remote_questionnaire_id": self.ids["questionnaire"],
            "form_binding_id": binding["id"], "form_purpose": "followup",
            "allowed_origin": "https://rp.synthetic", "visit_code": "V1",
            "followup_visit_id": node_id}
        created = await self.http.post("/api/integrations/forms/fill-tasks",
                                       json=payload, headers=headers)
        self.assertEqual(created.status_code, 200, created.text)
        self.assertEqual(created.json()["status"], "session_created")
        self.assertNotIn("embedToken", created.json())
        task_id = created.json()["id"]
        stored = await db.integration_fill_tasks.find_one({"_id": ObjectId(task_id)})
        self.assertEqual(stored["operator"]["remote_user_id"], self.ids["user"])
        self.assertEqual(stored["followup_visit_id"], node_id)

        # 步骤 5：源端填报——launch 单次凭证消费 → 草稿 → 同一草稿恢复 → 正式提交
        task_query = {"_id": ObjectId(task_id)}
        expiry_field = "session.expires_at"
        await db.integration_fill_tasks.update_one(task_query, {"$set": {
            expiry_field: (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()}})
        expired = await self.http.post(f"/api/integrations/forms/fill-tasks/{task_id}/launch", headers=headers)
        self.assertEqual(expired.status_code, 410, expired.text)
        self.assertEqual(expired.json()["detail"]["error"], "TASK_SESSION_EXPIRED")
        await db.integration_fill_tasks.update_one(task_query, {"$set": {expiry_field: stored["session"]["expires_at"]}})
        launched = await self.http.post(
            f"/api/integrations/forms/fill-tasks/{task_id}/launch", headers=headers)
        self.assertEqual(launched.status_code, 200, launched.text)
        opening = launched.json()
        self.assertEqual(opening["mode"], "launch")
        consumed = await self.browser.post(opening["action"],
            data={"token": opening["token"]}, headers={"Origin": "https://rp.synthetic"})
        self.assertEqual(consumed.status_code, 303, consumed.text)
        fill_url = urljoin(self.origin, consumed.headers["Location"])
        page = await self.browser.get(fill_url)
        self.assertEqual(page.status_code, 200, page.text)
        inputs = fill_base.base.Inputs(page.text).values
        submit_url = fill_url.rsplit("/fill", 1)[0] + "/submit"
        question_field = f"question_{self.ids['question']}"
        # 访视标识必须在草稿与正式提交中与会话一致，否则源端委托绑定按
        # 答卷↔任务访视不一致拒绝（409 答卷与当前填报任务不一致）。
        draft = await self.browser.post(submit_url, data={
            "submit_type": "draft", "visit_code": "V1",
            "questionnaire_version_presentation": inputs["questionnaire_version_presentation"],
            "csrf_token": inputs["csrf_token"], question_field: "闭环演练草稿"},
            headers={"Origin": self.origin, "Referer": fill_url})
        self.assertEqual(draft.status_code, 302, draft.text)
        resumed = await self.http.post(
            f"/api/integrations/forms/fill-tasks/{task_id}/launch", headers=headers)
        self.assertEqual(resumed.status_code, 200, resumed.text)
        self.assertEqual(resumed.json()["mode"], "resume")
        restored = await self.browser.get(resumed.json()["url"])
        self.assertEqual(restored.status_code, 303, restored.text)
        draft_id = parse_qs(urlsplit(restored.headers["Location"]).query)["response_id"][0]
        recovered = await self.browser.get(urljoin(self.origin, restored.headers["Location"]))
        self.assertEqual(recovered.status_code, 200, recovered.text)
        self.assertIn("闭环演练草稿", recovered.text)
        resumed_inputs = fill_base.base.Inputs(recovered.text).values
        final_data = {
            "submit_type": "submit", "visit_code": "V1",
            "questionnaire_version_presentation":
                resumed_inputs["questionnaire_version_presentation"],
            "csrf_token": resumed_inputs["csrf_token"],
            question_field: "闭环演练正式提交"}
        # 恢复页的隐藏 response_id 必须随正式提交回传，否则会新建答卷并与
        # 会话已绑定的草稿冲突（409 答卷与当前填报任务不一致）。
        if resumed_inputs.get("response_id"):
            final_data["response_id"] = resumed_inputs["response_id"]
        submitted = await self.browser.post(submit_url, data=final_data,
            headers={"Origin": self.origin, "Referer": fill_url})
        self.assertEqual(submitted.status_code, 302, submitted.text)
        self.assertIn("submission-success", submitted.headers["Location"])

        # 步骤 6：康复端审阅——confirm 向远端轮询核实 → 节点 in_review → 批准 completed
        confirmed = await self.http.post(
            f"/api/integrations/forms/fill-tasks/{task_id}/confirm", headers=headers)
        self.assertEqual(confirmed.status_code, 200, confirmed.text)
        self.assertEqual(confirmed.json()["status"], "confirmed")
        node_now = await self.http.get(
            f"/api/health-records/followups/{node_id}", headers=headers)
        self.assertEqual(node_now.status_code, 200, node_now.text)
        self.assertEqual(node_now.json()["status"], "in_review")
        self.assertEqual(node_now.json()["effective_response"]["task_id"], task_id)
        reviewed = await self.http.post(
            f"/api/health-records/followups/{node_id}/review",
            json={"expected_version": node_now.json()["mutation_version"],
                  "decision": "approved"}, headers=headers)
        self.assertEqual(reviewed.status_code, 200, reviewed.text)
        self.assertEqual(reviewed.json()["status"], "completed")

        # The source changes a formerly approved answer. Synthetic control
        # writes use the real lifecycle and all reads go through source HTTPS.
        from app.integrations.forms.change_sync import bootstrap_cursor, pull_changes
        await bootstrap_cursor(db, source, str(actor_id))
        response_id = reviewed.json()["effective_response"]["response_id"]

        async def change_source(operation):
            (self.store / "change-submission").write_text(f"{operation} {response_id}")
            await pull_changes(db, source)

        await change_source("void")
        await change_source("restore")
        still_completed = await self.http.post(
            f"/api/integrations/forms/fill-tasks/{task_id}/confirm", headers=headers)
        self.assertEqual(still_completed.status_code, 409, still_completed.text)
        flagged = await self.http.get(f"/api/health-records/followups/{node_id}", headers=headers)
        self.assertEqual(flagged.json()["source_review_required"], "response.restored")
        reopened = await self.http.post(f"/api/health-records/followups/{node_id}/review", json={
            "expected_version": flagged.json()["mutation_version"], "decision": "returned",
            "comment": "重新核验恢复的答卷"}, headers=headers)
        self.assertEqual(reopened.status_code, 200, reopened.text)
        self.assertEqual(reopened.json()["status"], "awaiting_fill")
        restored = await self.http.post(
            f"/api/integrations/forms/fill-tasks/{task_id}/confirm", headers=headers)
        self.assertEqual(restored.status_code, 200, restored.text)
        self.assertIsNone(restored.json()["sourceAttention"])
        reopened = await self.http.get(f"/api/health-records/followups/{node_id}", headers=headers)
        self.assertEqual(reopened.json()["status"], "in_review")
        renewed = await self.http.post(f"/api/health-records/followups/{node_id}/review", json={
            "expected_version": reopened.json()["mutation_version"], "decision": "approved"}, headers=headers)
        self.assertEqual(renewed.status_code, 200, renewed.text)
        self.assertEqual(len(renewed.json()["review"]["history"]), 3)
        task_history = await db.integration_fill_tasks.find_one({"_id": ObjectId(task_id)})
        self.assertEqual(task_history["previous_confirmations"][0]["revision"], 1)
        self.assertEqual(task_history["confirmation"]["revision"], 3)

        # 步骤 7：康复方案草稿 → 发布版本
        plan_response = await self.http.post("/api/rehabilitation/plans", headers=headers, json={
            "patient_id": str(patient_id), "name": "闭环康复方案", "description": "审阅后的方案内容",
            "goal": "阶段目标", "start_date": datetime.now(timezone.utc).isoformat(),
            "status": "draft", "notes": "internal note", "metadata": {"private": "do not leak"}})
        self.assertEqual(plan_response.status_code, 200, plan_response.text)
        plan_id = plan_response.json()["_id"]
        local_model = os.environ.get("REHAB_TEST_LOOPBACK_MODEL")

        def model_settings():
            # Never send the synthetic case to a configured production provider.
            return patch.multiple(settings, LLM_API_BASE_URL="http://127.0.0.1:11434/v1",
                                  LLM_API_KEY=SecretStr("local-test") if local_model else None,
                                  LLM_API_MODEL=local_model or "offline")

        assessments = "/api/rehabilitation/assessments"
        scope = {"patient_id": str(patient_id), "plan_id": plan_id}
        baseline = await self.http.post(assessments, headers=headers, json={
            **scope, "assessment_type": "initial", "pain_level": {"活动": 4}, "muscle_strength": {"肩": 2}})
        self.assertEqual(baseline.status_code, 200, baseline.text)

        saved = await self.http.put(
            f"/api/rehabilitation/publications/plans/{plan_id}/draft", json={
                "request_id": uuid4().hex,
                "content": {"name": "闭环康复方案", "description": "审阅后的方案内容",
                            "goal": "阶段目标", "start_date": "2026-11-20T08:00:00+08:00"},
                "items": [{"intervention_type": "exercise", "name": "闭环训练",
                           "schedule": {"sets": 2}},
                          {"intervention_type": "diet", "name": "闭环饮食",
                           "diet_fields": {"food_restrictions": ["低盐"]}}]},
            headers=headers)
        self.assertEqual(saved.status_code, 200, saved.text)
        published = await self.http.post(
            f"/api/rehabilitation/publications/plans/{plan_id}/publish", json={
                "request_id": uuid4().hex, "draft_id": saved.json()["draft"]["id"],
                "expected_draft_revision": saved.json()["draft"]["revision"],
                "expected_publication_id": None, "confirmed": True,
                "confirmation_note": "闭环演练发布确认"}, headers=headers)
        self.assertEqual(published.status_code, 200, published.text)
        self.assertEqual((await db.rehab_plans.find_one({"_id": ObjectId(plan_id)}))["status"], "active")
        version_id = published.json()["version_id"]
        item_id = published.json()["items"][0]["item_id"]
        cycles_path = f"/api/rehabilitation/plans/{plan_id}/training-cycles"
        feedback_time = datetime.now(timezone.utc)
        cycle_day = feedback_time.astimezone(ZoneInfo("Asia/Shanghai")).date().isoformat()
        cycle_response = await self.http.post(cycles_path, json={"request_id": uuid4().hex,
            "title": "合成演练训练周期", "start_date": cycle_day, "end_date": cycle_day}, headers=headers)
        self.assertEqual(cycle_response.status_code, 201, cycle_response.text)
        cycle = cycle_response.json()["cycle"]

        # 步骤 8：同一患者身份读取已签发的方案并提交执行反馈。
        detail = await patient_http.get(
            f"/api/rehabilitation/publications/my-plans/{plan_id}", headers=patient_headers)
        self.assertEqual(detail.status_code, 200, detail.text)
        self.assertEqual(detail.json()["version_id"], version_id)
        with patch("app.services.rehab_feedback_service.MEDIA_DIR", self.store / "patient-feedback-media"):
            attachment = await patient_http.post(
                f"/api/rehabilitation/plans/{plan_id}/patient-feedback/media",
                files={"file": ("closed-loop.mp4", b"synthetic video fixture", "video/mp4")},
                headers=patient_headers)
        self.assertEqual(attachment.status_code, 200, attachment.text)
        feedback = await patient_http.post(
            f"/api/rehabilitation/plans/{plan_id}/patient-feedback", json={
                "event_id": str(uuid4()), "version_id": version_id,
                "prescription_item_id": item_id, "execution_status": "completed",
                "feelings": "闭环演练的患者执行反馈",
                "media_ids": [attachment.json()["id"]],
                "performed_at": feedback_time.isoformat()},
            headers=patient_headers)
        self.assertEqual(feedback.status_code, 201, feedback.text)
        listed = await self.http.get(
            f"/api/rehabilitation/plans/{plan_id}/patient-feedback", headers=headers)
        self.assertEqual(listed.status_code, 200, listed.text)
        self.assertEqual(listed.json()["total"], 1)

        await change_source("return")
        returned_source = await source.get_response(response_id)
        self.assertEqual(returned_source["status"], "returned")
        self.assertEqual(returned_source["revision"], 4)
        self.assertTrue(returned_source["answers"])
        flagged = await self.http.get(f"/api/health-records/followups/{node_id}", headers=headers)
        self.assertEqual(flagged.json()["source_review_required"], "response.returned")
        reopened = await self.http.post(f"/api/health-records/followups/{node_id}/review", json={
            "expected_version": flagged.json()["mutation_version"], "decision": "returned",
            "comment": "来源已退回，分配新任务"}, headers=headers)
        self.assertEqual(reopened.status_code, 200, reopened.text)
        refill = await self.http.post("/api/integrations/forms/fill-tasks", json=payload, headers=headers)
        self.assertEqual(refill.status_code, 200, refill.text)
        self.assertNotEqual(refill.json()["id"], task_id)
        self.assertNotEqual(refill.json()["session"]["sessionUuid"], created.json()["session"]["sessionUuid"])
        refill_id = refill.json()["id"]
        refill_launch = await self.http.post(
            f"/api/integrations/forms/fill-tasks/{refill_id}/launch", headers=headers)
        self.assertEqual(refill_launch.status_code, 200, refill_launch.text)
        async with httpx.AsyncClient(verify=self.context, follow_redirects=False) as refill_browser:
            launch = refill_launch.json()
            consumed = await refill_browser.post(launch["action"], data={"token": launch["token"]},
                                                 headers={"Origin": "https://rp.synthetic"})
            self.assertEqual(consumed.status_code, 303, consumed.text)
            refill_url = urljoin(self.origin, consumed.headers["Location"])
            page = await refill_browser.get(refill_url)
            self.assertEqual(page.status_code, 200, page.text)
            form = fill_base.base.Inputs(page.text).values
            submitted = await refill_browser.post(refill_url.rsplit("/fill", 1)[0] + "/submit", data={
                "submit_type": "submit", "visit_code": "V1", "csrf_token": form["csrf_token"],
                "questionnaire_version_presentation": form["questionnaire_version_presentation"],
                question_field: "重新填报的答卷"}, headers={"Origin": self.origin, "Referer": refill_url})
            self.assertEqual(submitted.status_code, 302, submitted.text)
        refill_confirmed = await self.http.post(
            f"/api/integrations/forms/fill-tasks/{refill_id}/confirm", headers=headers)
        self.assertEqual(refill_confirmed.status_code, 200, refill_confirmed.text)
        current = await self.http.get(f"/api/health-records/followups/{node_id}", headers=headers)
        self.assertEqual(current.json()["status"], "in_review")
        self.assertEqual(current.json()["effective_response"]["task_id"], refill_id)
        self.assertNotEqual(current.json()["effective_response"]["response_id"], response_id)
        self.assertEqual((await source.get_response(response_id))["answers"], returned_source["answers"])

        # 同患者末次复评、训练核验、周期验收、医生结案及本人历史回看。
        review_refill = await self.http.post(f"/api/health-records/followups/{node_id}/review", json={
            "expected_version": current.json()["mutation_version"], "decision": "approved"}, headers=headers)
        self.assertEqual(review_refill.status_code, 200, review_refill.text)
        reassessment = await self.http.post(f"/api/health-records/followups/{node_id}/re-evaluate", json={
            "scheduled_date": feedback_time.isoformat(), "reason": "隔离演练末次复评"}, headers=headers)
        self.assertEqual(reassessment.status_code, 200, reassessment.text)
        final_visit = reassessment.json()
        final_path = f"/api/health-records/followups/{final_visit['id']}"
        recorded = await self.http.post(final_path + "/complete", json={
            "expected_version": final_visit["mutation_version"], "follow_up_result": "completed",
            "notes": "合成病例末次复评记录"}, headers=headers)
        self.assertEqual(recorded.status_code, 200, recorded.text)
        approved = await self.http.post(final_path + "/review", json={
            "expected_version": recorded.json()["mutation_version"], "decision": "approved"}, headers=headers)
        self.assertEqual(approved.status_code, 200, approved.text)

        followup = await self.http.post(assessments, headers=headers, json={
            **scope, "assessment_type": "follow_up", "pain_level": {"活动": 3}, "muscle_strength": {"肩": 3}})
        self.assertEqual(followup.status_code, 200, followup.text)
        report_path = f"{assessments}/{followup.json()['_id']}/report-draft?patient_id={patient_id}"
        self.assertEqual((await patient_http.post(report_path, headers=patient_headers)).status_code, 403)
        with model_settings():
            report = await self.http.post(report_path, headers=headers)
        self.assertEqual(report.status_code, 200, report.text)
        draft = report.json()
        self.assertEqual(draft["source"], "model" if local_model else "rules")
        self.assertEqual(draft["baseline_status"], "matched")
        self.assertCountEqual([(row["domain"], row["prior"], row["value"], row["trend"]) for row in draft["rows"]],
                              [("pain_level", 4, 3, "down"), ("muscle_strength", 2, 3, "up")])

        publication_path = f"/api/rehabilitation/publications/plans/{plan_id}"
        episode_path = publication_path + "/episode"
        episode = await self.http.get(episode_path, headers=headers)
        self.assertEqual(episode.status_code, 200, episode.text)
        self.assertIsNone(episode.json()["assignment"])
        self.assertEqual((await patient_http.get(episode_path, headers=patient_headers)).status_code, 403)
        refs = [{"id": row["id"], "version": row["version"]} for row in episode.json()["visits"]
                if row["id"] in (node_id, final_visit["id"])]
        self.assertEqual(len(refs), 2)
        assigned = await self.http.put(episode_path, headers=headers, json={
            "request_id": uuid4().hex, "revision": 0, "monitoring": "active",
            "goal": {"target": "演练目标", "measure": "按复评记录核对", "due": "2026-12-01"},
            "evidence": refs})
        self.assertEqual(assigned.status_code, 200, assigned.text)
        chart_path = f"/api/clinical/patients/{episode.json()['context']['patient_id']}/chart"
        chart = await self.http.put(chart_path, headers=headers, json={
            "request_id": uuid4().hex, "revision": 0, "source": "consultation", "visit_date": "2026-01-01",
            "complaint": "隔离演练专用病历正文", "allergies": "unknown"})
        self.assertEqual(chart.status_code, 200, chart.text)
        self.assertEqual((await patient_http.get(chart_path, headers=patient_headers)).status_code, 403)
        self.assertEqual((await self.http.get(chart_path, headers=headers)).json()["record"]["revision"], 1)
        sources = (await self.http.get(chart_path, headers=headers)).json()["references"]
        self.assertEqual(sources["records"][0]["title"], "演示患者 A 入组病历")
        self.assertEqual(sources["intake"]["proposal"]["concerns"], "记录训练感受")
        with patch("app.episodes.assistant.complete_text", side_effect=RuntimeError("offline")):
            checklist = await self.http.post(episode_path + "/brief", headers=headers)
        self.assertEqual(checklist.status_code, 200, checklist.text)
        self.assertTrue(checklist.json()["facts"]["pending_review"])
        self.assertEqual(checklist.json()["facts"]["chart_revision"], 1)
        self.assertNotIn("隔离演练专用病历正文", checklist.text)
        self.assertEqual(set(checklist.json()["facts"]["evidence"]), {node_id, final_visit["id"]})
        recorded_review = await self.http.post(episode_path + "/brief/review", headers=headers,
            json={"digest": checklist.json()["digest"], "note": "本次只核对清单，不替代临床核验"})
        self.assertEqual(recorded_review.status_code, 200, recorded_review.text)
        candidates = await self.http.get(publication_path + "/completion-reassessments", headers=headers)
        self.assertEqual(candidates.status_code, 200, candidates.text)
        self.assertEqual([item["id"] for item in candidates.json()["items"]], [final_visit["id"]])
        completion_request = {"request_id": uuid4().hex, "expected_publication_id": version_id,
            "reassessment_id": final_visit["id"], "expected_reassessment_version": approved.json()["mutation_version"],
            "confirmed": True, "note": "演练阶段目标已复核，保留历史记录"}
        forbidden = await patient_http.post(publication_path + "/complete", json=completion_request, headers=patient_headers)
        self.assertEqual(forbidden.status_code, 403, forbidden.text)
        stale = await self.http.post(publication_path + "/complete", headers=headers, json={
            **completion_request, "request_id": uuid4().hex,
            "expected_reassessment_version": approved.json()["mutation_version"] - 1})
        self.assertEqual(stale.status_code, 409, stale.text)
        self.assertEqual(stale.json()["error"], "REHAB_COMPLETION_REASSESSMENT_REQUIRED")
        early = await self.http.post(publication_path + "/complete", json=completion_request, headers=headers)
        self.assertEqual(early.status_code, 409, early.text)
        self.assertIn("REHAB_COMPLETION_CYCLES_PENDING", early.text)
        # Same patient, same plan: an interrupted decision is reusable only until
        # the evidence changes.
        agent_path = episode_path + "/agent"

        async def analyze():
            with model_settings():
                response = await self.http.post(agent_path, headers=headers)
            self.assertEqual(response.status_code, 200, response.text)
            result = response.json()
            self.assertEqual(result["source"], "model" if local_model else "rules")
            self.assertCountEqual([item["code"] for item in result["items"]],
                                  ["chart", "assessment", "plan", "execution", "followup", "quality"])
            return result

        before_review = await analyze()
        resume_path = agent_path + "/" + before_review["run"]
        resumed = await self.http.get(resume_path, headers=headers)
        self.assertEqual(resumed.json()["advice"], before_review)
        self.assertEqual((await patient_http.get(resume_path, headers=patient_headers)).status_code, 403)
        feedback_id = feedback.json()["feedback"]["id"]
        verified = await self.http.post(f"/api/rehabilitation/plans/{plan_id}/patient-feedback/{feedback_id}/review",
            json={"expected_revision": 0, "status": "verified", "note": "合成训练视频核验"}, headers=headers)
        self.assertEqual(verified.status_code, 200, verified.text)

        stale_run = await self.http.get(resume_path, headers=headers)
        self.assertEqual(stale_run.json()["status"], "changed")
        self.assertNotIn("advice", stale_run.json())
        opinion = {"run": before_review["run"], "decision": "use", "note": "已核对本次训练反馈"}
        rejected = await self.http.post(agent_path + "/decision", headers=headers, json=opinion)
        self.assertEqual(rejected.status_code, 409, rejected.text)
        refreshed = await analyze()
        opinion["run"] = refreshed["run"]
        receipt = await self.http.post(agent_path + "/decision", headers=headers, json=opinion)
        self.assertEqual(receipt.status_code, 200, receipt.text)
        self.assertTrue(receipt.json()["recorded"])
        retry = await self.http.post(agent_path + "/decision", headers=headers, json=opinion)
        self.assertEqual(retry.json(), receipt.json())
        # Accepting a reference does not accept the cycle or sign off the plan.
        blocked = await self.http.post(publication_path + "/complete", json=completion_request, headers=headers)
        self.assertEqual(blocked.status_code, 409, blocked.text)
        self.assertIn("REHAB_COMPLETION_CYCLES_PENDING", blocked.text)

        class AfterCycleEnd(datetime):
            @classmethod
            def now(cls, tz=None):
                return super().now(tz) + timedelta(days=1)

        with patch("app.services.rehab_training_cycle_service.datetime", AfterCycleEnd):
            accepted = await self.http.post(f"{cycles_path}/{cycle['id']}/acceptance", json={
                "request_id": uuid4().hex, "expected_revision": cycle["revision"], "note": "演练周期验收"}, headers=headers)
        self.assertEqual(accepted.status_code, 200, accepted.text)
        closed = await self.http.post(publication_path + "/complete", json=completion_request, headers=headers)
        self.assertEqual(closed.status_code, 200, closed.text)
        self.assertEqual(closed.json()["status"], "completed")
        repeated = await self.http.post(publication_path + "/complete", json=completion_request, headers=headers)
        self.assertEqual(repeated.json(), closed.json())
        final_state = await self.http.get(episode_path, headers=headers)
        self.assertEqual(final_state.status_code, 200, final_state.text)
        course = final_state.json()["course"]
        self.assertTrue(course["ready"])
        self.assertEqual(course["members"][0]["reassessment"]["id"], final_visit["id"])
        decision = {"request_id": uuid4().hex, "episode_id": assigned.json()["episode_id"],
                    "digest": course["digest"], "outcome": "unknown", "conclusion": "合成演练结局"}
        self.assertEqual((await self.http.post(episode_path + "/conclude", headers=headers, json={
            **decision, "digest": "0" * 64})).status_code, 409)
        finished = await self.http.post(episode_path + "/conclude", headers=headers, json=decision)
        self.assertEqual(finished.status_code, 200, finished.text)
        self.assertEqual((await self.http.post(episode_path + "/conclude", headers=headers,
                                               json=decision)).json(), finished.json())
        self.assertEqual((await self.http.get(episode_path, headers=headers)).json()["course"]["closure"],
                         finished.json())
        history = await patient_http.get(f"/api/rehabilitation/publications/my-plans/{plan_id}", headers=patient_headers)
        self.assertEqual(history.status_code, 200, history.text)
        self.assertEqual(history.json()["version_id"], version_id)
        self.assertEqual(history.json()["completion"], {"completed_at": closed.json()["completed_at"],
            "note": completion_request["note"]})
        patient_cycles = await patient_http.get(cycles_path, headers=patient_headers)
        self.assertEqual(patient_cycles.status_code, 200, patient_cycles.text)
        self.assertEqual(patient_cycles.json()["items"][0]["status"], "accepted")
        patient_feedback = await patient_http.get(f"/api/rehabilitation/plans/{plan_id}/patient-feedback",
                                                  headers=patient_headers)
        self.assertEqual(patient_feedback.status_code, 200, patient_feedback.text)
        self.assertEqual(patient_feedback.json()["items"][0]["id"], feedback_id)
        blocked_draft = await self.http.put(publication_path + "/draft", headers=headers, json={
            "request_id": uuid4().hex, "content": {"name": "演练修改", "description": "结束后的修改",
                "goal": "演练目标", "start_date": feedback_time.isoformat()}, "items": []})
        self.assertEqual(blocked_draft.status_code, 409, blocked_draft.text)
        self.assertEqual(blocked_draft.json()["error"], "REHAB_PLAN_ALREADY_COMPLETED")
        blocked_edit = await self.http.put(f"/api/rehabilitation/plans/{plan_id}", headers=headers,
                                           json={"name": "旧入口修改演练"})
        self.assertEqual(blocked_edit.status_code, 409, blocked_edit.text)
        blocked_feedback = await patient_http.post(f"/api/rehabilitation/plans/{plan_id}/patient-feedback",
            json={"event_id": str(uuid4()), "version_id": version_id, "prescription_item_id": item_id,
                  "execution_status": "not_done", "feelings": "已结案不接受新反馈",
                  "performed_at": feedback_time.isoformat()}, headers=patient_headers)
        self.assertEqual(blocked_feedback.status_code, 409, blocked_feedback.text)
        self.assertEqual(blocked_feedback.json()["error"], "REHAB_PLAN_ALREADY_COMPLETED")

        # 步骤 9：撤权演练——本地患者关联撤销 → 既有任务复核拒绝 + 新任务拒绝
        node2 = await self.http.post("/api/health-records/followups", json=dict(
            followup_payload, description="撤权演练第二节点"), headers=headers)
        self.assertEqual(node2.status_code, 200, node2.text)
        task2 = await self.http.post("/api/integrations/forms/fill-tasks", json=dict(
            payload, followup_visit_id=node2.json()["id"]), headers=headers)
        self.assertEqual(task2.status_code, 200, task2.text)
        revoked = await revoke_patient_link(str(link_id),
            link_revoke_request(), SimpleNamespace(id=str(actor_id), role="admin"), db)
        self.assertEqual(revoked["status"], "revoked")
        rejected = await self.http.post(
            f"/api/integrations/forms/fill-tasks/{task2.json()['id']}/confirm",
            headers=headers)
        self.assertEqual(rejected.status_code, 409, rejected.text)
        self.assertEqual(rejected.json()["detail"]["error"], "TASK_REVIEW_REVOKED")
        blocked = await self.http.post("/api/integrations/forms/fill-tasks",
            json=dict(payload, followup_visit_id=node2.json()["id"]), headers=headers)
        self.assertEqual(blocked.status_code, 409, blocked.text)
        self.assertEqual(blocked.json()["detail"]["error"], "REVIEWED_CONTEXT_REQUIRED")

        # 步骤 10：源账号停用 → 康复端会话失效（fail-closed）
        (self.store / "disable-account").touch()
        me = await self.http.get("/api/users/me")
        self.assertEqual(me.status_code, 401, me.text)


# ---------------------------------------------------------------------------
# 共享小工具（延迟导入保持模块导入轻量）
# ---------------------------------------------------------------------------


def jwt_encode():
    from jose import jwt as jose_jwt
    return jose_jwt.encode(
        {"sub": contract.OPERATOR_ID, "token_type": "access",
         "exp": datetime.utcnow() + timedelta(minutes=5)},
        settings.SECRET_KEY, algorithm=settings.ALGORITHM)


def link_request(**overrides):
    from app.integrations.forms.patient_links import PatientLinkRequest
    body = {"local_patient_id": contract.PATIENT_ID, "project_id": 1,
            "center_id": 2, "subject_id": 3,
            "evidence_reference": "review/closed-loop-patient", "identity_verified": True}
    body.update(overrides)
    return PatientLinkRequest.model_validate(body)


def binding_request(version, **overrides):
    from app.integrations.forms.form_bindings import FormBindingRequest
    body = {"project_id": 1, "form_id": 4, "version": version["version"]["version"],
            "purpose": "followup", "confirmed": True,
            "evidence_reference": "review/closed-loop-form"}
    body.update(overrides)
    return FormBindingRequest.model_validate(body)


def binding_revoke_request():
    from app.integrations.forms.form_bindings import RevokeFormBindingRequest
    return RevokeFormBindingRequest(reason="闭环演练：撤销表单绑定")


def link_revoke_request():
    from app.integrations.forms.patient_links import RevokePatientLinkRequest
    return RevokePatientLinkRequest(reason="闭环演练：撤销患者关联")


def contract_fill_payload(binding_id, **overrides):
    body = {"patient_id": contract.PATIENT_ID, "form_binding_id": binding_id,
            "form_purpose": "followup", "remote_project_id": 1, "remote_center_id": 2,
            "remote_subject_id": 3, "remote_questionnaire_id": 4,
            "allowed_origin": contract.ORIGIN, "visit_code": "V1",
            "ma_task_ref": "ma-task-0001"}
    body.update(overrides)
    return body


def bind_reviewed_patient(db, client, actor, payload):
    from app.integrations.forms.patient_links import bind_reviewed_patient as bind
    return bind(db, client, actor, payload)


def bind_form(db, client, actor, payload):
    from app.integrations.forms.form_bindings import bind_form as bind
    return bind(db, client, actor, payload)


def form_version(client, project_id, form_id):
    from app.integrations.forms.catalog_service import form_version as fetch
    return fetch(client, project_id, form_id)


def manage_binding(db, **kwargs):
    from app.integrations.identity.bindings import manage_binding as manage
    return manage(db, **kwargs)


def revoke_patient_link(link_id, payload, actor, db):
    from app.integrations.forms.patient_links import revoke_patient_link as revoke
    return revoke(link_id, payload, actor, db)


def revoke_form_binding(binding_id, payload, actor, db):
    from app.integrations.forms.form_bindings import revoke_form_binding as revoke
    return revoke(binding_id, payload, actor, db)


def fill_source_client(test):
    from app.integrations.forms.client import FormPlatformClient
    return FormPlatformClient(test.origin, "test-catalog-client",
                              "catalog-client-secret", 5, verify_tls=test.context)
