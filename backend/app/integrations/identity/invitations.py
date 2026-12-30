"""Project invitations identify a clinician, never a patient or a login credential."""
import base64
from datetime import datetime, timedelta, timezone
from io import BytesIO
import re
import secrets
from types import SimpleNamespace

from fastapi import HTTPException

from app.core.patient_access import PatientAccessError, patient_domain_context
from app.core.patient_identity import resolve_unique_account
from app.integrations.forms import catalog_service
from app.integrations.forms.client import FormPlatformError
from .service import digest


def fail(code="INVITATION_INVALID", status=410):
    raise HTTPException(status, detail={"code": code})


def conflict():
    fail("IDENTITY_REVIEW_REQUIRED", 409)


def public(scope):
    return {k: scope[k] for k in ("project_id", "project_name", "inviter_name", "role")}


async def active_project(client, project_id):
    cursor = None
    for _ in range(100):
        page = await catalog_service.projects(client, limit=100, cursor=cursor)
        for row in page["data"]:
            if row["project_id"] == project_id:
                if row["status"] != "active":
                    fail()
                return row
        cursor = page["page"]["next_cursor"]
        if not cursor:
            fail()
    fail("SOURCE_UNAVAILABLE", 503)


async def staff_scope(db, client, issuer, actor_id, *, approving=False):
    account = await resolve_unique_account(db, actor_id)
    if not account or account.get("role") not in {"doctor", "health_manager"} or account.get("is_active") is not True:
        fail()
    role = account["role"]
    binding = await db.oidc_principal_bindings.find_one({
        "actor_id": actor_id, "issuer": issuer, "enabled": True, "approved_role": role})
    project = account.get("source_project_id")
    member = account.get("source_person_ref", "")
    roster = account
    archive_id = None
    if account.get("staff_local_link") and not project:
        criteria = {"linked_account": actor_id, "source_person_ref": member, "source_kind": "member"}
        archives = await db.project_roster_archives.find(
            {"members": {"$elemMatch": criteria}}, {"members": {"$elemMatch": criteria}}).limit(2).to_list(2)
        if len(archives) != 1:
            fail()
        archive_id = archives[0]["_id"]
        roster = archives[0]["members"][0]
        project = roster["source_project_id"]
    if (issuer != client.source_origin or not binding or not binding.get("authorization_revision") or type(project) is not int or project <= 0
            or account.get("source_origin") != client.source_origin or roster.get("source_account_active") is not True
            or account.get("oidc_subject") not in (None, binding.get("subject"))
            or not re.fullmatch(r"user:[1-9]\d{0,18}", member or "")
            or not account.get("name") or not roster.get("source_memberships")):
        fail()
    centers = {m["center_id"] for m in roster["source_memberships"]}
    try:
        current = await active_project(client, project)
        if approving:
            # Only an administrator deciding a grant needs the live roster.
            # Contact lookup alone cannot distinguish archived accounts.
            cursor = None
            for _ in range(100):
                page = await catalog_service.people(client, project, limit=200, cursor=cursor)
                person = next((row for row in page["data"] if row["person_key"] == member), None)
                if person:
                    break
                cursor = page["page"]["next_cursor"]
                if not cursor:
                    fail()
            else:
                fail("SOURCE_UNAVAILABLE", 503)
            if (person["source_account_active"] is not True or not person.get("oidc_subject")
                    or person["oidc_subject"] != binding.get("subject") or person["source"] != current["source"]
                    or centers != {m["center_id"] for m in person["source_memberships"]}):
                fail()
        else:
            contact = await client.staff_contact(project, int(member.split(":")[1]))
            if not isinstance(contact, dict) or contact.get("member_ref") != member or contact.get("project_id") != project:
                fail("SOURCE_UNAVAILABLE", 503)
    except (HTTPException, FormPlatformError) as exc:
        if exc.status_code in {404, 410}:
            fail()
        fail("SOURCE_UNAVAILABLE", 503)
    return {"project_id": project, "project_name": current["name"], "source": current["source"],
            "archive_id": archive_id, "centers": None if None in centers else sorted(centers),
            "origin": client.source_origin, "inviter_id": actor_id, "issuer": issuer,
            "revision": binding["authorization_revision"], "member": member,
            "inviter_name": account["name"], "role": role}


async def issue(db, client, settings, actor):
    import qrcode

    if actor.role not in {"doctor", "health_manager"}:
        fail("INVITATION_FORBIDDEN", 403)
    scope = await staff_scope(db, client, settings.issuer, str(actor.id))
    if actor.role != scope["role"]:
        fail()
    code = secrets.token_urlsafe(24)
    url = settings.public_base_url + "/invite?code=" + code
    output = BytesIO()
    qrcode.make(url, box_size=7, border=4).save(output, format="PNG")
    expires = datetime.now(timezone.utc) + timedelta(hours=24)
    invites = db.patient_invitations
    await invites.create_index("code_hash", unique=True)
    await invites.create_index("expires_at", expireAfterSeconds=0)
    # Only the latest code per clinician remains usable. Pending applications
    # retain their original scope, never the reusable invitation code.
    await invites.replace_one({"_id": str(actor.id)}, {
        "code_hash": digest(code), "scope": scope, "expires_at": expires}, upsert=True)
    return {**public(scope), "expires_at": expires,
            "image": "data:image/png;base64," + base64.b64encode(output.getvalue()).decode("ascii")}


