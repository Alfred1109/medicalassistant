"""Visible clinical records that already exist locally.

Imported roster data, follow-ups and published plans are shown with their real
status. Education is text written by a clinician. Report text can yield measurements
that stay unconfirmed until a person reviews them. A browser transcript stays
unconfirmed until someone saves it after listening. Indicator bounds are only the
numbers a clinician stored. A clinician and a patient who both carry a source
project must share that project.
"""
from copy import deepcopy
import hashlib
import math
import re
from datetime import datetime, timezone

from bson import ObjectId
from fastapi import HTTPException
from pymongo import ReturnDocument

from app.core.csv_export import csv_cell
from app.core.fences import AccountFenceStore, FenceMismatch, PatientFenceStore, legacy_document_fence
from app.core.patient_access import (
    PatientAccessError, ensure_self_patient_access, patient_domain_context)
from app.services.followup_service import FollowupService

CLINICAL_ROLES = {"admin", "doctor", "health_manager"}
REPORT_TYPES = {"application/pdf", "image/jpeg", "image/png"}
REPORT_MAX_BYTES = 5 * 1024 * 1024
VOICE_TYPES = {"audio/webm", "audio/ogg", "audio/wav", "audio/mp4"}
IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
VIDEO_TYPES = {"video/mp4", "video/webm"}
IMAGE_LIMIT = 4 * 1024 * 1024
VIDEO_LIMIT = 12 * 1024 * 1024
_MEDIA_BY_SUFFIX = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
    ".mp4": "video/mp4", ".webm": "video/webm",
}
VOID_PLAN = {"cancelled", "canceled", "archived"}


def _now():
    return datetime.now(timezone.utc)


def _time_state(value):
    if value is None or value == "":
        return "missing"
    if isinstance(value, datetime):
        return "present"
    return "invalid"


async def _actor(db, actor, *, session=None):
    identifier = actor.id
    query = {"_id": ObjectId(identifier)} if ObjectId.is_valid(str(identifier)) else {"_id": identifier}
    return await db.users.find_one(query, **({"session": session} if session is not None else {}))


async def _patient_scope(db, actor, patient_id, *, session=None, context=None):
    if actor.role not in CLINICAL_ROLES | {"patient"}:
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    context = context or await patient_domain_context(db, session=session)
    if actor.role == "patient":
        identifier = await context.resolve_self_patient_entity(actor, patient_id)
        patient = await context.load_patient_doc(identifier)
    elif actor.role == "admin":
        patient = await context.load_patient_doc(patient_id)
    else:
        try:
            patient = await context.ensure_patient_access(patient_id, str(actor.id), actor.role)
        except PatientAccessError as exc:
            raise HTTPException(exc.status_code, detail={"code": exc.error_code, "message": str(exc)}) from None

    identifier = context.entity_id(patient)
    viewer = await _actor(db, actor, session=session) or {}
    patient_project = patient.get("source_project_id")
    viewer_project = viewer.get("source_project_id")
    same_project = patient_project == viewer_project if patient_project and viewer_project else None
    patient_center = _center_id(patient.get("source_center_id"))
    viewer_center = _center_id(viewer.get("source_center_id"))
    reason_code = None
    share_granted = False
    message = "当前范围只包含这名患者已有的本地记录。"
    if actor.role in {"doctor", "health_manager"}:
        if same_project is False:
            reason_code = "DIFFERENT_PROJECT"
            message = "当前账号与患者属于不同的来源项目，无法打开患者资料。"
        elif patient_center and viewer_center and patient_center != viewer_center:
            grants = await _active_center_grants(db, identifier, patient_center, viewer_center, session=session)
            share_granted = len(grants) == 1
            if not share_granted:
                reason_code = "CENTER_GRANT_REQUIRED"
                message = "跨中心访问需要一条未过期的显式授权。"
    return patient, identifier, {
        "patient_project_id": patient_project, "viewer_project_id": viewer_project,
        "same_project": same_project, "clinical_access": reason_code is None,
        "share_granted": share_granted, "reason_code": reason_code, "message": message,
    }


def _require_clinical_scope(scope):
    if not scope["clinical_access"]:
        raise HTTPException(403, detail={"code": scope["reason_code"], "message": scope["message"]})


async def _patient_for(db, actor, patient_id, *, session=None):
    patient, _, scope = await _patient_scope(db, actor, patient_id, session=session)
    _require_clinical_scope(scope)
    return patient


def _center_id(value):
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        return None
    return value


async def _active_center_grants(db, patient_id, source_center_id, target_center_id, *, session=None):
    now = _now()
    valid = []
    cursor = db.center_grants.find({
        "patient_id": str(patient_id), "source_center_id": source_center_id,
        "target_center_id": target_center_id, "status": "active"},
        **({"session": session} if session is not None else {}))
    async for row in cursor:
        expires = row.get("expires_at")
        if isinstance(expires, datetime):
            expires = expires if expires.tzinfo else expires.replace(tzinfo=timezone.utc)
        if isinstance(expires, datetime) and expires > now:
            valid.append(row)
    return valid


def _patient_public(patient, patient_id):
    return {"id": patient_id, "name": patient.get("name") or "",
            "source_project_id": patient.get("source_project_id"),
            "source_center_id": patient.get("source_center_id")}


async def scope_status(db, actor, patient_id):
    _, _, scope = await _patient_scope(db, actor, patient_id)
    return scope


async def portrait(db, actor, patient_id):
    patient, pid, scope = await _patient_scope(db, actor, patient_id)
    _require_clinical_scope(scope)
    now = _now()
    followup = await FollowupService(db).current_followup_snapshot(pid, now=now)
    followups = followup["followups"]
    plans = []
    async for row in db.rehab_plans.find({"patient_id": pid}):
        status = row.get("status") or "unknown"
        plans.append({"id": str(row["_id"]), "status": status, "void": status in VOID_PLAN,
                      "published": bool(row.get("published_version_id")) and status not in VOID_PLAN,
                      "published_time": _time_state(row.get("published_at"))})
    timeline = [{"kind": "followup", "id": row["id"], "state": row["display_state"]} for row in followups]
    timeline.extend({"kind": "plan", "id": row["id"], "state": "void" if row["void"] else "published" if row["published"] else "draft"}
                    for row in plans)
    async for row in db.education_assignments.find({"patient_id": pid}):
        timeline.append({"kind": "education", "id": str(row["_id"]), "state": row.get("status") or "assigned"})
    async for row in db.clinical_reports.find({"patient_id": pid}):
        timeline.append({"kind": "report", "id": str(row["_id"]), "state": row.get("review_status") or "pending"})
    async for row in db.voice_notes.find({"patient_id": pid}, {"transcription_status": 1}):
        timeline.append({"kind": "voice", "id": str(row["_id"]), "state": _transcription_status(row)})
    return {"recorded_at": now, "patient": _patient_public(patient, pid),
            **followup, "plans": plans, "timeline": timeline}


async def create_material(db, actor, title, body):
    if actor.role not in CLINICAL_ROLES:
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    title, body = title.strip(), body.strip()
    if not title or len(title) > 120 or not body or len(body) > 8000:
        raise HTTPException(422, detail={"code": "INVALID_MATERIAL"})
    document = {"_id": ObjectId(), "title": title, "body": body, "author_id": str(actor.id),
                "created_at": _now()}
    await db.education_materials.insert_one(document)
    return {"id": str(document["_id"]), "title": title, "body": body, "author_id": document["author_id"]}


