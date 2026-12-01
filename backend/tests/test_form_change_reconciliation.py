"""Exercise recovery with real Mongo snapshot transactions in an isolated schema."""
import os
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

from bson import ObjectId
from fastapi import HTTPException
from motor.motor_asyncio import AsyncIOMotorClient

from app.core.exceptions import AppBaseException
from app.integrations.forms import change_reconciliation as reconciliation, change_sync, models
from app.integrations.forms.client import FormPlatformError
from app.integrations.forms.router import read_change_reconciliation
from app.integrations.forms.service import FormIntegrationError
from app.services.followup_service import FollowupService

URI = os.getenv("REHAB_TEST_CHANGE_RECONCILIATION_MONGO_URI")
ORIGIN = "https://source.invalid"
REFS = {"project_id": 2, "center_id": 3, "form_id": 4, "subject_id": 5}


def response(response_id, revision=1, status="submitted", **fields):
    return {"response_id": response_id, "revision": revision, "status": status,
            **REFS, "answers": ["never copy this"], **fields}


def snapshot(rows, next_cursor=None, checkpoint="current-checkpoint"):
    return {"data": rows, "page": {
        "has_more": next_cursor is not None, "next_cursor": next_cursor,
        "checkpoint_cursor": checkpoint, "checkpoint_seq": 120,
    }}


class ChangeReconciliationAuthorizationTests(unittest.IsolatedAsyncioTestCase):
    async def test_non_admin_cannot_read_differences(self):
        with self.assertRaises(HTTPException) as denied:
            await read_change_reconciliation(SimpleNamespace(role="doctor"), object())
        self.assertEqual(denied.exception.status_code, 403)


