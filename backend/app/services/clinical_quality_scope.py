"""Explicit project/center authority and verified patient selection."""
from collections import defaultdict

from bson import ObjectId
from fastapi import HTTPException

from app.core.patient_access import PatientAccessError, patient_domain_context
from app.core.patient_identity import resolve_unique_account
from app.patients.legacy import LegacyPatientIdentityError

MAX_PATIENTS = 2_000
MAX_LINKS = 5_000


def failure(code, message, status=422):
    return HTTPException(status, detail={"code": code, "message": message})


def object_id(value):
    if not ObjectId.is_valid(value):
        raise failure("INVALID_QUALITY_ID", "记录编号无效")
    return ObjectId(value)


async def check_account(db, actor, *, session=None):
    account = await resolve_unique_account(db, actor.id, session=session)
    if (not account or account.get("role") != actor.role or account.get("is_active") is not True
            or actor.role not in {"admin", "doctor", "health_manager"}):
        raise failure("QUALITY_ACCOUNT_UNAVAILABLE", "账号无权使用正式质控", 403)
    return str(account["_id"])


async def permitted_centers(db, actor_id, project_id, *, session=None):
    query = {"account_id": actor_id, "project_id": project_id, "active": True}
    rows = db.clinical_quality_center_authorizations.find(query, {"center_id": 1}, session=session)
    return {row["center_id"] async for row in rows}


def _pair(row, prefix=""):
    keys = (row.get(prefix + "project_id"), row.get(prefix + "center_id"))
    return keys if all(type(field) is int and field > 0 for field in keys) else None


def _link_pairs(links):
    pairs = set()
    for link in links:
        references = link.get("references") or [link.get("reference")]
        if isinstance(references, list):
            pairs.update(pair for row in references if isinstance(row, dict) and (pair := _pair(row)))
    return pairs


async def patient_scope(db, actor, project_id, centers, *, session=None, required=None):
    context = await patient_domain_context(db, session=session)
    query = {"status": "active"} if context.is_canonical else {"role": "patient", "is_active": True}
    db_patients = db.clinical_patients if context.is_canonical else db.users
    claim = {"source_project_id": project_id, "source_center_id": {"$in": centers}}
    filters = {"project_id": project_id, "center_id": {"$in": centers}}
    # Include reviewed links for independent clinical patients even if flat metadata is unavailable.
    links = await db.external_patient_links.find({
        "status": "verified", "$or": [
            {"references": {"$elemMatch": filters}},
            {"reference.project_id": project_id, "reference.center_id": {"$in": centers}},
        ]},
        {"local_patient_id": 1}, session=session).limit(MAX_LINKS + 1).to_list(length=MAX_LINKS + 1)
    if len(links) > MAX_LINKS:
        raise failure("QUALITY_SCOPE_TOO_LARGE", "核验中心时涉及过多关联，请缩小中心范围")
    flat_patients = await db_patients.find({**query, **claim}, session=session).limit(
        MAX_PATIENTS + 1).to_list(length=MAX_PATIENTS + 1)
    candidates = {context.entity_id(row) for row in flat_patients} | {
        link["local_patient_id"] for link in links if isinstance(link.get("local_patient_id"), str)
    }
    if required is not None:
        candidates &= set(required)
    if len(candidates) > MAX_PATIENTS:
        raise failure("QUALITY_SCOPE_TOO_LARGE", "患者人数超过一次报告的范围上限")
    if not candidates:
        return {}
    memberships = defaultdict(list)
    async for link in db.external_patient_links.find(
        {"status": "verified", "local_patient_id": {"$in": sorted(candidates)}},
        {"local_patient_id": 1, "references": 1, "reference": 1}, session=session
    ).limit(MAX_LINKS + 1):
        memberships[link["local_patient_id"]].append(link)
    if sum(map(len, memberships.values())) > MAX_LINKS:
        raise failure("QUALITY_SCOPE_TOO_LARGE", "中心关联超出一次报告的范围上限")
    roster = {}
    for identifier in sorted(candidates):
        try:
            patient = (await context.load_patient_doc(identifier) if actor.role == "admin"
                       else await context.ensure_patient_access(identifier, str(actor.id), actor.role))
        except PatientAccessError as exc:
            if exc.status_code in {403, 404}:
                continue
            raise
        except LegacyPatientIdentityError:
            raise failure("QUALITY_PATIENT_SCOPE_UNVERIFIED", "存在身份歧义，无法确认报告范围", 503) from None
        if not context.is_canonical and patient.get("is_active") is not True:
            continue
        pairs = _link_pairs(memberships.get(identifier, []))
        if flat := _pair(patient, "source_"):
            pairs.add(flat)
        # Patient-level facts cannot safely be counted in two centers.
        if len(pairs) != 1:
            continue
        project, center = next(iter(pairs))
        if project == project_id and center in centers:
            roster[identifier] = center
    return roster
