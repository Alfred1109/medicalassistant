"""Scheduled answer-change sync with independent workers sharing isolated MongoDB."""
import asyncio
from datetime import timedelta
import os
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from fastapi import HTTPException
from motor.motor_asyncio import AsyncIOMotorClient

from app.core.config import settings
from app.integrations.forms import change_sync, models
from app.integrations.forms.change_sync_runtime import ChangeSyncRuntime, MAX_PAGES
from app.integrations.forms.client import FormPlatformClient, FormPlatformError
from app.integrations.forms.router import read_change_sync

URI = os.getenv("REHAB_TEST_CHANGE_SYNC_MONGO_URI")
ORIGIN = "https://questionnaire.invalid"


def page(sequence, *, more=False):
    checkpoint = f"checkpoint-{sequence}"
    return {
        "data": [{
            "event_id": f"event-{sequence}", "seq": sequence,
            "event_type": "response.submitted", "subject_type": "response",
            "subject_id": sequence, "occurred_at": "2026-12-01T00:00:00Z", "revision": 1,
        }],
        "page": {"has_more": more, "sequence_scope": "global_filtered",
                 "next_cursor": checkpoint if more else None, "checkpoint_cursor": checkpoint},
    }


class ChangeSyncRuntimeAuthorizationTests(unittest.IsolatedAsyncioTestCase):
    async def test_only_admin_can_read_worker_status(self):
        for role in ("doctor", "patient"):
            with self.assertRaises(HTTPException) as denied:
                await read_change_sync(SimpleNamespace(role=role), object())
            self.assertEqual(denied.exception.status_code, 403)

    async def test_disabled_scheduler_does_not_access_storage(self):
        runtime = ChangeSyncRuntime()
        await runtime.start(object(), enabled=False, interval=1)
        self.assertIsNone(runtime.task)
        await runtime.stop()


