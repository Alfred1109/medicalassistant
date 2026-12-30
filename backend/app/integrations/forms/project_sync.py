"""Opt-in project-level sync for people and form catalog snapshots.

This module keeps local snapshots of a project's people and questionnaires in sync
with the upstream form platform, while leaving clinical role assignments, care
relationships, active form-purpose bindings, and fill-task scheduling under local
administrator/clinician control.
"""
import asyncio
import hashlib
from contextlib import suppress
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4

from fastapi import HTTPException
from pymongo import ReturnDocument
from pymongo.errors import PyMongoError

from app.core.config import settings
from app.core.logging import app_logger as logger
from app.integrations.forms import catalog_service
from app.integrations.forms.client import FormPlatformClient, FormPlatformError
from app.integrations.forms.people_import import import_project_people
from app.integrations.forms.sync_runs import record_run

PROJECT_SYNC_COLLECTION = "integration_project_sync"
FORM_SNAPSHOT_COLLECTION = "integration_form_snapshots"
LEASE_SECONDS = 120
MAX_FORM_PAGES = 20
SYSTEM_ACTOR = SimpleNamespace(id="system:project-sync", role="admin")


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _origin_hash(source_origin: str) -> str:
    return hashlib.sha256(source_origin.encode("utf-8")).hexdigest()[:24]


def _sync_doc_id(source_origin: str, project_id: int) -> str:
    return f"{_origin_hash(source_origin)}:{project_id}"


def _form_doc_id(source_origin: str, project_id: int, form_id: int) -> str:
    return f"{_origin_hash(source_origin)}:{project_id}:{form_id}"


def _iso(value):
    if value is None:
        return None
    if hasattr(value, "isoformat"):
        text = value.isoformat()
        if text.endswith("+00:00"):
            return text[:-6] + "Z"
        return text if text.endswith("Z") else text + "Z"
    return str(value)


def public_sync_state(doc: dict | None, *, source_origin: str, project_id: int) -> dict:
    if not doc:
        return {
            "source_origin": source_origin,
            "project_id": project_id,
            "project_name": None,
            "auto_sync_enabled": False,
            "interval_seconds": settings.FORM_PROJECT_SYNC_POLL_SECONDS,
            "status": "idle",
            "last_attempt_at": None,
            "last_success_at": None,
            "last_people_sync_at": None,
            "last_forms_sync_at": None,
            "last_people_result": None,
            "last_forms_result": None,
            "last_error_code": None,
            "last_error_message": "",
            "consecutive_failures": 0,
            "next_attempt_at": None,
            "scheduler_enabled": settings.FORM_PROJECT_SYNC_ENABLED,
        }
    return {
        "source_origin": doc.get("source_origin") or source_origin,
        "project_id": doc["project_id"],
        "project_name": doc.get("project_name"),
        "auto_sync_enabled": bool(doc.get("auto_sync_enabled", False)),
        "interval_seconds": int(doc.get("interval_seconds") or settings.FORM_PROJECT_SYNC_POLL_SECONDS),
        "status": doc.get("status") or "idle",
        "last_attempt_at": _iso(doc.get("last_attempt_at")),
        "last_success_at": _iso(doc.get("last_success_at")),
        "last_people_sync_at": _iso(doc.get("last_people_sync_at")),
        "last_forms_sync_at": _iso(doc.get("last_forms_sync_at")),
        "last_people_result": doc.get("last_people_result"),
        "last_forms_result": doc.get("last_forms_result"),
        "last_error_code": doc.get("last_error_code"),
        "last_error_message": doc.get("last_error_message") or "",
        "consecutive_failures": int(doc.get("consecutive_failures") or 0),
        "next_attempt_at": _iso(doc.get("next_attempt_at")),
        "scheduler_enabled": settings.FORM_PROJECT_SYNC_ENABLED,
    }


async def get_project_sync_state(db, source_origin: str, project_id: int) -> dict:
    doc = await db[PROJECT_SYNC_COLLECTION].find_one({"_id": _sync_doc_id(source_origin, project_id)})
    return public_sync_state(doc, source_origin=source_origin, project_id=project_id)


async def list_project_sync_states(db, *, source_origin: str | None = None) -> list[dict]:
    query = {"source_origin": source_origin} if source_origin else {}
    rows = []
    async for doc in db[PROJECT_SYNC_COLLECTION].find(query):
        rows.append(public_sync_state(doc, source_origin=doc.get("source_origin") or "", project_id=doc["project_id"]))
    rows.sort(key=lambda item: item["project_id"])
    return rows


