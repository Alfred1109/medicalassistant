"""Patient-scoped chat and retry behaviour through the registered HTTP endpoints."""

import asyncio
from datetime import datetime
import json
import os
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from bson import ObjectId
from fastapi import FastAPI
from fastapi.responses import JSONResponse
import httpx
from motor.motor_asyncio import AsyncIOMotorClient

from app.api.router_registry import register_routers
from app.core.auth import get_current_active_user
from app.core.exceptions import AppBaseException
from app.db.mongodb import get_database
from app.integrations.identity.access import mini_bearer_route
from app.services.rehab_publication_service import WORKFLOW
from app.services.patient_assistant_service import CONTEXT_MAX_BYTES

URI = os.environ.get("REHAB_TEST_PATIENT_ASSISTANT_MONGO_URI")
CONVERSATION = "/api/patient-assistant/conversation"
MESSAGES = CONVERSATION + "/messages"


def reply(content="打开康复计划，查看医护发布的说明。"):
    return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content))])


class AssistantMobileAuthorizationTests(unittest.TestCase):
    def test_only_exact_mini_routes(self):
        self.assertTrue(mini_bearer_route("GET", CONVERSATION))
        self.assertTrue(mini_bearer_route("POST", MESSAGES))
        for method, path in [("POST", CONVERSATION), ("GET", MESSAGES), ("DELETE", CONVERSATION),
                             ("POST", MESSAGES + "/other"), ("GET", CONVERSATION + "/other")]:
            self.assertFalse(mini_bearer_route(method, path))