@unittest.skipUnless(URI, "requires isolated MongoDB replica set")
class ChangeReconciliationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=5000)
        self.db = self.client["rehab_reconciliation_test_" + uuid4().hex]
        self.source = SimpleNamespace(source_origin=ORIGIN, list_change_snapshot=AsyncMock(),
                                      list_changes=AsyncMock(return_value={
                                          "data": [], "page": {"sequence_scope": "global_filtered"},
                                      }))

    async def asyncTearDown(self):
        await self.client.drop_database(self.db.name)
        self.client.close()

    async def make_task(self, response_id, revision=None):
        link_id, task_id = ObjectId(), ObjectId()
        patient_id = str(ObjectId())
        await self.db.external_patient_links.insert_one({
            "_id": link_id, "local_patient_id": patient_id, "source_origin": ORIGIN,
        })
        confirmation = {"response_id": response_id, "remote_status": "submitted", "answers": [1, 2]}
        if revision is not None:
            confirmation["revision"] = revision
        await self.db[models.COLLECTION_NAME].insert_one({
            "_id": task_id, "patient_id": patient_id, "status": models.TASK_STATUS_CONFIRMED,
            "remote_refs": {"project_id": 2, "center_id": 3, "questionnaire_id": 4, "subject_id": 5},
            "reviewed_context": {"patient_link_id": str(link_id)}, "confirmation": confirmation,
        })
        return task_id, confirmation

    async def ready(self):
        run = await reconciliation.start(self.db, self.source, "admin")
        while run["has_more"]:
            run = await reconciliation.advance(self.db, self.source, run["run_id"])
        return run

    async def finish(self, ready, ack=False):
        return await reconciliation.apply(self.db, self.source, ready["run_id"],
                                          actor_id="admin", acknowledge_differences=ack)

    async def test_paged_recovery_preserves_evidence_and_sets_resume_cursor_after_review(self):
        await change_sync.initialize_cursor(self.db, "expired-checkpoint", "admin", source_origin=ORIGIN)
        matched, _ = await self.make_task(1, 1)
        voided, original = await self.make_task(2, 1)
        unknown, _ = await self.make_task(3)
        missing, _ = await self.make_task(4, 1)
        mismatch, _ = await self.make_task(5, 1)
        self.source.list_change_snapshot.side_effect = [
            snapshot([response(1), response(2, 2, "voided")], "next"),
            snapshot([response(3), response(5, subject_id=99), response(6)]),
        ]
        self.assertIsNone(await reconciliation.status(self.db))
        ready = await self.ready()
        self.assertEqual(ready["status"], "ready")
        self.assertEqual(ready["counts"], {
            "source_rows": 5, "local_rows": 5, "matched": 1, "source_only": 2,
            "revision_changed": 0, "status_changed": 1, "unknown_revision": 1,
            "missing_source": 1, "reference_mismatch": 1,
        })
        self.assertEqual(
            {item["task_id"] for item in ready["differences"]},
            set(map(str, [voided, unknown, missing, mismatch])),
        )
        first = await reconciliation.list_differences(self.db, ready["run_id"], offset=0, limit=5)
        self.assertEqual(first["next_offset"], 5)
        self.assertEqual(first["items"][-1]["reason"], "source_only")
        self.assertEqual(first["items"][-1]["source_status"], "submitted")
        changed = next(item for item in first["items"] if item["reason"] == "status_changed")
        self.assertEqual((changed["local_status"], changed["source_status"]), ("submitted", "voided"))
        second = await reconciliation.list_differences(self.db, ready["run_id"], offset=5, limit=5)
        self.assertIsNone(second["next_offset"])
        self.assertEqual(second["items"][0]["response_id"], 6)
        self.assertEqual((await reconciliation.start(self.db, self.source, "admin"))["run_id"], ready["run_id"])
        with self.assertRaises(FormIntegrationError) as review:
            await self.finish(ready)
        self.assertEqual(review.exception.error_code, "CHANGE_RECONCILIATION_REVIEW_REQUIRED")
        before = await self.db[change_sync.CURSOR_COLLECTION].find_one({})
        self.assertEqual(before["cursor"], "expired-checkpoint")
        applied = await self.finish(ready, ack=True)
        self.assertEqual(applied["status"], "applied")
        self.assertEqual(await self.finish(ready), applied)
        self.source.list_changes.assert_called_once_with("current-checkpoint", limit=1)
        state = await self.db[change_sync.CURSOR_COLLECTION].find_one({})
        self.assertEqual((state["cursor"], state["last_seq"]), ("current-checkpoint", 120))
        stored = await self.db[models.COLLECTION_NAME].find_one({"_id": voided})
        self.assertEqual(stored["confirmation"], original)
        self.assertTrue(models.has_reconciliation_discrepancy(stored, 2))
        with self.assertRaisesRegex(AppBaseException, "历史对账发现外部答卷差异"):
            await FollowupService(self.db)._verified_external_review_evidence(
                {"effective_response": {"task_id": str(voided), "response_id": 2}}, session=None,
            )
        self.assertFalse(models.has_reconciliation_discrepancy(
            await self.db[models.COLLECTION_NAME].find_one({"_id": matched}), 1))
        self.assertEqual(await self.db[reconciliation.ROWS].count_documents({"answers": {"$exists": True}}), 0)
        await self.db[models.COLLECTION_NAME].update_one(
            {"_id": voided}, {"$set": {"source_attention": {"response_id": 2}}},
        )
        self.source.list_change_snapshot.side_effect = None
        self.source.list_change_snapshot.return_value = snapshot([response(2)])
        repeated = await self.ready()
        self.assertNotEqual(repeated["run_id"], ready["run_id"])
        refreshed = await self.db[models.COLLECTION_NAME].find_one({"_id": voided})
        self.assertEqual(refreshed["confirmation"], original)
        self.assertFalse(models.has_reconciliation_discrepancy(refreshed, 2))
        self.assertTrue(models.has_source_change(refreshed, 2))
        self.assertEqual(await self.db[reconciliation.ROWS].count_documents({
            "run_id": ObjectId(ready["run_id"]),
        }), 0)
        self.assertEqual(await self.db[reconciliation.AUDIT].count_documents({}), 1)
        audit = await self.db[reconciliation.AUDIT].find_one({"_id": ObjectId(ready["run_id"])})
        self.assertTrue(audit["differences_acknowledged"])
        self.assertEqual((audit["started_by"], audit["applied_by"]), ("admin", "admin"))
        self.assertEqual(audit["counts"], ready["counts"])
        self.assertTrue({"cursor", "checkpoint", "answers", "differences"}.isdisjoint(audit))

    async def test_cursor_advance_during_scan_is_not_overwritten(self):
        await change_sync.initialize_cursor(self.db, "before-scan", "admin", source_origin=ORIGIN)
        self.source.list_change_snapshot.return_value = snapshot([])
        ready = await self.ready()
        await self.db[change_sync.CURSOR_COLLECTION].update_one({}, {"$set": {"cursor": "concurrent"}})
        self.assertEqual((await self.finish(ready))["status"], "stale")
        self.assertEqual((await self.db[change_sync.CURSOR_COLLECTION].find_one({}))["cursor"], "concurrent")
        self.assertEqual(await self.db[reconciliation.AUDIT].count_documents({}), 0)

    async def test_poll_at_same_checkpoint_does_not_invalidate_reconciliation(self):
        await change_sync.initialize_cursor(self.db, "before-scan", "admin", source_origin=ORIGIN)
        self.source.list_change_snapshot.return_value = snapshot([])
        ready = await self.ready()
        self.source.list_changes.return_value = {"data": [], "page": {
            "sequence_scope": "global_filtered", "checkpoint_cursor": "before-scan",
            "has_more": False, "next_cursor": None,
        }}
        await change_sync.pull_changes(self.db, self.source)
        self.assertEqual((await self.finish(ready))["status"], "applied")

    async def test_checkpoint_expiry_leaves_existing_cursor_intact(self):
        await change_sync.initialize_cursor(self.db, "expired-checkpoint", "admin", source_origin=ORIGIN)
        self.source.list_change_snapshot.return_value = snapshot([])
        ready = await self.ready()
        self.source.list_changes.side_effect = FormPlatformError(
            "expired", status_code=410, remote_code="cursor_expired",
        )
        with self.assertRaises(FormIntegrationError) as expired:
            await self.finish(ready)
        self.assertEqual(expired.exception.error_code, "CHANGE_RECONCILIATION_EXPIRED")
        self.assertEqual((await reconciliation.status(self.db))["status"], "stale")
        self.assertEqual((await self.db[change_sync.CURSOR_COLLECTION].find_one({}))["cursor"], "expired-checkpoint")

    async def test_invalid_page_never_commits_staged_rows_or_cursor(self):
        run = await reconciliation.start(self.db, self.source, "admin")
        self.source.list_change_snapshot.return_value = snapshot([response(2), response(1)])
        with self.assertRaises(FormIntegrationError) as invalid:
            await reconciliation.advance(self.db, self.source, run["run_id"])
        self.assertEqual(invalid.exception.error_code, "INVALID_CHANGE_SNAPSHOT")
        self.assertEqual(await self.db[reconciliation.ROWS].count_documents({}), 0)
        self.assertIsNone(await self.db[change_sync.CURSOR_COLLECTION].find_one({}))
