"""Pure follow-up domain constants, disposition rules, and responsibility helpers."""

from datetime import datetime, timezone
from hashlib import sha256

from bson import encode

from app.schemas.followup import FollowUpSummaryPayload

# FollowUpRecordDB 存储模型的正式扩展字段（FU01 S1/S3 起直接落顶层，全部 Optional）。
# 存量文档（e7e8706 缝合层约定）对应数据在 metadata.* 下，读取时兼容回退；
# models.FollowUpRecord.from_mongo 按显式关键字构造，顶层未知键会抛 TypeError，
# 故读取前先摘出（见 followup_from_mongo）。
_FOLLOWUP_FORMAL_FIELDS = (
    "provider_id", "template_id", "reminder_before",
    "completion_data", "cancellation_data", "next_follow_up_id",
    "follow_up_result",
    # FU01 S3 节点字段增强（schemas/followup.py FollowUpRecordDB）+ 迁移打标，
    # 同样只在读取侧摘出挂回，models.FollowUpRecord 构造器不认识这些顶层键
    "visit_code", "form_binding", "fill_task_ids", "effective_response",
    "source_alert_id",
    "review", "previous_visit_id", "next_visit_id",
    "legacy_source", "deleted", "deleted_at", "deleted_by",
    "mutation_version", "cancellation_operation", "completion_operation", "reschedule_operation",
    "review_operation", "re_evaluate_operation", "handoff_operation", "provider_assignment_verified",
    # legacy-shape: 存量形态，不随域切换删除
    "current_evidence", "submission_history",
    "followup_summary",  # T73 随访小结（结论/下次计划建议/异常记录），增量字段兼容存量文档
    "appointment_response", "appointment_response_history",
    "creation_operation_id",  # internal reference to the immutable creation receipt
    "_reminder_fence",  # Internal concurrency fence, never a clinical revision.
    "_access_fence",  # Internal source/authorization fence, not patient content.
)


# -------- T73：逾期自动标记 / 失访自动判定（规则可配置，口径待临床确认） --------

# 提醒投递台账集合名（followup_reminder_service.DELIVERIES 从本模块导入同一常量，
# 避免服务域依赖成环：reminder service -> followup_service 单向）。
FOLLOWUP_REMINDER_DELIVERIES = "followup_reminder_deliveries"

# 规则配置集合与单例文档（followup_rule_configs._id="automated_disposition"）。
DISPOSITION_RULES_COLLECTION = "followup_rule_configs"
DISPOSITION_RULES_DOC_ID = "automated_disposition"

# 默认阈值（全部「口径待临床确认」，可经 update_disposition_rules 调整）：
DEFAULT_DISPOSITION_RULES = {
    "enabled": True,
    "overdue_days": 1,
    "lost_days": 30,
    "lost_reminders": 3,
    "scan_batch": 200,
}
# 整数阈值合法性边界（越界/非整数一律回退默认值，fail-safe）
_DISPOSITION_RULE_INT_BOUNDS = {
    "overdue_days": (0, None), "lost_days": (1, None),
    "lost_reminders": (0, None), "scan_batch": (1, 1000),
}
# 自动逾期标记允许的来源状态（与 _require_open 的 open 集一致）
_AUTOMATED_OVERDUE_SOURCE_STATUSES = ("scheduled", "awaiting_fill", "rescheduled")

# One source of truth for reminder discovery and dispatch. Rescheduled nodes are
# still active follow-ups; their new scheduled_date must receive the same reminder.
FOLLOWUP_REMINDER_STATUSES = ("scheduled", "awaiting_fill", "rescheduled")
HANDOFF_STATUSES = (*FOLLOWUP_REMINDER_STATUSES, "overdue", "in_review")
_FOLLOWUP_DISPLAY_OPEN_STATUSES = frozenset({
    *FOLLOWUP_REMINDER_STATUSES, "pending", "planned",
})


def _utc_naive(value):
    """Normalize datetimes for comparisons with legacy UTC-naive Mongo dates."""
    if not isinstance(value, datetime):
        return None
    return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value


def _time_state(value):
    if value is None or value == "":
        return "missing"
    return "present" if isinstance(value, datetime) else "invalid"


def followup_display_state(document, now):
    """Shared portrait classification for a stored follow-up node."""
    status = document.get("status") or "unknown"
    void = status in {"canceled", "cancelled"}
    scheduled = _utc_naive(document.get("scheduled_date"))
    now = _utc_naive(now)
    actual = document.get("actual_date")
    overdue = (not void and status in _FOLLOWUP_DISPLAY_OPEN_STATUSES
               and scheduled is not None and now is not None and scheduled < now)
    if void:
        display = "void"
    elif status == "lost":
        display = "lost"
    elif status == "overdue" or overdue:
        display = "overdue"
    elif _time_state(document.get("scheduled_date")) != "present" and _time_state(actual) != "present":
        display = "missing_time"
    else:
        display = "recorded"
    return {"id": str(document["_id"]), "status": status,
            "scheduled_time": _time_state(document.get("scheduled_date")),
            "actual_time": _time_state(actual), "void": void,
            "display_state": display}


def validated_disposition_rules(raw):
    """规则文档 -> 生效规则；缺省回退默认值，非法值不抛错（fail-safe 回默认）。"""
    rules = dict(DEFAULT_DISPOSITION_RULES)
    if isinstance(raw, dict):
        rules["enabled"] = raw.get("enabled") is not False
        for key, (low, high) in _DISPOSITION_RULE_INT_BOUNDS.items():
            value = raw.get(key)
            if isinstance(value, int) and not isinstance(value, bool) \
                    and value >= low and (high is None or value <= high):
                rules[key] = value
    return rules


# 填报任务集合名（与 integrations/forms/models.COLLECTION_NAME 一致）
_FILL_TASKS_COLLECTION = "integration_fill_tasks"

# 有效答卷认可的远端状态
_EFFECTIVE_REMOTE_STATUSES = {"submitted", "restored", None}


def _as_optional_str(value):
    """ObjectId / str 兼容转 Optional[str]（响应契约字段均为 str）。"""
    return None if value is None else str(value)


def _followup_provider(doc):
    return str(doc.get("provider_id", (doc.get("metadata") or {}).get("provider_id")) or doc.get("created_by") or "")


def _exclusive_provider(doc):
    return bool(doc.get("handoff_operation") or doc.get("provider_assignment_verified"))


def _review_responsible_ids(doc):
    """Legacy display metadata alone does not confer review rights."""
    if _exclusive_provider(doc):
        provider = _followup_provider(doc)
        return [provider] if provider else []
    return sorted({str(doc[key]) for key in ("provider_id", "created_by") if doc.get(key)})


def _review_responsible(doc, reviewer_id, reviewer_role):
    """Responsibility only; access, evidence and version checks remain mandatory."""
    return reviewer_role == "admin" or (bool(reviewer_id) and str(reviewer_id) in _review_responsible_ids(doc))


def _request_fingerprint(kind, payload):
    # BSON 编码统一日期为UTC毫秒，与实际Mongo持久化精度保持一致。
    return sha256(encode({"kind": kind, "payload": payload})).hexdigest()


def _summary_storage(summary: FollowUpSummaryPayload, operator_id, now):
    """随访小结落库形状（T73）：结构化增量字段，供响应层原样透出。"""
    return {"conclusion": summary.conclusion,
            "next_plan_suggestion": summary.next_plan_suggestion,
            "abnormal_findings": summary.abnormal_findings,
            "recorded_by": operator_id, "recorded_at": now}
