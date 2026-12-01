"""Continuously consume the authorized answer-change cursor in bounded batches."""
import asyncio
from contextlib import suppress
from datetime import timedelta
from uuid import uuid4

from pymongo import ReturnDocument
from pymongo.errors import PyMongoError

from app.core.logging import app_logger as logger
from app.integrations.forms import change_sync, models
from app.integrations.forms.client import FormPlatformClient, FormPlatformError
from app.integrations.forms.service import FormIntegrationError

MAX_PAGES = 5
BATCH_TIMEOUT_SECONDS = 90
LEASE_SECONDS = 120
ATTENTION_CODES = {
    "CURSOR_EXPIRED", "CURSOR_SOURCE_CHANGED", "INVALID_CURSOR",
    "CHANGE_SEQUENCE_GAP", "CHANGE_SEQUENCE_CONFLICT", "CHANGE_EVENT_CONFLICT",
    "FORM_PLATFORM_NOT_CONFIGURED", "CHANGE_SOURCE_FORBIDDEN",
}


class ChangeSyncRuntime:
    def __init__(self):
        self.task = None

    async def start(self, db, *, enabled, interval):
        await self.stop()
        if enabled:
            self.task = asyncio.create_task(self._run(db, interval), name="form-change-sync")

    async def stop(self):
        if self.task is not None:
            self.task.cancel()
            with suppress(asyncio.CancelledError):
                await self.task
            self.task = None

    async def _run(self, db, interval):
        while True:
            try:
                await self.run_if_due(db, interval)
            except Exception:
                # A failure reaching the cursor store cannot be recorded there.
                logger.error("Automatic answer-change sync could not record status")
            await asyncio.sleep(interval)

    async def run_if_due(self, db, interval):
        cursors = db[change_sync.CURSOR_COLLECTION]
        lease = uuid4().hex
        now = models.utcnow()
        claimed = await cursors.find_one_and_update({
            "_id": change_sync.CURSOR_ID,
            "$and": [
                {"$or": [
                    {"automatic.lease_until": None}, {"automatic.lease_until": {"$lte": now}},
                ]},
                {"$or": [
                    {"automatic.next_attempt_at": None}, {"automatic.next_attempt_at": {"$lte": now}},
                    # A successful manual page or reconciliation can recover immediately.
                    {"$expr": {"$gt": ["$updated_at", "$automatic.last_finished_at"]}},
                ]},
            ],
        }, {"$set": {
            "automatic.lease_id": lease,
            "automatic.lease_until": now + timedelta(seconds=LEASE_SECONDS),
            "automatic.status": "running",
            "automatic.last_attempt_at": now,
        }}, return_document=ReturnDocument.BEFORE)
        if claimed is None:
            return
        previous = claimed.get("automatic") or {}
        holder = {"_id": change_sync.CURSOR_ID, "automatic.lease_id": lease}
        release = {"automatic.lease_id": "", "automatic.lease_until": ""}
        try:
            failure = await self._consume(db, lease)
        except asyncio.CancelledError:
            previous_status = previous.get("status", "pending")
            if previous_status == "running":
                previous_status = "pending"
            with suppress(PyMongoError, asyncio.TimeoutError):
                await asyncio.wait_for(cursors.update_one(
                    holder, {"$set": {"automatic.status": previous_status}, "$unset": release}), timeout=3)
            raise
        finished = models.utcnow()
        fields = {"status": "succeeded", "last_finished_at": finished,
                  "consecutive_failures": 0, "failure_code": None}
        delay = interval
        if failure == "CURSOR_CONFLICT":
            # An operator or a new worker advanced the cursor. Retry without claiming success.
            fields["status"] = "pending"
        elif failure:
            last_finished = previous.get("last_finished_at")
            cursor_updated = claimed.get("updated_at")
            count = previous.get("consecutive_failures", 0)
            if last_finished and cursor_updated and cursor_updated > last_finished:
                count = 0
            count += 1
            delay = max(interval, min(300, interval * 2 ** min(count, 8)))
            fields.update(status="attention_required" if failure in ATTENTION_CODES else "retrying",
                          consecutive_failures=count, failure_code=failure)
        else:
            fields["last_success_at"] = finished
        fields["next_attempt_at"] = finished + timedelta(seconds=delay)
        result = await cursors.update_one(
            holder,
            {"$set": {f"automatic.{name}": value for name, value in fields.items()},
             "$unset": release},
        )
        if result.matched_count and failure and failure != "CURSOR_CONFLICT" and (
                fields["consecutive_failures"] == 1 or previous.get("failure_code") != failure):
            logger.error("Automatic answer-change sync needs attention: %s", failure)
        elif result.matched_count and not failure and previous.get("failure_code"):
            logger.info("Automatic answer-change sync recovered")

    async def _consume(self, db, lease):
        try:
            client = FormPlatformClient.from_settings()
            await asyncio.wait_for(self._pull_pages(db, client, lease), timeout=BATCH_TIMEOUT_SECONDS)
        except FormPlatformError:
            return "FORM_PLATFORM_NOT_CONFIGURED"
        except FormIntegrationError as exc:
            return exc.error_code
        except asyncio.TimeoutError:
            return "CHANGE_SYNC_TIMEOUT"
        except PyMongoError:
            return "CHANGE_STORAGE_UNAVAILABLE"
        except Exception:
            return "CHANGE_SYNC_FAILED"
        return None

    async def _pull_pages(self, db, client, lease):
        for _ in range(MAX_PAGES):
            page = await change_sync.pull_changes(db, client, lease_id=lease)
            if not page["has_more"]:
                return


change_sync_runtime = ChangeSyncRuntime()