async def list_materials(db, actor, patient_id=None):
    if actor.role == "patient":
        patient_id = await ensure_self_patient_access(db, actor, patient_id)
    elif patient_id:
        await _patient_for(db, actor, patient_id)
    if actor.role == "patient" or patient_id:
        ids = []
        async for row in db.education_assignments.find({"patient_id": str(patient_id)}):
            ids.append(row["material_id"])
        rows = []
        for material_id in ids:
            material = await db.education_materials.find_one({"_id": ObjectId(material_id)})
            assignment = await db.education_assignments.find_one(
                {"patient_id": str(patient_id), "material_id": material_id})
            if material and assignment:
                rows.append({**_material_public(material), "assignment_id": str(assignment["_id"]),
                             "status": assignment["status"], "feedback": assignment.get("feedback") or "",
                             "guidance": assignment.get("guidance") or ""})
        return rows
    query = {} if actor.role == "admin" else {"author_id": str(actor.id)}
    return [_material_public(row) async for row in db.education_materials.find(query)]


def _material_public(row):
    return {"id": str(row["_id"]), "title": row["title"], "body": row["body"], "author_id": row["author_id"]}


async def assign_material(db, actor, material_id, patient_id):
    if actor.role not in CLINICAL_ROLES:
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    await _patient_for(db, actor, patient_id)
    if not ObjectId.is_valid(material_id):
        raise HTTPException(422, detail={"code": "INVALID_MATERIAL_ID"})
    material = await db.education_materials.find_one({"_id": ObjectId(material_id)})
    if not material:
        raise HTTPException(404, detail={"code": "MATERIAL_NOT_FOUND"})
    existing = await db.education_assignments.find_one({"material_id": material_id, "patient_id": str(patient_id)})
    if existing:
        return {"id": str(existing["_id"]), "status": existing["status"]}
    document = {"_id": ObjectId(), "material_id": material_id, "patient_id": str(patient_id),
                "assigned_by": str(actor.id), "status": "assigned", "feedback": "", "created_at": _now()}
    await db.education_assignments.insert_one(document)
    return {"id": str(document["_id"]), "status": "assigned"}


async def acknowledge_material(db, actor, assignment_id, feedback):
    if actor.role != "patient":
        raise HTTPException(403, detail={"code": "PATIENT_FEEDBACK_ONLY"})
    if not ObjectId.is_valid(assignment_id):
        raise HTTPException(422, detail={"code": "INVALID_ASSIGNMENT_ID"})
    feedback = (feedback or "").strip()
    if len(feedback) > 1000:
        raise HTTPException(422, detail={"code": "FEEDBACK_TOO_LONG"})
    row = await db.education_assignments.find_one({"_id": ObjectId(assignment_id), "patient_id": await ensure_self_patient_access(db, actor)})
    if not row:
        raise HTTPException(404, detail={"code": "ASSIGNMENT_NOT_FOUND"})
    await db.education_assignments.update_one(
        {"_id": row["_id"]}, {"$set": {"status": "read", "feedback": feedback, "read_at": _now()}})
    return {"id": assignment_id, "status": "read", "feedback": feedback}


async def guide_material(db, actor, assignment_id, guidance):
    if actor.role not in CLINICAL_ROLES:
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    if not ObjectId.is_valid(assignment_id):
        raise HTTPException(422, detail={"code": "INVALID_ASSIGNMENT_ID"})
    row = await db.education_assignments.find_one({"_id": ObjectId(assignment_id)})
    if not row:
        raise HTTPException(404, detail={"code": "ASSIGNMENT_NOT_FOUND"})
    await _patient_for(db, actor, row["patient_id"])
    guidance = guidance.strip()
    if not guidance or len(guidance) > 1000:
        raise HTTPException(422, detail={"code": "INVALID_GUIDANCE"})
    await db.education_assignments.update_one(
        {"_id": row["_id"]}, {"$set": {"guidance": guidance, "guided_by": str(actor.id), "guided_at": _now()}})
    return {"id": assignment_id, "guidance": guidance}


def _course_public(row, assignment=None):
    completed = set((assignment or {}).get("completed_lessons") or [])
    lessons = []
    for lesson in row.get("lessons") or []:
        lessons.append({
            "id": lesson["id"], "title": lesson["title"], "body": lesson.get("body") or "",
            "done": lesson["id"] in completed,
            "media": [{
                "id": item["id"], "kind": item["kind"], "content_type": item["content_type"],
                "filename": item["filename"], "size": item["size"],
            } for item in lesson.get("media") or []],
        })
    done_count = sum(1 for lesson in lessons if lesson["done"])
    status = None
    if assignment is not None:
        status = "completed" if lessons and done_count == len(lessons) else "in_progress" if done_count else "assigned"
    return {
        "id": str(row["_id"]), "title": row["title"], "summary": row.get("summary") or "",
        "author_id": row["author_id"], "lessons": lessons,
        "assignment_id": None if assignment is None else str(assignment["_id"]),
        "status": status, "completed_count": done_count, "lesson_count": len(lessons),
        "feedback": (assignment or {}).get("feedback") or "",
        "guidance": (assignment or {}).get("guidance") or "",
    }


async def create_course(db, actor, title, summary, lessons):
    if actor.role not in CLINICAL_ROLES:
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    title, summary = title.strip(), (summary or "").strip()
    if not title or len(title) > 120 or len(summary) > 500 or not 1 <= len(lessons) <= 12:
        raise HTTPException(422, detail={"code": "INVALID_COURSE"})
    stored = []
    for item in lessons:
        lesson_title = str(item.get("title") or "").strip()
        lesson_body = str(item.get("body") or "").strip()
        if not lesson_title or len(lesson_title) > 120 or len(lesson_body) > 8000:
            raise HTTPException(422, detail={"code": "INVALID_LESSON"})
        stored.append({"id": str(ObjectId()), "title": lesson_title, "body": lesson_body, "media": []})
    document = {"_id": ObjectId(), "title": title, "summary": summary, "author_id": str(actor.id),
                "lessons": stored, "created_at": _now()}
    await db.education_courses.insert_one(document)
    return _course_public(document)


def _media_type(content_type, filename):
    content_type = (content_type or "").split(";", 1)[0].strip().lower()
    if content_type in IMAGE_TYPES | VIDEO_TYPES:
        return content_type
    if content_type in {"", "application/octet-stream"}:
        return _MEDIA_BY_SUFFIX.get("." + (filename or "").rsplit(".", 1)[-1].lower(), "")
    return ""


async def add_course_media(db, actor, course_id, lesson_id, *, filename, content_type, content):
    if actor.role not in CLINICAL_ROLES:
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    if not ObjectId.is_valid(course_id):
        raise HTTPException(422, detail={"code": "INVALID_COURSE"})
    course = await db.education_courses.find_one({"_id": ObjectId(course_id)})
    if not course or (actor.role != "admin" and course.get("author_id") != str(actor.id)):
        raise HTTPException(404, detail={"code": "COURSE_NOT_FOUND"})
    lesson = next((item for item in course.get("lessons") or [] if item.get("id") == lesson_id), None)
    if lesson is None:
        raise HTTPException(404, detail={"code": "LESSON_NOT_FOUND"})
    if len(lesson.get("media") or []) >= 8:
        raise HTTPException(422, detail={"code": "TOO_MANY_MEDIA"})
    kind_type = _media_type(content_type, filename)
    kind = "image" if kind_type in IMAGE_TYPES else "video" if kind_type in VIDEO_TYPES else ""
    if not kind:
        raise HTTPException(422, detail={"code": "UNSUPPORTED_FILE"})
    if not content or len(content) > (IMAGE_LIMIT if kind == "image" else VIDEO_LIMIT):
        raise HTTPException(422, detail={"code": "INVALID_FILE_SIZE"})
    media_id = ObjectId()
    safe_name = (filename or kind)[:180]
    await db.education_media.insert_one({
        "_id": media_id, "course_id": course_id, "lesson_id": lesson_id, "kind": kind,
        "content_type": kind_type, "size": len(content), "filename": safe_name,
        "content": content, "created_at": _now(),
    })
    lesson.setdefault("media", []).append({
        "id": str(media_id), "kind": kind, "content_type": kind_type, "size": len(content), "filename": safe_name,
    })
    await db.education_courses.update_one({"_id": course["_id"]}, {"$set": {"lessons": course["lessons"]}})
    return {"id": str(media_id), "kind": kind, "content_type": kind_type, "filename": safe_name, "size": len(content)}


