"""Import a granted project roster, then let an administrator choose local roles.

Subjects arrive as patients. Other members arrive without a role. The same source
record is not imported twice. A later role change clears patient assignments;
an existing login binding stops matching until it is reviewed again.

T55 canonical 切换（cutover plan 波次 6）：域为 canonical 时，subject 不再写
users（legacy 的患者=账号同文档形态），改经 create_from_source 创建无账号
临床患者，并在同一事务写入导入台账（外部引用 + 审计原子提交）；member 仍
是账号，继续落 users。存量 legacy 行为逐字保留（fake Database 无状态文档
时 domain_mode 返回 legacy）。账号创建与患者-账号关联在 canonical 下是
分离的可选显式步骤，导入绝不推断账号。
"""
import hashlib
from datetime import datetime, timezone

from bson import ObjectId
from fastapi import HTTPException
from pymongo import ASCENDING
from pymongo.errors import DuplicateKeyError

from app.core.permissions import ROLE_PERMISSIONS
from app.core.patient_access import patient_assignment_field, patient_domain_mode
from app.db.transactions import run_transaction
from app.patients.repository import (PATIENTS, ClinicalPatientRepository,
                                     PatientDomainError, source_key)
from app.patients.schemas import SourcePatientIdentity

from .catalog_service import people as load_people

LOCAL_ROLES = {"unassigned", "patient", "doctor", "health_manager"}
ROLE_FOR_KIND = {"subject": "patient", "member": "unassigned"}
# canonical 导入台账：subject → 临床患者的导入审计与项目归属（clinical_patients
# 的 source 口径是全局源患者，不含项目维度，项目过滤以台账为准）。
IMPORT_LEDGER = "patient_source_imports"


def _storage_key(origin, person_key):
    return hashlib.sha256(f"{origin}\n{person_key}".encode()).hexdigest()


async def _ensure_index(users):
    await users.create_index([("source_person_key", ASCENDING)], unique=True,
                             name="unique_source_person",
                             partialFilterExpression={"source_person_key": {"$type": "string"}})


def _source_fields(person):
    return {"source_account_active": person.get("source_account_active"),
            "source_memberships": person.get("source_memberships") or [],
            "roster_center_id": person.get("center_id"),
            "source_roles": person.get("source_roles") or [],
            "source_subject_id": person.get("subject_id"),
            "source_subject_code": person.get("subject_code")}


def _identity(row):
    return {"source_account_active": row.get("source_account_active"),
            "source_memberships": row.get("source_memberships") or [],
            "center_id": row.get("roster_center_id"),
            "subject_id": row.get("source_subject_id"),
            "source_roles": row.get("source_roles") or []}


def _roster_name(record, source):
    name = (record.get("name") or "").strip()
    return name if name and name not in (source.get("source_person_ref"), source.get("source_subject_code")) else "姓名待核实"


def _public(doc):
    # An independent local account does not inherit the source login status.
    return {**_identity(doc), "role_mutable": True, "id": str(doc["_id"]), "name": _roster_name(doc, doc), "role": doc.get("role"),
            "staff_local_link": bool(doc.get("staff_local_link")), "account_active": doc.get("is_active", True),
            "source_kind": doc.get("source_kind"), "source_person_ref": doc.get("source_person_ref"),
            "source_project_id": doc.get("source_project_id"),
            "subject_code": doc.get("source_subject_code"),
            "practitioners": list(doc.get("practitioners") or []),
            "health_managers": list(doc.get("health_managers") or [])}


def _subject_public(clinical, row):
    """canonical subject 的对外形状：与 legacy _public 同键，id 为临床患者 ID。"""
    return {**_identity(row), "role_mutable": False, "id": clinical["patient_id"], "name": _roster_name(clinical, row),
            "role": "patient", "source_kind": "subject",
            "source_person_ref": row.get("source_person_ref"),
            "source_project_id": row.get("source_project_id"),
            "subject_code": row.get("source_subject_code"),
            "practitioners": [str(item) for item in (clinical.get("practitioners") or [])],
            "health_managers": [str(item) for item in (clinical.get("health_managers") or [])]}