async def set_project_auto_sync(
    db,
    source_origin: str,
    project_id: int,
    *,
    enabled: bool,
    project_name: str | None = None,
    interval_seconds: int | None = None,
) -> dict:
    now = _utcnow()
    interval = int(interval_seconds or settings.FORM_PROJECT_SYNC_POLL_SECONDS)
    doc_id = _sync_doc_id(source_origin, project_id)
    set_fields = {
        "source_origin": source_origin,
        "project_id": project_id,
        "auto_sync_enabled": bool(enabled),
        "interval_seconds": interval,
        "updated_at": now,
        "next_attempt_at": now if enabled else None,
    }
    if project_name:
        set_fields["project_name"] = project_name.strip()[:200]
    await db[PROJECT_SYNC_COLLECTION].update_one(
        {"_id": doc_id},
        {
            "$set": set_fields,
            "$setOnInsert": {
                "status": "idle",
                "consecutive_failures": 0,
                "last_error_code": None,
                "last_error_message": "",
            },
        },
        upsert=True,
    )
    return await get_project_sync_state(db, source_origin, project_id)


async def acquire_project_lease(db, source_origin: str, project_id: int, *, project_name: str | None = None):
    now = _utcnow()
    doc_id = _sync_doc_id(source_origin, project_id)
    lease = uuid4().hex
    set_fields = {
        "source_origin": source_origin,
        "project_id": project_id,
        "lease_id": lease,
        "lease_until": now + timedelta(seconds=LEASE_SECONDS),
        "status": "running",
        "last_attempt_at": now,
        "updated_at": now,
    }
    if project_name:
        set_fields["project_name"] = project_name.strip()[:200]

    # Ensure document exists first so find_one_and_update works uniformly across MongoDB and fakes.
    await db[PROJECT_SYNC_COLLECTION].update_one(
        {"_id": doc_id},
        {"$setOnInsert": {
            "source_origin": source_origin,
            "project_id": project_id,
            "auto_sync_enabled": False,
            "interval_seconds": settings.FORM_PROJECT_SYNC_POLL_SECONDS,
            "status": "idle",
            "consecutive_failures": 0,
            "last_error_code": None,
            "last_error_message": "",
            "updated_at": now,
        }},
        upsert=True,
    )
    claimed = await db[PROJECT_SYNC_COLLECTION].find_one_and_update(
        {
            "_id": doc_id,
            "$or": [
                {"lease_until": None},
                {"lease_until": {"$lte": now}},
            ],
        },
        {"$set": set_fields},
        return_document=ReturnDocument.BEFORE,
    )
    if claimed is None:
        raise HTTPException(
            409,
            detail={"code": "PROJECT_SYNC_BUSY", "message": "该项目正在同步中，请稍后再试。"},
        )
    return doc_id, lease, claimed


async def _release_lease(db, doc_id: str, lease: str, fields: dict):
    await db[PROJECT_SYNC_COLLECTION].update_one(
        {"_id": doc_id, "lease_id": lease},
        {
            "$set": {**fields, "updated_at": _utcnow()},
            "$unset": {"lease_id": "", "lease_until": ""},
        },
    )


async def sync_project_forms(db, client, project_id: int) -> dict:
    """Pull all forms for a project into local snapshots without altering bindings."""
    origin = client.source_origin
    seen_cursors = set()
    cursor = None
    collected = []
    for _ in range(MAX_FORM_PAGES):
        page = await catalog_service.forms(client, project_id, status="all", limit=200, cursor=cursor)
        collected.extend(page["data"])
        next_cursor = page["page"].get("next_cursor")
        if not page["page"].get("has_more") or not next_cursor:
            break
        if next_cursor in seen_cursors:
            raise HTTPException(502, detail={"code": "INVALID_FORM_CURSOR", "message": "问卷目录分页游标重复。"})
        seen_cursors.add(next_cursor)
        cursor = next_cursor
    else:
        raise HTTPException(502, detail={"code": "FORM_PAGE_LIMIT_EXCEEDED", "message": "问卷目录页数超出限制。"})

    now = _utcnow()
    existing_by_id = {}
    async for row in db[FORM_SNAPSHOT_COLLECTION].find({"source_origin": origin, "project_id": project_id}):
        existing_by_id[row["form_id"]] = row

    seen_form_ids = set()
    new_count = 0
    updated_count = 0
    closed_count = 0
    version_changed_count = 0

    for item in collected:
        form_id = item["form_id"]
        seen_form_ids.add(form_id)
        current_version = item.get("current_version")
        version_number = current_version.get("version") if current_version else None
        sha = (current_version.get("definition_sha256") or "").lower() or None if current_version else None
        status = item.get("status") or "active"
        if status != "active":
            closed_count += 1

        prev = existing_by_id.get(form_id)
        if prev is None:
            new_count += 1
        else:
            prev_ver = prev.get("version_number")
            prev_sha = (prev.get("definition_sha256") or "").lower() or None
            if (prev_ver is not None or prev_sha is not None) and (prev_ver != version_number or prev_sha != sha):
                version_changed_count += 1
                updated_count += 1
            elif prev.get("title") != item["title"] or prev.get("status") != status or prev.get("missing_from_source"):
                updated_count += 1

        await db[FORM_SNAPSHOT_COLLECTION].update_one(
            {"_id": _form_doc_id(origin, project_id, form_id)},
            {"$set": {
                "source_origin": origin,
                "project_id": project_id,
                "form_id": form_id,
                "title": item["title"],
                "status": status,
                "current_version": current_version,
                "version_number": version_number,
                "definition_sha256": sha,
                "synced_at": now,
                "missing_from_source": False,
            }},
            upsert=True,
        )

    for form_id, prev in existing_by_id.items():
        if form_id not in seen_form_ids and not prev.get("missing_from_source"):
            await db[FORM_SNAPSHOT_COLLECTION].update_one(
                {"_id": prev["_id"]},
                {"$set": {"missing_from_source": True, "synced_at": now}},
            )
            closed_count += 1
            updated_count += 1

    return {
        "total": len(collected),
        "new": new_count,
        "updated": updated_count,
        "closed": closed_count,
        "version_changed": version_changed_count,
    }