async def list_courses(db, actor, patient_id=None):
    if actor.role == "patient":
        patient_id = await ensure_self_patient_access(db, actor, patient_id)
    elif patient_id:
        await _patient_for(db, actor, patient_id)
    if actor.role == "patient" or patient_id:
        rows = []
        async for assignment in db.education_course_assignments.find({"patient_id": str(patient_id)}):
            if not ObjectId.is_valid(assignment.get("course_id", "")):
                continue
            course = await db.education_courses.find_one({"_id": ObjectId(assignment["course_id"])})
            if course:
                rows.append(_course_public(course, assignment))
        return rows
    query = {} if actor.role == "admin" else {"author_id": str(actor.id)}
    return [_course_public(row) async for row in db.education_courses.find(query)]


async def assign_course(db, actor, course_id, patient_id):
    if actor.role not in CLINICAL_ROLES:
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    await _patient_for(db, actor, patient_id)
    if not ObjectId.is_valid(course_id):
        raise HTTPException(422, detail={"code": "INVALID_COURSE"})
    course = await db.education_courses.find_one({"_id": ObjectId(course_id)})
    if not course:
        raise HTTPException(404, detail={"code": "COURSE_NOT_FOUND"})
    existing = await db.education_course_assignments.find_one(
        {"course_id": course_id, "patient_id": str(patient_id)})
    if existing:
        return {"id": str(existing["_id"]), "status": _course_public(course, existing)["status"]}
    document = {"_id": ObjectId(), "course_id": course_id, "patient_id": str(patient_id),
                "assigned_by": str(actor.id), "completed_lessons": [], "feedback": "", "created_at": _now()}
    await db.education_course_assignments.insert_one(document)
    return {"id": str(document["_id"]), "status": "assigned"}


async def complete_course_lesson(db, actor, assignment_id, lesson_id):
    if actor.role != "patient":
        raise HTTPException(403, detail={"code": "PATIENT_PROGRESS_ONLY"})
    if not ObjectId.is_valid(assignment_id):
        raise HTTPException(422, detail={"code": "INVALID_ASSIGNMENT_ID"})
    assignments = db.education_course_assignments
    scope = {"_id": ObjectId(assignment_id), "patient_id": await ensure_self_patient_access(db, actor)}
    assignment = await assignments.find_one(scope)
    if not assignment or not ObjectId.is_valid(assignment.get("course_id", "")):
        raise HTTPException(404, detail={"code": "ASSIGNMENT_NOT_FOUND"})
    course = await db.education_courses.find_one({"_id": ObjectId(assignment["course_id"])})
    if not course or lesson_id not in {lesson["id"] for lesson in course.get("lessons") or []}:
        raise HTTPException(404, detail={"code": "LESSON_NOT_FOUND"})
    # Merge into the progress stored at write time, including legacy null or missing progress.
    updated = await assignments.find_one_and_update(
        {**scope, "course_id": assignment["course_id"]},
        [{"$set": {"completed_lessons": {"$setUnion": [
            {"$ifNull": ["$completed_lessons", []]}, {"$literal": [lesson_id]},
        ]}}}],
        return_document=ReturnDocument.AFTER,
    )
    if updated is None:
        raise HTTPException(404, detail={"code": "ASSIGNMENT_NOT_FOUND"})
    return _course_public(course, updated)


async def course_media_content(db, actor, media_id):
    if not ObjectId.is_valid(media_id):
        raise HTTPException(404, detail={"code": "MEDIA_NOT_FOUND"})
    media = await db.education_media.find_one({"_id": ObjectId(media_id)})
    if not media or not ObjectId.is_valid(media.get("course_id", "")):
        raise HTTPException(404, detail={"code": "MEDIA_NOT_FOUND"})
    course = await db.education_courses.find_one({"_id": ObjectId(media["course_id"])})
    if not course:
        raise HTTPException(404, detail={"code": "MEDIA_NOT_FOUND"})
    if actor.role == "admin" or course.get("author_id") == str(actor.id):
        return media
    if actor.role == "patient":
        try:
            patient_id = await ensure_self_patient_access(db, actor)
        except PatientAccessError as exc:
            if exc.status_code in {403, 404}:
                raise HTTPException(404, detail={"code": "MEDIA_NOT_FOUND"}) from None
            raise
        assignment = await db.education_course_assignments.find_one(
            {"course_id": media["course_id"], "patient_id": patient_id})
        if assignment:
            return media
        raise HTTPException(404, detail={"code": "MEDIA_NOT_FOUND"})
    async for assignment in db.education_course_assignments.find({"course_id": media["course_id"]}):
        try:
            await _patient_for(db, actor, assignment["patient_id"])
        except HTTPException:
            continue
        return media
    raise HTTPException(404, detail={"code": "MEDIA_NOT_FOUND"})


def _store_file(kind, content_type, content, allowed, limit):
    content_type = (content_type or "").split(";", 1)[0].strip().lower()
    if content_type not in allowed:
        raise HTTPException(422, detail={"code": "UNSUPPORTED_FILE"})
    if not content or len(content) > limit:
        raise HTTPException(422, detail={"code": "INVALID_FILE_SIZE"})
    return {"content_type": content_type, "size": len(content),
            "sha256": hashlib.sha256(content).hexdigest(), "content": content, "kind": kind}


async def add_report(db, actor, patient_id, *, filename, content_type, content, report_date, stated_patient_id):
    await _patient_for(db, actor, patient_id)
    if stated_patient_id != str(patient_id):
        raise HTTPException(422, detail={"code": "PATIENT_MISMATCH"})
    if not report_date:
        raise HTTPException(422, detail={"code": "REPORT_DATE_REQUIRED"})
    try:
        parsed_date = datetime.fromisoformat(report_date)
    except ValueError:
        raise HTTPException(422, detail={"code": "INVALID_REPORT_DATE"}) from None
    stored = _store_file("report", content_type, content, REPORT_TYPES, REPORT_MAX_BYTES)
    document = {"_id": ObjectId(), "patient_id": str(patient_id), "filename": (filename or "report")[:180],
                "report_date": parsed_date.date().isoformat(), "uploaded_by": str(actor.id),
                "parse_status": "not_parsed", "extracted_values": [], "review_status": "pending",
                "review_note": "", "mutation_version": 0, "content_revision": 1, "created_at": _now(), **stored}
    document["findings"] = []
    excerpt, source = await _report_excerpt(content, stored["content_type"])
    if excerpt and source:
        document["parse_status"] = "model_suggested"
        document["findings"] = [{"label": "报告文字摘录", "value": excerpt, "unit": "", "source": source}]
        document["extracted_values"] = extract_measurements(excerpt)
    await db.clinical_reports.insert_one(document)
    return _report_public(document, include_findings=True)


