"""Internal review records for clinical material references."""
from datetime import datetime, timezone
import re
from typing import Literal

from bson import ObjectId
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from pymongo import ReturnDocument

COLLECTION = "clinical_content_registry"
ContentStatus = Literal["draft", "pending", "returned", "approved", "archived"]


class ContentReference(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    kind: Literal["exercise", "form", "education", "guideline"]
    title: str = Field(min_length=1, max_length=160)
    source_reference: str = Field(min_length=1, max_length=500)
    version_reference: str = Field(min_length=1, max_length=120)
    rights_note: str = Field(min_length=1, max_length=500)


class SaveReference(ContentReference):
    expected_revision: int = Field(ge=1, strict=True)


class RegistryAction(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    expected_revision: int = Field(ge=1, strict=True)


class SubmitReference(RegistryAction):
    reviewer_id: str = Field(min_length=1, max_length=128)


class ReviewReference(RegistryAction):
    decision: Literal["approved", "returned"]
    note: str = Field(min_length=1, max_length=1000)


class ArchiveReference(RegistryAction):
    note: str = Field(min_length=1, max_length=1000)


def _public(entry):
    result = dict(entry)
    result["id"] = str(result.pop("_id"))
    return result


def _require_role(actor, *roles):
    if actor.role not in roles:
        raise HTTPException(403, detail={"code": "REGISTRY_ROLE_REQUIRED"})


def _collection_scope(actor):
    _require_role(actor, "admin", "doctor")
    return {"reviewer.id": str(actor.id)} if actor.role == "doctor" else {}


async def list_references(db, actor, *, status, skip, limit):
    query = _collection_scope(actor)
    if status:
        query["status"] = status
    collection = db[COLLECTION]
    rows = await collection.find(query, {"history": 0}).sort([("updated_at", -1), ("_id", -1)]).skip(skip).limit(limit).to_list(length=limit)
    return {"items": [_public(row) for row in rows], "total": await collection.count_documents(query)}


async def followup_references(db, actor, kind, session):
    """Same reviewer scope as the registry UI, approved titles only."""
    _require_role(actor, "doctor")
    query = {**_collection_scope(actor), "status": "approved", "kind": kind}
    rows = await db[COLLECTION].find(query, {"title": 1, "version_reference": 1},
                                     session=session).sort([("updated_at", -1), ("_id", -1)]).to_list(3)
    return [{"title": row["title"], "version": row["version_reference"]} for row in rows]


async def _get_reference(db, actor, content_id):
    query = _collection_scope(actor)
    if not ObjectId.is_valid(content_id):
        raise HTTPException(404, detail={"code": "REFERENCE_NOT_FOUND"})
    entry = await db[COLLECTION].find_one({**query, "_id": ObjectId(content_id)})
    if entry is None:
        raise HTTPException(404, detail={"code": "REFERENCE_NOT_FOUND"})
    return entry


async def view_reference(db, actor, content_id):
    return _public(await _get_reference(db, actor, content_id))


async def list_reviewers(db, actor, q):
    _require_role(actor, "admin")
    query = {"role": "doctor", "is_active": True}
    name = (q or "").strip()
    if name:
        clauses = [{"name": {"$regex": re.escape(name), "$options": "i"}}, {"_id": name}]
        if ObjectId.is_valid(name):
            clauses.append({"_id": ObjectId(name)})
        query["$or"] = clauses
    rows = await db.users.find(query, {"name": 1}).sort([("name", 1), ("_id", 1)]).limit(25).to_list(length=25)
    return [{"id": str(row["_id"]), "name": row.get("name") or str(row["_id"])} for row in rows]


async def _active_doctor(db, user_id):
    identifier = ObjectId(user_id) if ObjectId.is_valid(user_id) else user_id
    doctor = await db.users.find_one({"_id": identifier, "role": "doctor", "is_active": True}, {"name": 1})
    if doctor is None:
        raise HTTPException(422, detail={"code": "REVIEWER_INACTIVE", "message": "请选择仍在启用的医生账号。"})
    return {"id": str(doctor["_id"]), "name": doctor.get("name") or str(doctor["_id"])}


def _conflict():
    return HTTPException(409, detail={"code": "REFERENCE_CONFLICT", "message": "登记状态或版本已变化，请重新打开后核对。"})


async def create_reference(db, actor, payload: ContentReference):
    _require_role(actor, "admin")
    stamp = datetime.now(timezone.utc)
    metadata = payload.model_dump()
    entry = {
        "_id": ObjectId(), "revision": 1, "status": "draft", "metadata": metadata,
        "reviewer": None, "updated_at": stamp,
        "history": [{"action": "draft_created", "actor_id": str(actor.id), "at": stamp,
                     "revision": 1, "metadata": metadata}],
    }
    await db[COLLECTION].insert_one(entry)
    return _public(entry)


async def _transition(db, actor, entry, revision, allowed, action, values, *, note=None):
    if entry["status"] not in allowed or entry["revision"] != revision:
        raise _conflict()
    stamp = datetime.now(timezone.utc)
    event = {"action": action, "actor_id": str(actor.id), "at": stamp, "revision": revision + 1}
    if "metadata" in values:
        event["metadata"] = values["metadata"]
    if "reviewer" in values:
        event["reviewer"] = values["reviewer"]
    if note is not None:
        event["note"] = note
    query = {"_id": entry["_id"], "revision": revision, "status": entry["status"]}
    if actor.role == "doctor":
        query["reviewer.id"] = str(actor.id)
    saved = await db[COLLECTION].find_one_and_update(
        query, {"$set": {**values, "updated_at": stamp}, "$inc": {"revision": 1}, "$push": {"history": event}},
        return_document=ReturnDocument.AFTER,
    )
    if saved is None:
        raise _conflict()
    return _public(saved)


async def save_reference(db, actor, content_id, payload: SaveReference):
    _require_role(actor, "admin")
    entry = await _get_reference(db, actor, content_id)
    return await _transition(db, actor, entry, payload.expected_revision, {"draft", "returned"},
                             "draft_updated", {"metadata": payload.model_dump(exclude={"expected_revision"}),
                                               "status": "draft", "reviewer": None})


async def submit_reference(db, actor, content_id, payload: SubmitReference):
    _require_role(actor, "admin")
    entry = await _get_reference(db, actor, content_id)
    reviewer = await _active_doctor(db, payload.reviewer_id)
    return await _transition(db, actor, entry, payload.expected_revision, {"draft", "returned"},
                             "submitted", {"reviewer": reviewer, "status": "pending"})


async def review_reference(db, actor, content_id, payload: ReviewReference):
    _require_role(actor, "doctor")
    entry = await _get_reference(db, actor, content_id)
    await _active_doctor(db, str(actor.id))
    return await _transition(db, actor, entry, payload.expected_revision, {"pending"},
                             payload.decision, {"status": payload.decision}, note=payload.note)


async def archive_reference(db, actor, content_id, payload: ArchiveReference):
    _require_role(actor, "admin")
    entry = await _get_reference(db, actor, content_id)
    return await _transition(db, actor, entry, payload.expected_revision, {"approved"},
                             "archived", {"status": "archived"}, note=payload.note)
