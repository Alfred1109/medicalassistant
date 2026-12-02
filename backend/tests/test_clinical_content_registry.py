"""Internal reference review is scoped and uses atomic revisions."""
import asyncio
import os
import unittest
from types import SimpleNamespace
from urllib.parse import urlsplit
from uuid import uuid4

from bson import ObjectId
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from motor.motor_asyncio import AsyncIOMotorClient

from app.clinical.router import get_current_active_user, get_database, router

URI = os.environ.get("REHAB_TEST_CONTENT_REGISTER_MONGO_URI")


@unittest.skipUnless(URI, "requires an isolated local Mongo test instance")
class ClinicalContentRegistryTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        if urlsplit(URI).hostname not in {"127.0.0.1", "localhost", "::1"}:
            raise RuntimeError("A local test database is required")
        self.mongo = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=3000)
        self.db = self.mongo["rehab_content_register_test_" + uuid4().hex]
        self.admin, self.doctor, self.other, self.disabled = [
            SimpleNamespace(id=str(ObjectId()), role=role)
            for role in ("admin", "doctor", "doctor", "doctor")
        ]
        await self.db.users.insert_many([
            {"_id": ObjectId(actor.id), "role": actor.role, "name": name, "is_active": active}
            for actor, name, active in ((self.admin, "登记员", True), (self.doctor, "审核医生", True),
                                        (self.other, "其他医生", True), (self.disabled, "停用医生", False))
        ])
        self.actor = self.admin
        app = FastAPI()
        app.include_router(router, prefix="/api")
        app.dependency_overrides[get_database] = lambda: self.db
        app.dependency_overrides[get_current_active_user] = lambda: self.actor
        self.client = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")
        self.path = "/api/clinical/content-register"
        self.proposal = {
            "kind": "guideline", "title": "合成材料",
            "version_reference": "演示版本甲", "source_reference": "测试登记用引用",
            "rights_note": "测试许可备注",
        }

    async def asyncTearDown(self):
        await self.client.aclose()
        await self.mongo.drop_database(self.db.name)
        self.mongo.close()

    async def test_register_keeps_scope_revisions_and_history(self):
        self.assertEqual((await self.client.get(self.path)).json()["items"], [])
        reviewers = await self.client.get(self.path + "/reviewers", params={"q": "医生"})
        self.assertEqual({row["id"] for row in reviewers.json()}, {self.doctor.id, self.other.id})
        created = await self.client.post(self.path, json=self.proposal)
        self.assertEqual(created.status_code, 201, created.text)
        path = f"{self.path}/{created.json()['id']}"
        wrong = await self.client.post(path + "/submit", json={
            "expected_revision": 1, "reviewer_id": self.disabled.id,
        })
        self.assertEqual(wrong.status_code, 422, wrong.text)
        submitted = await self.client.post(path + "/submit", json={
            "expected_revision": 1, "reviewer_id": self.doctor.id,
        })
        self.assertEqual(submitted.json()["status"], "pending")
        self.actor = self.other
        self.assertEqual((await self.client.get(self.path)).json()["items"], [])
        self.assertEqual((await self.client.get(path)).status_code, 404)
        self.assertEqual((await self.client.post(path + "/review", json={
            "expected_revision": 2, "decision": "approved", "note": "非指定医生",
        })).status_code, 404)
        self.actor = self.doctor
        returned = await self.client.post(path + "/review", json={
            "expected_revision": 2, "decision": "returned", "note": "补充使用权依据",
        })
        self.assertEqual(returned.json()["status"], "returned")
        self.actor = self.admin
        changed = await self.client.put(path, json={
            **self.proposal, "expected_revision": 3, "version_reference": "演示版本乙",
        })
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(changed.json()["status"], "draft")
        self.actor = self.doctor
        self.assertEqual((await self.client.get(path)).status_code, 404)
        self.actor = self.admin
        submitted_again = await self.client.post(path + "/submit", json={
            "expected_revision": 4, "reviewer_id": self.doctor.id,
        })
        self.assertEqual(submitted_again.status_code, 200, submitted_again.text)
        self.actor = self.doctor
        outcomes = await asyncio.gather(*[
            self.client.post(path + "/review", json={
                "expected_revision": 5, "decision": "approved", "note": "已核对登记资料",
            }) for _ in range(2)
        ])
        self.assertEqual(sorted(result.status_code for result in outcomes), [200, 409])
        self.actor = self.admin
        archived = await self.client.post(path + "/archive", json={"expected_revision": 6, "note": "归档留存"})
        self.assertEqual(archived.status_code, 200, archived.text)
        self.assertEqual(archived.json()["status"], "archived")
        history = archived.json()["history"]
        self.assertEqual([event["revision"] for event in history], list(range(1, 8)))
        self.assertEqual(history[0]["metadata"]["version_reference"], "演示版本甲")
        self.assertEqual(history[2]["note"], "补充使用权依据")
        self.assertEqual(history[-1]["note"], "归档留存")
        self.assertEqual(set(await self.db.list_collection_names()), {"users", "clinical_content_registry"})