_MEASUREMENT = re.compile(
    r"(?P<label>[\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z0-9（）()]{1,30})"
    r"(?P<sep>\s*[:：]\s*|\s+)"
    r"(?P<value>-?\d+(?:\.\d+)?)"
    r"(?:\s*(?P<unit>%|mmHg|mmol/L|μmol/L|umol/L|mg/dL|g/L|bpm|kg|cm|mL|次/分))?",
    re.IGNORECASE,
)


def extract_measurements(text: str):
    """Keep label, number and unit only when that triple is written in the text."""
    found = []
    seen = set()
    for match in _MEASUREMENT.finditer(text or ""):
        unit = (match.group("unit") or "").strip()
        if not unit and ":" not in match.group("sep") and "：" not in match.group("sep"):
            continue
        label = match.group("label").strip()[:80]
        value = match.group("value")[:120]
        unit = unit[:40]
        key = (label, value, unit)
        if key in seen:
            continue
        seen.add(key)
        found.append({"label": label, "value": value, "unit": unit, "source": "报告原文，待人工审核"})
        if len(found) >= 40:
            break
    return found


async def _report_excerpt(content: bytes, content_type: str):
    if content_type == "application/pdf":
        text = await _pdf_text(content)
        if len(text) >= 20:
            return text[:800], "PDF文字层，待人工审核"
        image = await _pdf_first_page(content)
        if image:
            excerpt = await _image_excerpt(image, "image/png")
            if excerpt:
                return excerpt, "模型识别，待人工审核"
        return None, None
    if content_type in {"image/jpeg", "image/png"}:
        return await _image_excerpt(content, content_type), "模型识别，待人工审核"
    return None, None


def _run_pdf_tool(content: bytes, command: list) -> str:
    import os
    import subprocess
    import tempfile
    with tempfile.NamedTemporaryFile(suffix=".pdf") as handle:
        handle.write(content)
        handle.flush()
        rendered = [part.format(path=handle.name) if part == "{path}" else part for part in command]
        try:
            completed = subprocess.run(rendered, check=True, timeout=20, capture_output=True)
        except (OSError, subprocess.SubprocessError):
            return ""
        return completed.stdout.decode("utf-8", errors="replace").strip()


async def _pdf_text(content: bytes) -> str:
    import asyncio
    return await asyncio.to_thread(_run_pdf_tool, content, ["pdftotext", "-q", "-enc", "UTF-8", "{path}", "-"])


async def _pdf_first_page(content: bytes) -> bytes:
    import asyncio
    return await asyncio.to_thread(_pdf_first_page_sync, content)


def _pdf_first_page_sync(content: bytes) -> bytes:
    return _pdf_first_page_bytes(content)


def _pdf_first_page_bytes(content: bytes) -> bytes:
    import os
    import subprocess
    import tempfile
    with tempfile.TemporaryDirectory() as folder:
        source = os.path.join(folder, "report.pdf")
        with open(source, "wb") as handle:
            handle.write(content)
        target = os.path.join(folder, "page")
        try:
            subprocess.run(["pdftoppm", "-png", "-f", "1", "-l", "1", "-singlefile", source, target],
                           check=True, timeout=20, capture_output=True)
        except (OSError, subprocess.SubprocessError):
            return b""
        image = target + ".png"
        if not os.path.isfile(image):
            return b""
        with open(image, "rb") as handle:
            return handle.read()


async def _image_excerpt(content: bytes, content_type: str):
    """Ask the configured vision model to copy visible text. Failure leaves the report unparsed."""
    import base64
    from app.core.config import vision_configuration
    from app.core.llm_transport import complete_vision

    configuration = vision_configuration()
    if not configuration:
        return None
    try:
        encoded = base64.b64encode(content).decode()
        completion = await complete_vision(
            configuration=configuration,
            temperature=0,
            messages=[{"role": "user", "content": [
                {"type": "text", "text": "只摘录图片上能看清的文字，不要补充图片里没有的数值。看不清就只回复看不清。不超过800字。"},
                {"type": "image_url", "image_url": {"url": f"data:{content_type};base64,{encoded}"}},
            ]}],
        )
        text = (completion.choices[0].message.content or "").strip()
    except Exception:
        return None
    if not text or text == "看不清":
        return None
    return text[:800]


def _report_public(row, *, include_findings, include_history=False):
    findings = row.get("findings") or [] if include_findings else []
    result = {"id": str(row["_id"]), "patient_id": row["patient_id"], "filename": row["filename"],
            "report_date": row["report_date"], "content_type": row["content_type"], "size": row["size"],
            "sha256": row["sha256"], "parse_status": row.get("parse_status") or "not_parsed",
            "extracted_values": list(row.get("extracted_values") or []) if include_findings else [],
            "findings": [{"label": item["label"], "value": item["value"], "unit": item.get("unit") or "",
                          "source": item.get("source") or "人工阅读原件", "report_id": str(row["_id"])} for item in findings],
            "review_status": row.get("review_status") or "pending", "review_note": row.get("review_note") or "",
            "mutation_version": _report_version(row), "content_revision": row.get("content_revision"),
            "review_current": _reviewed_findings(row) is not None}
    if include_history:
        history = [{key: event.get(key) for key in
                    ("action", "at", "actor_id", "note", "accepted", "content_revision")}
                   for event in (row.get("review_history") or [])]
        # legacy-shape: 存量审核历史，不随患者域切换删除。
        legacy = row.get("legacy_review")
        if not legacy and "mutation_version" not in row and row.get("review_status") in {"reviewed", "rejected"}:
            legacy = row
        if legacy:
            history.insert(0, {"action": "legacy_review", "at": legacy.get("reviewed_at"),
                               "actor_id": legacy.get("reviewer_id"), "note": legacy.get("review_note"),
                               "accepted": legacy.get("review_status") == "reviewed", "content_revision": None})
        result["review_history"] = history
    return result


def _report_version(row):
    # legacy-shape: 无版本存量报告从 0 开始参与并发校验，不随域切换删除。
    value = row.get("mutation_version", 0)
    if type(value) is not int or value < 0:
        raise HTTPException(409, detail={"code": "REPORT_VERSION_INVALID"})
    return value


def _content_snapshot(row):
    return {"findings": deepcopy(row.get("findings") or []),
            "extracted_values": deepcopy(row.get("extracted_values") or []),
            "sha256": row.get("sha256"), "report_date": row.get("report_date"), "patient_id": row.get("patient_id")}


def _reviewed_findings(row):
    snapshot = row.get("reviewed_snapshot")
    revision = row.get("content_revision")
    if (row.get("review_status") != "reviewed" or type(revision) is not int or revision < 1
            or type(row.get("reviewed_content_revision")) is not int or row["reviewed_content_revision"] != revision
            or not isinstance(snapshot, dict) or snapshot != _content_snapshot(row)):
        return None
    return snapshot["findings"]


def _show_findings(actor, row):
    return actor.role in CLINICAL_ROLES or _reviewed_findings(row) is not None


async def list_reports(db, actor, patient_id):
    await _patient_for(db, actor, patient_id)
    return [_report_public(row, include_findings=_show_findings(actor, row), include_history=actor.role in CLINICAL_ROLES)
            async for row in db.clinical_reports.find({"patient_id": str(patient_id)})]


