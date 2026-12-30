"""Explicit exercise occurrences. Slots are Shanghai wall time, reports keep UTC instants."""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from bson import ObjectId

from app.core.exceptions import AppBaseException
from app.core.patient_access import patient_domain_context
from app.integrations.identity.access import unified_authentication
from app.integrations.identity.config import oidc_settings

SHANGHAI = ZoneInfo("Asia/Shanghai")


def today():
    return datetime.now(SHANGHAI).date().isoformat()


def local(value):
    return value.replace(tzinfo=value.tzinfo or timezone.utc).astimezone(SHANGHAI)


def day_of(value):
    return local(value).date().isoformat()


def scheduled(items):
    return any(item.get("training_slots") is not None for item in items)


def require_doctor(actor, items):
    if scheduled(items) and actor.role != "doctor":
        raise AppBaseException("定时训练方案须由医生编辑和签发", status_code=403, error_code="REHAB_DOCTOR_REQUIRED")


async def recipient(db, plan, session):
    context = await patient_domain_context(db, session=session)
    if context.is_canonical:
        return await context.linked_account_id(plan["patient_id"])
    return plan["patient_id"]


async def validate_release(service, plan, actor, content, items, session):
    if not scheduled(items):
        return
    require_doctor(actor, items)

    def invalid(message):
        raise AppBaseException(message, status_code=422, error_code="REHAB_TRAINING_SCHEDULE_INVALID")

    account_id = await recipient(service.db, plan, session)
    account = await service._account(account_id, session) if account_id else None
    if not account or account.get("role") != "patient" or account.get("is_active") is not True:
        invalid("请先关联可用的患者账号，再发布定时训练")
    if unified_authentication() and not await service.db.oidc_principal_bindings.find_one({
            "actor_id": account_id, "issuer": oidc_settings.issuer, "enabled": True,
            "approved_role": "patient"}, session=session):
        invalid("请先完成患者的统一身份关联")
    if not content.get("end_date"):
        invalid("定时训练须填写方案结束日期")
    start, end = local(content["start_date"]), local(content["end_date"])
    days = set()
    scheduled_items = {}
    for item in items:
        if item["intervention_type"] != "exercise":
            continue
        if not item.get("training_slots") or not any(item.get(field) for field in
                ("description", "patient_instructions", "execution_requirements")):
            invalid("请为每个运动项目填写训练时间和执行说明")
        for slot in item["training_slots"]:
            if not start <= datetime.fromisoformat(slot).replace(tzinfo=SHANGHAI) <= end:
                invalid("训练场次必须在方案开始和结束时间内")
            scheduled_items[item["item_id"], slot] = item
            days.add(slot[:10])
    if len(scheduled_items) > 2000 or min(days) < today():
        invalid("请在方案有效期内安排今天及以后的训练，每个方案最多 2000 次")
    if plan.get("has_publication_history"):
        await protect_submissions(service, plan, account_id, scheduled_items, session)
    cycles = await service.db.rehab_training_cycles.find({"plan_id": str(plan["_id"])}, session=session).to_list(None)
    for day in days if cycles else ():
        active = [c for c in cycles if c["start_date"] <= day <= c["end_date"]]
        if len(active) != 1 or active[0]["status"] == "accepted":
            invalid(f"{day} 不在可提交的训练周期内")


async def protect_submissions(service, plan, account_id, scheduled_items, session):
    """The same submitted occurrence must never be credited to changed instructions."""
    events = service.db.rehab_execution_events.find({
        "plan_id": str(plan["_id"]), "patient_id": plan["patient_id"], "recorded_by": account_id,
        "event_type": "patient_report", "schema_version": 1,
        "execution_status": {"$in": ["completed", "partial"]},
        "training_slot": {"$in": list({slot for _, slot in scheduled_items})}},
        {"prescription_item_id": 1, "training_slot": 1, "version_id": 1}, session=session)
    used = {(e["prescription_item_id"], e["training_slot"]): e["version_id"] async for e in events}
    matches = used.keys() & scheduled_items.keys()
    if not matches:
        return
    versions = service.versions.find({"plan_id": str(plan["_id"]), "patient_id": plan["patient_id"],
                                      "_id": {"$in": [ObjectId(v) for v in set(used.values())]}},
                                     {"items_snapshot": 1}, session=session)
    originals = {(str(v["_id"]), item["item_id"]): item async for v in versions for item in v["items_snapshot"]}

    def instructions(item):
        return {k: v for k, v in item.items() if k != "training_slots"}

    for key in matches:
        original = originals.get((used[key], key[0]))
        if not original or instructions(original) != instructions(scheduled_items[key]):
            raise AppBaseException("已提交的场次不能更改训练内容，请另加场次或新建项目",
                                   status_code=422, error_code="REHAB_TRAINING_SLOT_CHANGED")


async def attach(db, plan, detail, session, day=None):
    if not scheduled(detail["items"]) or plan.get("completion"):
        return
    day = day or today()
    rows = {(item["item_id"], slot): {"item_id": item["item_id"], "name": item["name"],
                                     "slot": slot, "status": "pending"}
            for item in detail["items"] for slot in item.get("training_slots", []) if slot[:10] == day}
    # A stable item + slot is one occurrence across revisions. Keep the original
    # feedback attached to its signed snapshot even if later removed from the plan.
    owner = await recipient(db, plan, session)
    if owner:
        events = db.rehab_execution_events.find({
            "plan_id": detail["id"], "patient_id": plan["patient_id"], "recorded_by": owner,
            "event_type": "patient_report", "schema_version": 1,
            "execution_status": {"$in": ["completed", "partial"]}, "training_slot": {"$regex": "^" + day}},
            session=session)
        async for event in events:
            key = event["prescription_item_id"], event["training_slot"]
            row = rows.setdefault(key, {"item_id": key[0], "name": event["training_name"], "slot": key[1]})
            row.update(name=event["training_name"], feedback_id=str(event["_id"]),
                       status=(event.get("clinical_review") or {}).get("status", "pending"))
            if row["status"] == "pending":
                row["status"] = "submitted"
    detail["training_today"] = {"date": day, "total": len(rows),
                                "submitted": sum("feedback_id" in row for row in rows.values()),
                                "items": sorted(rows.values(), key=lambda row: row["slot"])}


def validate_submission(item, payload, now, snapshot):
    slot = payload.training_slot
    if item.get("training_slots") is None and slot is None:
        return
    if (not slot or not snapshot.get("start_date") or not snapshot.get("end_date")
            or slot not in (item.get("training_slots") or []) or slot[:10] != day_of(now)
            or day_of(payload.performed_at) != slot[:10]
            or not local(snapshot["start_date"]) <= payload.performed_at <= local(snapshot["end_date"])):
        raise AppBaseException("请刷新方案，选择今天的训练场次并核对实际执行日期",
                               status_code=422, error_code="REHAB_TRAINING_SLOT_INVALID")