async def resolve(db, client, settings, code):
    query = {"code_hash": digest(code), "expires_at": {"$gt": datetime.now(timezone.utc)}}
    row = await db.patient_invitations.find_one(query)
    if not row or row["scope"]["issuer"] != settings.issuer:
        fail()
    current = await staff_scope(db, client, settings.issuer, row["_id"])
    if current != row["scope"] or not await db.patient_invitations.find_one({
            "_id": row["_id"], "code_hash": query["code_hash"], "expires_at": {"$gt": datetime.now(timezone.utc)}}):
        fail()
    return current


async def patient_record(db, client, actor_id, scope=None, *, session=None, live=True):
    """Use only an explicit account link and a reviewed, unambiguous source reference."""
    account = await resolve_unique_account(db, actor_id, session=session)
    if not account or account.get("role") != "patient" or account.get("is_active") is not True:
        conflict()
    try:
        domain = await patient_domain_context(db, session=session)
        patient_id = await domain.ensure_self_patient_access(SimpleNamespace(id=actor_id, role="patient"))
        entity = await domain.load_patient_doc(patient_id) if domain.is_canonical else None
    except PatientAccessError as exc:
        if exc.status_code == 503:
            fail("SOURCE_UNAVAILABLE", 503)
        conflict()
    links = await db.external_patient_links.find({
        "local_patient_id": patient_id, "status": "verified"}, session=session).limit(2).to_list(length=2)
    if len(links) != 1:
        conflict()
    link = links[0]
    if (link.get("source_origin") != client.source_origin or not link.get("verified_by")
            or not link.get("evidence_reference") or not isinstance(link.get("verified_at"), datetime)
            or account.get("source_origin") not in (None, client.source_origin)):
        conflict()
    project = account.get("source_project_id")
    # The invitation alone cannot select a project for a multi-project identity.
    references = link.get("references", [link.get("reference")])
    if not isinstance(references, list):
        conflict()
    refs = [r for r in references
            if isinstance(r, dict) and (not project or r.get("project_id") == project)]
    if len(refs) != 1:
        conflict()
    ref = refs[0]
    if (any(type(ref.get(k)) is not int or ref[k] <= 0 for k in
            ("project_id", "center_id", "subject_id", "patient_id", "patient_archive_id"))
            or account.get("source_project_id") not in (None, ref["project_id"])
            or account.get("source_patient_id") not in (None, ref["patient_id"])
            or account.get("source_person_ref") not in (None, f"patient:{ref['patient_id']}")
            or account.get("roster_center_id") not in (None, ref["center_id"])
            or account.get("source_subject_id") not in (None, ref["subject_id"])
            or (scope and scope["centers"] is not None and ref["center_id"] not in scope["centers"])
            or account.get("source_center_id") not in (None, ref["center_id"])
            or (scope and (scope["project_id"] != ref["project_id"] or scope["origin"] != client.source_origin or ref.get("source") != scope["source"]))):
        conflict()
    if entity is not None:
        source = entity.get("source")
        expected = {"origin": client.source_origin, "patient_id": ref["patient_id"], **ref.get("source", {})}
        if source is not None and (not isinstance(source, dict) or any(source.get(k) != v for k, v in expected.items())):
            conflict()
        if session is not None:
            from app.patients.repository import ACCOUNT_LINKS, PATIENTS
            for collection, query in (
                (PATIENTS, {"_id": entity["_id"], "status": "active"}),
                (ACCOUNT_LINKS, {"patient_id": patient_id, "account_id": actor_id, "status": "verified"}),
            ):
                locked = await db[collection].update_one(query, {"$inc": {"invitation_revision": 1}}, session=session)
                if not locked.matched_count:
                    conflict()
    if live:
        try:
            project_row = await active_project(client, ref["project_id"])
            current = await catalog_service.patient_reference(client, ref["project_id"], ref["center_id"], ref["subject_id"])
        except HTTPException as exc:
            if exc.status_code in (404, 409, 410):
                conflict()
            fail("SOURCE_UNAVAILABLE", 503)
        if current != ref or project_row["source"] != ref["source"]:
            conflict()
    return patient_id, link["_id"], ref


async def check_patient(db, client, actor, scope):
    if actor.role != "patient":
        conflict()
    await patient_record(db, client, str(actor.id), scope)
    return {"status": "linked"}


async def my_assessments(db, client, actor, skip, limit):
    if actor.role != "patient":
        fail("PATIENT_ONLY", 403)
    patient_id, link_id, ref = await patient_record(db, client, str(actor.id))
    query = {"patient_id": patient_id, "status": "confirmed", "confirmed_at": {"$type": "date"},
             **{"reviewed_context.reference." + k: v for k, v in ref.items()},
             "reviewed_context.patient_link_id": link_id, "remote_refs.project_id": ref["project_id"],
             "remote_refs.center_id": ref["center_id"], "remote_refs.subject_id": ref["subject_id"],
             "reviewed_context.purpose": {"$in": ["initial_assessment", "reassessment"]},
             "source_attention": None, "source_reconciliation_attention": None, "followup_visit_id": None,
             "task_type": {"$ne": "patient_self"}, "confirmation.response_id": {"$gt": 0}}
    cursor = db.integration_fill_tasks.find(query, {
        "_id": 0, "reviewed_context.title": 1, "reviewed_context.purpose": 1, "confirmed_at": 1,
        "confirmation.submitted_at": 1}).sort([("confirmed_at", -1), ("_id", -1)]).skip(skip).limit(limit + 1)
    items = [{"title": row["reviewed_context"].get("title"), "purpose": row["reviewed_context"]["purpose"],
              "submitted_at": row["confirmation"].get("submitted_at"),
              "confirmed_at": row["confirmed_at"].isoformat() + "Z"} async for row in cursor]
    return {"items": items[:limit], "more": len(items) > limit}