async def sync_project_once(
    db,
    client,
    actor,
    project_id: int,
    *,
    project_name: str | None = None,
    sync_people: bool = True,
    sync_forms: bool = True,
) -> dict:
    """Run an atomic, lease-protected sync of people and/or forms for one project."""
    origin = client.source_origin
    doc_id, lease, previous = await acquire_project_lease(db, origin, project_id, project_name=project_name)
    interval = int(previous.get("interval_seconds") or settings.FORM_PROJECT_SYNC_POLL_SECONDS)
    people_result = None
    forms_result = None
    now_fields = {}

    try:
        if sync_people:
            started = _utcnow()
            try:
                people_result = await import_project_people(db, client, actor, project_id)
                await record_run(
                    db, kind="people_import", project_id=project_id, actor_id=str(actor.id),
                    status="succeeded", started_at=started,
                    created=people_result["created"], existing=people_result["existing"],
                )
                now_fields["last_people_sync_at"] = _utcnow()
                now_fields["last_people_result"] = {
                    "created": people_result["created"],
                    "existing": people_result["existing"],
                }
            except HTTPException as exc:
                detail = exc.detail if isinstance(exc.detail, dict) else {}
                await record_run(
                    db, kind="people_import", project_id=project_id, actor_id=str(actor.id),
                    status="failed", started_at=started,
                    error_code=detail.get("code") or "IMPORT_FAILED",
                    message=detail.get("message") or "",
                )
                raise

        if sync_forms:
            started = _utcnow()
            try:
                forms_result = await sync_project_forms(db, client, project_id)
                await record_run(
                    db, kind="forms_sync", project_id=project_id, actor_id=str(actor.id),
                    status="succeeded", started_at=started,
                    created=forms_result["new"],
                    existing=forms_result["total"] - forms_result["new"],
                    message=(f"变更 {forms_result['updated']}，新版本 {forms_result['version_changed']}，关闭 {forms_result['closed']}"
                             if forms_result["updated"] or forms_result["closed"] else ""),
                )
                now_fields["last_forms_sync_at"] = _utcnow()
                now_fields["last_forms_result"] = forms_result
            except HTTPException as exc:
                detail = exc.detail if isinstance(exc.detail, dict) else {}
                await record_run(
                    db, kind="forms_sync", project_id=project_id, actor_id=str(actor.id),
                    status="failed", started_at=started,
                    error_code=detail.get("code") or "FORMS_SYNC_FAILED",
                    message=detail.get("message") or "",
                )
                raise

        finished = _utcnow()
        await _release_lease(db, doc_id, lease, {
            **now_fields,
            "status": "succeeded",
            "last_success_at": finished,
            "last_error_code": None,
            "last_error_message": "",
            "consecutive_failures": 0,
            "next_attempt_at": finished + timedelta(seconds=interval) if previous.get("auto_sync_enabled") else None,
        })
        state = await get_project_sync_state(db, origin, project_id)
        return {
            "state": state,
            "people": {"created": people_result["created"], "existing": people_result["existing"]} if people_result else None,
            "forms": forms_result,
        }
    except HTTPException as exc:
        detail = exc.detail if isinstance(exc.detail, dict) else {}
        code = detail.get("code") or detail.get("error") or "PROJECT_SYNC_FAILED"
        msg = detail.get("message") or ""
        count = int(previous.get("consecutive_failures") or 0) + 1
        delay = max(interval, min(3600, interval * 2 ** min(count, 4)))
        finished = _utcnow()
        await _release_lease(db, doc_id, lease, {
            **now_fields,
            "status": "failed",
            "last_error_code": code,
            "last_error_message": msg,
            "consecutive_failures": count,
            "next_attempt_at": finished + timedelta(seconds=delay) if previous.get("auto_sync_enabled") else None,
        })
        raise
    except Exception:
        count = int(previous.get("consecutive_failures") or 0) + 1
        delay = max(interval, min(3600, interval * 2 ** min(count, 4)))
        finished = _utcnow()
        await _release_lease(db, doc_id, lease, {
            **now_fields,
            "status": "failed",
            "last_error_code": "PROJECT_SYNC_FAILED",
            "last_error_message": "同步失败，请稍后重试。",
            "consecutive_failures": count,
            "next_attempt_at": finished + timedelta(seconds=delay) if previous.get("auto_sync_enabled") else None,
        })
        raise