@unittest.skipUnless(URI, "requires isolated MongoDB")
class ChangeSyncRuntimeTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=3000)
        self.second_client = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=3000)
        self.db = self.client["rehab_auto_answer_sync_test_" + uuid4().hex]
        self.cursors = self.db[change_sync.CURSOR_COLLECTION]
        self.runtime = ChangeSyncRuntime()
        self.source = SimpleNamespace(source_origin=ORIGIN, list_changes=AsyncMock())
        self.enterContext(patch.object(FormPlatformClient, "from_settings", return_value=self.source))
        self.enterContext(patch.object(settings, "FORM_CHANGE_SYNC_ENABLED", True))

    async def asyncTearDown(self):
        await self.runtime.stop()
        await self.client.drop_database(self.db.name)
        self.client.close()
        self.second_client.close()

    async def status(self):
        return (await read_change_sync(SimpleNamespace(role="admin"), self.db))["automatic"]

    async def tick(self):
        await self.runtime.run_if_due(self.db, 30)

    async def initialize(self):
        await change_sync.initialize_cursor(self.db, "checkpoint-0", "test-admin", source_origin=ORIGIN)

    async def due(self):
        await self.cursors.update_one({}, {"$set": {"automatic.next_attempt_at": models.utcnow()}})

    async def test_absent_cursor_waits_without_reading_or_creating_state(self):
        await self.tick()
        self.assertEqual((await self.status())["status"], "waiting_for_cursor")
        self.assertIsNone(await self.cursors.find_one({}))
        self.source.list_changes.assert_not_awaited()

    async def test_workers_serialize_and_resume_after_bounded_backlog(self):
        await self.initialize()
        entered, release = asyncio.Event(), asyncio.Event()

        async def remote(cursor, *, limit):
            number = int(cursor.rsplit("-", 1)[1]) + 1
            if number == 1:
                entered.set()
                await release.wait()
            return page(number, more=number < MAX_PAGES + 1)

        self.source.list_changes.side_effect = remote
        first = asyncio.create_task(self.tick())
        try:
            await asyncio.wait_for(entered.wait(), timeout=5)
            self.assertEqual((await self.status())["status"], "running")
            await ChangeSyncRuntime().run_if_due(self.second_client[self.db.name], 30)
            self.source.list_changes.assert_awaited_once()
        finally:
            release.set()
            await first
        self.assertEqual(self.source.list_changes.await_count, MAX_PAGES)
        self.assertEqual((await self.cursors.find_one({}))["last_seq"], MAX_PAGES)
        await self.tick()
        self.assertEqual(self.source.list_changes.await_count, MAX_PAGES)
        await self.due()
        await self.tick()
        self.assertEqual(await self.db[change_sync.EVENT_COLLECTION].count_documents({}), MAX_PAGES + 1)
        status = await self.status()
        self.assertEqual(status["status"], "succeeded")
        self.assertIsNotNone(status["last_success_at"])
        self.assertNotIn("checkpoint", str(status))
        self.assertNotIn("lease_id", str(status))

    async def test_temporary_failure_keeps_last_committed_page_and_recovers_after_backoff(self):
        await self.initialize()
        self.source.list_changes.side_effect = (
            page(1, more=True), FormPlatformError("private upstream payload", status_code=503))
        await self.tick()
        status = await self.status()
        self.assertEqual((status["status"], status["failure_code"], status["consecutive_failures"]),
                         ("retrying", "CHANGE_SOURCE_UNAVAILABLE", 1))
        self.assertNotIn("private upstream payload", str(status))
        self.assertEqual((await self.cursors.find_one({}))["cursor"], "checkpoint-1")
        await self.tick()
        self.assertEqual(self.source.list_changes.await_count, 2)
        await self.due()
        self.source.list_changes.side_effect = None
        self.source.list_changes.return_value = page(2)
        await self.tick()
        self.source.list_changes.assert_awaited_with("checkpoint-1", limit=50)
        status = await self.status()
        self.assertEqual((status["status"], status["failure_code"], status["consecutive_failures"]),
                         ("succeeded", None, 0))

    async def test_expired_cursor_requires_operator_and_new_checkpoint_unblocks(self):
        await self.initialize()
        self.source.list_changes.side_effect = FormPlatformError(
            "expired", status_code=410, remote_code="cursor_expired")
        await self.tick()
        status = await self.status()
        self.assertEqual((status["status"], status["failure_code"]), ("attention_required", "CURSOR_EXPIRED"))
        stored = await self.cursors.find_one({})
        self.assertEqual(stored["cursor"], "checkpoint-0")
        await self.cursors.update_one({}, {"$set": {
            "cursor": "operator-approved-checkpoint",
            "updated_at": stored["automatic"]["last_finished_at"] + timedelta(milliseconds=1),
        }})
        self.assertEqual((await self.status())["status"], "pending")
        self.source.list_changes.side_effect = None
        self.source.list_changes.return_value = page(1)
        await self.tick()
        self.source.list_changes.assert_awaited_with("operator-approved-checkpoint", limit=50)
        self.assertEqual((await self.status())["status"], "succeeded")

    async def test_reclaim_expired_lease_and_preserve_old_owner_fence(self):
        await self.initialize()
        await self.cursors.update_one({}, {"$set": {
            "automatic.lease_id": "dead-process", "automatic.status": "running",
            "automatic.lease_until": models.utcnow() - timedelta(seconds=1),
        }})
        self.assertEqual((await self.status())["failure_code"], "CHANGE_SYNC_INTERRUPTED")
        self.source.list_changes.return_value = page(1)
        await self.tick()
        with self.assertRaises(change_sync.FormIntegrationError) as denied:
            await change_sync.pull_changes(self.db, self.source, lease_id="dead-process")
        self.assertEqual(denied.exception.error_code, "CURSOR_CONFLICT")
        self.source.list_changes.assert_awaited_once()
        self.assertEqual((await self.status())["status"], "succeeded")

    async def test_healthy_shutdown_releases_live_lease(self):
        await self.initialize()
        entered = asyncio.Event()

        async def wait_for_shutdown(cursor, *, limit):
            entered.set()
            await asyncio.Future()

        self.source.list_changes.side_effect = wait_for_shutdown
        await self.runtime.start(self.db, enabled=True, interval=1)
        await asyncio.wait_for(entered.wait(), timeout=5)
        await self.runtime.stop()
        self.assertEqual((await self.status())["status"], "pending")
        self.assertNotIn("lease_id", (await self.cursors.find_one({}))["automatic"])