def _source_identity(origin, person):
    """RosterPerson → canonical 源患者身份（source_person_key 口径迁移到
    repository.source_key：origin + system + environment + source patient_id）。"""
    return SourcePatientIdentity.model_validate({
        "origin": origin, "system": person["source"]["system"],
        "environment": person["source"]["environment"],
        "patient_id": person["source_patient_id"]})


async def _import_canonical_subject(db, actor, project_id, origin, person, evidence_reference):
    """创建无账号临床患者，并与导入台账同事务原子提交。

    返回 True 表示新创建；False 表示该源患者已导入（source_key 唯一索引
    防重，冲突按已存在计数，绝不复激活）。canonical 实体创建本身 fail-closed
    （require_canonical + 索引前置校验），状态/索引未就绪时如实上抛。
    """
    identity = _source_identity(origin, person)
    key = source_key(identity)
    if await db[PATIENTS].find_one({"source_key": key}, {"_id": 1}):
        await db[IMPORT_LEDGER].update_one(
            {"source_key": key, "source_origin": origin, "source_project_id": project_id},
            {"$set": _source_fields(person)})
        return False
    evidence_reference = evidence_reference or f"project-roster-import:{project_id}"

    async def write(session):
        document = await ClinicalPatientRepository(db).create_from_source(
            identity, reviewer=str(actor.id), evidence_reference=evidence_reference,
            name=person["display_name"] or person["person_key"], session=session)
        await db[IMPORT_LEDGER].insert_one({
            "_id": ObjectId(), "patient_id": document["patient_id"], "source_key": key,
            "source_origin": origin, "source_project_id": project_id,
            "source_kind": person["kind"], "source_person_ref": person["person_key"],
            **_source_fields(person),
            "imported_by": str(actor.id), "evidence_reference": evidence_reference,
            "created_at": datetime.now(timezone.utc)}, session=session)
        return True

    try:
        return await run_transaction(db, write,
            error_code="PEOPLE_IMPORT_TRANSACTION_UNAVAILABLE",
            error_message="导入事务未能确认提交，请使用相同请求重试")
    except PatientDomainError as error:
        if error.code == "SOURCE_PATIENT_ALREADY_EXISTS":
            return False
        raise


def _linked_staff(member, account):
    return {**_public(account), "member_name": member["name"], "staff_local_link": True,
            **{k: member[k] for k in ("source_project_id", "source_roles", "source_memberships",
                                      "source_account_active", "center_id")}}


async def _staff_member(db, account, project_id, session=None):
    origin = account.get("source_origin")
    if not origin or not project_id:
        return None
    snapshot = await db.project_roster_archives.find_one(
        {"_id": _storage_key(origin, f"project:{project_id}")}, session=session)
    return next((m for m in (snapshot or {}).get("members", [])
                 if m.get("linked_account") == str(account["_id"]) and m["source_kind"] == "member"
                 and m["source_person_ref"] == account.get("source_person_ref")), None)


async def list_imported_people(db, origin, project_id):
    people = await _local_people(db, origin, project_id)
    snapshot = await db.project_roster_archives.find_one({"_id": _storage_key(origin, f"project:{project_id}")})
    if not snapshot:
        return people
    local = {p["source_person_ref"]: p for p in people if p["source_kind"] == "member"}
    ids = [ObjectId(m["linked_account"]) for m in snapshot["members"] if m.get("linked_account")]
    accounts = {}
    if ids:
        accounts = {str(a["_id"]): a async for a in db.users.find({"_id": {"$in": ids}, "source_origin": origin})}
    for archive in snapshot["members"]:
        existing = local.get(archive["source_person_ref"])
        account = accounts.get(archive.get("linked_account"))
        if account and account.get("source_person_ref") == archive["source_person_ref"]:
            people.append(_linked_staff(archive, account))
            continue
        if existing:
            # A local account retains its independent role and care relationships.
            for field in ("source_roles", "source_memberships", "center_id", "source_account_active"):
                existing[field] = archive[field]
        else:
            people.append(archive)
    return sorted(people, key=lambda p: p["name"])


