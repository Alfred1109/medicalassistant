"""Exercise draft ownership and optimistic writes against an isolated local MongoDB."""
import asyncio
import os
import unittest
from types import SimpleNamespace
from urllib.parse import urlsplit
from uuid import uuid4

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from motor.motor_asyncio import AsyncIOMotorClient

from app.api.routers.health_plan_layout_router import get_current_active_user, get_database, router


URI = os.environ.get("REHAB_TEST_LAYOUT_MONGO_URI")


@unittest.skipUnless(URI, "set REHAB_TEST_LAYOUT_MONGO_URI to a local test MongoDB")
class HealthPlanLayoutTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.assertIn(urlsplit(URI).hostname, {"localhost", "127.0.0.1"})
        self.mongo = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=4000)
        self.db = self.mongo["layout_test_" + uuid4().hex]
        self.actor = SimpleNamespace(role="admin", id="owner-a")
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_current_active_user] = lambda: self.actor
        app.dependency_overrides[get_database] = lambda: self.db
        self.client = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")
        self.root = "/admin/health-plan-drafts"
        self.path = self.root + "/" + str(uuid4())
        self.node = {"id": str(uuid4()), "name": "复诊", "kind": "followup"}
        self.payload = {"name": "随访流程", "revision": 0, "nodes": [self.node]}

    async def asyncTearDown(self):
        await self.client.aclose()
        await self.mongo.drop_database(self.db.name)
        self.mongo.close()

    async def test_create_retry_reorder_and_stale_write(self):
        for _ in range(2):
            self.assertEqual((await self.client.put(self.path, json=self.payload)).json(), {"revision": 1})
        second = dict(self.node, id=str(uuid4()), kind="assessment", name="评估")
        changed = dict(self.payload, revision=1, nodes=[second, self.node])
        competing = dict(self.payload, revision=1, name="并发修改")
        writes = await asyncio.gather(self.client.put(self.path, json=changed), self.client.put(self.path, json=competing))
        self.assertEqual(sorted(r.status_code for r in writes), [200, 409])
        winner = changed if writes[0].status_code == 200 else competing
        self.assertEqual((await self.client.put(self.path, json=winner)).json(), {"revision": 2})
        saved = (await self.client.get(self.path)).json()
        self.assertEqual(saved["name"], winner["name"])
        self.assertEqual([n["id"] for n in saved["nodes"]], [n["id"] for n in winner["nodes"]])
        self.assertEqual((await self.client.get(self.root)).json()["items"][0]["revision"], 2)
        self.assertEqual(await self.db.health_plan_layout_drafts.count_documents({}), 1)

    async def test_owner_role_and_invalid_nodes(self):
        self.assertEqual((await self.client.put(self.path, json=self.payload)).status_code, 200)
        self.assertEqual((await self.client.put(self.path, json=dict(self.payload, nodes=[self.node, self.node]))).status_code, 422)
        self.actor.id = "other-admin"
        self.assertEqual((await self.client.get(self.path)).status_code, 404)
        self.assertEqual((await self.client.get(self.root)).json()["items"], [])
        self.assertEqual((await self.client.put(self.path, json=dict(self.payload, revision=1))).status_code, 409)
        for role in ["doctor", "patient", "health_manager"]:
            self.actor.role = role
            self.assertEqual((await self.client.get(self.root)).status_code, 403)
            self.assertEqual((await self.client.get(self.path)).status_code, 403)
            self.assertEqual((await self.client.put(self.path, json=self.payload)).status_code, 403)
