"""Unit tests for opt-in project sync, form snapshots, and sync run summaries."""
import asyncio
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from app.integrations.forms import project_sync
from app.integrations.forms.sync_runs import count_runs, list_runs, record_run, summarize_runs


class _FakeCursor:
    def __init__(self, rows):
        self._rows = list(rows)

    def sort(self, field, direction):
        reverse = direction < 0
        self._rows.sort(key=lambda doc: doc.get(field) or datetime.min.replace(tzinfo=timezone.utc), reverse=reverse)
        return self

    def __aiter__(self):
        self._iter = iter(self._rows)
        return self

    async def __anext__(self):
        try:
            return next(self._iter)
        except StopIteration:
            raise StopAsyncIteration


class _FakeCollection:
    def __init__(self):
        self.docs = []

    def _matches(self, doc, query):
        if not query:
            return True
        for key, value in query.items():
            if key == "$or":
                if not any(self._matches(doc, clause) for clause in value):
                    return False
                continue
            doc_val = doc.get(key)
            if isinstance(value, dict):
                if "$lte" in value and not (doc_val is not None and doc_val <= value["$lte"]):
                    return False
            else:
                if doc_val != value:
                    return False
        return True

    async def find_one(self, query):
        for doc in self.docs:
            if self._matches(doc, query):
                return dict(doc)
        return None

    def find(self, query=None):
        return _FakeCursor([dict(doc) for doc in self.docs if self._matches(doc, query or {})])

    async def insert_one(self, doc):
        self.docs.append(dict(doc))

    async def update_one(self, query, update, upsert=False):
        target = None
        for doc in self.docs:
            if self._matches(doc, query):
                target = doc
                break
        if target is None:
            if not upsert:
                return
            target = {"_id": query["_id"]} if "_id" in query else {}
            target.update(update.get("$setOnInsert", {}))
            target.update(update.get("$set", {}))
            self.docs.append(target)
            return
        for key, val in update.get("$set", {}).items():
            target[key] = val
        for key in update.get("$unset", {}):
            target.pop(key, None)

    async def find_one_and_update(self, query, update, return_document=None):
        for doc in self.docs:
            if self._matches(doc, query):
                before = dict(doc)
                for key, val in update.get("$set", {}).items():
                    doc[key] = val
                return before
        return None


class _FakeDB:
    def __init__(self):
        self.integration_project_sync = _FakeCollection()
        self.integration_form_snapshots = _FakeCollection()
        self.integration_runs = _FakeCollection()
        self.external_form_bindings = _FakeCollection()

    def __getitem__(self, name):
        return getattr(self, name)


class _FakeClient:
    def __init__(self, origin="https://forms.example.test"):
        self.source_origin = origin


class ProjectSyncTests(unittest.TestCase):
    def test_forms_sync_detects_new_version_and_closed_without_altering_bindings(self):
        async def run():
            db = _FakeDB()
            client = _FakeClient()
            actor = SimpleNamespace(id="admin-1", role="admin")

            await db.external_form_bindings.insert_one({
                "_id": "binding-1",
                "source_origin": client.source_origin,
                "project_id": 7,
                "form_id": 101,
                "version": 1,
                "purpose": "initial_assessment",
                "status": "active",
                "version_ref": {"version": 1, "definition_sha256": "aaa"},
                "verified_at": datetime.now(timezone.utc),
            })

            page_v1 = {
                "data": [
                    {"form_id": 101, "title": "基线问卷", "status": "active",
                     "current_version": {"version": 1, "definition_sha256": "aaa"}},
                    {"form_id": 102, "title": "随访问卷", "status": "active",
                     "current_version": {"version": 1, "definition_sha256": "bbb"}},
                ],
                "page": {"has_more": False, "next_cursor": None},
            }
            page_v2 = {
                "data": [
                    {"form_id": 101, "title": "基线问卷", "status": "active",
                     "current_version": {"version": 2, "definition_sha256": "ccc"}},
                    {"form_id": 102, "title": "随访问卷", "status": "closed",
                     "current_version": {"version": 1, "definition_sha256": "bbb"}},
                ],
                "page": {"has_more": False, "next_cursor": None},
            }

            with patch("app.integrations.forms.project_sync.catalog_service.forms", new=AsyncMock(return_value=page_v1)), \
                 patch("app.integrations.forms.project_sync.import_project_people", new=AsyncMock(return_value={"created": 2, "existing": 1})):
                first = await project_sync.sync_project_once(db, client, actor, 7, project_name="康复一期")
                self.assertEqual(first["forms"]["total"], 2)
                self.assertEqual(first["forms"]["new"], 2)
                self.assertEqual(first["people"], {"created": 2, "existing": 1})

            with patch("app.integrations.forms.project_sync.catalog_service.forms", new=AsyncMock(return_value=page_v2)), \
                 patch("app.integrations.forms.project_sync.import_project_people", new=AsyncMock(return_value={"created": 0, "existing": 3})):
                second = await project_sync.sync_project_once(db, client, actor, 7, project_name="康复一期")
                self.assertEqual(second["forms"]["version_changed"], 1)
                self.assertEqual(second["forms"]["closed"], 1)

            listed = await project_sync.list_project_forms(db, client.source_origin, 7)
            by_id = {item["form_id"]: item for item in listed["items"]}
            self.assertTrue(by_id[101]["has_newer_version"])
            self.assertEqual(by_id[101]["bindings"][0]["version"], 1)
            self.assertTrue(by_id[102]["source_closed"])

            runs = await list_runs(db, project_id=7)
            self.assertEqual(len(runs), 4)
            self.assertEqual(await count_runs(db, project_id=7, kind="forms_sync"), 2)
            summary = await summarize_runs(db)
            self.assertEqual(summary[0]["attempts"], 4)
            self.assertIsNotNone(summary[0]["last_success"])

        asyncio.run(run())

    def test_project_sync_lease_prevents_concurrent_runs(self):
        async def run():
            db = _FakeDB()
            client = _FakeClient()
            await db.integration_project_sync.insert_one({
                "_id": project_sync._sync_doc_id(client.source_origin, 9),
                "source_origin": client.source_origin,
                "project_id": 9,
                "lease_id": "busy-lease",
                "lease_until": datetime.now(timezone.utc) + timedelta(minutes=2),
            })
            with self.assertRaises(HTTPException) as ctx:
                await project_sync.acquire_project_lease(db, client.source_origin, 9)
            self.assertEqual(ctx.exception.status_code, 409)

        asyncio.run(run())

    def test_summary_does_not_drop_older_projects_beyond_200_runs(self):
        async def run():
            db = _FakeDB()
            base = datetime(2026, 1, 1, tzinfo=timezone.utc)
            await record_run(db, kind="people_import", project_id=1, actor_id="a", status="succeeded", started_at=base, created=1, existing=0)
            for _ in range(205):
                await record_run(db, kind="people_import", project_id=2, actor_id="a", status="succeeded", started_at=base, created=0, existing=1)
            summary = await summarize_runs(db)
            project_ids = {item["project_id"] for item in summary}
            self.assertEqual(project_ids, {1, 2})

        asyncio.run(run())


if __name__ == "__main__":
    unittest.main()