async def _fence_report_access(db, actor, patient_id, session):
    """Reuse clinical scope policy, then serialize with local authorization writes."""
    context = await patient_domain_context(db, session=session)
    patient, identifier, scope = await _patient_scope(db, actor, patient_id, session=session, context=context)
    _require_clinical_scope(scope)
    viewer = await _actor(db, actor, session=session)
    if (not viewer or viewer.get("role") != actor.role or viewer.get("is_active", True) is False):
        raise HTTPException(403, detail={"code": "ACCOUNT_CHANGED"})
    # domain-dispatch: 迁移完成后可删
    if context.is_canonical:
        try:
            await AccountFenceStore(db).bump(str(viewer["_id"]), "report_access", session=session)
            await PatientFenceStore(db).bump(identifier, "report_access", session=session, extra_query={
                "status": "active", "practitioners": patient.get("practitioners"),
                "health_managers": patient.get("health_managers"),
                "source_project_id": patient.get("source_project_id"),
                "source_center_id": patient.get("source_center_id"),
            })
        except FenceMismatch as exc:
            raise HTTPException(409, detail={"code": "REPORT_ACCESS_CHANGED",
                                             "message": "患者权限已变化，请重新加载核实"}) from exc
        return
    documents = [viewer, patient]
    for document in documents:
        query = {"_id": document["_id"], "role": document.get("role"),
                 "is_active": document.get("is_active"), "source_project_id": document.get("source_project_id")}
        if document is patient:
            for field in ("practitioners", "health_managers"):
                query[field] = document.get(field)
        result = await db.users.update_one(query, {"$inc": {"report_access_revision": 1}}, session=session)
        if result.matched_count != 1:
            raise HTTPException(409, detail={"code": "REPORT_ACCESS_CHANGED", "message": "患者权限已变化，请重新加载核实"})


async def _write_report(db, actor, row, expected_version, values):
    from app.db.transactions import run_transaction
    if type(expected_version) is not int or expected_version < 0 or expected_version != _report_version(row):
        raise HTTPException(409, detail={"code": "REPORT_CONFLICT", "message": "报告已变化，请重新加载后核实"})

    async def persist(session):
        current = await db.clinical_reports.find_one({"_id": row["_id"]}, session=session)
        if (not current or _report_version(current) != expected_version
                or _content_snapshot(current) != _content_snapshot(row)):
            raise HTTPException(409, detail={"code": "REPORT_CONFLICT", "message": "报告已变化，请重新加载后核实"})
        await _fence_report_access(db, actor, current["patient_id"], session)
        query = {"_id": row["_id"], "mutation_version": row.get("mutation_version")}
        result = await db.clinical_reports.update_one(query, {"$set": {**values, "mutation_version": expected_version + 1}}, session=session)
        if result.matched_count != 1:
            raise HTTPException(409, detail={"code": "REPORT_CONFLICT", "message": "报告已变化，请重新加载后核实"})
        return {**row, **values, "mutation_version": expected_version + 1}

    return await run_transaction(db, persist, error_code="REPORT_TRANSACTION_UNAVAILABLE",
                                 error_message="报告事务未能确认提交，请重新加载核实；数据库需支持事务")


async def review_report(db, actor, report_id, *, accepted, note, expected_version):
    # 收敛状态登记（R4-A1，2026-11-15）：本函数是 review 状态机三份注释复制
    # 实现的**原始版本**，属冻结消费方——不迁移到 services/review_state_machine.py。
    # 差异保留为域专属形态：content_revision 门闩、legacy_review 无版本历史
    # 兼容分支、_write_report 事务与 _fence_report_access 授权栅栏。ICF 侧的
    # review_assessment/review_icf_report 已迁状态机；本文件逻辑保持逐字不动。
    if actor.role not in CLINICAL_ROLES:
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    if not ObjectId.is_valid(report_id):
        raise HTTPException(422, detail={"code": "INVALID_REPORT_ID"})
    row = await db.clinical_reports.find_one({"_id": ObjectId(report_id)})
    if not row:
        raise HTTPException(404, detail={"code": "REPORT_NOT_FOUND"})
    await _patient_for(db, actor, row["patient_id"])
    note = (note or "").strip()
    if not note:
        raise HTTPException(422, detail={"code": "REVIEW_NOTE_REQUIRED"})
    revision = row.get("content_revision", 1)
    if type(revision) is not int or revision < 1:
        raise HTTPException(409, detail={"code": "REPORT_VERSION_INVALID"})
    now = _now()
    status = "reviewed" if accepted else "rejected"
    snapshot = _content_snapshot(row)
    event = {"action": "review", "at": now, "actor_id": str(actor.id), "note": note,
             "accepted": accepted, "content_revision": revision, "snapshot": snapshot}
    values = {"content_revision": revision, "review_status": status, "review_note": note,
              "reviewer_id": str(actor.id), "reviewed_at": now,
              "reviewed_content_revision": revision if accepted else None,
              "reviewed_snapshot": snapshot if accepted else None,
              "review_history": deepcopy(row.get("review_history") or []) + [event]}
    # legacy-shape: 保留无版本存量审核为历史，不当作当前鉴证，不随域切换删除。
    if "mutation_version" not in row and row.get("review_status") in {"reviewed", "rejected"}:
        values["legacy_review"] = {key: deepcopy(row.get(key)) for key in ("review_status", "review_note", "reviewer_id", "reviewed_at")}
    updated = await _write_report(db, actor, row, expected_version, values)
    return _report_public(updated, include_findings=True)


async def add_finding(db, actor, report_id, label, value, unit, *, expected_version):
    if actor.role not in CLINICAL_ROLES:
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    if not ObjectId.is_valid(report_id):
        raise HTTPException(422, detail={"code": "INVALID_REPORT_ID"})
    row = await db.clinical_reports.find_one({"_id": ObjectId(report_id)})
    if not row:
        raise HTTPException(404, detail={"code": "REPORT_NOT_FOUND"})
    await _patient_for(db, actor, row["patient_id"])
    label, value, unit = label.strip(), value.strip(), (unit or "").strip()
    if not label or not value or len(label) > 80 or len(value) > 120 or len(unit) > 40:
        raise HTTPException(422, detail={"code": "INVALID_FINDING"})
    revision = row.get("content_revision", 1)
    if type(revision) is not int or revision < 1:
        raise HTTPException(409, detail={"code": "REPORT_VERSION_INVALID"})
    finding = {"label": label, "value": value, "unit": unit, "author_id": str(actor.id), "at": _now()}
    archived = {"content_revision": revision, "snapshot": _content_snapshot(row),
                "review": {key: deepcopy(row.get(key)) for key in
                           ("review_status", "review_note", "reviewer_id", "reviewed_at", "reviewed_content_revision", "reviewed_snapshot")}}
    updated = await _write_report(db, actor, row, expected_version, {
        "findings": deepcopy(row.get("findings") or []) + [finding], "parse_status": "not_parsed",
        "content_revision": revision + 1, "review_status": "pending", "review_note": "",
        "reviewer_id": None, "reviewed_at": None, "reviewed_content_revision": None, "reviewed_snapshot": None,
        "content_history": deepcopy(row.get("content_history") or []) + [archived]})
    return _report_public(updated, include_findings=True)


async def report_content(db, actor, report_id):
    if not ObjectId.is_valid(report_id):
        raise HTTPException(422, detail={"code": "INVALID_REPORT_ID"})
    row = await db.clinical_reports.find_one({"_id": ObjectId(report_id)})
    if not row:
        raise HTTPException(404, detail={"code": "REPORT_NOT_FOUND"})
    await _patient_for(db, actor, row["patient_id"])
    return row


