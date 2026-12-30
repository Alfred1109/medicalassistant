"""Access requests from a verified questionnaire login before any clinical role exists."""
import re
from datetime import datetime, timezone

from bson import ObjectId
from fastapi import HTTPException
from pymongo import ASCENDING

from app.db.transactions import run_transaction

from .bindings import manage_binding
from . import invitations

REQUESTED_ROLES = {"patient", "doctor", "health_manager"}


def _public(row):
    return {**({"invitation": invitations.public(row["invitation"])} if row.get("invitation") else {}),
            "id": str(row["_id"]), "requested_role": row["requested_role"], "note": row.get("note") or "",
            "status": row["status"], "created_at": row["created_at"],
            "local_user_id": row.get("local_user_id"), "reason": row.get("reason")}


async def _indexes(db):
    await db.access_applications.create_index(
        [("issuer", ASCENDING), ("subject", ASCENDING)], unique=True, name="one_open_access_application",
        partialFilterExpression={"status": "pending"})


def _receipt(row, invitation):
    if invitation and (not row or row.get("invitation") != invitation or row["requested_role"] != "patient"):
        invitations.conflict()
    return _public(row)


async def submit_application(db, session, requested_role, note, *, invitation=None):
    if not session or not session.get("authenticated") or session.get("identity_state") != "pending_binding":
        raise HTTPException(403, detail={"code": "ACCESS_APPLICATION_NOT_ALLOWED"})
    if requested_role not in REQUESTED_ROLES:
        raise HTTPException(422, detail={"code": "INVALID_ROLE"})
    note = (note or "").strip()
    if len(note) > 500:
        raise HTTPException(422, detail={"code": "NOTE_TOO_LONG"})
    await _indexes(db)
    existing = await db.access_applications.find_one(
        {"issuer": session["issuer"], "subject": session["subject"], "status": "pending"})
    if existing:
        return _receipt(existing, invitation)
    now = datetime.now(timezone.utc)
    if invitation and (requested_role != "patient" or invitation["issuer"] != session["issuer"]
                       or await db.oidc_principal_bindings.find_one({"issuer": session["issuer"], "subject": session["subject"]})):
        invitations.conflict()
    document = {**({"invitation": invitation} if invitation else {}), "_id": ObjectId(), "issuer": session["issuer"], "subject": session["subject"],
                "requested_role": requested_role, "note": note, "status": "pending", "created_at": now}
    try:
        await db.access_applications.insert_one(document)
    except Exception as exc:
        if exc.__class__.__name__ != "DuplicateKeyError":
            raise
        existing = await db.access_applications.find_one(
            {"issuer": session["issuer"], "subject": session["subject"], "status": "pending"})
        return _receipt(existing, invitation)
    return _public(document)


async def own_application(db, session):
    if not session or not session.get("authenticated"):
        raise HTTPException(401, detail={"code": "UNAUTHENTICATED"})
    row = await db.access_applications.find_one(
        {"issuer": session["issuer"], "subject": session["subject"]}, sort=[("created_at", -1)])
    return _public(row) if row else None


async def list_applications(db, status="pending", *, skip=0, limit=None):
    if status not in {"pending", "approved", "rejected"}:
        raise HTTPException(422, detail={"code": "INVALID_STATUS"})
    order = [("created_at", 1), ("_id", 1)] if status == "pending" else [("decided_at", -1), ("_id", -1)]
    cursor = db.access_applications.find({"status": status}).sort(order)
    if skip:
        cursor = cursor.skip(skip)
    if limit is not None:
        cursor = cursor.limit(limit)
    return [dict(_public(row), decided_at=row.get("decided_at")) async for row in cursor]


async def application_candidates(db, application_id, keyword, skip, limit):
    if not ObjectId.is_valid(application_id):
        raise HTTPException(422, detail={"code": "INVALID_APPLICATION_ID"})
    application = await db.access_applications.find_one({"_id": ObjectId(application_id), "status": "pending"})
    if not application or application["requested_role"] not in REQUESTED_ROLES:
        raise HTTPException(404, detail={"code": "APPLICATION_NOT_PENDING"})
    criteria = {"_id": {"$type": "objectId"}, "role": application["requested_role"], "is_active": True}
    if application.get("invitation"):
        scope = application["invitation"]
        criteria.update(source_project_id={"$in": [None, scope["project_id"]]},
                        source_origin={"$in": [None, scope["origin"]]})
    keyword = keyword.strip()
    if keyword:
        names = {"name": {"$regex": re.escape(keyword), "$options": "i"}}
        criteria["$or"] = [names, {"_id": ObjectId(keyword)}] if ObjectId.is_valid(keyword) else [names]
    rows = await db.users.aggregate([
        {"$match": criteria},
        {"$sort": {"name": 1, "_id": 1}},
        {"$project": {"_id": 0, "id": {"$toString": "$_id"}, "name": {"$ifNull": ["$name", ""]}}},
        {"$lookup": {"from": "oidc_principal_bindings", "let": {"candidate": "$id"}, "pipeline": [
            {"$match": {"issuer": application["issuer"], "$expr": {"$eq": ["$actor_id", "$$candidate"]}}},
            {"$limit": 1}, {"$project": {"_id": 1}}], "as": "bindings"}},
        {"$match": {"bindings.0": {"$exists": False}}},
        {"$skip": skip}, {"$limit": limit + 1}, {"$project": {"id": 1, "name": 1}},
    ]).to_list(length=limit + 1)
    return {"items": rows[:limit], "more": len(rows) > limit}


