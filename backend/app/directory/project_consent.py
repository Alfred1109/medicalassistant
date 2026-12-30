"""Versioned project consent. Local signature commits independently of remote delivery."""
from datetime import datetime, timezone
from hashlib import sha256
import json
import re

from bson import ObjectId
from fastapi import HTTPException
from pymongo.errors import DuplicateKeyError

from app.core.config import settings
from app.integrations.forms.client import FormPlatformClient, FormPlatformError
from app.integrations.identity import invitations


def digest(*parts):
    return sha256(json.dumps(parts, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def template_id(template):
    return "p" + digest(template.origin, template.project_id, template.key, template.version,
                        template.title, template.body)[:23]


def configured(key, *, active=True):
    for template in settings.FORM_PLATFORM_CONSENT_TEMPLATES:
        if template_id(template) == key and (template.active or not active):
            return template
    raise HTTPException(409, detail={"code": "CONSENT_VERSION_CHANGED"})


async def staff_project(db, actor):
    if actor.role != "doctor":
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})
    try:
        client = FormPlatformClient.from_settings()
        return await invitations.staff_scope(db, client, client.assessment_origin, str(actor.id), approving=True)
    except (FormPlatformError, HTTPException):
        raise HTTPException(403, detail={"code": "CONSENT_PROJECT_UNAVAILABLE"}) from None


async def templates(db, actor):
    if not settings.FORM_PLATFORM_CONSENT_TEMPLATES or actor.role != "doctor":
        return []
    scope = await staff_project(db, actor)
    return [{"id": template_id(t), "title": t.title, "body": t.body, "active": True,
             "project_name": scope["project_name"], "version": t.version}
            for t in settings.FORM_PLATFORM_CONSENT_TEMPLATES
            if t.active and t.origin == scope["origin"] and t.project_id == scope["project_id"]]


async def issue(db, actor, key, patient_id, patient_name):
    template = configured(key)
    scope = await staff_project(db, actor)
    if scope["origin"] != template.origin or scope["project_id"] != template.project_id:
        raise HTTPException(403, detail={"code": "CONSENT_PROJECT_UNAVAILABLE"})
    links = await db.external_patient_links.find({
        "local_patient_id": patient_id, "status": "verified"}).limit(2).to_list(2)
    link = links[0] if len(links) == 1 else {}
    refs = [r for r in link.get("references", [link.get("reference")]) if isinstance(r, dict)
            and r.get("project_id") == template.project_id and r.get("source") == scope["source"]]
    if (link.get("source_origin") != template.origin or len(refs) != 1 or not link.get("verified_by")
            or not link.get("evidence_reference") or not isinstance(link.get("verified_at"), datetime)
            or any(type(refs[0].get(k)) is not int or refs[0][k] <= 0 for k in
                   ("patient_id", "patient_archive_id", "subject_id", "center_id"))
            or (scope["centers"] is not None and refs[0]["center_id"] not in scope["centers"])):
        raise HTTPException(409, detail={"code": "CONSENT_PROJECT_MISMATCH"})
    # Unique per source patient, template and version even with concurrent issuers.
    submission_id = digest(template.origin, template.project_id, template.key, template.version, refs[0]["patient_id"])
    row = {"_id": ObjectId(submission_id[:24]), "submission_id": submission_id, "origin": template.origin,
           "template_id": key, "version": template.version, "project_name": scope["project_name"],
           "patient_id": patient_id, "patient_name": patient_name, "reference": refs[0], "link_id": link["_id"],
           "title": template.title, "body": template.body, "status": "pending",
           "created_by": str(actor.id), "created_at": datetime.now(timezone.utc)}
    try:
        await db.consent_documents.insert_one(row)
    except DuplicateKeyError:
        raise HTTPException(409, detail={"code": "CONSENT_ALREADY_ISSUED"}) from None
    return row