async def _local_people(db, origin, project_id):
    # domain-dispatch: 迁移完成后可删
    if await patient_domain_mode(db) == "canonical":
        # canonical：member 仍在 users（账号域），subject 经台账取回临床患者。
        cursor = db.users.find({"source_origin": origin, "source_project_id": project_id})
        people = [_public(row) async for row in cursor]
        rows = await db[IMPORT_LEDGER].find(
            {"source_origin": origin, "source_project_id": project_id}).to_list(None)
        patients = db[PATIENTS].find(
            {"patient_id": {"$in": [row["patient_id"] for row in rows]}},
            {"patient_id": 1, "name": 1, "practitioners": 1, "health_managers": 1})
        by_id = {patient["patient_id"]: patient async for patient in patients}
        for row in rows:
            clinical = by_id.get(row["patient_id"])
            if clinical:
                people.append(_subject_public(clinical, row))
        return sorted(people, key=lambda item: item.get("name") or "")
    cursor = db.users.find({"source_origin": origin, "source_project_id": project_id}).sort("name", 1)
    return [_public(row) async for row in cursor]


async def annotate_links(db, origin, project_id, people):
    """Recorded contexts only, not a substitute for live reference verification."""
    query = {"source_origin": origin, "status": "verified",
             "$or": [{"references.project_id": project_id}, {"reference.project_id": project_id}]}
    linked = set()
    async for row in db.external_patient_links.find(query, {"reference": 1, "references": 1}):
        for ref in row.get("references") or [row["reference"]]:
            if ref["project_id"] == project_id:
                linked.add((ref["center_id"], ref["subject_id"], f'patient:{ref["patient_id"]}'))
    for person in people:
        if person["source_kind"] != "subject":
            continue
        key = (person.get("center_id"), person.get("subject_id"), person.get("source_person_ref"))
        person["link_state"] = ("incomplete" if not all(key) else
                                "linked" if key in linked else "pending")


