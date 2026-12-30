"""Shared exercise catalogue mutations require medical/admin roles."""
import os
import unittest
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
from bson import ObjectId
from jose import jwt

from app.core.config import settings
from app.api.dependencies import get_rehabilitation_service
from app.db.mongodb import get_database
from app.main import app
from app.schemas.user import UserResponse
from app.services.user_service import UserService


class ExerciseCatalogRoleTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.service = SimpleNamespace(create_exercise=AsyncMock(return_value={"id": "exercise"}),
            update_exercise=AsyncMock(return_value={"id": "exercise"}), delete_exercise=AsyncMock(return_value=True),
            get_exercise=AsyncMock(return_value={"id": "exercise"}), list_exercises=AsyncMock(return_value=[]))
        app.dependency_overrides[get_rehabilitation_service] = lambda: self.service
        app.dependency_overrides[get_database] = lambda: SimpleNamespace(users=None, audit_logs=None)
        self.lookup = AsyncMock()
        self.patcher = patch("app.core.user_record.load_user_response", new=self.lookup)
        self.patcher.start()
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")

    async def asyncTearDown(self):
        await self.client.aclose()
        self.patcher.stop()
        app.dependency_overrides.clear()

    def auth(self, role):
        now, identifier = datetime.utcnow(), str(ObjectId())
        self.lookup.return_value = UserResponse(id=identifier, role=role, name="synthetic",
            email="actor@example.com", is_active=True, createdAt=now, updatedAt=now)
        return {"Authorization": "Bearer " + jwt.encode({"sub": identifier, "token_type": "access",
            "exp": now + timedelta(minutes=5)}, settings.SECRET_KEY, algorithm=settings.ALGORITHM)}

    def mutations(self):
        return [("POST", "/api/rehabilitation/exercises", {"name": "synthetic", "description": "entered by staff",
            "body_part": "explicit", "difficulty": "Easy", "duration_minutes": 1, "instructions": []}),
            ("PUT", "/api/rehabilitation/exercises/example", {"name": "edited"}),
            ("DELETE", "/api/rehabilitation/exercises/example", None)]

    async def test_patient_and_unrecognized_roles_cannot_write_shared_catalogue(self):
        for role in ("patient", "researcher", "organization_admin", "unknown"):
            for method, url, body in self.mutations():
                response = await self.client.request(method, url, json=body, headers=self.auth(role))
                self.assertEqual(response.status_code, 403, (role, response.text))
        for action in (self.service.create_exercise, self.service.update_exercise, self.service.delete_exercise):
            action.assert_not_awaited()

    async def test_authorized_medical_and_admin_roles_keep_all_mutations(self):
        for role in ("doctor", "health_manager", "admin"):
            for method, url, body in self.mutations():
                response = await self.client.request(method, url, json=body, headers=self.auth(role))
                self.assertIn(response.status_code, (200, 204), (role, response.text))

    async def test_patient_read_and_anonymous_denial_are_preserved(self):
        headers = self.auth("patient")
        self.assertEqual((await self.client.get("/api/rehabilitation/exercises/example", headers=headers)).status_code, 200)
        self.assertEqual((await self.client.post("/api/rehabilitation/exercises/list", json={}, headers=headers)).status_code, 200)
        for method, url, body in self.mutations():
            self.assertEqual((await self.client.request(method, url, json=body)).status_code, 401)

    async def test_patient_scope_is_server_owned_and_database_errors_are_retryable(self):
        path = "/api/rehabilitation/exercises/"
        for role in ("doctor", "patient"):
            headers = self.auth(role)
            await self.client.post(path + "list", json={"patient_view": False}, headers=headers)
            await self.client.get(path + "example", headers=headers)
            for call in (self.service.list_exercises, self.service.get_exercise):
                self.assertEqual(call.await_args.kwargs["patient_view"], role == "patient")
        self.service.list_exercises.side_effect = RuntimeError("internal detail")
        result = await self.client.post(path + "list", json={}, headers=headers)
        self.assertEqual(result.status_code, 503)
        self.assertNotIn("internal detail", result.text)

    def test_mobile_allows_only_catalogue_read(self):
        from app.integrations.identity.access import mini_bearer_route
        path = "/api/rehabilitation/exercises"
        self.assertTrue(mini_bearer_route("POST", path + "/list"))
        self.assertFalse(mini_bearer_route("POST", path))
        self.assertFalse(mini_bearer_route("POST", path + "/media"))
        self.assertFalse(mini_bearer_route("PUT", path + "/list"))

    @unittest.skipUnless(os.getenv("REHAB_TEST_OIDC_MONGO_URI"), "set isolated local Mongo URI")
    async def test_patient_filter_precedes_pagination_and_protects_direct_lookup(self):
        from motor.motor_asyncio import AsyncIOMotorClient
        from app.services.rehabilitation_service import RehabilitationService
        uri = os.environ["REHAB_TEST_OIDC_MONGO_URI"]
        self.assertTrue(uri.startswith(("mongodb://127.0.0.1:", "mongodb://localhost:")))
        mongo = AsyncIOMotorClient(uri, serverSelectionTimeoutMS=3000)
        db = mongo["rehab_test_exercises_" + str(ObjectId())]
        try:
            self.service = RehabilitationService(db)
            rows = [
                {"name": "【合成联测】上肢动作条目"},
                {"name": "draft", "metadata": {"status": "draft"}},
                {"name": "sample", "metadata": {"is_test": True}},
                {"name": "肩部绕环", "metadata": {"training_type": "flexibility", "internal": True}},
                {"name": "坐位伸膝"},
            ]
            await db.exercises.insert_many(rows)
            path = "/api/rehabilitation/exercises/"
            headers = self.auth("patient")
            for i in range(2):
                response = await self.client.post(path + "list", headers=headers, json={"skip": i, "limit": 1})
                self.assertEqual([row["name"] for row in response.json()], [rows[i + 3]["name"]])
            for row in rows[:3]:
                url = path + str(row["_id"])
                self.assertEqual((await self.client.get(url, headers=self.auth("patient"))).status_code, 404)
                self.assertEqual((await self.client.get(url, headers=self.auth("doctor"))).status_code, 200)
            result = await self.client.get(path + str(rows[3]["_id"]), headers=self.auth("patient"))
            self.assertEqual(result.json()["metadata"], {"training_type": "flexibility"})
            all_rows = await self.client.post(path + "list", headers=self.auth("doctor"), json={})
            self.assertEqual(len(all_rows.json()), len(rows))
        finally:
            await mongo.drop_database(db.name)
            mongo.close()
