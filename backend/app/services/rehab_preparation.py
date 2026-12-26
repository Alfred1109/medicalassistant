"""Role-scoped work queue for the existing intake and rehabilitation journey.

This is a projection over existing records, never a new clinical state.  Batch
reads bound the number of database round trips independently of patient count.
"""
from datetime import datetime, timezone

from app.core.clinical_scope import _center_id, clinical_scope_from_grants
from app.core.patient_access import patient_assignment_field, patient_domain_context
from app.core.patient_identity import identity_candidates, identity_key, resolve_unique_account
from app.services.rehab_publication_service import error


async def has_reviewed_icf(db, patient_id, session=None) -> bool:
    """Check existing reviewed, non-deleted ICF evidence after caller authorization."""
    row = await db.icf_assessments.find_one({
        "patient_id": {"$in": identity_candidates([patient_id])},
        "deleted": {"$ne": True}, "review_status": "reviewed",
    }, {"_id": 1}, session=session)
    return bool(row)


def _active_grant(row, now):
    expires = row.get("expires_at")
    if not isinstance(expires, datetime):
        return False
    expires = expires if expires.tzinfo else expires.replace(tzinfo=timezone.utc)
    return expires > now


async def list_preparation(db, actor, skip=0, limit=20):
    if actor.role not in {"doctor", "health_manager"}:
        raise error("REHAB_REPORT_STAFF_REQUIRED", "当前角色不能管理康复报告", 403)
    if skip < 0 or not 1 <= limit <= 50:
        raise error("REHAB_PREPARATION_PAGINATION", "分页参数无效", 422)

    context = await patient_domain_context(db)
    account = await resolve_unique_account(db, str(actor.id))
    if not account or account.get("role") != actor.role or account.get("is_active") is not True:
        raise error("REHAB_ACCOUNT_UNAVAILABLE", "当前账号不可用", 403)
    ids = await context.assigned_scope_ids(str(actor.id), actor.role, extra_query={"is_active": True})
    if not ids:
        return {"items": [], "total": 0}
    candidates = identity_candidates(ids)
    # Re-check assignment and availability in the same read as the patient
    # metadata. A patient may have been removed after the roster was loaded.
    assignment = {patient_assignment_field(actor.role): {"$in": identity_candidates([account["_id"]])}}
    if context.is_canonical:
        query = {"patient_id": {"$in": ids}, "status": "active", **assignment}
        patients_collection = db.clinical_patients
    else:
        query = {"_id": {"$in": candidates}, "role": "patient", "is_active": True, **assignment}
        patients_collection = db.users
    rows = await patients_collection.find(query, {"patient_id": 1, "name": 1,
        "source_project_id": 1, "source_center_id": 1}).to_list(length=None)

    # Grants are preloaded once and interpreted by the same central scope
    # decision as individual patient authorization, including duplicate denial.
    target_center = _center_id(account.get("source_center_id"))
    grants = {}
    if target_center:
        cursor = db.center_grants.find({"patient_id": {"$in": [str(pid) for pid in ids]},
            "target_center_id": target_center, "status": "active"},
            {"patient_id": 1, "source_center_id": 1, "expires_at": 1})
        now = datetime.now(timezone.utc)
        async for grant in cursor:
            source_center = _center_id(grant.get("source_center_id"))
            if source_center and _active_grant(grant, now):
                key = (str(grant.get("patient_id")), source_center)
                grants[key] = grants.get(key, 0) + 1
    patients = {}
    for row in rows:
        pid = context.entity_id(row)
        count = grants.get((pid, _center_id(row.get("source_center_id"))), 0)
        if clinical_scope_from_grants(row, account, actor.role, count)["clinical_access"]:
            patients[identity_key(pid)] = {"patient_id": pid, "patient_name": row.get("name") or "患者"}
    if not patients:
        return {"items": [], "total": 0}

    authorized_ids = [row["patient_id"] for row in patients.values()]
    scoped = identity_candidates(authorized_ids)
    intake = {str(row["_id"]): row.get("status") async for row in
              db.clinical_patient_intakes.find({"_id": {"$in": authorized_ids}}, {"status": 1})}
    charts = {str(row["_id"]) async for row in db.clinical_charts.find(
        {"_id": {"$in": authorized_ids}, "revision": {"$gt": 0}}, {"_id": 1})}
    assessed = {identity_key(row["patient_id"]) async for row in db.icf_assessments.find(
        {"patient_id": {"$in": scoped}, "deleted": {"$ne": True}, "review_status": "reviewed"},
        {"patient_id": 1})}
    plan_rows = await db.rehab_plans.find({"patient_id": {"$in": scoped},
        "deleted": {"$ne": True}, "status": {"$in": ["draft", "active", "completed"]}},
        {"patient_id": 1, "status": 1, "published_version_id": 1}).sort("_id", -1).to_list(length=None)
    plans = {}
    plan_owner = {}
    for row in plan_rows:
        key = identity_key(row["patient_id"])
        plan_owner[str(row["_id"])] = key
        plans.setdefault(key, []).append(row)
    if plan_owner:
        async for row in db.rehab_assessments.find({"patient_id": {"$in": scoped},
                "plan_id": {"$in": list(plan_owner)}, "assessment_type": "initial", "deleted": {"$ne": True}},
                {"patient_id": 1, "plan_id": 1}):
            key = identity_key(row["patient_id"])
            if plan_owner.get(str(row.get("plan_id"))) == key:
                assessed.add(key)

    items = []
    for key in sorted(patients):
        patient = patients[key]
        pid = patient["patient_id"]
        status = intake.get(pid)
        charted = pid in charts
        own_plans = plans.get(key, [])
        # A closed/published plan is an existing treatment history, not a new
        # patient with no plan. An actual unpublished draft remains actionable.
        established = any(row.get("published_version_id") or row.get("status") == "completed" for row in own_plans)
        draft = next((row for row in own_plans if row.get("status") in {"draft", "active"}
                      and not row.get("published_version_id")), None)
        step = None
        if actor.role == "doctor" and status == "pending":
            step = "intake"
        elif not charted:
            if status == "approved":
                step = "chart"
        elif key not in assessed and not established:
            step = "assess"
        elif draft:
            step = "draft"
        elif key in assessed and not own_plans:
            step = "create"
        if step:
            item = {**patient, "step": step}
            if step == "draft":
                item["plan_id"] = str(draft["_id"])
            items.append(item)
    return {"items": items[skip:skip + limit], "total": len(items)}
