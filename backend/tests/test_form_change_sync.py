"""Answer-change cursor: store events once and do not complete a follow-up."""
import unittest
from types import SimpleNamespace

import httpx
from bson import ObjectId
from fastapi import HTTPException
from pymongo.errors import DuplicateKeyError

from app.integrations.forms import models
from app.integrations.forms.change_sync import bootstrap_cursor, initialize_cursor, pull_changes, sync_status
from app.integrations.forms.client import FormPlatformClient, FormPlatformError
from app.integrations.forms.router import bootstrap_change_cursor, init_change_cursor, run_change_sync
from app.integrations.forms.router import ChangeCursorBody
from app.integrations.forms.service import FormIntegrationError


def _get(doc, key):
    current = doc
    for part in key.split("."):
        if not isinstance(current, dict) or part not in current:
            return None
        current = current[part]
    return current


def _matches(doc, query):
    for key, expected in query.items():
        if key == "$and":
            if not all(_matches(doc, item) for item in expected):
                return False
            continue
        if key == "$or":
            if not any(_matches(doc, item) for item in expected):
                return False
            continue
        if isinstance(expected, dict) and "$lt" in expected:
            actual = _get(doc, key)
            if not isinstance(actual, int) or not actual < expected["$lt"]:
                return False
            continue
        if isinstance(expected, dict) and "$exists" in expected:
            present = key in doc if "." not in key else _get(doc, key) is not None
            if present is not expected["$exists"]:
                return False
            continue
        if isinstance(expected, dict) and "$ne" in expected:
            if _get(doc, key) == expected["$ne"]:
                return False
            continue
        if _get(doc, key) != expected:
            return False
    return True


class Collection:
    def __init__(self):
        self.docs = []

    async def create_index(self, *args, **kwargs):
        return None

    async def insert_one(self, document):
        if document.get("_id") is not None and any(doc.get("_id") == document.get("_id") for doc in self.docs):
            raise DuplicateKeyError("duplicate _id")
        if "event_id" in document and any(doc.get("event_id") == document["event_id"] for doc in self.docs):
            raise DuplicateKeyError("duplicate event")
        self.docs.append(document)
        return SimpleNamespace(inserted_id=document.get("_id"))

    async def find_one(self, query, **kwargs):
        for doc in self.docs:
            if _matches(doc, query):
                return doc
        return None

    async def update_one(self, query, update, **kwargs):
        for doc in self.docs:
            if _matches(doc, query):
                doc.update(update.get("$set") or {})
                return SimpleNamespace(matched_count=1)
        return SimpleNamespace(matched_count=0)

    def find(self, query, **kwargs):
        return _Cursor([doc for doc in self.docs if _matches(doc, query)])


class _Cursor:
    def __init__(self, rows):
        self.rows = rows
        self._index = 0

    def __aiter__(self):
        return self

    async def __anext__(self):
        if self._index >= len(self.rows):
            raise StopAsyncIteration
        row = self.rows[self._index]
        self._index += 1
        return row


class Database:
    def __init__(self):
        self.integration_change_cursors = Collection()
        self.integration_change_events = Collection()
        self.integration_fill_tasks = Collection()
        self.external_patient_links = Collection()

    def __getitem__(self, name):
        return getattr(self, name)


def event(seq, event_id, event_type="response.voided", revision=2, response_id=42):
    return {"event_id": event_id, "seq": seq, "occurred_at": "2026-11-15T00:00:00Z",
            "event_type": event_type, "subject_type": "response", "subject_id": response_id,
            "revision": revision, "answers": ["must-not-be-stored"],
            "payload_ref": {"response_id": 42, "project_id": 1, "definition_sha256": "ab" * 32}}


def page(events, *, has_more=False, next_cursor=None):
    return {"data": events, "page": {"limit": 50, "has_more": has_more, "next_cursor": next_cursor}}


class Source:
    source_origin = "https://form.example"

    def __init__(self, body=None, error=None):
        self.body = body
        self.error = error
        self.calls = 0

    async def initial_change_cursor(self):
        self.calls += 1
        if self.error:
            raise self.error
        return {"cursor": "issued-start"}

    async def list_changes(self, cursor, *, limit=50):
        self.calls += 1
        self.seen = (cursor, limit)
        if self.error:
            raise self.error
        return self.body


class ChangeSyncTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.db = Database()
        link_id = ObjectId()
        self.db.external_patient_links.docs.append({
            "_id": link_id, "local_patient_id": "p1", "status": "verified",
            "source_origin": Source.source_origin,
        })
        self.task = {"_id": "task-1", "patient_id": "p1", "status": models.TASK_STATUS_CONFIRMED,
                     "reviewed_context": {"patient_link_id": link_id},
                     "confirmation": {"response_id": 42}, "session": {"response_id": 42}}
        self.db.integration_fill_tasks.docs.append(self.task)

    async def test_pull_refuses_to_start_at_zero(self):
        source = Source(page([]))
        with self.assertRaises(FormIntegrationError) as caught:
            await pull_changes(self.db, source)
        self.assertEqual(caught.exception.error_code, "CURSOR_NOT_INITIALIZED")
        self.assertEqual(source.calls, 0)

    async def test_cursor_is_stored_once(self):
        await initialize_cursor(self.db, "cursor-a", "admin-1")
        with self.assertRaises(FormIntegrationError) as caught:
            await initialize_cursor(self.db, "cursor-b", "admin-1")
        self.assertEqual(caught.exception.error_code, "CURSOR_ALREADY_SET")
        self.assertEqual(self.db.integration_change_cursors.docs[0]["cursor"], "cursor-a")

    async def test_bootstrap_uses_source_cursor_and_refuses_reinitialization_or_origin_change(self):
        source = Source()
        admin = SimpleNamespace(id="admin", role="admin")
        with self.assertRaises(HTTPException) as forbidden:
            await bootstrap_change_cursor(current_user=SimpleNamespace(role="doctor"), db=self.db, client=source)
        self.assertEqual(forbidden.exception.status_code, 403)
        self.assertEqual(source.calls, 0)
        await bootstrap_change_cursor(current_user=admin, db=self.db, client=source)
        state = self.db.integration_change_cursors.docs[0]
        self.assertEqual((state["cursor"], state["source_origin"]), ("issued-start", source.source_origin))
        with self.assertRaises(FormIntegrationError) as duplicate:
            await bootstrap_cursor(self.db, source, "admin")
        self.assertEqual(duplicate.exception.error_code, "CURSOR_ALREADY_SET")
        self.assertEqual(source.calls, 1)
        source.source_origin = "https://other.example"
        with self.assertRaises(FormIntegrationError) as changed:
            await pull_changes(self.db, source)
        self.assertEqual(changed.exception.error_code, "CURSOR_SOURCE_CHANGED")
        self.assertEqual(source.calls, 1)

    async def test_filtered_global_sequence_advances_even_on_terminal_or_empty_pages(self):
        await initialize_cursor(self.db, "cursor-a", "admin-1")
        remote = page([event(2, "evt-2"), event(19, "evt-19")])
        remote["page"].update(sequence_scope="global_filtered", checkpoint_cursor="cursor-b")
        source = Source(remote)
        self.assertEqual((await pull_changes(self.db, source))["last_seq"], 19)
        remote = page([])
        remote["page"].update(sequence_scope="global_filtered", checkpoint_cursor="cursor-c")
        source.body = remote
        self.assertEqual((await pull_changes(self.db, source))["last_seq"], 19)
        self.assertEqual(source.seen[0], "cursor-b")
        self.assertEqual(self.db.integration_change_cursors.docs[0]["cursor"], "cursor-c")
        self.assertEqual((await sync_status(self.db))["last_page"]["accepted"], 0)

    async def test_filtered_cursor_mismatch_does_not_store_events(self):
        await initialize_cursor(self.db, "cursor-a", "admin-1")
        remote = page([event(5, "evt-5")], has_more=True, next_cursor="cursor-b")
        remote["page"].update(sequence_scope="global_filtered", checkpoint_cursor="different")
        with self.assertRaises(FormIntegrationError) as invalid:
            await pull_changes(self.db, Source(remote))
        self.assertEqual(invalid.exception.error_code, "INVALID_CHANGE_PAGE")
        self.assertEqual(self.db.integration_change_events.docs, [])

    async def test_void_event_is_noted_without_changing_followup_status(self):
        await initialize_cursor(self.db, "cursor-a", "admin-1")
        source = Source(page([event(1, "evt-1")]))
        result = await pull_changes(self.db, source)
        self.assertEqual(result["accepted"], 1)
        self.assertEqual(self.task["status"], models.TASK_STATUS_CONFIRMED)
        self.assertEqual(self.task["source_attention"]["event_type"], "response.voided")
        self.assertEqual(self.db.integration_change_events.docs[0]["source_origin"], source.source_origin)
        self.assertNotIn("answers", self.db.integration_change_events.docs[0])
        self.assertNotIn("response_id", self.db.integration_change_events.docs[0]["payload_ref"])
        source.body = page([event(1, "evt-1"), event(2, "evt-old", revision=1)])
        again = await pull_changes(self.db, source)
        self.assertEqual((again["accepted"], again["duplicates"]), (1, 1))
        self.assertEqual(self.task["source_attention"]["revision"], 2)
        self.assertEqual(len(self.db.integration_change_events.docs), 2)

    async def test_already_verified_revision_does_not_mark_the_task_stale(self):
        self.task["confirmation"]["revision"] = 2
        await initialize_cursor(self.db, "cursor-a", "admin-1")
        await pull_changes(self.db, Source(page([event(1, "evt-1", event_type="response.amended")])))
        self.assertNotIn("source_attention", self.task)
        await pull_changes(self.db, Source(page([
            event(1, "evt-1", event_type="response.amended"),
            event(2, "evt-2", event_type="response.amended", revision=3),
        ])))
        self.assertEqual(self.task["source_attention"]["revision"], 3)

    async def test_other_source_origin_does_not_mark_the_task_stale(self):
        await initialize_cursor(self.db, "cursor-a", "admin-1")
        source = Source(page([event(1, "evt-other")]))
        source.source_origin = "https://another-form.example"
        await pull_changes(self.db, source)
        self.assertNotIn("source_attention", self.task)
        self.assertEqual(self.db.integration_change_events.docs[0]["source_origin"], source.source_origin)

    async def test_first_submission_or_other_project_does_not_block_review(self):
        self.task["remote_refs"] = {"project_id": 2}
        await initialize_cursor(self.db, "cursor-a", "admin-1")
        submission = event(1, "created", event_type="response.submitted", revision=1)
        submission["payload_ref"]["project_id"] = 2
        await pull_changes(self.db, Source(page([submission, event(2, "other-project")])))
        self.assertNotIn("source_attention", self.task)
        self.assertEqual(len(self.db.integration_change_events.docs), 2)

    async def test_gap_and_expired_cursor_do_not_move(self):
        await initialize_cursor(self.db, "cursor-a", "admin-1")
        with self.assertRaises(FormIntegrationError) as gap:
            await pull_changes(self.db, Source(page([event(1, "evt-1"), event(3, "evt-3")])))
        self.assertEqual(gap.exception.error_code, "CHANGE_SEQUENCE_GAP")
        self.assertEqual(self.db.integration_change_events.docs, [])
        self.assertIsNone(self.db.integration_change_cursors.docs[0]["last_seq"])
        expired = FormPlatformError("gone", status_code=410, remote_code="cursor_expired")
        with self.assertRaises(FormIntegrationError) as caught:
            await pull_changes(self.db, Source(error=expired))
        self.assertEqual(caught.exception.error_code, "CURSOR_EXPIRED")
        self.assertEqual(self.db.integration_change_cursors.docs[0]["cursor"], "cursor-a")

    async def test_disordered_rows_and_bad_cursor_are_rejected_before_writes(self):
        await initialize_cursor(self.db, "cursor-a", "admin-1")
        for remote, code in (
            (page([event(1, "evt-1"), event(2, "evt-2"), event(3, "evt-3"), event(1, "evt-other")]),
             "CHANGE_SEQUENCE_CONFLICT"),
            (page([event(2, "evt-2"), event(1, "evt-1")]), "CHANGE_SEQUENCE_CONFLICT"),
            (page([event(1, "evt-1")], has_more=True, next_cursor=" "), "INVALID_CHANGE_PAGE"),
            (page([event(1, "evt-1")], has_more=True, next_cursor="cursor-a"), "INVALID_CHANGE_PAGE"),
        ):
            with self.assertRaises(FormIntegrationError) as caught:
                await pull_changes(self.db, Source(remote))
            self.assertEqual(caught.exception.error_code, code)
            self.assertEqual(self.db.integration_change_events.docs, [])
            self.assertNotIn("source_attention", self.task)
            self.assertIsNone(self.db.integration_change_cursors.docs[0]["last_seq"])

    async def test_status_hides_the_cursor_value(self):
        self.assertEqual((await sync_status(self.db))["initialized"], False)
        await initialize_cursor(self.db, "cursor-a", "admin-1")
        status = await sync_status(self.db)
        self.assertTrue(status["initialized"])
        self.assertNotIn("cursor", status)

    async def test_routes_are_admin_only(self):
        doctor = SimpleNamespace(id="doc", role="doctor")
        with self.assertRaises(HTTPException) as denied:
            await run_change_sync(current_user=doctor, db=self.db, client=Source())
        self.assertEqual(denied.exception.status_code, 403)
        admin = SimpleNamespace(id="admin-1", role="admin")
        created = await init_change_cursor(ChangeCursorBody(cursor="cursor-a"), current_user=admin, db=self.db)
        self.assertEqual(created["initialized"], True)
        with self.assertRaises(HTTPException) as again:
            await init_change_cursor(ChangeCursorBody(cursor="cursor-b"), current_user=admin, db=self.db)
        self.assertEqual(again.exception.status_code, 409)


class ChangeClientTests(unittest.IsolatedAsyncioTestCase):
    async def test_list_changes_uses_the_frozen_path(self):
        def handler(request: httpx.Request) -> httpx.Response:
            self.assertEqual(request.url.path, "/integration/v1/changes")
            self.assertEqual(request.url.params["cursor"], "cursor-a")
            self.assertEqual(request.url.params["limit"], "50")
            return httpx.Response(200, json=page([]))

        client = FormPlatformClient("https://form.example", "client", "secret", 5,
                                    transport=httpx.MockTransport(handler))
        body = await client.list_changes("cursor-a")
        self.assertEqual(body["data"], [])