@unittest.skipUnless(URI, "isolated MongoDB replica set required")
class AssistantHTTPTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        if not URI.startswith(("mongodb://127.0.0.1:", "mongodb://localhost:")):
            self.fail("only an explicit loopback test URI is accepted")
        self.mongo = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=5000)
        self.db = self.mongo["patient_assistant_test_" + uuid4().hex]
        self.alice_id, self.bob_id = ObjectId(), ObjectId()
        await self.db.users.insert_many([{"_id": identifier, "role": "patient", "is_active": True}
                                         for identifier in (self.alice_id, self.bob_id)])
        self.actor = SimpleNamespace(id=str(self.alice_id), role="patient")
        app = FastAPI()
        register_routers(app)

        @app.exception_handler(AppBaseException)
        async def app_error(_request, error):
            return JSONResponse(status_code=error.status_code, content={"error": error.error_code})

        app.dependency_overrides[get_current_active_user] = lambda: self.actor
        app.dependency_overrides[get_database] = lambda: self.db
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")

    async def asyncTearDown(self):
        await self.http.aclose()
        await self.mongo.drop_database(self.db.name)
        self.mongo.close()

    async def send(self, content, request_id=None, version=None):
        return await self.http.post(MESSAGES, json={
            "content": content, "request_id": request_id or uuid4().hex, "plan_version_id": version,
        })

    async def test_multiturn_history_idempotency_and_identity_isolation(self):
        backend = AsyncMock(return_value=reply())
        request_id = uuid4().hex
        with patch("app.services.patient_assistant_service.complete_text", backend):
            first = await self.send("如何查看计划？", request_id)
            self.assertEqual(first.status_code, 200, first.text)
            self.assertEqual(first.json(), (await self.send("如何查看计划？", request_id)).json())
            collision = await self.send("换一个问题", request_id)
            self.assertEqual(collision.status_code, 409, collision.text)
            second = await self.send("在哪里写反馈？")
            self.assertEqual(second.status_code, 200, second.text)
            self.assertEqual(backend.await_count, 2)
            prompt = backend.await_args.kwargs["messages"]
            self.assertEqual([entry["role"] for entry in prompt], ["system", "user", "assistant", "user"])
            self.assertNotIn(str(self.alice_id), repr(prompt))
            history = await self.http.get(CONVERSATION)
            self.assertEqual(history.headers["Cache-Control"], "no-store")
            self.assertEqual(len(history.json()["messages"]), 4)

            self.actor.id = str(self.bob_id)
            self.assertEqual((await self.http.get(CONVERSATION)).json()["messages"], [])
            self.actor.role = "doctor"
            denied = await self.send("尝试访问")
            self.assertEqual(denied.status_code, 403, denied.text)
            self.assertEqual(backend.await_count, 2)

    async def test_failed_provider_and_parallel_retry(self):
        entering, release = asyncio.Event(), asyncio.Event()
        request_id = uuid4().hex

        async def blocked(**_kwargs):
            entering.set()
            await release.wait()
            return reply()

        with patch("app.services.patient_assistant_service.complete_text", side_effect=RuntimeError("sensitive provider error")):
            failed = await self.send("如何查看计划？", request_id)
            self.assertEqual(failed.status_code, 503, failed.text)
            self.assertNotIn("sensitive", failed.text)
        self.assertEqual((await self.http.get(CONVERSATION)).json()["messages"], [])
        with patch("app.services.patient_assistant_service.complete_text", side_effect=blocked) as provider:
            task = asyncio.create_task(self.send("如何查看计划？", request_id))
            try:
                await asyncio.wait_for(entering.wait(), timeout=5)
                conflict = await self.send("如何查看计划？", request_id)
                self.assertEqual(conflict.status_code, 409, conflict.text)
            finally:
                release.set()
            result = await task
            self.assertEqual(result.status_code, 200, result.text)
            self.assertEqual(result.json(), (await self.send("如何查看计划？", request_id)).json())
            self.assertEqual(provider.await_count, 1)

    async def test_only_own_current_publication_and_no_cross_version_model_context(self):
        plan_id, version_id = ObjectId(), ObjectId()
        await self.db.rehab_plans.insert_one({
            "_id": plan_id, "patient_id": str(self.alice_id), "status": "active",
            "published_version_id": str(version_id),
        })
        await self.db.rehab_plan_versions.insert_one({
            "_id": version_id, "plan_id": str(plan_id), "patient_id": str(self.alice_id),
            "workflow": WORKFLOW, "status": "published",
            "snapshot": {"name": "private plan details", "start_date": datetime(2026, 12, 1),
                         "end_date": datetime(2026, 12, 7, 21, 30)},
            "items_snapshot": [{"name": "private intervention", "intervention_type": "exercise",
                                "schedule": {"days_per_week": 3, "sets": 4, "frequency": "free text"}}],
        })
        with patch("app.services.patient_assistant_service.complete_text", return_value=reply()) as provider:
            invalid = await self.send("这是我的计划吗？", version=str(ObjectId()))
            self.assertEqual(invalid.status_code, 404, invalid.text)
            self.actor.id = str(self.bob_id)
            denied = await self.send("这是我的计划吗？", version=str(version_id))
            self.assertEqual(denied.status_code, 404, denied.text)
            self.actor.id = str(self.alice_id)
            self.assertEqual(provider.await_count, 0)
            sent = await self.send("这是我的计划吗？", version=str(version_id))
            self.assertEqual(sent.status_code, 200, sent.text)
            self.assertEqual(sent.json()["messages"][0]["plan_version_id"], str(version_id))
            prompt = provider.await_args.kwargs["messages"]
            self.assertNotIn("private plan details", repr(prompt))
            self.assertNotIn(str(version_id), repr(prompt))
            self.assertNotIn("private intervention", repr(prompt))
            self.assertNotIn("free text", repr(prompt))
            self.assertIn('"days_per_week":3', prompt[0]["content"])
            self.assertIn('"exercise":1', prompt[0]["content"])
            self.assertIn("2026-12-01T00:00:00+00:00", prompt[0]["content"])
            self.assertIn('"end_date":"2026-12-08"', prompt[0]["content"])
            replacement_id = ObjectId()
            await self.db.rehab_plan_versions.insert_one({
                "_id": replacement_id, "plan_id": str(plan_id), "patient_id": str(self.alice_id),
                "workflow": WORKFLOW, "status": "published",
                "snapshot": {"start_date": datetime(2026, 12, 20)},
                "items_snapshot": [{"intervention_type": "exercise", "schedule": {"days_per_week": 5}}],
            })
            await self.db.rehab_plans.update_one({"_id": plan_id},
                                               {"$set": {"published_version_id": str(replacement_id)}})
            replacement = await self.send("我每周有几天计划？", version=str(replacement_id))
            self.assertEqual(replacement.status_code, 200, replacement.text)
            newest_prompt = provider.await_args.kwargs["messages"]
            self.assertEqual(len(newest_prompt), 2)
            self.assertIn('"days_per_week":5', newest_prompt[0]["content"])
            self.assertIn("2026-12-20", newest_prompt[0]["content"])
            await self.db.rehab_plans.update_one({"_id": plan_id}, {"$unset": {"published_version_id": ""}})
            withdrawn = await self.send("这是我的计划吗？", version=str(version_id))
            self.assertEqual(withdrawn.status_code, 404, withdrawn.text)
            self.assertEqual((await self.send("联系医生")).status_code, 200)
            self.assertEqual(len(provider.await_args.kwargs["messages"]), 2)

    async def test_history_pagination_keeps_complete_turns(self):
        with patch("app.services.patient_assistant_service.complete_text", return_value=reply()):
            for index in range(16):
                result = await self.send(f"问题 {index}")
                self.assertEqual(result.status_code, 200, result.text)
        latest = (await self.http.get(CONVERSATION)).json()
        earlier = (await self.http.get(CONVERSATION, params={"before": latest["next_before"]})).json()
        self.assertEqual(len(latest["messages"]), 30)
        self.assertEqual(latest["messages"][0]["content"], "问题 1")
        self.assertEqual(len(earlier["messages"]), 2)
        self.assertEqual(earlier["messages"][0]["content"], "问题 0")
        self.assertIsNone(earlier["next_before"])

    async def test_recheck_active_account_before_saving_reply(self):
        async def suspended_after_prompt(**_kwargs):
            await self.db.users.update_one({"_id": self.alice_id}, {"$set": {"is_active": False}})
            return reply()

        with patch("app.services.patient_assistant_service.complete_text", side_effect=suspended_after_prompt):
            result = await self.send("在哪里写反馈？")
        self.assertEqual(result.status_code, 403, result.text)
        self.assertEqual(await self.db.patient_assistant_turns.count_documents({}), 0)

    async def test_provider_context_budget_trims_complete_old_turns(self):
        with patch("app.services.patient_assistant_service.complete_text", return_value=reply("说明" * 750)) as provider:
            for index in range(3):
                result = await self.send(str(index) + "提问" * 500)
                self.assertEqual(result.status_code, 200, result.text)
            messages = provider.await_args.kwargs["messages"]
        self.assertLessEqual(len(json.dumps(messages, ensure_ascii=False).encode()), CONTEXT_MAX_BYTES)
        self.assertEqual([message["role"] for message in messages], ["system", "user", "assistant", "user"])
        self.assertTrue(messages[1]["content"].startswith("1"))