async def add_voice(db, actor, patient_id, *, content_type, content, consent, browser_transcript=""):
    await _patient_for(db, actor, patient_id)
    if consent is not True:
        raise HTTPException(422, detail={"code": "VOICE_CONSENT_REQUIRED"})
    stored = _store_file("voice", content_type, content, VOICE_TYPES, 2 * 1024 * 1024)
    transcript = (browser_transcript or "").strip()
    if len(transcript) > 2000:
        raise HTTPException(422, detail={"code": "INVALID_TRANSCRIPT"})
    status = "browser_suggested" if transcript else "not_transcribed"
    document = {"_id": ObjectId(), "patient_id": str(patient_id), "recorded_by": str(actor.id),
                "consent": True, "transcription_status": status, "transcript": transcript or None,
                "created_at": _now(), **stored}
    await db.voice_notes.insert_one(document)
    return _voice_public(document)


def _transcription_status(row):
    return row.get("transcription_status") or "not_transcribed"


def _voice_public(row):
    return {"id": str(row["_id"]), "patient_id": row["patient_id"], "content_type": row["content_type"],
            "size": row["size"], "transcription_status": _transcription_status(row),
            "transcript": row.get("transcript")}


async def write_transcript(db, actor, voice_id, text):
    """Store words a person typed after listening. This is not automatic speech recognition."""
    if not ObjectId.is_valid(voice_id):
        raise HTTPException(422, detail={"code": "INVALID_VOICE_ID"})
    row = await db.voice_notes.find_one({"_id": ObjectId(voice_id)})
    if not row:
        raise HTTPException(404, detail={"code": "VOICE_NOT_FOUND"})
    await _patient_for(db, actor, row["patient_id"])
    text = text.strip()
    if not text or len(text) > 2000:
        raise HTTPException(422, detail={"code": "INVALID_TRANSCRIPT"})
    await db.voice_notes.update_one(
        {"_id": row["_id"]},
        {"$set": {"transcript": text, "transcription_status": "manual", "transcript_by": str(actor.id),
                  "transcribed_at": _now()}})
    row.update(transcript=text, transcription_status="manual")
    return _voice_public(row)


async def list_voice(db, actor, patient_id):
    await _patient_for(db, actor, patient_id)
    notes = [_voice_public(row) async for row in db.voice_notes.find({"patient_id": str(patient_id)})]
    events = [{"id": str(row["_id"]), "kind": row["kind"], "at": row["created_at"]}
              async for row in db.voice_events.find({"patient_id": str(patient_id)})]
    return {"notes": notes, "events": events}


async def record_voice_event(db, actor, patient_id, kind):
    await _patient_for(db, actor, patient_id)
    if kind != "permission_denied":
        raise HTTPException(422, detail={"code": "UNSUPPORTED_VOICE_EVENT"})
    document = {"_id": ObjectId(), "patient_id": str(patient_id), "actor_id": str(actor.id),
                "kind": kind, "created_at": _now()}
    await db.voice_events.insert_one(document)
    return {"id": str(document["_id"]), "kind": kind}


def _form_platform_ready():
    from app.core.config import settings
    return bool(settings.FORM_PLATFORM_BASE_URL and settings.FORM_PLATFORM_CLIENT_ID
                and settings.FORM_PLATFORM_CLIENT_SECRET is not None)


def _source_identity(patient):
    values = {}
    for key in ("source_project_id", "source_center_id", "source_subject_id"):
        value = patient.get(key)
        if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
            return None
        values[key] = value
    return values


def _remote_share_status(remote):
    status = remote.get("status")
    granted = remote.get("access_granted")
    if status == "pending" and granted is False:
        return "pending_source_authorization"
    if status == "approved" and granted is True:
        return "source_approved"
    if status == "denied" and granted is False:
        return "source_denied"
    if status == "withdrawn" and granted is False:
        return "withdrawn"
    raise HTTPException(502, detail={"code": "SOURCE_SHARE_REJECTED"})


async def _contact_source(action, payload):
    """Talk to the questionnaire system. Missing configuration returns None and grants nothing."""
    if not _form_platform_ready():
        return None
    from app.integrations.forms.client import FormPlatformClient, FormPlatformError
    try:
        client = FormPlatformClient.from_settings()
        if action == "create":
            return await client.create_share_request(payload)
        if action == "read":
            return await client.get_share_request(payload)
        if action == "withdraw":
            return await client.withdraw_share_request(payload)
    except FormPlatformError as exc:
        raise HTTPException(502, detail={"code": "SOURCE_SHARE_UNAVAILABLE"}) from exc
    raise HTTPException(502, detail={"code": "SOURCE_SHARE_UNAVAILABLE"})


async def request_share(db, actor, patient_id, target_project_id, reason):
    if actor.role not in CLINICAL_ROLES:
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    patient = await _patient_for(db, actor, patient_id)
    if patient.get("source_project_id") == target_project_id:
        raise HTTPException(422, detail={"code": "SAME_PROJECT"})
    reason = reason.strip()
    if not reason:
        raise HTTPException(422, detail={"code": "REASON_REQUIRED"})
    identity = _source_identity(patient)
    remote_id = None
    if _form_platform_ready():
        if identity is None:
            raise HTTPException(422, detail={"code": "SOURCE_IDENTITY_REQUIRED"})
        remote = await _contact_source("create", {
            "source_project_id": identity["source_project_id"],
            "target_project_id": target_project_id,
            "subject_id": identity["source_subject_id"],
            "center_id": identity["source_center_id"],
            "reason": reason,
        })
        if remote is None or _remote_share_status(remote) != "pending_source_authorization" \
                or not isinstance(remote.get("id"), int):
            raise HTTPException(502, detail={"code": "SOURCE_SHARE_REJECTED"})
        remote_id = remote["id"]
    document = {"_id": ObjectId(), "patient_id": str(patient_id),
                "source_project_id": patient.get("source_project_id"),
                "target_project_id": target_project_id, "reason": reason, "requested_by": str(actor.id),
                "status": "pending_source_authorization", "remote_share_id": remote_id, "created_at": _now()}
    await db.share_requests.insert_one(document)
    return _share_public(document)


def _share_public(row):
    return {"id": str(row["_id"]), "patient_id": row["patient_id"], "target_project_id": row["target_project_id"],
            "status": row["status"], "reason": row["reason"], "remote_share_id": row.get("remote_share_id"),
            "access_granted": row.get("status") == "source_approved"}


async def list_shares(db, actor, patient_id):
    await _patient_for(db, actor, patient_id)
    query = {"patient_id": str(patient_id)}
    rows = []
    pending = "pending_source_authorization"
    stored_rows = [row async for row in db.share_requests.find(query)]
    for row in stored_rows:
        remote_id = row.get("remote_share_id")
        if remote_id and row.get("status") == pending:
            remote = await _contact_source("read", remote_id)
            mapped = _remote_share_status(remote) if remote is not None else pending
            identity = {**query, "_id": row["_id"]}
            if mapped != pending:
                result = await db.share_requests.update_one(
                    {**identity, "remote_share_id": remote_id, "status": pending},
                    {"$set": {"status": mapped, "source_checked_at": _now()}})
                if result.matched_count == 1:
                    rows.append({**row, "status": mapped})
                    continue
            # A concurrent withdrawal or another refresh may already have changed
            # the local state while the source request was outstanding.
            row = await db.share_requests.find_one(identity)
        if row is not None:
            rows.append(row)
    return [{**_share_public(row), "can_withdraw": row.get("status") == pending
             and (actor.role == "admin" or row.get("requested_by") == str(actor.id))} for row in rows]


def _grant_public(row):
    return {"id": str(row["_id"]), "patient_id": row["patient_id"],
            "source_center_id": row["source_center_id"], "target_center_id": row["target_center_id"],
            "purpose": row["purpose"], "status": row["status"], "expires_at": row["expires_at"],
            "share_request_id": row["share_request_id"]}


