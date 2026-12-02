"""Institution/package authorization and patient entitlement checks on a real Mongo replica set."""

import asyncio
import os
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from bson import ObjectId
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from httpx import ASGITransport, AsyncClient
from motor.motor_asyncio import AsyncIOMotorClient

from app.api.routers.service_package_router import get_current_active_user, get_database, router
from app.core.exceptions import AppBaseException
from app.patients.repository import ACCOUNT_LINKS, LEGACY_SAME_DOCUMENT, PATIENTS, SCHEMA_VERSION, STATE, STATE_ID


URI = os.environ.get("REHAB_TEST_SERVICE_PACKAGE_URI")


@unittest.skipUnless(URI, "set REHAB_TEST_SERVICE_PACKAGE_URI to an isolated local Mongo replica set")
class ServicePackageContractTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.assertTrue(URI.startswith(("mongodb://127.0.0.1:", "mongodb://localhost:")))
        self.mongo = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=4000)
        self.db = self.mongo["service_package_test_" + uuid4().hex]
        self.org, self.other_org, self.admin, self.unscoped, self.doctor, self.patient, self.other_patient = (
            ObjectId() for _ in range(7))
        self.root = "/api/admin/service-packages/organizations"
        self.scope = f"{self.root}/{self.org}"
        self.patient_route = "/api/patients/service-packages"
        await self.db.organizations.insert_many([
            {"_id": self.org, "name": "演示机构", "active": True, "admin_ids": [str(self.admin)]},
            {"_id": self.other_org, "name": "其他机构", "active": True, "admin_ids": []},
        ])
        await self.db.users.insert_many([
            {"_id": self.admin, "role": "admin", "is_active": True},
            {"_id": self.unscoped, "role": "admin", "is_active": True},
            {"_id": self.doctor, "role": "doctor", "is_active": True, "organization_id": str(self.org)},
            {"_id": self.patient, "role": "patient", "is_active": True, "practitioners": [self.doctor]},
            {"_id": self.other_patient, "role": "patient", "is_active": True},
        ])
        self.actor = SimpleNamespace(id=str(self.admin), role="admin")
        app = FastAPI()
        app.include_router(router, prefix="/api")
        app.dependency_overrides[get_current_active_user] = lambda: self.actor
        app.dependency_overrides[get_database] = lambda: self.db

        @app.exception_handler(AppBaseException)
        async def app_error(request, exc):
            return JSONResponse({"error": exc.error_code, "message": exc.message}, status_code=exc.status_code)

        self.client = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")

    async def asyncTearDown(self):
        await self.client.aclose()
        await self.mongo.drop_database(self.db.name)
        self.mongo.close()

    def acting(self, actor_id, role):
        self.actor = SimpleNamespace(id=str(actor_id), role=role)

    async def package(self):
        body = {"request_id": str(uuid4()), "name": "机构康复服务包", "description": "演练权益内容",
                "entitlements": ["follow_up", "education"]}
        response = await self.client.post(f"{self.scope}/definitions", json=body)
        self.assertEqual(response.status_code, 201, response.text)
        retried = await self.client.post(f"{self.scope}/definitions", json=body)
        self.assertEqual(response.json(), retried.json())
        return response.json()["id"]

    def grant_body(self, package_id):
        now = datetime.now(timezone.utc)
        return {"request_id": str(uuid4()), "patient_id": str(self.patient),
                "package_id": package_id, "starts_at": (now - timedelta(minutes=1)).isoformat(),
                "ends_at": (now + timedelta(days=1)).isoformat()}

    async def test_scoped_assignment_lifecycle_and_current_authority(self):
        organizations = await self.client.get(self.root)
        self.assertEqual([item["id"] for item in organizations.json()["items"]], [str(self.org)])
        self.assertEqual((await self.client.get(
            f"{self.root}/{self.other_org}/definitions")).status_code, 404)
        package_id = await self.package()
        body = self.grant_body(package_id)
        first, retry = await asyncio.gather(
            self.client.post(f"{self.scope}/grants", json=body),
            self.client.post(f"{self.scope}/grants", json=body),
        )
        self.assertEqual(first.status_code, 201, first.text)
        self.assertEqual(first.json(), retry.json())
        grant_id = first.json()["id"]
        duplicate = await self.client.post(f"{self.scope}/grants", json=self.grant_body(package_id))
        self.assertEqual(duplicate.json()["error"], "PACKAGE_GRANT_EXISTS")

        self.acting(self.patient, "patient")
        mine = await self.client.get(self.patient_route)
        self.assertEqual(mine.headers["cache-control"], "no-store")
        self.assertEqual(mine.json()["usable_entitlements"], ["education", "follow_up"])
        self.assertNotIn("granted_by", mine.json()["items"][0])
        self.assertNotIn("patient_id", mine.json()["items"][0])
        with patch("app.services.service_package_service._now", return_value=datetime.now(timezone.utc) + timedelta(days=2)):
            expired = (await self.client.get(self.patient_route)).json()
        self.assertEqual(expired["items"][0]["status"], "expired")
        self.assertEqual(expired["usable_entitlements"], [])
        self.assertEqual((await self.client.post(f"{self.scope}/grants", json=body)).status_code, 403)
        self.acting(self.other_patient, "patient")
        self.assertEqual((await self.client.get(self.patient_route, params={"patient_id": str(self.patient)})).json()["items"], [])

        await self.db.organizations.update_one({"_id": self.org}, {"$set": {"active": False}})
        self.acting(self.patient, "patient")
        unavailable = (await self.client.get(self.patient_route)).json()
        self.assertEqual(unavailable["items"][0]["status"], "unavailable")
        self.assertEqual(unavailable["usable_entitlements"], [])
        await self.db.organizations.update_one({"_id": self.org}, {"$set": {"active": True}})
        await self.db.users.update_one({"_id": self.doctor}, {"$set": {"organization_id": str(self.other_org)}})
        self.assertEqual((await self.client.get(self.patient_route)).json()["items"][0]["status"], "unavailable")
        self.acting(self.admin, "admin")
        history = await self.client.get(f"{self.scope}/grants", params={"patient_id": str(self.patient)})
        self.assertEqual(history.status_code, 200, history.text)
        self.assertFalse(history.json()["patient_affiliated"])
        revoked = await self.client.post(f"{self.scope}/grants/{grant_id}/revoke", json={
            "expected_request_id": body["request_id"], "reason": "联系机构已变更"})
        self.assertEqual(revoked.status_code, 200, revoked.text)
        self.assertIsNotNone(revoked.json()["revoked_at"])
        self.acting(self.patient, "patient")
        self.assertEqual((await self.client.get(self.patient_route)).json()["items"][0]["status"], "revoked")

        self.acting(self.admin, "admin")
        await self.db.users.update_one({"_id": self.doctor}, {"$set": {"organization_id": str(self.org)}})
        renewed = await self.client.post(f"{self.scope}/grants", json=self.grant_body(package_id))
        self.assertEqual(renewed.status_code, 201, renewed.text)
        self.assertEqual(renewed.json()["id"], grant_id)
        self.assertEqual(renewed.json()["previous_grants"][0]["revoke_reason"], "联系机构已变更")
        stale = await self.client.post(f"{self.scope}/grants/{grant_id}/revoke", json={
            "expected_request_id": body["request_id"], "reason": "旧版本"})
        self.assertEqual(stale.json()["error"], "PACKAGE_GRANT_CHANGED")

    async def test_unverified_patient_mask_and_canonical_self(self):
        package_id = await self.package()
        missing = str(ObjectId())
        foreign = str(self.other_patient)
        first = await self.client.get(f"{self.scope}/grants", params={"patient_id": foreign})
        second = await self.client.get(f"{self.scope}/grants", params={"patient_id": missing})
        self.assertEqual(first.status_code, 409)
        self.assertEqual(first.json(), second.json())
        self.acting(self.unscoped, "admin")
        self.assertEqual((await self.client.get(self.root)).json()["items"], [])
        self.assertEqual((await self.client.get(f"{self.scope}/definitions")).status_code, 404)

        await self.db[STATE].insert_one({"_id": STATE_ID, "mode": "canonical", "schema_version": SCHEMA_VERSION})
        await self.db[PATIENTS].insert_one({
            "_id": self.patient, "patient_id": str(self.patient), "legacy_user_id": str(self.patient),
            "status": "active", "practitioners": [str(self.doctor)],
        })
        await self.db[ACCOUNT_LINKS].insert_one({
            "account_id": str(self.patient), "patient_id": str(self.patient), "status": "verified",
            "source": LEGACY_SAME_DOCUMENT, "schema_version": SCHEMA_VERSION, "account_document_id": self.patient,
            "audit": {"reviewer": "fixture", "evidence_reference": "fixture-link", "operation": "legacy_same_document_migration",
                      "at": datetime.now(timezone.utc)},
        })
        self.acting(self.admin, "admin")
        body = self.grant_body(package_id)
        response = await self.client.post(f"{self.scope}/grants", json=body)
        self.assertEqual(response.status_code, 201, response.text)
        self.acting(self.patient, "patient")
        response = await self.client.get(self.patient_route)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["items"][0]["status"], "active")