def roster_page(people, *, skip, limit, search, kind, center_id, role, order, progress=""):
    def in_group(p, group):
        if group == "unassigned":
            return p["role"] == "patient" and not (p.get("practitioners") or p.get("health_managers"))
        return not group or p.get("link_state") == group

    needle = search.strip().casefold()
    clinicians = [p for p in people if p["role"] in ("doctor", "health_manager")]
    matches = [p for p in people
               if in_group(p, progress) and (not kind or p["source_kind"] == kind)
               and (not center_id or p.get("center_id") == center_id
                    or any(m["center_id"] == center_id for m in p.get("source_memberships", [])))
               and (not role or role == p["role"])
               and (not needle or any(needle in (v or "").casefold() for v in
                                      (p["name"], p.get("member_name"), p.get("subject_code"), *p.get("source_roles", []))))]

    def sort_key(p):
        group = {"center": p.get("center_id") or 0, "role": p["role"],
                 "kind": p["source_kind"], "name": ""}[order]
        return group, p["name"], p["id"]

    matches.sort(key=sort_key)
    counts = {g: sum(in_group(p, g) for p in people)
              for g in ("pending", "linked", "unassigned", "incomplete")}
    counts.update(all=len(people), subject=sum(p["source_kind"] == "subject" for p in people))
    counts["member"] = len(people) - counts["subject"]
    following = next(({"page": index // limit + 1, "person": matches[index]}
                      for index in range(skip + limit, len(matches))
                      if matches[index].get("link_state") == "pending"), None)
    return {"next_pending": following, "counts": counts, "people": matches[skip:skip + limit], "total": len(matches),
            "clinicians": clinicians, "staff_count": sum(p["source_kind"] == "member" for p in people)}


async def import_project_people(db, client, actor, project_id, *, evidence_reference=None):
    origin = client.source_origin
    # domain-dispatch: 迁移完成后可删
    canonical = await patient_domain_mode(db) == "canonical"
    if canonical:
        # 台账项目过滤索引：部署侧维护职责，幂等创建（与 users 幂等索引同风格）。
        await db[IMPORT_LEDGER].create_index(
            [("source_origin", ASCENDING), ("source_project_id", ASCENDING)],
            name="patient_import_project_scope")
    await _ensure_index(db.users)
    # Keep disabled staff out of users, authentication and clinical assignment.
    snapshot_id = _storage_key(origin, f"project:{project_id}")
    previous = await db.project_roster_archives.find_one({"_id": snapshot_id})
    known = {p["source_person_ref"] for p in previous["members"]} if previous else set()
    linked = {m["source_person_ref"]: m["linked_account"] for m in (previous or {}).get("members", [])
              if m.get("linked_account")}
    archives = {}

    def archive(person):
        # A second project gets its own roster entry, never the first project's access.
        ref = person["person_key"]
        archives[ref] = {
            **({"linked_account": linked[ref]} if ref in linked else {}),
            **_identity(_source_fields(person)), "id": f"archive:{project_id}:{ref}",
            "source_kind": person["kind"], "source_project_id": project_id, "source_person_ref": ref,
            "name": person["display_name"] or "姓名待核实", "role": "unassigned",
            "role_mutable": False, "subject_code": person.get("subject_code"),
            "practitioners": [], "health_managers": [],
        }

    created = existing = 0
    cursor = None
    for _ in range(100):
        page = await load_people(client, project_id, limit=100, cursor=cursor)
        for person in page["data"]:
            # domain-dispatch: 迁移完成后可删患者导入的 legacy users 分支；医护账号导入仍保留。
            if person["kind"] == "member" and person["source_account_active"] is False:
                archive(person)
                continue
            if canonical and person["kind"] == "subject":
                if await _import_canonical_subject(db, actor, project_id, origin,
                                                   person, evidence_reference):
                    created += 1
                elif not await db[IMPORT_LEDGER].find_one({
                        "source_key": source_key(_source_identity(origin, person)),
                        "source_origin": origin, "source_project_id": project_id}):
                    archive(person)
                else:
                    existing += 1
                continue
            key = _storage_key(origin, person["person_key"])
            prior = await db.users.find_one({"source_person_key": key}, {"_id": 1, "source_project_id": 1})
            if prior and prior.get("source_project_id") != project_id:
                archive(person)
                continue
            if prior:
                # Refresh only source metadata; local roles and care assignments are independent.
                await db.users.update_one(
                    {"_id": prior["_id"], "source_origin": origin, "source_project_id": project_id},
                    {"$set": _source_fields(person)})
                existing += 1
                continue
            now = datetime.now(timezone.utc)
            role = ROLE_FOR_KIND[person["kind"]]
            document = {
                "_id": ObjectId(),
                "email": f"import-{key[:32]}@source-import.invalid",
                "name": person["display_name"] or person["person_key"],
                "password_hash": "!",
                "role": role,
                "permissions": [],
                "is_active": True,
                "created_at": now,
                "updated_at": now,
                "source_person_key": key,
                "source_origin": origin,
                "source_project_id": project_id,
                "source_kind": person["kind"],
                "source_person_ref": person["person_key"],
                **_source_fields(person),
                "source_patient_id": person.get("source_patient_id"),
                "source_user_id": person.get("source_user_id"),
                "oidc_subject": person.get("oidc_subject"),
                "imported_by": str(actor.id),
                "practitioners": [],
                "health_managers": [],
                "patients": [],
                "role_reviews": [],
            }
            try:
                await db.users.insert_one(document)
            except DuplicateKeyError:
                winner = await db.users.find_one({"source_person_key": key})
                if not winner:
                    raise
                if winner.get("source_project_id") != project_id:
                    archive(person)
                else:
                    existing += 1
            else:
                created += 1
        if not page["page"]["has_more"]:
            break
        cursor = page["page"]["next_cursor"]
    else:
        raise HTTPException(502, detail={"code": "SOURCE_ROSTER_TOO_LARGE"})
    # Publish only after every page succeeds; remove memberships no longer granted.
    if archives or previous:
        # A slower import must not overwrite a newer completed roster.
        revision = previous.get("revision") if previous else None
        try:
            await db.project_roster_archives.replace_one(
                {"_id": snapshot_id, "revision": revision},
                {"_id": snapshot_id, "revision": ObjectId(), "members": list(archives.values())},
                upsert=True)
        except DuplicateKeyError:
            raise HTTPException(409, detail={"code": "ROSTER_CHANGED",
                                             "message": "名册已由其他导入更新，请刷新后核实。"}) from None
        existing += len(archives.keys() & known)
        created += len(archives.keys() - known)
    return {"created": created, "existing": existing,
            "people": await list_imported_people(db, origin, project_id)}


async def assign_imported_role(db, actor, user_id, role, evidence_reference, *, expected_role=None, project_id=None):
    if role not in LOCAL_ROLES:
        raise HTTPException(422, detail={"code": "INVALID_ROLE"})
    if not ObjectId.is_valid(user_id):
        raise HTTPException(422, detail={"code": "INVALID_USER_ID"})
    selector = {"_id": ObjectId(user_id), "source_person_key": {"$type": "string"}}

    async def change_role(session):
        user = await db.users.find_one(selector, session=session)
        if not user:
            raise HTTPException(404, detail={"code": "IMPORTED_PERSON_NOT_FOUND"})
        if project_id and user.get("source_project_id") != project_id:
            member = await _staff_member(db, user, project_id, session)
            if not member:
                raise HTTPException(409, detail={"code": "DIFFERENT_PROJECT"})
        if user.get("staff_local_link") and (not project_id or role == "patient"
                                             or not user.get("is_active") or expected_role is None):
            raise HTTPException(409, detail={"code": "STAFF_ROLE_INVALID"})
        if expected_role is not None and expected_role != user.get("role"):
            raise HTTPException(409, detail={"code": "IMPORTED_ROLE_CHANGED",
                                             "message": "人员角色已变化，请刷新后重新核实。"})
        if user.get("role") == role:
            return user

        from app.services.conversation_policy import ConversationPolicy
        await ConversationPolicy.mark_care_conversations_before_role_change(
            db, user, user.get("role"), session=session)

        uid = str(user["_id"])
        now = datetime.now(timezone.utc)
        review = {"role": role, "previous_role": user.get("role"), "actor_id": str(actor.id),
                  "evidence_reference": evidence_reference, "at": now}
        # domain-dispatch: 迁移完成后可删
        if await patient_domain_mode(db, session=session) == "canonical":
            await db[PATIENTS].update_many(
                {"$or": [{"practitioners": uid}, {"health_managers": uid}]},
                {"$pull": {"practitioners": uid, "health_managers": uid},
                 "$set": {"updated_at": now}}, session=session)
        await db.users.update_many(
            {"$or": [{"practitioners": uid}, {"health_managers": uid}]},
            {"$pull": {"practitioners": uid, "health_managers": uid},
             "$set": {"updated_at": now}}, session=session)
        changed = await db.users.update_one(
            {"_id": user["_id"], "role": user.get("role")},
            {"$set": {"role": role, "patients": [], "practitioners": [],
                       "permissions": list(ROLE_PERMISSIONS.get(role, [])),
                       "health_managers": [], "updated_at": now},
             "$push": {"role_reviews": review}}, session=session)
        if changed.matched_count != 1:
            raise RuntimeError("Imported account role changed concurrently")
        return await db.users.find_one({"_id": user["_id"]}, session=session)

    updated = await run_transaction(
        db, change_role,
        error_code="USER_ROLE_CHANGE_TRANSACTION_UNAVAILABLE",
        error_message="角色变更未能安全提交，请重试；数据库必须支持副本集事务")
    if project_id and updated.get("source_project_id") != project_id:
        member = await _staff_member(db, updated, project_id)
        if not member:
            raise HTTPException(409, detail={"code": "DIFFERENT_PROJECT"})
        return _linked_staff(member, updated)
    return _public(updated)


async def _imported_person(db, user_id):
    if not ObjectId.is_valid(user_id):
        raise HTTPException(422, detail={"code": "INVALID_USER_ID"})
    user = await db.users.find_one({"_id": ObjectId(user_id), "source_person_key": {"$type": "string"}})
    if not user:
        raise HTTPException(404, detail={"code": "IMPORTED_PERSON_NOT_FOUND"})
    return user


async def _imported_subject(db, patient_id):
    """canonical subject 定位：导入台账 + clinical_patients（active）。"""
    row = await db[IMPORT_LEDGER].find_one(
        {"patient_id": str(patient_id), "source_kind": "subject"})
    clinical = await db[PATIENTS].find_one({"patient_id": str(patient_id)})
    if (not row or not clinical or clinical.get("status") != "active"):
        raise HTTPException(404, detail={"code": "IMPORTED_PERSON_NOT_FOUND"})
    return clinical, row


async def set_imported_care(db, actor, patient_id, practitioner_id, *, assigned, evidence_reference):
    """Connect a doctor or health manager to a patient imported from the same project."""
    if patient_id == practitioner_id:
        raise HTTPException(422, detail={"code": "CARE_SELF_ASSIGNMENT"})
    # domain-dispatch: 迁移完成后可删
    if await patient_domain_mode(db) == "canonical":
        clinical, import_row = await _imported_subject(db, patient_id)
    else:
        clinical = await _imported_person(db, patient_id)
        import_row = None
    practitioner = await _imported_person(db, practitioner_id)
    if assigned and practitioner.get("is_active") is False:
        raise HTTPException(409, detail={"code": "STAFF_ACCOUNT_UNAVAILABLE"})
    # 项目归属核对：legacy 在患者文档上，canonical 在导入台账上（临床患者
    # 的 source 口径是全局源患者，无项目维度）。
    patient_project = import_row or clinical
    if (not patient_project.get("source_project_id")
            or patient_project.get("source_origin") != practitioner.get("source_origin")
            or (patient_project.get("source_project_id") != practitioner.get("source_project_id")
                and not await _staff_member(db, practitioner, patient_project.get("source_project_id")))):
        raise HTTPException(409, detail={"code": "DIFFERENT_PROJECT"})
    if (import_row is None and clinical.get("role") != "patient") or (
            import_row is not None and import_row.get("source_kind") != "subject"):
        raise HTTPException(409, detail={"code": "CARE_ROLE_MISMATCH"})
    if practitioner.get("role") not in {"doctor", "health_manager"}:
        raise HTTPException(409, detail={"code": "CARE_ROLE_MISMATCH"})
    # 角色输入域已由上方守卫限定为 {"doctor", "health_manager"}，
    # patient_assignment_field 的未知角色抛错收紧在此不可达，行为逐字等价
    # （redundancy review 批次 1）
    field = patient_assignment_field(practitioner["role"])
    patient_links = list(clinical.get(field) or [])
    clinician_links = list(practitioner.get("patients") or [])
    practitioner_ref, patient_ref = str(practitioner["_id"]), (
        clinical["patient_id"] if import_row is not None else str(clinical["_id"]))
    if assigned:
        if practitioner_ref not in patient_links:
            patient_links.append(practitioner_ref)
        if patient_ref not in clinician_links:
            clinician_links.append(patient_ref)
    else:
        patient_links = [item for item in patient_links if item != practitioner_ref]
        clinician_links = [item for item in clinician_links if item != patient_ref]
    now = datetime.now(timezone.utc)
    review = {"action": "assign" if assigned else "remove", "field": field,
              "practitioner_id": practitioner_ref, "actor_id": str(actor.id),
              "evidence_reference": evidence_reference, "at": now}
    if import_row is not None:
        # canonical：医护关系写 clinical_patients。care_reviews 是临床文档上的
        # 处置审计数组（与 legacy users 文档同风格），不进入 patient_response 投影。
        await db[PATIENTS].update_one({"patient_id": clinical["patient_id"]},
                                      {"$set": {field: patient_links, "updated_at": now},
                                       "$push": {"care_reviews": review}})
    else:
        await db.users.update_one({"_id": clinical["_id"]},
                                  {"$set": {field: patient_links, "updated_at": now}, "$push": {"care_reviews": review}})
    await db.users.update_one({"_id": practitioner["_id"]},
                              {"$set": {"patients": clinician_links, "updated_at": now}})
    clinical[field] = patient_links
    return _subject_public(clinical, import_row) if import_row is not None else _public(clinical)


async def staff_account(db, origin, project_id, actor, payload, *, client=None):
    """Attach a roster identity only, never a credential, OIDC subject or role."""
    key = _storage_key(origin, payload.member_ref)
    snapshot_id = _storage_key(origin, f"project:{project_id}")
    conflict = HTTPException(409, detail={"code": "STAFF_ACCOUNT_CONFLICT",
                                        "message": "名册或账号已变化，请刷新后核实。"})

    async def roster_entry(session):
        archive = await db.project_roster_archives.find_one({"_id": snapshot_id}, session=session)
        member = next((m for m in (archive or {}).get("members", [])
                       if m["source_person_ref"] == payload.member_ref and m["source_kind"] == "member"
                       and m["source_project_id"] == project_id), None)
        if not member or member.get("linked_account"):
            raise conflict
        return archive, member

    email = payload.email
    if email is None:
        from .catalog_service import staff_email
        # Resolve even older imports live; do not persist addresses or call HTTP inside transactions.
        await roster_entry(None)
        email = await staff_email(client, project_id, payload.member_ref)

    async def check(session):
        archive, member = await roster_entry(session)
        account = None
        async for candidate in db.users.find({"email": email}, session=session).limit(2):
            if account is not None:
                raise HTTPException(409, detail={"code": "AMBIGUOUS_STAFF_ACCOUNT",
                                                 "message": "邮箱对应多个账号，请先核实账号档案。"})
            account = candidate
        owner = await db.users.find_one({"source_person_key": key}, session=session)
        if not account and not owner and payload.expected is None:
            return {"can_create": True, "email": email, "member_ref": payload.member_ref,
                    "member_name": member["name"], "project_id": project_id}, member, archive, None
        if (not account or account.get("is_active") is not True
                or account.get("role") not in {"doctor", "health_manager", "unassigned"}
                or account.get("source_person_key") not in (None, key)
                or (account.get("source_person_key") is None and account.get("source_project_id") is not None)
                or account.get("source_project_id") == project_id
                or str(account["_id"]) == str(actor.id)):
            raise HTTPException(409, detail={"code": "STAFF_ACCOUNT_UNAVAILABLE",
                                "message": "未找到可关联的有效医护账号，或该账号已有项目身份。"})
        if owner and owner["_id"] != account["_id"]:
            raise conflict
        preview = {"account_id": str(account["_id"]), "name": account["name"], "role": account["role"],
                   "member_name": member["name"], "member_ref": payload.member_ref, "project_id": project_id,
                   "revision": str(archive["revision"])}
        return preview, member, archive, account

    if payload.expected is None:
        result = (await check(None))[0]
        return {**result, "email": email} if payload.email is None else result

    await _ensure_index(db.users)

    async def bind(session):
        preview, member, archive, account = await check(session)
        if preview != payload.expected.model_dump():
            raise conflict
        members = [{**m, "linked_account": preview["account_id"]} if m is member else m
                   for m in archive["members"]]
        locked = await db.project_roster_archives.update_one(
            {"_id": snapshot_id, "revision": archive["revision"]},
            {"$set": {"revision": ObjectId(), "members": members}}, session=session)
        if not locked.matched_count:
            raise conflict
        now = datetime.now(timezone.utc)
        fields = {"updated_at": now}
        if account.get("source_person_key") is None:
            fields.update(source_person_key=key, source_origin=origin, source_person_ref=payload.member_ref,
                          source_kind="member", staff_local_link=True)
        audit = {"actor_id": str(actor.id), "at": now, "project_id": project_id,
                 "member_ref": payload.member_ref, "origin": origin, "role": account["role"],
                 "evidence_reference": payload.evidence_reference}
        result = await db.users.update_one(
            {"_id": account["_id"], "is_active": True, "role": account["role"],
             "source_person_key": account.get("source_person_key")},
            {"$set": fields, "$push": {"staff_link_reviews": audit}}, session=session)
        if not result.matched_count:
            raise conflict
        return _linked_staff(member, {**account, **fields})

    return await run_transaction(db, bind, error_code="STAFF_LINK_UNAVAILABLE",
                                 error_message="无法确认关联结果，请刷新名册核实。")