async def visible(db, actor, row, cache=None):
    if not row.get("submission_id"):
        return True
    from app.core.patient_access import patient_domain_context, PatientAccessError
    cache = {} if cache is None else cache
    try:
        if row["status"] == "pending" and not configured(row["template_id"], active=False).active:
            return False
        if actor.role == "patient":
            client = FormPlatformClient.from_settings()
            if client.assessment_origin != row["origin"]:
                return False
            if "owner" not in cache:
                cache["owner"] = await invitations.patient_record(db, client, str(actor.id), live=False)
            return matches_owner(row, actor, *cache["owner"])
        if actor.role != "doctor":
            return False
        if "staff" not in cache:
            cache["staff"] = await staff_project(db, actor)
        scope = cache["staff"]
        ref = row["reference"]
        if (scope["origin"] != row["origin"] or scope["project_id"] != ref["project_id"]
                or scope["source"] != ref["source"]
                or (scope["centers"] is not None and ref["center_id"] not in scope["centers"])):
            return False
        context = await patient_domain_context(db)
        await context.ensure_patient_access(row["patient_id"], str(actor.id), "doctor")
        link = await db.external_patient_links.find_one({"_id": row["link_id"], "status": "verified",
            "local_patient_id": row["patient_id"], "source_origin": row["origin"]})
        return bool(link and ref in link.get("references", [link.get("reference")]))
    except (PatientAccessError, HTTPException, FormPlatformError):
        return False


def matches_owner(row, actor, patient, link, ref):
    return (patient == row["patient_id"] and link == row["link_id"] and ref == row["reference"]
            and row.get("signed_by", str(actor.id)) == str(actor.id))


async def check_owner(db, actor, row, client, *, session=None):
    patient, link, ref = await invitations.patient_record(db, client, str(actor.id),
                                                        session=session, live=session is None)
    if not matches_owner(row, actor, patient, link, ref):
        raise HTTPException(409, detail={"code": "CONSENT_PROJECT_MISMATCH"})
    if session is not None:
        locked = await db.external_patient_links.update_one(
            {"_id": link, "status": "verified"}, {"$inc": {"_consent_access_fence": 1}}, session=session)
        if not locked.matched_count:
            raise HTTPException(409, detail={"code": "CONSENT_PROJECT_MISMATCH"})


async def signature_fields(db, actor, row, version, strokes, session, accepted):
    template = configured(row["template_id"])
    if version != template.version or row["version"] != version or (row["title"], row["body"]) != (template.title, template.body):
        raise HTTPException(409, detail={"code": "CONSENT_VERSION_CHANGED"})
    if accepted and (not strokes or sum(map(len, strokes)) > 4096 or not any(
            max(axis) - min(axis) >= 20 for stroke in strokes for axis in zip(*stroke))):
        raise HTTPException(422, detail={"code": "HANDWRITING_REQUIRED"})
    try:
        client = FormPlatformClient.from_settings()
        if client.assessment_origin != template.origin:
            raise FormPlatformError("origin changed")
    except FormPlatformError:
        raise HTTPException(503, detail={"code": "CONSENT_PROJECT_UNAVAILABLE"}) from None
    await check_owner(db, actor, row, client, session=session)
    if not accepted:
        return {"signed_by": str(actor.id)}
    return {"strokes": strokes, "signed_by": str(actor.id), "sync_status": "pending"}


async def deliver(db, actor, row):
    if actor.role != "patient" or row.get("signed_by") != str(actor.id) or row.get("status") != "signed":
        raise HTTPException(403, detail={"code": "PATIENT_SIGNATURE_ONLY"})
    if row.get("sync_status") == "synced":
        return row
    template = configured(row["template_id"], active=False)
    if not template.delivery_enabled:
        return row
    key = {"_id": row["_id"], "status": "signed", "sync_status": "pending"}
    await db.consent_documents.update_one(key, {"$inc": {"sync_attempts": 1},
                                                "$set": {"last_attempt_at": datetime.now(timezone.utc)}})
    try:
        client = FormPlatformClient.from_settings()
        if client.assessment_origin != template.origin:
            return row
        await check_owner(db, actor, row, client)
        payload = {"submission_id": row["submission_id"], "reference": row["reference"],
                   "template_key": template.key, "version": row["version"],
                   "title": row["title"], "body": row["body"], "strokes": row["strokes"],
                   "signed_name": row["signed_name"], "signed_at": row["signed_at"].replace(tzinfo=timezone.utc).isoformat()}
        payload["payload_hash"] = digest(payload)
        receipt = await client.submit_project_consent(payload)
    except (FormPlatformError, HTTPException):
        return row
    if (isinstance(receipt, dict) and receipt.get("status") == "accepted"
            and all(receipt.get(k) == payload[k] for k in ("submission_id", "version", "payload_hash"))
            and isinstance(receipt.get("receipt_id"), str)
            and re.fullmatch(r"[a-zA-Z0-9_.:-]{1,128}", receipt["receipt_id"])):
        await db.consent_documents.update_one(key, {"$set": {"sync_status": "synced",
            "synced_at": datetime.now(timezone.utc), "receipt_id": receipt["receipt_id"]}})
    return await db.consent_documents.find_one({"_id": row["_id"]})
