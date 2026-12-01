"""Consume 113.44 answer-change events without treating them as a completed follow-up.

The cursor shape is the frozen `GET /integration/v1/changes` contract. This module
stores each event once, notes the matching local fill task, and leaves follow-up
status to the existing confirmation path. A missing cursor is not replaced with
zero, and an expired cursor is not rebuilt here.
"""
from typing import Any, Dict, List, Optional

from pymongo.errors import DuplicateKeyError, PyMongoError

from app.integrations.forms import models
from app.integrations.forms.client import FormPlatformError
from app.integrations.forms.service import FormIntegrationError

CURSOR_ID = "form-changes-v1"
CURSOR_COLLECTION = "integration_change_cursors"
EVENT_COLLECTION = "integration_change_events"
EVENT_INDEX = "uniq_change_event_id"
EVENT_TYPES = {
    "response.submitted", "response.amended", "response.scored",
    "response.returned", "response.voided", "response.restored",
}
_REF_INTS = ("project_id", "center_id", "form_id", "form_version")


def _cursor_value(value: str) -> str:
    if (not isinstance(value, str) or not 1 <= len(value) <= 512
            or any(ord(character) <= 32 for character in value)):
        raise FormIntegrationError("变更游标无效", error_code="INVALID_CURSOR", status_code=422)
    return value