async def decide_application(db, actor, application_id, *, approved, local_user_id, evidence_reference, reason):
    if not ObjectId.is_valid(application_id):
        raise HTTPException(422, detail={"code": "INVALID_APPLICATION_ID"})
    if not approved:
        reason = (reason or "").strip()
        if not reason:
            raise HTTPException(422, detail={"code": "REJECTION_REASON_REQUIRED"})
    else:
        evidence_reference = (evidence_reference or "").strip()
        if not evidence_reference:
            raise HTTPException(422, detail={"code": "EVIDENCE_REQUIRED"})

    verified = scope = client = None
    if approved:
        pending = await db.access_applications.find_one({"_id": ObjectId(application_id), "status": "pending"})
        scope = (pending or {}).get("invitation")
        if scope:
            from app.integrations.forms.catalog_router import get_catalog_client
            from .config import oidc_settings
            client = get_catalog_client()
            if (scope["issuer"] != oidc_settings.issuer or scope["issuer"] != pending["issuer"]
                    or pending["requested_role"] != "patient"
                    or await invitations.staff_scope(db, client, scope["issuer"], scope["inviter_id"], approving=True) != scope):
                invitations.conflict()
            verified = await invitations.patient_record(db, client, local_user_id, scope)

    async def decide(session):
        row = await db.access_applications.find_one(
            {"_id": ObjectId(application_id), "status": "pending"}, session=session)
        if row is None:
            raise HTTPException(404, detail={"code": "APPLICATION_NOT_PENDING"})
        now = datetime.now(timezone.utc)
        changes = {"status": "approved" if approved else "rejected",
                   "decided_at": now, "decided_by": str(actor.id)}
        if approved:
            if row.get("invitation") != scope:
                invitations.conflict()
            if scope:
                current = await invitations.patient_record(db, client, local_user_id, scope, session=session, live=False)
                if current != verified:
                    invitations.conflict()
                # Conflict with a concurrent revocation rather than binding a stale record.
                if scope["archive_id"]:
                    locked = await db.project_roster_archives.update_one({
                        "_id": scope["archive_id"], "members": {"$elemMatch": {
                            "linked_account": scope["inviter_id"], "source_person_ref": scope["member"],
                            "source_project_id": scope["project_id"], "source_account_active": True}}},
                        {"$inc": {"invitation_revision": 1}}, session=session)
                    if not locked.matched_count:
                        invitations.conflict()
                for collection, query in (
                    (db.external_patient_links, {"_id": current[1], "status": "verified"}),
                    (db.oidc_principal_bindings, {"actor_id": scope["inviter_id"], "issuer": scope["issuer"],
                     "enabled": True, "authorization_revision": scope["revision"]}),
                    (db.users, {"_id": ObjectId(scope["inviter_id"]), "role": scope["role"], "is_active": True,
                     "source_origin": scope["origin"], "source_person_ref": scope["member"],
                     **({"staff_local_link": True} if scope["archive_id"] else
                        {"source_project_id": scope["project_id"], "source_account_active": True})}),
                    (db.users, {"_id": ObjectId(local_user_id), "role": "patient", "is_active": True}),
                ):
                    result = await collection.update_one(query, {"$inc": {"invitation_revision": 1}}, session=session)
                    if result.matched_count != 1:
                        invitations.conflict()
                changes.update(patient_link_id=current[1])
            changes.update(local_user_id=local_user_id, evidence_reference=evidence_reference)
        else:
            changes["reason"] = reason
        updated = await db.access_applications.update_one(
            {"_id": row["_id"], "status": "pending"}, {"$set": changes}, session=session)
        if updated.matched_count != 1:
            raise HTTPException(404, detail={"code": "APPLICATION_NOT_PENDING"})

        if approved:
            await manage_binding(
                db, issuer=row["issuer"], subject=row["subject"], actor_id=local_user_id,
                reviewer=str(actor.id), evidence_reference=evidence_reference, action="bind",
                apply=True, approved_role=row["requested_role"], session=session)
        row.update(changes)
        return _public(row)

    try:
        return await run_transaction(
            db, decide, error_code="IDENTITY_APPLICATION_TRANSACTION_UNAVAILABLE",
            error_message="账号授权审批事务未能确认提交，请刷新审批状态后重试")
    except ValueError as exc:
        raise HTTPException(409, detail={"code": "BINDING_REJECTED", "message": str(exc)}) from None
