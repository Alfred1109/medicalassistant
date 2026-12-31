"""Service package enrollment. Entitlements are descriptors, never authorization."""

import hashlib
import json
from datetime import datetime, timezone

from bson import ObjectId
from pymongo.errors import PyMongoError

from app.core.exceptions import AppBaseException
from app.core.patient_access import patient_domain_context
from app.core.patient_identity import identity_candidates, identity_key, load_identity_groups, resolve_unique_account
from app.db.transactions import run_transaction_with_dedup_retry

PACKAGES = "service_package_definitions"
GRANTS = "service_package_grants"
STAFF_ASSIGNMENTS = {"doctor": "practitioners", "health_manager": "health_managers"}


def _error(status, code, message):
    return AppBaseException(message, status_code=status, error_code=code)


def _unverified_patient():
    return _error(409, "PACKAGE_PATIENT_ORGANIZATION_UNVERIFIED",
                  "未核实患者与该机构的关系。请核对患者编号及已分配医护的所属机构和账号状态")


def _utc(value):
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _now():
    stamp = datetime.now(timezone.utc)
    return stamp.replace(microsecond=stamp.microsecond // 1000 * 1000)


def _key(*parts):
    return hashlib.sha256(json.dumps(parts, separators=(",", ":")).encode()).hexdigest()


def _object_id(value):
    if not ObjectId.is_valid(value):
        raise _error(404, "PACKAGE_RESOURCE_NOT_FOUND", "服务包资源不存在")
    return ObjectId(value)


def _active(organization):
    return bool(organization and organization.get("active", True) is True)


def _organization_admin(admin, organization):
    admin_ids = organization.get("admin_ids") or []
    managed_ids = admin.get("managed_organizations") or []
    return (admin.get("admin_level") == "super"
            or (isinstance(admin_ids, list) and str(admin["_id"]) in map(str, admin_ids))
            or (isinstance(managed_ids, list) and str(organization["_id"]) in map(str, managed_ids)))


async def _admin(db, actor, *, session=None):
    if actor.role != "admin":
        raise _error(403, "PACKAGE_ADMIN_REQUIRED", "只有获得机构授权的管理员可以管理服务包")
    admin = await resolve_unique_account(db, actor.id, session=session, projection={
        "role": 1, "is_active": 1, "admin_level": 1, "managed_organizations": 1,
    })
    if not admin or admin.get("role") != "admin" or admin.get("is_active", True) is not True:
        raise _error(403, "PACKAGE_ADMIN_REQUIRED", "管理员身份不可用，请重新登录")
    return admin


async def _organization(db, actor, organization_id, *, session=None, require_active=False):
    admin = await _admin(db, actor, session=session)
    organization = await db.organizations.find_one({"_id": _object_id(organization_id)}, session=session)
    if not organization or not _organization_admin(admin, organization):
        raise _error(404, "PACKAGE_ORGANIZATION_NOT_FOUND", "机构不存在或当前管理员未获授权")
    if require_active and not _active(organization):
        raise _error(409, "PACKAGE_ORGANIZATION_INACTIVE", "机构已停用，不能新建或分配服务包")
    return organization


async def _patient_organizations(db, patient, *, session=None):
    staff_roles = {
        role: {identity_key(identifier) for identifier in (patient.get(field) or [])}
        for role, field in STAFF_ASSIGNMENTS.items()
        if isinstance(patient.get(field), list)
    }
    identifiers = {identifier for group in staff_roles.values() for identifier in group}
    accounts = await load_identity_groups(db, identifiers, session=session, projection={
        "role": 1, "is_active": 1, "organization_id": 1,
    })
    return {
        str(rows[0]["organization_id"]) for identifier, rows in accounts.items()
        if len(rows) == 1 and rows[0].get("is_active", True) is True
        and identifier in staff_roles.get(rows[0].get("role"), set())
        and ObjectId.is_valid(rows[0].get("organization_id"))
    }


async def _patient_context(db, patient_id, *, session=None):
    context = await patient_domain_context(db, session=session)
    try:
        patient = await context.load_patient_doc(patient_id)
    except AppBaseException as error:
        if error.status_code in {403, 404}:
            return patient_id, None
        raise
    if patient.get("is_active", True) is not True:
        return context.entity_id(patient), None
    return context.entity_id(patient), patient


def _definition(row):
    return {
        "id": str(row["_id"]),
        "approved_at": _utc(row["approved_at"]),
        "name": row["name"],
        "description": row.get("description") or "",
        "entitlements": row.get("entitlements") or [],
        "duration_days": row.get("duration_days"),
        "target_tags": row.get("target_tags") or [],
        "service_notes": row.get("service_notes") or "",
    }


def _grant_status(row, *, organization_active, patient_affiliated, now):
    if row.get("revoked_at"):
        return "revoked"
    if _utc(row["ends_at"]) <= now:
        return "expired"
    if not organization_active or not patient_affiliated:
        return "unavailable"
    return "active" if _utc(row["starts_at"]) <= now else "scheduled"


def _project_grant(row, *, organization, patient_affiliated, now, administrator=False):
    status = _grant_status(row, organization_active=_active(organization),
                           patient_affiliated=patient_affiliated, now=now)
    active = status == "active"
    view = {key: _utc(row[key]) for key in ("starts_at", "ends_at", "granted_at")}
    view.update(id=row["_id"], organization_name=(organization or {}).get("name") or row["organization_name"],
                name=row["name"], description=row["description"], status=status, usable=active,
                entitlements=row["entitlements"] if active or administrator else [])
    if administrator:
        view.update({key: row.get(key) for key in (
            "request_id", "package_id", "granted_by", "revoked_by", "revoke_reason")})
        view["revoked_at"] = _utc(row["revoked_at"]) if row.get("revoked_at") else None
        times = {"starts_at", "ends_at", "granted_at", "revoked_at"}
        view["previous_grants"] = [
            {key: _utc(value) if key in times and value is not None else value
             for key, value in event.items()}
            for event in reversed(row["past_grants"])
        ]
    return view


async def _write(db, operation):
    return await run_transaction_with_dedup_retry(db, operation,
        error_code="PACKAGE_TRANSACTION_UNAVAILABLE",
        error_message="服务包操作未确认，请使用同一请求重试")


async def _prepare_writes(db, actor, organization_id, collection):
    await _organization(db, actor, organization_id, require_active=True)
    keys = [("organization_id", 1), ("approved_at", -1)] if collection == PACKAGES else [
        ("patient_id", 1), ("granted_at", -1),
    ]
    # Seed the collection before transactional work. MongoDB rejects competing
    # first inserts that otherwise try to create the namespace in a transaction.
    try:
        await db[collection].create_index(keys, name="service_package_scope")
    except PyMongoError as error:
        raise _error(503, "PACKAGE_STORAGE_UNAVAILABLE", "服务包存储暂时不可用，请重试") from error


async def organizations(db, actor):
    admin = await _admin(db, actor)
    managed = admin.get("managed_organizations")
    query = {} if admin.get("admin_level") == "super" else {
        "$or": [{"admin_ids": {"$in": identity_candidates([admin["_id"]])}},
                {"_id": {"$in": [_object_id(org) for org in managed if ObjectId.is_valid(org)]
                         if isinstance(managed, list) else []}}],
    }
    rows = db.organizations.find(query).sort([("name", 1), ("_id", 1)])
    return [{"id": str(row["_id"]), "name": row.get("name") or "未命名机构", "active": _active(row)}
            async for row in rows if _organization_admin(admin, row)]


async def definitions(db, actor, organization_id):
    organization = await _organization(db, actor, organization_id)
    rows = db[PACKAGES].find({"organization_id": str(organization["_id"])}).sort([("approved_at", -1), ("_id", 1)])
    return [_definition(row) async for row in rows]


async def approve_definition(db, actor, organization_id, payload):
    await _prepare_writes(db, actor, organization_id, PACKAGES)

    async def write(session):
        organization = await _organization(db, actor, organization_id, session=session, require_active=True)
        organization_id_value = str(organization["_id"])
        request_id = str(payload.request_id)
        identifier = ObjectId(_key(organization_id_value, request_id)[:24])
        content = payload.model_dump(exclude={"request_id"})
        row = await db[PACKAGES].find_one({"_id": identifier}, session=session)
        if row:
            if (row["organization_id"] != organization_id_value or row["request_id"] != request_id
                    or any(row.get(key) != value for key, value in content.items())):
                raise _error(409, "PACKAGE_REQUEST_REUSED", "请求标识已用于不同的服务包")
            return _definition(row)
        row = {"_id": identifier, "organization_id": organization_id_value, "request_id": request_id,
               "approved_at": _now(), "approved_by": str(actor.id), **content}
        await db[PACKAGES].insert_one(row, session=session)
        return _definition(row)
    return await _write(db, write)


async def admin_grants(db, actor, organization_id, patient_id):
    organization = await _organization(db, actor, organization_id)
    identifier, patient = await _patient_context(db, patient_id)
    org_id = str(organization["_id"])
    affiliated = bool(patient and org_id in await _patient_organizations(db, patient))
    rows = db[GRANTS].find({"organization_id": org_id, "patient_id": identifier}).sort([
        ("granted_at", -1), ("_id", 1)])
    now = _now()
    items = [
        _project_grant(row, organization=organization, patient_affiliated=affiliated, now=now, administrator=True)
        async for row in rows]
    if not affiliated and not items:
        raise _unverified_patient()
    return {"patient_affiliated": affiliated, "items": items}


async def grant_package(db, actor, organization_id, payload):
    await _prepare_writes(db, actor, organization_id, GRANTS)

    async def write(session):
        organization = await _organization(db, actor, organization_id, session=session, require_active=True)
        org_id = str(organization["_id"])
        patient_id, patient = await _patient_context(db, payload.patient_id, session=session)
        if not patient or org_id not in await _patient_organizations(db, patient, session=session):
            raise _unverified_patient()
        package = await db[PACKAGES].find_one({"_id": _object_id(payload.package_id),
                                              "organization_id": org_id}, session=session)
        if not package:
            raise _error(404, "PACKAGE_DEFINITION_NOT_FOUND", "该机构的服务包不存在")
        identifier = _key(org_id, patient_id, payload.package_id)
        request_id = str(payload.request_id)
        current = await db[GRANTS].find_one({"_id": identifier}, session=session)
        now = _now()
        period = {"starts_at": payload.starts_at, "ends_at": payload.ends_at}
        if current and current["request_id"] == request_id:
            if any(_utc(current[key]) != value for key, value in period.items()):
                raise _error(409, "PACKAGE_REQUEST_REUSED", "请求标识已用于不同的有效期")
            return _project_grant(current, organization=organization, patient_affiliated=True, now=now, administrator=True)
        if current and any(event["request_id"] == request_id for event in current["past_grants"]):
            raise _error(409, "PACKAGE_REQUEST_RETIRED", "该请求已有历史分配记录，请使用新的请求")
        if period["ends_at"] <= now:
            raise _error(422, "PACKAGE_PERIOD_EXPIRED", "服务包有效期结束时间须在将来")
        if current and not current.get("revoked_at") and _utc(current["ends_at"]) > now:
            raise _error(409, "PACKAGE_GRANT_EXISTS", "该患者已有同一服务包的分配，请先结束原分配")
        row = {"_id": identifier, "patient_id": patient_id, "organization_id": org_id,
               "organization_name": organization.get("name") or "未命名机构", "package_id": payload.package_id,
               "request_id": request_id, "granted_at": now, "granted_by": str(actor.id),
               "name": package["name"], "description": package["description"], "entitlements": package["entitlements"],
               **period}
        history = list(current["past_grants"]) if current else []
        if current:
            history.append({key: current.get(key) for key in (
                "request_id", "starts_at", "ends_at", "granted_at", "granted_by", "revoked_at", "revoked_by", "revoke_reason")})
        row["past_grants"] = history
        if current:
            await db[GRANTS].replace_one({"_id": identifier}, row, session=session)
        else:
            await db[GRANTS].insert_one(row, session=session)
        return _project_grant(row, organization=organization, patient_affiliated=True, now=now, administrator=True)
    return await _write(db, write)


async def revoke_package(db, actor, organization_id, grant_id, payload):
    async def write(session):
        organization = await _organization(db, actor, organization_id, session=session)
        query = {"_id": grant_id, "organization_id": str(organization["_id"])}
        row = await db[GRANTS].find_one(query, session=session)
        if not row:
            raise _error(404, "PACKAGE_GRANT_NOT_FOUND", "该机构的服务包分配不存在")
        if row["request_id"] != str(payload.expected_request_id):
            raise _error(409, "PACKAGE_GRANT_CHANGED", "分配已经变更，请刷新后重试")
        if not row.get("revoked_at"):
            changes = {"revoked_at": _now(), "revoked_by": str(actor.id), "revoke_reason": payload.reason}
            await db[GRANTS].update_one(query, {"$set": changes}, session=session)
            row.update(changes)
        return _project_grant(row, organization=organization, patient_affiliated=False, now=_now(), administrator=True)
    return await _write(db, write)


async def my_grants(db, actor):
    context = await patient_domain_context(db)
    patient_id = await context.ensure_self_patient_access(actor)
    patient = await context.load_patient_doc(patient_id)
    affiliations = await _patient_organizations(db, patient)
    rows = await db[GRANTS].find({"patient_id": patient_id}).sort([("granted_at", -1), ("_id", 1)]).to_list(length=None)
    org_ids = [_object_id(value) for value in {row["organization_id"] for row in rows}]
    scope = db.organizations.find({"_id": {"$in": org_ids}})
    organizations = {str(organization["_id"]): organization async for organization in scope}
    now = _now()
    items = [_project_grant(row, organization=organizations.get(row["organization_id"]),
                            patient_affiliated=row["organization_id"] in affiliations, now=now) for row in rows]
    return {"items": items, "usable_entitlements": sorted({code for item in items for code in item["entitlements"]})}