def _positive_int(value: Any, code: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise FormIntegrationError("变更事件字段无效", error_code=code, status_code=502)
    return value


def _payload_ref(value: Any) -> Optional[Dict[str, Any]]:
    if value is None:
        return None
    if not isinstance(value, dict):
        raise FormIntegrationError("变更事件引用无效", error_code="INVALID_CHANGE_EVENT", status_code=502)
    cleaned: Dict[str, Any] = {}
    for key in _REF_INTS:
        if key not in value or value[key] is None:
            continue
        cleaned[key] = _positive_int(value[key], "INVALID_CHANGE_EVENT")
    digest = value.get("definition_sha256")
    if digest is not None:
        if not isinstance(digest, str) or len(digest) != 64 or any(character not in "0123456789abcdef" for character in digest.lower()):
            raise FormIntegrationError("变更事件引用无效", error_code="INVALID_CHANGE_EVENT", status_code=502)
        cleaned["definition_sha256"] = digest.lower()
    return cleaned or None


def parse_change_event(event: Any) -> Dict[str, Any]:
    """Keep the idempotency identity and drop every field the contract does not require."""
    if not isinstance(event, dict):
        raise FormIntegrationError("变更事件无效", error_code="INVALID_CHANGE_EVENT", status_code=502)
    event_id = event.get("event_id")
    if (not isinstance(event_id, str) or not 1 <= len(event_id) <= 128
            or any(ord(character) <= 32 for character in event_id)):
        raise FormIntegrationError("变更事件标识无效", error_code="INVALID_CHANGE_EVENT", status_code=502)
    occurred_at = event.get("occurred_at")
    if not isinstance(occurred_at, str) or not 1 <= len(occurred_at) <= 40:
        raise FormIntegrationError("变更事件时间无效", error_code="INVALID_CHANGE_EVENT", status_code=502)
    event_type = event.get("event_type")
    if event_type not in EVENT_TYPES or event.get("subject_type") != "response":
        raise FormIntegrationError("变更事件类型无效", error_code="INVALID_CHANGE_EVENT", status_code=502)
    return {
        "event_id": event_id,
        "seq": _positive_int(event.get("seq"), "INVALID_CHANGE_EVENT"),
        "occurred_at": occurred_at,
        "event_type": event_type,
        "response_id": _positive_int(event.get("subject_id"), "INVALID_CHANGE_EVENT"),
        "revision": _positive_int(event.get("revision"), "INVALID_CHANGE_EVENT"),
        "payload_ref": _payload_ref(event.get("payload_ref")),
    }


def _same_event(stored: Dict[str, Any], event: Dict[str, Any]) -> bool:
    return all(stored.get(key) == event[key] for key in ("seq", "event_type", "response_id", "revision"))


def _check_sequence(events: List[Dict[str, Any]], last_seq: Optional[int]) -> None:
    if len({event["seq"] for event in events}) != len(events):
        raise FormIntegrationError(
            "同一页出现了重复序号", error_code="CHANGE_SEQUENCE_CONFLICT", status_code=409)
    expected = last_seq
    for event in events:
        seq = event["seq"]
        if expected is not None and seq <= expected:
            continue
        if expected is not None and seq != expected + 1:
            raise FormIntegrationError(
                "变更序号不连续，游标保持不动", error_code="CHANGE_SEQUENCE_GAP", status_code=409)
        expected = seq


async def _ensure_event_index(db) -> None:
    try:
        await db[EVENT_COLLECTION].create_index("event_id", name=EVENT_INDEX, unique=True)
    except PyMongoError as exc:
        raise FormIntegrationError(
            "变更事件无法保证幂等", error_code="CHANGE_STORAGE_UNAVAILABLE", status_code=503) from exc


async def initialize_cursor(db, cursor: str, actor_id: str) -> Dict[str, Any]:
    """Store the opaque cursor from a controlled initialization. Never replace one."""
    cursor = _cursor_value(cursor)
    if not isinstance(actor_id, str) or not actor_id:
        raise FormIntegrationError("变更游标缺少初始化人", error_code="INVALID_CURSOR", status_code=422)
    existing = await db[CURSOR_COLLECTION].find_one({"_id": CURSOR_ID})
    if existing:
        raise FormIntegrationError("变更游标已建立，不能重置", error_code="CURSOR_ALREADY_SET", status_code=409)
    now = models.utcnow()
    try:
        await db[CURSOR_COLLECTION].insert_one({
            "_id": CURSOR_ID, "cursor": cursor, "last_seq": None,
            "initialized_by": actor_id, "initialized_at": now, "updated_at": now,
        })
    except DuplicateKeyError as exc:
        raise FormIntegrationError("变更游标已建立，不能重置", error_code="CURSOR_ALREADY_SET", status_code=409) from exc
    return {"initialized": True, "last_seq": None}


async def sync_status(db) -> Dict[str, Any]:
    row = await db[CURSOR_COLLECTION].find_one({"_id": CURSOR_ID})
    if not row:
        return {"initialized": False, "last_seq": None, "updated_at": None}
    updated = row.get("updated_at")
    return {
        "initialized": True,
        "last_seq": row.get("last_seq") if type(row.get("last_seq")) is int else None,
        "updated_at": updated.isoformat() + "Z" if hasattr(updated, "isoformat") else None,
    }


async def _note_task(db, event: Dict[str, Any]) -> int:
    if event["event_type"] == "response.submitted":
        return 0
    attention = {
        "event_id": event["event_id"], "event_type": event["event_type"],
        "revision": event["revision"], "occurred_at": event["occurred_at"],
        "response_id": event["response_id"],
    }
    cursor = db[models.COLLECTION_NAME].find({"$or": [
        {"confirmation.response_id": event["response_id"]},
        {"session.response_id": event["response_id"]},
    ]})
    noted = 0
    async for task in cursor:
        refs = task.get("remote_refs") or {}
        payload_ref = event.get("payload_ref") or {}
        if any(key in payload_ref and refs.get(ref) is not None and payload_ref[key] != refs[ref]
               for key, ref in (("project_id", "project_id"), ("center_id", "center_id"),
                                ("form_id", "questionnaire_id"))):
            continue
        query = {"_id": task["_id"], "$or": [
            {"source_attention.revision": {"$exists": False}},
            {"source_attention.revision": {"$lt": event["revision"]}},
        ]}
        result = await db[models.COLLECTION_NAME].update_one(query, {"$set": {
            "source_attention": attention, "updated_at": models.utcnow(),
        }, "$inc": {"mutation_version": 1}})
        if result.matched_count == 1:
            noted += 1
    return noted


async def _store_event(db, event: Dict[str, Any]) -> int:
    existing = await db[EVENT_COLLECTION].find_one({"event_id": event["event_id"]})
    if existing:
        if not _same_event(existing, event):
            raise FormIntegrationError(
                "同一变更标识对应了不同内容", error_code="CHANGE_EVENT_CONFLICT", status_code=409)
        if existing.get("attention_recorded") is True:
            return 0
        noted = await _note_task(db, event)
        await db[EVENT_COLLECTION].update_one({"event_id": event["event_id"], "attention_recorded": {"$ne": True}}, {
            "$set": {"attention_recorded": True, "matched_tasks": noted}})
        return 0
    document = dict(event, received_at=models.utcnow(), attention_recorded=False, matched_tasks=0)
    try:
        await db[EVENT_COLLECTION].insert_one(document)
    except DuplicateKeyError:
        if await db[EVENT_COLLECTION].find_one({"event_id": event["event_id"]}) is None:
            raise FormIntegrationError(
                "变更事件无法写入", error_code="CHANGE_STORAGE_UNAVAILABLE", status_code=503)
        return await _store_event(db, event)
    noted = await _note_task(db, event)
    await db[EVENT_COLLECTION].update_one({"event_id": event["event_id"]}, {
        "$set": {"attention_recorded": True, "matched_tasks": noted}})
    return 1


async def pull_changes(db, client, *, limit: int = 50) -> Dict[str, Any]:
    """Pull one page. Follow-up documents and task status stay unchanged."""
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 200:
        raise FormIntegrationError("变更分页无效", error_code="INVALID_CHANGE_PAGE", status_code=422)
    state = await db[CURSOR_COLLECTION].find_one({"_id": CURSOR_ID})
    if not state or not isinstance(state.get("cursor"), str):
        raise FormIntegrationError(
            "变更游标尚未建立，拒绝从零拉取", error_code="CURSOR_NOT_INITIALIZED", status_code=409)
    start = state["cursor"]
    last_seq = state.get("last_seq")
    if last_seq is not None and type(last_seq) is not int:
        raise FormIntegrationError("变更游标序号无效", error_code="INVALID_CURSOR", status_code=409)
    try:
        page = await client.list_changes(start, limit=limit)
    except FormPlatformError as exc:
        if exc.status_code == 410 and exc.remote_code == "cursor_expired":
            raise FormIntegrationError(
                "变更游标已超出保留窗口，须受控重建，不能重置",
                error_code="CURSOR_EXPIRED", status_code=410) from exc
        raise FormIntegrationError("读取变更失败", error_code="CHANGE_SOURCE_UNAVAILABLE", status_code=502) from exc
    data = page.get("data") if isinstance(page, dict) else None
    info = page.get("page") if isinstance(page, dict) else None
    if not isinstance(data, list) or not isinstance(info, dict) or not isinstance(info.get("has_more"), bool):
        raise FormIntegrationError("变更分页无效", error_code="INVALID_CHANGE_PAGE", status_code=502)
    if info["has_more"] and (not data or not isinstance(info.get("next_cursor"), str)):
        raise FormIntegrationError("变更分页没有可继续的游标", error_code="INVALID_CHANGE_PAGE", status_code=502)
    if not info["has_more"] and info.get("next_cursor") is not None:
        raise FormIntegrationError("变更分页在结束时仍给出游标", error_code="INVALID_CHANGE_PAGE", status_code=502)
    events = [parse_change_event(item) for item in data]
    _check_sequence(events, last_seq if type(last_seq) is int else None)
    await _ensure_event_index(db)
    for event in events:
        if type(last_seq) is int and event["seq"] <= last_seq:
            existing = await db[EVENT_COLLECTION].find_one({"event_id": event["event_id"]})
            if not existing or not _same_event(existing, event):
                raise FormIntegrationError(
                    "已消费序号出现了新的变更标识", error_code="CHANGE_SEQUENCE_CONFLICT", status_code=409)
    accepted = 0
    for event in events:
        accepted += await _store_event(db, event)
    next_cursor = info.get("next_cursor") if info["has_more"] else start
    try:
        next_cursor = _cursor_value(next_cursor)
    except FormIntegrationError as exc:
        raise FormIntegrationError(
            "变更分页没有可继续的游标", error_code="INVALID_CHANGE_PAGE", status_code=502) from exc
    final_seq = events[-1]["seq"] if events else last_seq
    if type(last_seq) is int and (type(final_seq) is not int or final_seq < last_seq):
        final_seq = last_seq
    result = await db[CURSOR_COLLECTION].update_one(
        {"_id": CURSOR_ID, "cursor": start, "last_seq": last_seq},
        {"$set": {"cursor": next_cursor, "last_seq": final_seq, "updated_at": models.utcnow()}})
    if result.matched_count != 1:
        raise FormIntegrationError("变更游标已被其他同步推进", error_code="CURSOR_CONFLICT", status_code=409)
    return {"accepted": accepted, "duplicates": len(events) - accepted, "has_more": info["has_more"], "last_seq": final_seq}
