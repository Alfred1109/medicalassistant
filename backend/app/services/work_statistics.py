"""Counts for the staff dashboard. Ownership is resolved by the calling role."""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from typing import Any, Dict, List, Optional

from bson.objectid import ObjectId
from motor.motor_asyncio import AsyncIOMotorDatabase

from app.core.patient_access import assigned_scope_ids
from app.schemas.followup import FollowUpStatus
from app.services.followup_service import FollowupService


def month_start_utc(now: datetime) -> datetime:
    """Return a naive UTC MongoDB timestamp for the start of the local business month."""
    local = now.replace(tzinfo=timezone.utc).astimezone(ZoneInfo("Asia/Shanghai"))
    first = local.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    return first.astimezone(timezone.utc).replace(tzinfo=None)


async def count_states(collection, scope, fields, *, include_total=False):
    """A single pass, including the denominator where needed. Don't fetch patient documents."""
    counts = {state: {"$sum": {"$cond": [{"$eq": ["$" + field, state]}, 1, 0]}}
              for field, states in fields.items() for state in states}
    if include_total:
        counts["total"] = {"$sum": 1}
    rows = await collection.aggregate([
        {"$match": scope}, {"$group": {"_id": None, **counts}},
    ]).to_list(length=1)
    return {key: rows[0][key] if rows else 0 for key in counts}


class WorkStatisticsOperatorNotFound(Exception):
    """The authenticated operator no longer exists in the requested role."""


# 随访「待完成」状态：未终结、仍需医护跟进的状态集合。
# 医患消息走 /api/communications，这里不再保留返回空列表或假 ID 的存根。
# completed / canceled / lost 属终态（已完成 / 已取消 / 失访认定），不计入待完成。
FOLLOW_UP_PENDING_STATUSES = (
    FollowUpStatus.PENDING_SCHEDULE.value,
    FollowUpStatus.SCHEDULED.value,
    FollowUpStatus.AWAITING_FILL.value,
    FollowUpStatus.IN_REVIEW.value,
    FollowUpStatus.MISSED.value,
    FollowUpStatus.OVERDUE.value,
    FollowUpStatus.RESCHEDULED.value,
)


async def collect_follow_up_statistics(
    followup_service: FollowupService, patient_ids: List[str]
) -> Dict[str, int]:
    """随访统计（唯一入口 FollowupService；路由层不直连 followup_records 集合）。

    口径与 FollowupService.list_all_followups 同源：排除已删除节点、患者
    范围由调用方传入。分页拉取以免一次性载入全部随访记录。
    """
    pending_statuses = set(FOLLOW_UP_PENDING_STATUSES)
    total = completed = pending = 0
    skip = 0
    page_size = 200
    while True:
        records = await followup_service.list_all_followups(
            skip=skip, limit=page_size, patient_ids=patient_ids)
        if not records:
            break
        for record in records:
            total += 1
            status = getattr(record, "status", None)
            status_value = getattr(status, "value", status)
            if status_value == FollowUpStatus.COMPLETED.value:
                completed += 1
            elif status_value in pending_statuses:
                pending += 1
        skip += len(records)
        if len(records) < page_size:
            break
    return {"total": total, "completed": completed, "pending": pending}


async def collect_work_statistics(
    db: AsyncIOMotorDatabase,
    *,
    operator_id: str,
    operator_role: str,
    plan_scope: str,
    operator_label: str,
    followup_service: Optional[FollowupService] = None,
) -> Dict[str, Any]:
    """医护工作统计的唯一聚合实现（医生与健康管理师共用，避免第三份复制）。

    归属判定统一走 app.core.patient_access.assigned_scope_ids（域感知：
    legacy 执行于 users、canonical 执行于 clinical_patients，含标识歧义
    防护 PATIENT_IDENTITY_AMBIGUOUS），本函数不自写归属规则。

    plan_scope —— 康复方案的归属口径（两个角色确实不同，各自说明）：
    - "owner"：按 practitioner_id 归属本人。医生既有口径（rehab_plans 的
      写入方只写 practitioner_id），保持既有契约不变。
    - "patients"：按本人归属患者范围。rehab_plans 的 health_manager_id
      字段从未有写入方（模型字段从未落库），按该字段统计将恒为 0 而非真实；
      健康管理师采用此口径，与 GET /rehabilitation/plans 的授权范围一致。

    followup_service —— 传入时附带随访统计（健康管理师端开启；医生端既有
    响应契约不含随访字段，保持不变）。随访集合只经 FollowupService 读取。

    返回值均来自真实集合，无数据时如实为 0：
    patientCount / rehabPlans{total,active,completed} /
    patientSelfReportsThisMonth{total,completed,partial,not_done} /
    medicationSelfReportsThisMonth{taken,skipped,total,takenRate} /
    （可选）followUps{total,completed,pending}。患者自报按 performed_at 统计，
    只表示自报条数，不代表已核验训练场次。服药比例只统计带 medication_log 的自报。
    """
    operator = await db["users"].find_one(
        {"_id": ObjectId(str(operator_id)), "role": operator_role})
    if not operator:
        raise WorkStatisticsOperatorNotFound(operator_label)

    # 患者范围：域感知的归属解析（legacy 双字面归属 + 标识歧义防护）
    patient_ids = await assigned_scope_ids(db, str(operator_id), operator_role)
    patient_keys = [str(patient_id) for patient_id in patient_ids]

    if plan_scope == "owner":
        plan_filter: Dict[str, Any] = {"practitioner_id": str(operator_id)}
    elif plan_scope == "patients":
        plan_filter = {"patient_id": {"$in": patient_keys}}
    else:
        raise ValueError(f"未知的康复方案归属口径: {plan_scope}")
    plans = await count_states(db["rehab_plans"], plan_filter,
                                {"status": ("active", "completed")}, include_total=True)
    now = datetime.utcnow()
    month_start = month_start_utc(now)
    report_scope = {
        "patient_id": {"$in": patient_keys},
        "event_type": "patient_report",
        "schema_version": 1,
        "source": "patient_self_report",
        "performed_at": {"$gte": month_start, "$lte": now},
    }
    execution_states = ("completed", "partial", "not_done")
    medication_states = ("taken", "skipped")
    totals = await count_states(db["rehab_execution_events"], report_scope, {
        "execution_status": execution_states, "medication_log.status": medication_states,
    }) if patient_keys else {}
    report_counts = {state: totals.get(state, 0) for state in execution_states}
    patient_reports = {"total": sum(report_counts.values()), **report_counts,
                       "periodStart": month_start.isoformat() + "Z",
                       "periodEnd": now.isoformat() + "Z"}
    medication_counts = {state: totals.get(state, 0) for state in medication_states}
    medication_total = medication_counts["taken"] + medication_counts["skipped"]
    medication_reports = {**medication_counts, "total": medication_total,
                          "takenRate": round(medication_counts["taken"] / medication_total, 4) if medication_total else None,
                          "periodStart": patient_reports["periodStart"],
                          "periodEnd": patient_reports["periodEnd"]}

    statistics: Dict[str, Any] = {
        "implemented": True,
        "patientCount": len(patient_keys),
        "rehabPlans": plans,
        "patientSelfReportsThisMonth": patient_reports,
        "medicationSelfReportsThisMonth": medication_reports,
    }

    if followup_service is not None:
        statistics["followUps"] = await collect_follow_up_statistics(
            followup_service, patient_keys)

    return statistics