async def list_project_forms(db, source_origin: str, project_id: int) -> dict:
    """Return synced questionnaire snapshots enriched with active local binding status."""
    snapshots = []
    async for row in db[FORM_SNAPSHOT_COLLECTION].find({"source_origin": source_origin, "project_id": project_id}):
        snapshots.append(row)
    snapshots.sort(key=lambda item: item["form_id"])

    bindings_by_form = {}
    async for binding in db.external_form_bindings.find({
        "source_origin": source_origin,
        "project_id": project_id,
        "status": "active",
    }):
        bindings_by_form.setdefault(binding["form_id"], []).append({
            "id": str(binding["_id"]),
            "purpose": binding["purpose"],
            "version": binding["version"],
            "version_ref": binding.get("version_ref"),
            "verified_at": _iso(binding.get("verified_at")),
        })

    items = []
    for snap in snapshots:
        active_bindings = bindings_by_form.get(snap["form_id"], [])
        snap_ver = snap.get("version_number")
        snap_sha = (snap.get("definition_sha256") or "").lower() or None
        has_newer_version = False
        if snap_ver is not None or snap_sha is not None:
            for b in active_bindings:
                b_sha = ((b.get("version_ref") or {}).get("definition_sha256") or "").lower() or None
                if b["version"] != snap_ver or (snap_sha and b_sha and b_sha != snap_sha):
                    has_newer_version = True
                    break
        items.append({
            "form_id": snap["form_id"],
            "project_id": snap["project_id"],
            "title": snap["title"],
            "status": snap.get("status") or "active",
            "current_version": snap.get("current_version"),
            "synced_at": _iso(snap.get("synced_at")),
            "missing_from_source": bool(snap.get("missing_from_source")),
            "source_closed": snap.get("status") != "active" or bool(snap.get("missing_from_source")),
            "bindings": active_bindings,
            "has_newer_version": has_newer_version,
        })

    state = await get_project_sync_state(db, source_origin, project_id)
    return {
        "items": items,
        "total": len(items),
        "sync_state": state,
    }


class ProjectSyncRuntime:
    def __init__(self):
        self.task = None

    async def start(self, db, *, enabled: bool, interval: int):
        await self.stop()
        if enabled:
            self.task = asyncio.create_task(self._run(db, interval), name="form-project-sync")

    async def stop(self):
        if self.task is not None:
            self.task.cancel()
            with suppress(asyncio.CancelledError):
                await self.task
            self.task = None

    async def _run(self, db, interval: int):
        tick = max(15, min(60, interval))
        while True:
            try:
                await self.run_due(db)
            except Exception:
                logger.error("Automatic project sync sweep failed")
            await asyncio.sleep(tick)

    async def run_due(self, db):
        now = _utcnow()
        due_projects = []
        async for doc in db[PROJECT_SYNC_COLLECTION].find({"auto_sync_enabled": True}):
            next_at = doc.get("next_attempt_at")
            if next_at is not None and next_at > now:
                continue
            lease_until = doc.get("lease_until")
            if lease_until is not None and lease_until > now:
                continue
            due_projects.append(doc)
        if not due_projects:
            return
        try:
            client = FormPlatformClient.from_settings()
        except (FormPlatformError, OSError, ValueError):
            logger.error("Automatic project sync skipped: form platform not configured")
            return
        for doc in due_projects:
            if doc.get("source_origin") and doc["source_origin"] != client.source_origin:
                continue
            try:
                await sync_project_once(
                    db, client, SYSTEM_ACTOR, doc["project_id"],
                    project_name=doc.get("project_name"),
                )
            except HTTPException as exc:
                detail = exc.detail if isinstance(exc.detail, dict) else {}
                if detail.get("code") == "PROJECT_SYNC_BUSY":
                    continue
                logger.warning("Automatic project sync failed for project %s: %s", doc["project_id"], detail.get("code"))
            except (PyMongoError, Exception):
                logger.error("Automatic project sync unexpected error for project %s", doc["project_id"])


project_sync_runtime = ProjectSyncRuntime()
