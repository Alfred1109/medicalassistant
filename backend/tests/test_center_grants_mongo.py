"""Cross-center grant races with independent transactions on a local replica set."""
import asyncio
import os
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from bson import ObjectId
from fastapi import HTTPException
from motor.motor_asyncio import AsyncIOMotorClient

from app.clinical import workspace
from app.patients.repository import PATIENTS, STATE, STATE_ID


@unittest.skipUnless(os.environ.get("REHAB_TEST_MONGO_URI"), "isolated replica-set URI not supplied")
class CenterGrantMongoTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        uri = os.environ["REHAB_TEST_MONGO_URI"]
        if not uri.startswith("mongodb://127.0.0.1:"):
            raise RuntimeError("only an explicit loopback test instance is allowed")
        self.client = AsyncIOMotorClient(uri, serverSelectionTimeoutMS=4000)
        self.addCleanup(self.client.close)
        self.db = self.client["rehab_center_grants_" + uuid4().hex]
        self.assertTrue((await self.client.admin.command("hello")).get("setName"))
        self.addAsyncCleanup(self.client.drop_database, self.db.name)
        self.admin = SimpleNamespace(id=str(ObjectId()), role="admin")
        self.second_admin = SimpleNamespace(id=str(ObjectId()), role="admin")
        self.doctor = SimpleNamespace(id=str(ObjectId()), role="doctor")
        self.patient_id = str(ObjectId())
        await self.db.users.insert_many([
            {"_id": ObjectId(self.admin.id), "role": "admin"},
            {"_id": ObjectId(self.second_admin.id), "role": "admin"},
            {"_id": ObjectId(self.doctor.id), "role": "doctor",
             "source_project_id": 4, "source_center_id": 9},
        ])

    async def _add_patient(self, canonical=False):
        patient = {"source_project_id": 4, "source_center_id": 2, "practitioners": [self.doctor.id]}
        if canonical:
            await self.db[STATE].insert_one({"_id": STATE_ID, "mode": "canonical", "schema_version": 1})
            await self.db[PATIENTS].insert_one({
                **patient, "patient_id": self.patient_id, "status": "active", "schema_version": 1})
        else:
            await self.db.users.insert_one({**patient, "_id": ObjectId(self.patient_id), "role": "patient"})

    async def _request(self, status="source_approved", remote_share_id=None):
        result = await self.db.share_requests.insert_one({
            "patient_id": self.patient_id, "target_project_id": 8, "reason": "会诊",
            "status": status, "remote_share_id": remote_share_id, "requested_by": self.admin.id,
        })
        return str(result.inserted_id)

    async def _race_at_patient_fence(self, first, second):
        original = workspace._fence_center_grant_patient
        ready = asyncio.Event()
        arrivals = 0

        async def fenced(context, patient):
            nonlocal arrivals
            arrivals += 1
            if arrivals == 2:
                ready.set()
            await asyncio.wait_for(ready.wait(), 15)
            await original(context, patient)

        with patch.object(workspace, "_fence_center_grant_patient", new=fenced):
            results = await asyncio.gather(first, second, return_exceptions=True)
        self.assertGreaterEqual(arrivals, 2)
        succeeded = [result for result in results if isinstance(result, dict)]
        failed = [result for result in results if isinstance(result, HTTPException)]
        self.assertEqual(len(succeeded), 1, results)
        self.assertEqual(len(failed), 1, results)
        return succeeded[0], failed[0]

    async def _check_grant_races(self, *, canonical):
        await self._add_patient(canonical=canonical)
        first = await self._request()
        second = await self._request()
        expiry = datetime.now(timezone.utc) + timedelta(hours=1)
        scope = await workspace.scope_status(self.db, self.doctor, self.patient_id)
        self.assertFalse(scope["clinical_access"], "a source approval itself grants no access")

        winner, conflict = await self._race_at_patient_fence(
            workspace.create_center_grant(self.db, self.admin, first, 9, "会诊", expiry),
            workspace.create_center_grant(self.db, self.second_admin, second, 9, "会诊", expiry),
        )
        self.assertEqual((conflict.status_code, conflict.detail["code"]), (409, "CENTER_GRANT_EXISTS"))
        self.assertEqual(await self.db.center_grants.count_documents({"status": "active"}), 1)
        self.assertTrue((await workspace.scope_status(self.db, self.doctor, self.patient_id))["share_granted"])

        revoked, missing = await self._race_at_patient_fence(
            workspace.revoke_center_grant(self.db, self.admin, winner["id"]),
            workspace.revoke_center_grant(self.db, self.second_admin, winner["id"]),
        )
        self.assertEqual((missing.status_code, missing.detail["code"]), (404, "GRANT_NOT_ACTIVE"))
        self.assertEqual(revoked["status"], "revoked")
        scope = await workspace.scope_status(self.db, self.doctor, self.patient_id)
        self.assertEqual(scope["reason_code"], "CENTER_GRANT_REQUIRED")

    async def test_grants_and_revocations_serialize_in_legacy_domain(self):
        await self._check_grant_races(canonical=False)

    async def test_grants_and_revocations_serialize_in_canonical_domain(self):
        await self._check_grant_races(canonical=True)

    async def test_source_reply_cannot_overwrite_a_concurrent_withdrawal(self):
        await self._add_patient()
        request_id = await self._request("pending_source_authorization", remote_share_id=42)
        started, release = asyncio.Event(), asyncio.Event()

        async def contact(action, remote_id):
            self.assertEqual(remote_id, 42)
            if action == "read":
                started.set()
                await asyncio.wait_for(release.wait(), 15)
                return {"status": "approved", "access_granted": True}
            self.assertEqual(action, "withdraw")
            return {"status": "withdrawn", "access_granted": False}

        with patch.object(workspace, "_contact_source", new=contact):
            listing = asyncio.create_task(workspace.list_shares(self.db, self.admin, self.patient_id))
            try:
                await asyncio.wait_for(started.wait(), 15)
                withdrawn = await workspace.withdraw_share(self.db, self.admin, request_id)
                self.assertEqual(withdrawn["status"], "withdrawn")
            finally:
                release.set()
                shares = await listing
        self.assertEqual(shares[0]["status"], "withdrawn")
        self.assertFalse(shares[0]["can_withdraw"])
        self.assertFalse(shares[0]["access_granted"])
        self.assertEqual(
            (await self.db.share_requests.find_one({"_id": ObjectId(request_id)}))["status"], "withdrawn")
        with self.assertRaises(HTTPException) as rejected:
            await workspace.create_center_grant(
                self.db, self.admin, request_id, 9, "会诊", datetime.now(timezone.utc) + timedelta(hours=1))
        self.assertEqual(rejected.exception.detail["code"], "SHARE_NOT_APPROVED")
