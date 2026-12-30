"""Real transaction, canonical identity, and consent revocation races.

Run only against an explicitly configured loopback replica set:
REHAB_TEST_CONSENT_URI='mongodb://127.0.0.1:37027/?directConnection=true'
"""
import asyncio
import os
import unittest
from unittest.mock import patch
from uuid import uuid4

from bson import ObjectId
from fastapi import HTTPException
from motor.motor_asyncio import AsyncIOMotorClient

from app.core.patient_access import PatientAccessError, patient_domain_context
from app.directory import records
from app.patients.repository import ClinicalPatientRepository

URI = os.environ.get("REHAB_TEST_CONSENT_URI")
STATE = "patient_domain_state"
STATE_ID = "clinical-patients-v1"


@unittest.skipUnless(URI, "set REHAB_TEST_CONSENT_URI to an isolated local replica set")
class ConsentReplicaSetTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        if not URI.startswith(("mongodb://127.0.0.1:", "mongodb://localhost:")):
            self.fail("only an explicit loopback test URI is accepted")
        self.client = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=5000)
        self.db = self.client["consent_records_" + uuid4().hex]
        self.rival = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=5000)
        self.rival_db = self.rival[self.db.name]
        self.account_id = ObjectId()
        self.patient_id = str(ObjectId())
        self.document_id = ObjectId()
        await self.db[STATE].insert_one({"_id": STATE_ID, "mode": "canonical", "schema_version": 1})
        await self.db.users.insert_one({"_id": self.account_id, "role": "patient", "is_active": True})
        await self.db.clinical_patients.insert_one({
            "_id": ObjectId(), "patient_id": self.patient_id, "status": "active",
            "practitioners": [], "health_managers": [],
        })
        await self.db.patient_account_links.insert_one({
            "_id": "explicit:" + self.patient_id,
            "account_id": str(self.account_id), "account_document_id": self.account_id,
            "patient_id": self.patient_id, "source": "explicit_binding",
            "schema_version": 1, "status": "verified",
            "bound_at": records._now(),
            "audit": [{"reviewer": "test reviewer", "evidence_reference": "test://verified-binding",
                       "operation": "explicit_binding", "at": records._now()}],
        })
        await self.db.consent_documents.insert_one({
            "_id": self.document_id, "patient_id": self.patient_id,
            "title": "隔离副本集测试同意书", "body": "测试正文", "status": "pending",
        })
        self.actor = type("Actor", (), {"id": self.account_id, "role": "patient"})()

    async def asyncTearDown(self):
        await self.client.drop_database(self.db.name)
        self.client.close()
        self.rival.close()

    async def test_changed_account_role_blocks_status_change(self):
        user_id = ObjectId()
        await self.db.users.insert_one({"_id": user_id, "role": "doctor", "is_active": True})
        with self.assertRaises(HTTPException):
            await records.set_account_active(self.db, str(user_id), False, expected_role="patient")
        self.assertTrue((await self.db.users.find_one({"_id": user_id}))["is_active"])
        result = await records.set_account_active(self.db, str(user_id), False, expected_role="doctor")
        self.assertIs(result["is_active"], False)

    async def test_canonical_account_maps_to_clinical_patient_and_signature_commits(self):
        listed = await records.list_consents(self.db, self.actor)
        self.assertEqual([row["patient_id"] for row in listed], [self.patient_id])
        detail = await records.read_consent(self.db, self.actor, str(self.document_id))
        self.assertEqual(detail["patient_id"], self.patient_id)

        signed = await records.sign_consent(self.db, self.actor, str(self.document_id), "测试患者", True)
        stored = await self.db.consent_documents.find_one({"_id": self.document_id})
        link = await self.db.patient_account_links.find_one({"account_id": str(self.account_id)})
        patient = await self.db.clinical_patients.find_one({"patient_id": self.patient_id})
        account = await self.db.users.find_one({"_id": self.account_id})
        self.assertEqual(signed["status"], "signed")
        self.assertEqual(stored["status"], "signed")
        self.assertEqual(stored["signed_name"], "测试患者")
        self.assertGreater(link.get("_consent_access_fence", 0), 0)
        self.assertGreater(patient.get("_fence_consent", 0), 0)
        self.assertGreater(account.get("_access_fence", 0), 0)

    async def test_concurrent_accept_and_decline_have_one_winner_and_one_conflict(self):
        arrived = 0
        both_arrived = asyncio.Event()
        original_context = patient_domain_context

        async def context_barrier(db, *, session=None):
            nonlocal arrived
            context = await original_context(db, session=session)
            if arrived < 2:
                arrived += 1
                if arrived == 2:
                    both_arrived.set()
                await asyncio.wait_for(both_arrived.wait(), timeout=10)
            return context

        with patch("app.directory.records.patient_domain_context", new=context_barrier):
            outcomes = await asyncio.gather(
                records.sign_consent(self.db, self.actor, str(self.document_id), "测试患者", True),
                records.sign_consent(self.db, self.actor, str(self.document_id), "", False),
                return_exceptions=True,
            )
        success = [item for item in outcomes if isinstance(item, dict)]
        conflicts = [item for item in outcomes if isinstance(item, HTTPException)]
        stored = await self.db.consent_documents.find_one({"_id": self.document_id})
        self.assertEqual(len(success), 1, outcomes)
        self.assertEqual(len(conflicts), 1, outcomes)
        self.assertEqual(conflicts[0].status_code, 409)
        self.assertEqual(stored["status"], success[0]["status"])
        self.assertIn(stored["status"], {"signed", "declined"})

    async def test_binding_revocation_wins_before_concurrent_signature_commit(self):
        authorization_checked = asyncio.Event()
        revocation_committed = asyncio.Event()
        original_context = patient_domain_context
        first_check = True

        class GatedContext:
            def __init__(self, context):
                self._context = context
                self.is_canonical = context.is_canonical

            async def ensure_self_patient_access(self, actor, patient_id=None):
                nonlocal first_check
                result = await self._context.ensure_self_patient_access(actor, patient_id)
                if first_check:
                    first_check = False
                    authorization_checked.set()
                    await asyncio.wait_for(revocation_committed.wait(), timeout=10)
                return result

            def __getattr__(self, name):
                return getattr(self._context, name)

        async def context_gate(db, *, session=None):
            return GatedContext(await original_context(db, session=session))

        async def signature_attempt():
            return await records.sign_consent(self.db, self.actor, str(self.document_id), "测试患者", True)

        with patch("app.directory.records.patient_domain_context", new=context_gate):
            signature = asyncio.create_task(signature_attempt())
            await asyncio.wait_for(authorization_checked.wait(), timeout=10)
            await ClinicalPatientRepository(self.rival_db).disable_account_link(
                self.patient_id, reviewer="test reviewer", evidence_reference="test://revocation")
            revocation_committed.set()
            with self.assertRaises(PatientAccessError):
                await asyncio.wait_for(signature, timeout=15)

        stored = await self.db.consent_documents.find_one({"_id": self.document_id})
        link = await self.db.patient_account_links.find_one({"patient_id": self.patient_id})
        self.assertEqual(stored["status"], "pending")
        self.assertEqual(link["status"], "disabled")

    async def test_failure_after_authorization_writes_rolls_back_all_fences(self):
        with patch("app.directory.records._now", side_effect=RuntimeError("forced transaction failure")):
            with self.assertRaisesRegex(RuntimeError, "forced transaction failure"):
                await records.sign_consent(self.db, self.actor, str(self.document_id), "测试患者", True)
        stored = await self.db.consent_documents.find_one({"_id": self.document_id})
        account = await self.db.users.find_one({"_id": self.account_id})
        link = await self.db.patient_account_links.find_one({"patient_id": self.patient_id})
        patient = await self.db.clinical_patients.find_one({"patient_id": self.patient_id})
        self.assertEqual(stored["status"], "pending")
        self.assertNotIn("_access_fence", account)
        self.assertNotIn("_consent_access_fence", link)
        self.assertNotIn("_fence_consent", patient)


    async def test_project_consent_recovers_uncertain_delivery_and_pins_source(self):
        import httpx
        import json
        from app.core.config import settings, ProjectConsentTemplate
        from app.directory import project_consent as flow
        from app.directory.router import SignatureWrite
        from app.integrations.forms.client import FormPlatformClient
        from types import SimpleNamespace

        origin = "https://medvault.invalid"
        template = ProjectConsentTemplate(origin=origin, project_id=23, key="study", version="v2",
            title="随访知情同意书", body="演示正文", delivery_enabled=True)
        source = {"system": "form-platform-11344", "environment": "pilot"}
        ref = dict(source=source, project_id=23, center_id=4, subject_id=5, patient_id=6, patient_archive_id=7)
        scope = dict(project_id=23, project_name="康复项目", centers=[4], origin=origin, source=source)
        link = dict(status="verified", verified_at=records._now(), verified_by="reviewer", reference=ref,
                    source_origin=origin, evidence_reference="fixture", local_patient_id=self.patient_id)
        await self.db.external_patient_links.insert_one(link)
        calls = []
        remote = {}
        def receive(request):
            body = json.loads(request.content)
            key = request.headers["Idempotency-Key"]
            self.assertEqual(key, body["submission_id"])
            calls.append(body)
            receipt = remote.setdefault(key, dict(status="accepted", submission_id=key, version="v2",
                payload_hash=body["payload_hash"], receipt_id="receipt-1"))
            if len(calls) == 1:
                raise httpx.ReadTimeout("response lost")
            if len(calls) == 2:
                return httpx.Response(200, json={**receipt, "payload_hash": "other"})
            if len(calls) == 3:
                return httpx.Response(302, headers={"Location": "/other"}, json=receipt)
            return httpx.Response(200, json=receipt)

        client = FormPlatformClient(origin, "fixture", "test", 3, transport=httpx.MockTransport(receive))
        doctor = SimpleNamespace(id=str(ObjectId()), role="doctor")
        with patch.object(settings, "FORM_PLATFORM_CONSENT_TEMPLATES", [template]), \
             patch.object(FormPlatformClient, "from_settings", return_value=client), \
             patch.object(flow, "staff_project", return_value=scope), \
             patch.object(flow.invitations, "active_project", return_value=scope), \
             patch.object(flow.invitations.catalog_service, "patient_reference", return_value=ref):
            key = (await flow.templates(self.db, doctor))[0]["id"]
            async def issue():
                return await flow.issue(self.db, doctor, key, self.patient_id, "甲")
            results = await asyncio.gather(issue(), issue(), return_exceptions=True)
            self.assertEqual(sum(isinstance(x, HTTPException) and x.status_code == 409 for x in results), 1)
            row = next(x for x in results if isinstance(x, dict))
            identifier = str(row["_id"])
            async def sign(version, strokes):
                return await records.sign_consent(self.db, self.actor, identifier, "甲", True,
                                                  version=version, strokes=strokes)
            lines = [[(10, 30), (100, 150)]]
            with self.assertRaises(ValueError):
                SignatureWrite(signed_name="甲", accepted=True, strokes=[[(0, 501)]])
            with self.assertRaises(HTTPException):
                await records.sign_consent(self.db, self.actor, identifier, "", False, version="v1")
            self.assertFalse(await flow.visible(self.db, doctor, row))  # unassigned creator
            for version, strokes in (("v1", lines), ("v2", []), ("v2", [[(7, 8)]])):
                with self.assertRaises(HTTPException):
                    await sign(version, strokes)
            # Disabled delivery must not contact the proposed receipt service.
            template.delivery_enabled = False
            saved = await sign("v2", lines)
            self.assertFalse(calls)
            template.delivery_enabled = True
            self.assertEqual(saved["sync_status"], "pending")
            self.assertNotIn("strokes", saved)
            with self.assertRaises(HTTPException):
                await sign("v2", lines)
            async def retry():
                fresh = await records.read_consent(self.db, self.actor, identifier)
                return await flow.deliver(self.db, self.actor, fresh)
            self.assertEqual((await retry())["sync_status"], "pending")
            self.assertEqual((await retry())["sync_status"], "pending")
            self.assertEqual((await retry())["sync_status"], "pending")
            await self.db.external_patient_links.update_one({}, {"$set": {"status": "disabled"}})
            with self.assertRaises(HTTPException):
                await retry()
            self.assertNotIn(identifier, [r["id"] for r in await records.list_consents(self.db, self.actor)])
            self.assertEqual(len(calls), 3)
            await self.db.external_patient_links.update_one({}, {"$set": {"status": "verified"}})
            self.assertEqual((await retry())["sync_status"], "synced")
            self.assertEqual((await retry())["receipt_id"], "receipt-1")
            self.assertEqual(len(remote), 1)
            self.assertEqual(calls, [calls[0]] * 4)


if __name__ == "__main__":
    unittest.main()