async def _fence_center_grant_patient(context, patient):
    center = {"source_center_id": patient.get("source_center_id")}
    # domain-dispatch: 迁移完成后可删
    if context.is_canonical:
        try:
            await PatientFenceStore(context.db).bump(
                context.entity_id(patient), "center_grant", session=context.session,
                extra_query={**center, "_id": patient["_id"], "status": "active"})
        except FenceMismatch as exc:
            raise HTTPException(409, detail={"code": "CENTER_GRANT_PATIENT_CHANGED"}) from exc
    else:
        await legacy_document_fence(
            context.db.users, patient, "_center_grant_fence", session=context.session,
            extra_query={**center, "role": "patient", "is_active": patient.get("is_active")},
            error_code="CENTER_GRANT_FENCE_INVALID", error_message="跨中心授权并发状态无效",
            mismatch_code="CENTER_GRANT_PATIENT_CHANGED", mismatch_message="患者归属已变化，请重新核实")


async def _run_center_grant_transaction(db, operation):
    from app.db.transactions import run_transaction

    return await run_transaction(
        db, operation, error_code="CENTER_GRANT_TRANSACTION_UNAVAILABLE",
        error_message="跨中心授权变更未能确认提交，请刷新状态后核实")


async def create_center_grant(db, actor, request_id, target_center_id, purpose, expires_at):
    """Open one cross-center grant from a source-approved share. Approval alone grants nothing."""
    if actor.role != "admin":
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    if not ObjectId.is_valid(request_id):
        raise HTTPException(422, detail={"code": "INVALID_SHARE_ID"})
    target_center = _center_id(target_center_id)
    purpose = purpose.strip() if isinstance(purpose, str) else ""
    if (target_center is None or not purpose or len(purpose) > 500
            or not isinstance(expires_at, datetime) or expires_at.tzinfo is None):
        raise HTTPException(422, detail={"code": "INVALID_CENTER_GRANT"})

    async def persist(session):
        share = await db.share_requests.find_one({"_id": ObjectId(request_id)}, session=session)
        if not share or share.get("status") != "source_approved":
            raise HTTPException(409, detail={"code": "SHARE_NOT_APPROVED",
                                             "message": "来源尚未批准共享，不能建立跨中心授权"})
        context = await patient_domain_context(db, session=session)
        patient = await context.load_patient_doc(share["patient_id"])
        patient_id = context.entity_id(patient)
        source_center = _center_id(patient.get("source_center_id"))
        now = _now()
        if source_center is None or source_center == target_center or expires_at <= now:
            raise HTTPException(422, detail={"code": "INVALID_CENTER_GRANT"})
        # Writes to the same patient serialize the absence check across all
        # requests for this patient. A competing transaction retries its snapshot.
        await _fence_center_grant_patient(context, patient)
        if await _active_center_grants(db, patient_id, source_center, target_center, session=session):
            raise HTTPException(409, detail={"code": "CENTER_GRANT_EXISTS"})
        document = {"_id": ObjectId(), "patient_id": patient_id,
                    "source_center_id": source_center, "target_center_id": target_center,
                    "purpose": purpose, "status": "active", "expires_at": expires_at,
                    "share_request_id": str(share["_id"]), "granted_by": str(actor.id),
                    "created_at": now}
        await db.center_grants.insert_one(document, session=session)
        return _grant_public(document)

    return await _run_center_grant_transaction(db, persist)


async def revoke_center_grant(db, actor, grant_id):
    if actor.role != "admin":
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    if not ObjectId.is_valid(grant_id):
        raise HTTPException(422, detail={"code": "INVALID_GRANT_ID"})
    async def persist(session):
        query = {"_id": ObjectId(grant_id), "status": "active"}
        row = await db.center_grants.find_one(query, session=session)
        if not row:
            raise HTTPException(404, detail={"code": "GRANT_NOT_ACTIVE"})
        context = await patient_domain_context(db, session=session)
        try:
            patient = await context.load_patient_doc(row["patient_id"])
        except PatientAccessError as exc:
            # A removed or deactivated patient cannot be accessed. Administrators
            # can still revoke grants that reference that patient.
            if exc.error_code != "PATIENT_NOT_FOUND":
                raise
        else:
            await _fence_center_grant_patient(context, patient)
        result = await db.center_grants.update_one(query,
            {"$set": {"status": "revoked", "revoked_at": _now(), "revoked_by": str(actor.id)}}, session=session)
        if result.matched_count != 1:
            raise HTTPException(404, detail={"code": "GRANT_NOT_ACTIVE"})
        return _grant_public({**row, "status": "revoked"})

    return await _run_center_grant_transaction(db, persist)


async def plan_generation(db, actor, patient_id):
    """Return why a plan cannot be generated. This writes no prescription."""
    from app.services.rehab_clinical_config import (
        CLINICAL_REVIEW_STATUS, load_contraindication_rules, load_signature_declaration)

    await _patient_for(db, actor, patient_id)
    rules = await load_contraindication_rules(db)
    declaration = await load_signature_declaration(db)
    pending = [rule["rule_id"] for rule in rules if rule.get("status") == CLINICAL_REVIEW_STATUS]
    unconfirmed = bool(pending) or declaration.get("status") == CLINICAL_REVIEW_STATUS
    facts = []
    cursor = db.health_data.find({"patient_id": str(patient_id), "data_type": "vital_sign",
                                  "deleted": {"$ne": True}})
    async for row in cursor:
        facts.append(str(row["_id"]))
        if len(facts) == 20:
            break
    return {"publishable": False,
            "code": "CLINICAL_RULES_UNCONFIRMED" if unconfirmed else "PRESCRIPTION_RULES_ABSENT",
            "pending_rule_ids": pending, "declaration_status": declaration.get("status"),
            "vital_fact_ids": facts, "items": []}


async def withdraw_share(db, actor, request_id):
    if not ObjectId.is_valid(request_id):
        raise HTTPException(422, detail={"code": "INVALID_SHARE_ID"})
    row = await db.share_requests.find_one({"_id": ObjectId(request_id), "status": "pending_source_authorization"})
    if not row:
        raise HTTPException(404, detail={"code": "SHARE_NOT_PENDING"})
    if actor.role != "admin" and row.get("requested_by") != str(actor.id):
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    await _patient_for(db, actor, row["patient_id"])
    if row.get("remote_share_id"):
        remote = await _contact_source("withdraw", row["remote_share_id"])
        if remote is None or _remote_share_status(remote) != "withdrawn":
            raise HTTPException(502, detail={"code": "SOURCE_SHARE_UNAVAILABLE"})
    await db.share_requests.update_one({"_id": row["_id"]}, {"$set": {"status": "withdrawn", "withdrawn_at": _now()}})
    row["status"] = "withdrawn"
    return _share_public(row)


async def voice_content(db, actor, voice_id):
    if not ObjectId.is_valid(voice_id):
        raise HTTPException(422, detail={"code": "INVALID_VOICE_ID"})
    row = await db.voice_notes.find_one({"_id": ObjectId(voice_id)})
    if not row:
        raise HTTPException(404, detail={"code": "VOICE_NOT_FOUND"})
    await _patient_for(db, actor, row["patient_id"])
    return row


def _plain(value):
    return value.strip() if isinstance(value, str) else ""


def _number(value):
    try:
        parsed = float(str(value).strip())
        return parsed if math.isfinite(parsed) else None
    except (TypeError, ValueError):
        return None


async def dictionary_status(db):
    rules = [_rule(row) async for row in db.clinical_indicator_rules.find({"active": True})]
    if not rules:
        return {"configured": False, "indicators": [],
                "message": "还没有医护录入的指标字典，这里不计算达标率或 ICF 评分。"}
    return {"configured": True, "indicators": rules,
            "message": "字典由医护录入。ICF 编码只按原样保存，这里不计算 ICF 评分。"}


def _rule(row):
    low, high = _number(row.get("low")), _number(row.get("high"))
    invalid = ((row.get("low") is not None and low is None)
               or (row.get("high") is not None and high is None)
               or (low is not None and high is not None and low > high))
    return {"id": str(row["_id"]), "label": row["label"], "source_label": row["source_label"],
            "unit": row.get("unit") or "", "low": low, "high": high, "invalid_bounds": invalid,
            "icf_code": row.get("icf_code") or ""}


async def create_indicator(db, actor, *, label, source_label, unit, low, high, icf_code):
    if actor.role not in CLINICAL_ROLES:
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    label, source_label = label.strip(), source_label.strip()
    unit, icf_code = (unit or "").strip(), (icf_code or "").strip()
    if not label or not source_label or len(label) > 80 or len(source_label) > 80 or len(unit) > 40 or len(icf_code) > 20:
        raise HTTPException(422, detail={"code": "INVALID_INDICATOR"})
    if (any(bound is not None and _number(bound) is None for bound in (low, high))
            or (low is not None and high is not None and low > high)):
        raise HTTPException(422, detail={"code": "INVALID_BOUNDS"})
    document = {"_id": ObjectId(), "label": label, "source_label": source_label, "unit": unit,
                "low": low, "high": high, "icf_code": icf_code, "active": True,
                "author_id": str(actor.id), "created_at": _now()}
    await db.clinical_indicator_rules.insert_one(document)
    return _rule(document)


async def retire_indicator(db, actor, rule_id):
    if actor.role not in CLINICAL_ROLES:
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    if not ObjectId.is_valid(rule_id):
        raise HTTPException(422, detail={"code": "INVALID_INDICATOR"})
    row = await db.clinical_indicator_rules.find_one({"_id": ObjectId(rule_id), "active": True})
    if not row:
        raise HTTPException(404, detail={"code": "INDICATOR_NOT_FOUND"})
    await db.clinical_indicator_rules.update_one(
        {"_id": row["_id"], "active": True}, {"$set": {"active": False, "retired_at": _now()}})
    return {"id": rule_id, "active": False}


async def evaluate_indicators(db, actor, patient_id):
    await _patient_for(db, actor, patient_id)
    rules = [_rule(row) async for row in db.clinical_indicator_rules.find({"active": True})]
    if not rules:
        return {"configured": False, "indicators": [], "coverage": None, "within_bounds": None,
                "message": "还没有医护录入的指标字典，这里不计算达标率或 ICF 评分。"}
    latest = {}
    cursor = db.clinical_reports.find({"patient_id": str(patient_id), "review_status": "reviewed"})
    async for report in cursor.sort([("report_date", 1), ("_id", 1)]):
        for item in _reviewed_findings(report) or []:
            latest[item["label"]] = (item, str(report["_id"]), report.get("report_date"))
    rows = []
    for rule in rules:
        entry = latest.get(rule["source_label"])
        source_unit = _plain(entry[0].get("unit")) if entry else ""
        if not entry:
            state, value = "missing", None
        else:
            value = entry[0].get("value")
            number = _number(value)
            if rule["invalid_bounds"]:
                state = "invalid_bounds"
            elif rule["low"] is None and rule["high"] is None:
                state = "unbounded"
            elif source_unit != rule["unit"]:
                state = "unit_mismatch"
            elif number is None:
                state = "not_numeric"
            elif (rule["low"] is not None and number < rule["low"]) or (rule["high"] is not None and number > rule["high"]):
                state = "outside"
            else:
                state = "inside"
        rows.append({**rule, "source_unit": source_unit, "state": state, "value": value,
                     "source_report_id": entry[1] if entry else None, "report_date": entry[2] if entry else None})
    compared = [row for row in rows if row["state"] in {"inside", "outside"}]
    return {"configured": True, "indicators": rows,
            "coverage": {"matched": sum(row["state"] != "missing" for row in rows), "defined": len(rows)},
            "within_bounds": {"inside": sum(row["state"] == "inside" for row in rows), "compared": len(compared)} if compared else None,
            "message": "达标只对照医护录入的上下限。ICF 编码按录入原样显示，这里不计算 ICF 评分，也不是正式质控报告。"}


def indicators_csv(result):
    lines = ["指标,来源项目,结果,报告单位,参考单位,下限,上限,ICF编码,对照状态,报告日期,报告编号", f"# {result['message']}"]
    for row in result["indicators"]:
        lines.append(",".join(_csv(row.get(key)) for key in
                              ("label", "source_label", "value", "source_unit", "unit", "low", "high", "icf_code",
                               "state", "report_date", "source_report_id")))
    return "\n".join(lines) + "\n"


def _csv(value):
    # 导出转义与公式注入防护收敛到 core.csv_export（与质控过程报表同一套规则）
    return csv_cell(value)


async def recorded_plan_sources(db, actor, patient_id):
    """Copy stored profile text and reviewed findings. Missing topics stay missing."""
    patient = await _patient_for(db, actor, patient_id)
    medical = patient.get("medical_info") if isinstance(patient.get("medical_info"), dict) else {}
    lifestyle = patient.get("lifestyle") if isinstance(patient.get("lifestyle"), dict) else {}
    genes = patient.get("genetic_info") if isinstance(patient.get("genetic_info"), dict) else {}
    diagnosis = _plain(medical.get("diagnosis") or medical.get("condition"))
    goal = _plain(medical.get("goal"))
    gene_text = _plain(genes.get("summary") or genes.get("note"))
    topics = {"diet": _plain(lifestyle.get("diet")), "exercise": _plain(lifestyle.get("exercise")),
              "medication": _plain(lifestyle.get("medication") or medical.get("medication")),
              "psychology": _plain(lifestyle.get("psychology"))}
    reviewed = []
    async for report in db.clinical_reports.find({"patient_id": str(patient_id), "review_status": "reviewed"}):
        for item in _reviewed_findings(report) or []:
            if item.get("label") == "报告文字摘录":
                continue
            reviewed.append(" ".join(part for part in (item.get("label"), item.get("value"), item.get("unit")) if part))
    missing = [name for name, present in (("病情", diagnosis), ("生活习惯", any(topics.values())), ("基因", gene_text)) if not present]
    items = []
    names = {"diet": "已记录的饮食", "exercise": "已记录的运动", "medication": "已记录的用药", "psychology": "已记录的心理"}
    for kind, text in topics.items():
        if text:
            items.append({"intervention_type": kind, "name": names[kind], "description": text[:5000],
                          "source": "患者档案中已保存的文字"})
    parts = ["以下只转写已经保存在档案和已审核报告里的内容，没有补写缺失项。"]
    if diagnosis:
        parts.append(f"病情：{diagnosis}")
    for item in items:
        parts.append(f"{item['name']}：{item['description']}")
    if reviewed:
        parts.append("已审核指标：" + "；".join(reviewed[:20]))
    if gene_text:
        parts.append(f"基因记录：{gene_text}")
    if missing:
        parts.append("未记录、因此没有生成：" + "、".join(missing))
    return {"name": f"{_plain(patient.get('name')) or '患者'}的待核对方案"[:200],
            "description": "\n".join(parts)[:5000], "goal": goal, "items": items,
            "missing": missing, "published": False}
