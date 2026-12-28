"""随访服务（FU01 S2 唯一随访服务入口）

从 HealthRecordService 拆出的随访方法组（设计稿 docs/wp3-fu01-domain-design-draft-2026-11-07.md
§五 S2）：create / get / update / list / upcoming / by-health-record / complete /
cancel / reschedule 全部收敛到本服务，路由层（health_record_router、doctor_router、
health_manager_router）一律转调本服务，禁止直连 followup_records 集合。

共享辅助（_FOLLOWUP_FORMAL_FIELDS / followup_from_mongo / map_followup_record_to_response）
随方法组下沉到本模块——它们耦合 models.FollowUpRecord 的存储形状
落库行为，属于服务层实现细节，不放 schemas（schemas 保持纯契约）；
health_record_service 保留健康档案域，随访统计经本服务转调。

取消/改期语义（设计稿 §2.2）：cancel(reschedule_date) = 关闭当前节点（status=canceled，
拼写与 FollowUpStatus.CANCELED 归一）并新建节点（previous_visit_id 关联），
不再在原节点上把状态改写为 rescheduled（原 models.cancel_followup 缺陷）。

FU01 S5（审阅与证据链，设计稿 §4.3，D-2 默认决策见实施记录 2026-11-09）：
- complete 端点降级为「无表单随访的手工结果录入」：写 answers/notes 后节点转
  in_review（不再直达 completed），completion_data 带显式 source=manual_entry 标记
  （区别于外部表单填报），写审计，进入与填报答卷相同的待审阅流程；
- completed 只能由 review 审阅通过置达；手工录入清除旧 effective_response
  当前引用，保留历史任务（有效答卷只能来自任务 confirm 路径）。

FU01 S6（复评链与有效答卷，设计稿 §4.4）：re_evaluate 新建节点复制处方配置并
写 previous/next_visit_id 链，原节点不覆盖不改写（A06）；select_effective_response
实现有效答卷选择规则（已确认、未作废、属本节点、取最新修订）。

D-3 状态机（结构先行，口径待 FU03 确认）：mark_overdue（逾期可补救）与
mark_lost（失访终态认定）只提供状态转换与证据字段，不实现定时调度与阈值口径。
"""
from typing import List, Dict, Any, Optional
from datetime import datetime, timedelta, timezone
from copy import deepcopy
from hashlib import sha256
import json
from types import SimpleNamespace
from app.patients.legacy import LegacyPatientRepository
from app.patients.repository import ClinicalPatientRepository
from app.core.fences import AccountFenceStore, PatientFenceStore, legacy_document_fence
from app.core.followup_access import ensure_followup_patient_access
from app.core.patient_access import patient_domain_context, patient_domain_mode
from app.core.patient_identity import identity_key, load_identity_groups, resolve_unique_account
from app.core.utc_time import as_utc
from bson import encode
from app.core.exceptions import AppBaseException
from app.core.followup_semantics import (
    current_followup_evidence, followup_conflict, followup_submission_fields,
    followup_version_filter, submission_history_with_legacy, followup_evidence_value)
from app.db.transactions import run_followup_transaction
from app.schemas.audit_log import AuditLogCreate
from motor.motor_asyncio import AsyncIOMotorDatabase
from bson import ObjectId
from pymongo.errors import DuplicateKeyError

from app.models.health_record import FollowUpRecord
from app.models.health_data_threshold import HealthDataAlert
from app.schemas.followup import (
    FollowUpRecordCreate, FollowUpRecordUpdate, FollowUpRecordResponse,
    CompleteFollowUpRequest, CancelFollowUpRequest, RescheduleFollowUpRequest,
    ReviewDecision, ReviewFollowUpRequest, ReEvaluateFollowUpRequest,
    FollowUpWorkbenchItem, FollowUpWorkbenchPage,
    FollowUpSummaryPayload, FollowUpDispositionRulesUpdate,
    FollowUpHandoffCandidate,
)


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
# overdue_days=计划日过后 N 天仍未完成即自动置 overdue（默认 1）；
# lost_days=逾期后（按计划日算超 N 天）仍无响应（默认 30）；
# lost_reminders=期间患者侧提醒已投递至少 M 次仍未响应（默认 3）；
# scan_batch=单轮扫描处理上限（游标模式防止大集合长事务）；
# enabled=自动标记总开关。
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


# 填报任务集合名（与 integrations/forms/models.COLLECTION_NAME 一致；
# 不做模块级导入以避免 forms service -> followup_service 的既有依赖成环）
_FILL_TASKS_COLLECTION = "integration_fill_tasks"

# 有效答卷认可的远端状态（设计稿 §2.1 ③：已提交、未作废；restored=作废后恢复，
# 视为有效；draft 不应出现在 confirmed 任务的确认证据中，防御性排除）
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


def select_effective_response(fill_task_docs):
    """有效答卷选择规则（FU01 S6，设计稿 §2.1 ③、§五 S6）。

    规则：任务已确认（confirmed = 远端已提交且经本地核实）、答卷未作废
    （remote_status 非 voided）、任务属于目标节点（调用方负责过滤），
    取最新修订（revision 降序），修订相同取最晚 submitted_at。

    返回选定结果及可解释的选择依据；无有效答卷返回 None。
    纯函数：只读入参，不触库、不回写节点（effective_response 仍只能由
    任务 confirm 路径写入，见 integrations/forms/service.py）。
    """
    from app.integrations.forms.models import has_reconciliation_discrepancy, has_source_change

    candidates = []
    for doc in fill_task_docs or []:
        if doc.get("status") != "confirmed":
            continue  # 已提交但未核实（submitted）不算数，设计稿 §2.2 耦合规则
        if doc.get("task_type") == "patient_self":
            confirmation = doc.get("confirmation") or {}
            confirmations = [confirmation] if confirmation.get("fill_mode") == "patient_self" else []
        else:
            sessions = doc.get("fill_sessions") or []
            confirmations = [s.get("confirmation") for s in sessions if s.get("confirmation")]
        if not confirmations:
            continue
        confirmation = confirmations[-1]  # 同任务多会话取最后一次确认
        remote_status = confirmation.get("remote_status")
        response_id = confirmation.get("response_id")
        if (remote_status not in _EFFECTIVE_REMOTE_STATUSES or has_source_change(doc, response_id)
                or has_reconciliation_discrepancy(doc, response_id)):
            continue  # 变更待处理与已作废的答卷均不可作为新的确认证据
        candidates.append({
            "task_id": str(doc.get("_id")),
            "response_id": confirmation.get("response_id"),
            "revision": confirmation.get("revision") or 0,
            "submitted_at": confirmation.get("submitted_at"),
            "remote_status": remote_status,
            "visit_code": confirmation.get("visit_code"),
        })
    if not candidates:
        return None
    # 修订降序、提交时间降序（ISO 字符串字典序与时间序一致）
    best = max(candidates, key=lambda c: (c["revision"], str(c["submitted_at"] or "")))
    return {
        **best,
        "selection_basis": {
            "rule": "confirmed+not_voided+latest_revision",
            "candidates_considered": len(candidates),
            "candidate_task_ids": [c["task_id"] for c in candidates],
        },
    }


# -------- 读取/映射兼容层（FU01 S1 引入，S2 起随随访域迁入本模块） --------

def followup_from_mongo(mongo_doc) -> Optional[FollowUpRecord]:
    """从 followup_records 集合文档构建 FollowUpRecord。

    models.FollowUpRecord.from_mongo 按显式关键字参数构造，文档出现存储模型
    未声明的顶层键会抛 TypeError；S1 起正式扩展字段（_FOLLOWUP_FORMAL_FIELDS）
    直接落顶层，读取时先摘出、再 setattr 挂回实例，供映射层按
    「正式字段优先、metadata.* 回退」取值（存量 demo 文档不迁移、不破坏）。
    """
    if not mongo_doc:
        return None
    doc = dict(mongo_doc)
    formal = {}
    for field in _FOLLOWUP_FORMAL_FIELDS:
        if field in doc:
            formal[field] = doc.pop(field)
    record = FollowUpRecord.from_mongo(doc)
    for field, value in formal.items():
        setattr(record, field, value)
    return record


def map_followup_record_to_response(followup_record: FollowUpRecord) -> FollowUpRecordResponse:
    """将随访记录对象映射为响应对象

    扩展数据取值兼容（FU01 S1）：正式字段（顶层）优先，
    缺省回退存量文档的 metadata.*（e7e8706 缝合层约定），对外响应形状不变。

    Args:
        followup_record: 随访记录对象

    Returns:
        FollowUpRecordResponse: 随访记录响应对象
    """
    metadata = followup_record.metadata or {}

    def formal_or_meta(field: str, meta_key: str):
        if hasattr(followup_record, field):
            return getattr(followup_record, field)
        return metadata.get(meta_key)

    reminder_before = formal_or_meta("reminder_before", "reminder_before")
    if reminder_before is None:
        # 存量文档无正式字段与 metadata.reminder_before 时沿用原兜底（提醒设置）
        reminder_before = followup_record.reminder_settings.get("days_before") if hasattr(followup_record, 'reminder_settings') and followup_record.reminder_settings else None

    return FollowUpRecordResponse(
        id=followup_record._id,
        patient_id=followup_record.patient_id,
        created_by=followup_record.created_by,
        follow_up_type=followup_record.follow_up_type,
        scheduled_date=followup_record.scheduled_date,
        provider_id=formal_or_meta("provider_id", "provider_id") or followup_record.created_by,  # 无正式字段时使用创建者
        description=followup_record.notes,  # 存储字段 notes -> 响应字段 description
        questions=followup_record.questions,
        related_records=followup_record.health_record_ids,
        source_alert_id=getattr(followup_record, "source_alert_id", None),
        metadata=followup_record.metadata,
        created_at=followup_record.created_at,
        updated_at=followup_record.updated_at,
        status=followup_record.status,
        mutation_version=getattr(followup_record, "mutation_version", 0) or 0,
        review_responsible_ids=_review_responsible_ids(vars(followup_record)),
        provider_handed_off=bool(getattr(followup_record, "handoff_operation", None)
                                  or getattr(followup_record, "provider_assignment_verified", False)),
        actual_date=followup_record.actual_date,
        answers=followup_record.answers,
        notes=followup_record.notes,
        follow_up_result=formal_or_meta("follow_up_result", "result"),
        next_follow_up_id=formal_or_meta("next_follow_up_id", "next_follow_up_id"),
        template_id=formal_or_meta("template_id", "template_id"),
        reminder_before=reminder_before,
        completion_data=formal_or_meta("completion_data", "completion_data"),
        cancellation_data=formal_or_meta("cancellation_data", "cancellation_data"),
        # FU01 S5/S6 响应扩展：审阅证据链、有效答卷、复评链与节点关联键
        # （ObjectId 兼容转 str；fill_task_ids 反向索引以字符串列表出参）
        visit_code=formal_or_meta("visit_code", "visit_code"),
        review=formal_or_meta("review", "review"),
        effective_response=formal_or_meta("effective_response", "effective_response"),
        fill_task_ids=[str(v) for v in (getattr(followup_record, "fill_task_ids", None) or [])],
        previous_visit_id=_as_optional_str(formal_or_meta("previous_visit_id", "previous_visit_id")),
        next_visit_id=_as_optional_str(formal_or_meta("next_visit_id", "next_visit_id")),
        current_evidence=current_followup_evidence({
            "completion_data": formal_or_meta("completion_data", "completion_data"),
            "effective_response": formal_or_meta("effective_response", "effective_response"),
            "current_evidence": getattr(followup_record, "current_evidence", None),
        }) if followup_record.status in {"in_review", "completed"} else None,
        submission_history=getattr(followup_record, "submission_history", None) or [],
        # T73 随访小结：存量文档无该顶层字段时映射为 None（增量兼容，无 metadata 回退键）
        followup_summary=formal_or_meta("followup_summary", "followup_summary"),
        appointment_response=getattr(followup_record, "appointment_response", None),
        appointment_response_history=getattr(followup_record, "appointment_response_history", None) or [],
    )


class FollowupService:
    """随访服务类：followup_records 集合的唯一业务入口（FU01 S2）"""

    def __init__(self, db: AsyncIOMotorDatabase):
        """初始化服务类

        Args:
            db: MongoDB数据库连接
        """
        self.db = db
        # 随访记录集合（唯一集合名 followup_records）
        self.followup_records = db[FollowUpRecord.collection_name]

    # -------- 创建 / 查询 --------

    async def quality_source(self, followup_id, session=None):
        """Internal source reference for authorized quality workflows."""
        if not ObjectId.is_valid(followup_id):
            return None
        return await self.followup_records.find_one({"_id": ObjectId(followup_id),
            "deleted": {"$ne": True}}, session=session)

    async def fence_quality_source(self, document, session):
        # （R1-A2 收敛：骨架迁 fences.legacy_document_fence。）`deleted:
        # {"$ne": True}` 语义（extra_query 保留）：与 quality_source 读取条件
        # 同源——软删发生在读取与栅栏之间时 $inc 定位不命中，经 CAS
        # （matched != 1）以 QUALITY_SOURCE_CHANGED 409 拒绝，而不是给已删
        # 随访文档递增并发计数。
        await legacy_document_fence(self.followup_records, document, "_access_fence",
            session=session, error_code="QUALITY_SOURCE_FENCE_INVALID",
            error_message="随访并发状态异常",
            extra_query={"deleted": {"$ne": True}},
            mismatch_code="QUALITY_SOURCE_CHANGED",
            mismatch_message="随访来源已变化，请重新读取")

    async def quality_process_snapshot(self, patient_ids, **options):
        from app.services.quality_process_queries import monitoring_pipeline
        rows = await self.followup_records.aggregate(
            monitoring_pipeline("followup", patient_ids, **options)).to_list(length=1)
        return rows[0] if rows else {}

    async def ensure_reminder_scan_index(self):
        await self.followup_records.create_index([("status", 1), ("scheduled_date", 1)], name="reminder_due_scan")

    async def get_reminder_source(self, followup_id, *, session=None):
        """Read a reminder-dispatch candidate, not a history lookup."""
        return await self.followup_records.find_one(
            {"_id": ObjectId(followup_id), "deleted": {"$ne": True},
             "status": {"$in": list(FOLLOWUP_REMINDER_STATUSES)}}, session=session)

    async def get_reminder_history_source(self, followup_id, *, session=None):
        """History remains readable after a visit leaves the dispatchable states."""
        return await self.followup_records.find_one(
            {"_id": ObjectId(followup_id), "deleted": {"$ne": True}}, session=session)

    def reminder_candidate_cursor(self, now):
        # 提醒扫描窗口（reminder_due_scan 索引）与患者域分派无关：
        # followup_records.patient_id 的主键语义跨域不变（legacy ID 字符串，
        # 见下方 fence_reminder_source 处声明），扫描游标无需按域分支。
        return self.followup_records.find({"deleted": {"$ne": True},
            "status": {"$in": list(FOLLOWUP_REMINDER_STATUSES)},
            "scheduled_date": {"$gt": now, "$lte": now + timedelta(hours=24)}}).sort(
                [("scheduled_date", 1), ("_id", 1)])

    async def current_followup_snapshot(self, patient_id: str, *, now=None, actor=None):
        """Return the portrait follow-up projection and its summary from one read.

        Soft-deleted nodes are excluded here, at the shared service boundary, so
        every portrait consumer gets the same row and overdue semantics.
        """
        if not patient_id:
            return {"followups": [], "missing_followup_time": 0, "overdue_followups": 0}
        effective_now = _utc_naive(now) if now is not None else datetime.now(timezone.utc).replace(tzinfo=None)
        cursor = self.followup_records.find(
            {"patient_id": str(patient_id), "deleted": {"$ne": True}}).sort(
                [("scheduled_date", 1), ("_id", 1)])
        rows = await cursor.to_list(length=None)
        followups = [followup_display_state(row, effective_now) for row in rows]
        if actor and actor.role in ("doctor", "health_manager"):
            for doc, item in zip(rows, followups):
                if isinstance(doc.get("created_at"), datetime):
                    item["created_at"] = doc["created_at"]
                if item["status"] == "in_review":
                    item["responsible"] = _review_responsible(doc, actor.id, actor.role)
        return {
            "followups": followups,
            "missing_followup_time": sum(1 for row in followups if row["display_state"] == "missing_time"),
            "overdue_followups": sum(1 for row in followups if row["display_state"] == "overdue"),
        }

    async def fence_reminder_source(self, document, session):
        """随访来源文档自身的 _reminder_fence 栅栏（载体不是 users，跨域不变）。

        patient_id 语义声明（患者域切换波次 3）：随访计划文档（followup_records）
        的 patient_id 主键跨域不变——legacy 域即患者账号同文档 ID；canonical 域
        经迁移保留同一字面量（clinical_patients.patient_id = legacy _id），无账号
        新患者则使用 clinical 主键本身。切换不做任何 ID 改写，提醒扫描/派发与
        DELIVERIES ledger 的 patient_id 读写随随访文档原样保留。提醒的账号侧/
        患者侧复核栅栏载体按域分派（legacy: users._reminder_fence；canonical:
        AccountFenceStore + PatientFenceStore），仅由
        followup_reminder_service.dispatch_one 写入；本方法只负责来源文档栅栏。
        （R1-A2 收敛：骨架迁 fences.legacy_document_fence；本调用点无 CAS
        复核与附加条件，行为逐字不变。）
        """
        await legacy_document_fence(self.followup_records, document, "_reminder_fence",
            session=session, error_code="REMINDER_INVALID_FENCE",
            error_message="提醒并发字段无效")

    @staticmethod
    def _source_review_event(doc, task):
        from app.integrations.forms.models import has_reconciliation_discrepancy, has_source_change

        ref = followup_evidence_value(doc, "effective_response") or {}
        if (not task or str(task.get("_id")) != str(ref.get("task_id"))
                or str(task.get("patient_id")) != str(doc.get("patient_id"))
                or str(task.get("followup_visit_id")) != str(doc.get("_id"))):
            return None
        if has_source_change(task, ref.get("response_id")):
            return task["source_attention"].get("event_type") or "changed"
        if has_reconciliation_discrepancy(task, ref.get("response_id")):
            return "reconciliation"
        return None

    async def _responses_with_source_review(self, documents):
        task_ids = set()
        for doc in documents:
            ref = followup_evidence_value(doc, "effective_response") or {}
            task_id = str(ref.get("task_id") or "")
            if doc.get("status") in {"in_review", "completed"} and ObjectId.is_valid(task_id):
                task_ids.add(ObjectId(task_id))
        tasks = {}
        if task_ids:
            cursor = self.db[_FILL_TASKS_COLLECTION].find({"_id": {"$in": list(task_ids)}}, projection={
                "patient_id": 1, "followup_visit_id": 1, "source_attention": 1,
                "source_reconciliation_attention": 1, "confirmation.response_id": 1, "confirmation.revision": 1,
            })
            tasks = {str(task["_id"]): task for task in await cursor.to_list(length=len(task_ids))}
        records = []
        for doc in documents:
            record = map_followup_record_to_response(followup_from_mongo(doc))
            ref = followup_evidence_value(doc, "effective_response") or {}
            if doc.get("status") in {"in_review", "completed"}:
                record.source_review_required = self._source_review_event(doc, tasks.get(str(ref.get("task_id"))))
            records.append(record)
        return records

    async def list_workbench(
        self, *, patient_ids: Optional[List[str]], patient_id: Optional[str] = None,
        status: Optional[List[str]] = None, follow_up_type: Optional[str] = None,
        start_date: Optional[datetime] = None, end_date: Optional[datetime] = None,
        patient_name: Optional[str] = None, skip: int = 0, limit: int = 20,
        sort_order: str = "desc", include_appointment_requests: bool = False,
        source_alert_id: Optional[str] = None,
    ) -> FollowUpWorkbenchPage:
        """Query the authorized workbench once, with an exact filtered total.

        Date bounds are [start_date, end_date). The caller derives patient_ids
        from the authenticated actor; None is reserved for an authorized admin.
        Patient names are projected separately and never grant clinical access.
        """
        if skip < 0 or not 1 <= limit <= 100 or sort_order not in {"asc", "desc"}:
            raise ValueError("invalid workbench pagination")
        if patient_id and patient_ids is not None and patient_id not in patient_ids:
            raise AppBaseException("无权访问该患者的随访记录", status_code=403,
                                   error_code="PATIENT_NOT_ASSIGNED")
        scope = [patient_id] if patient_id else patient_ids
        query = {"deleted": {"$ne": True}}
        if scope is not None:
            query["patient_id"] = {"$in": scope}
        if source_alert_id is not None:
            query["source_alert_id"] = await self._verified_source_alert(patient_id, source_alert_id)
        if status and include_appointment_requests:
            query["$or"] = [
                {"status": {"$in": status}},
                {"status": {"$in": [*FOLLOWUP_REMINDER_STATUSES, "overdue"]},
                 "appointment_response.state": "reschedule_requested"},
            ]
        elif status:
            query["status"] = {"$in": status}
        if follow_up_type:
            query["follow_up_type"] = follow_up_type
        dates = {}
        if start_date is not None:
            dates["$gte"] = start_date
        if end_date is not None:
            dates["$lt"] = end_date
        if dates:
            query["scheduled_date"] = dates

        if patient_name:
            # T55 canonical 演练修复：姓名搜索按域分派。canonical 下 patient_id
            # 是 clinical_patients 主键，legacy 适配器（users）读不到无账号患者，
            # 会把命中的随访静默过滤成空（且 users 歧义防护语义不适用于
            # canonical）。canonical 分支执行于 clinical_patients（同名匹配语义
            # 与 legacy 适配器一致，见 repository.matching_name_ids）。
            # domain-dispatch: 迁移完成后可删
            if await patient_domain_mode(self.db) == "canonical":
                matched_ids = await ClinicalPatientRepository(self.db).matching_name_ids(
                    patient_name, patient_ids=scope)
            else:
                matched_ids = await LegacyPatientRepository(self.db).matching_name_ids(
                    patient_name, patient_ids=scope)
            if scope is not None:
                matched_ids.intersection_update(scope)
            query["patient_id"] = {"$in": sorted(matched_ids)}

        direction = 1 if sort_order == "asc" else -1
        # Count and page consume the same filtered aggregation stream.
        result = await self.followup_records.aggregate([
            {"$match": query},
            {"$sort": {"scheduled_date": direction, "_id": direction}},
            {"$facet": {"items": [{"$skip": skip}, {"$limit": limit}],
                        "count": [{"$count": "total"}],
                        # T73 状态统计（同一过滤流）：工作台状态徽章/失访过滤的计数呈现
                        "statuses": [{"$group": {"_id": "$status", "count": {"$sum": 1}}}]}}
        ]).to_list(length=1)
        batch = result[0] if result else {"items": [], "count": []}
        documents = batch["items"]
        items = await self._with_display_names(await self._responses_with_source_review(documents))
        return FollowUpWorkbenchPage(items=items,
            total=batch["count"][0]["total"] if batch["count"] else 0,
            skip=skip, limit=limit,
            status_counts={row["_id"]: row["count"]
                           for row in (batch.get("statuses") or []) if row.get("_id")})

    async def _with_display_names(self, records):
        """Enrich already-authorized records; names never establish access."""
        if not records:
            return []
        ids = {record.patient_id for record in records}
        repository = (ClinicalPatientRepository(self.db) if await patient_domain_mode(self.db) == "canonical"
                      else LegacyPatientRepository(self.db))
        names = await repository.names(ids)
        provider_ids = {str(record.provider_id) for record in records if record.provider_id}
        groups = await load_identity_groups(self.db, provider_ids,
                                            projection={"role": 1, "full_name": 1, "name": 1})
        def provider_name(identifier):
            accounts = groups.get(identity_key(identifier), []) if identifier else []
            if len(accounts) != 1 or accounts[0].get("role") not in {"doctor", "health_manager"}:
                return None
            return accounts[0].get("full_name") or accounts[0].get("name")
        return [FollowUpWorkbenchItem(**record.model_dump(), patient_name=names.get(record.patient_id),
                                      provider_name=provider_name(record.provider_id)) for record in records]

    async def _list_records(
        self, query: Dict[str, Any], *, skip: int = 0, limit: int = 100,
        direction: int = 1,
    ) -> List[FollowUpRecordResponse]:
        """执行已构造并限定患者范围的查询，统一排序、分页及旧文档映射。"""
        cursor = self.followup_records.find(query).sort("scheduled_date", direction).skip(skip).limit(limit)
        documents = await cursor.to_list(length=limit)
        return await self._responses_with_source_review(documents)


    async def _verified_source_alert(self, patient_id, alert_id, *, session=None):
        if not patient_id:
            raise AppBaseException("预警随访必须指定患者", status_code=422, error_code="SOURCE_ALERT_PATIENT_REQUIRED")
        if not ObjectId.is_valid(alert_id):
            raise AppBaseException("来源预警编号无效", status_code=422, error_code="INVALID_SOURCE_ALERT_ID")
        alert_key = ObjectId(alert_id)
        source = await self.db[HealthDataAlert.collection_name].find_one(
            {"_id": alert_key, "patient_id": patient_id}, {"_id": 1}, session=session)
        if source is None:
            raise AppBaseException("未找到该患者的来源预警", status_code=404, error_code="SOURCE_ALERT_NOT_FOUND")
        return str(alert_key)

    async def create_followup_record(self, followup_data: FollowUpRecordCreate, *, session=None) -> FollowUpRecordResponse:
        """创建随访记录

        Args:
            followup_data: 随访记录创建请求数据

        Returns:
            FollowUpRecordResponse: 创建成功的随访记录响应
        """
        direct_assignment = bool(followup_data.created_by and str(followup_data.created_by) != followup_data.provider_id)
        creator_id = str(followup_data.created_by or followup_data.provider_id)
        request_id = followup_data.request_id
        operation = None
        operation_id = None
        if request_id:
            # Reserve the request in a separate ledger using Mongo's built-in
            # unique _id index. Follow-up IDs retain their normal time ordering.
            operation_key = json.dumps(["followup-create-v1", creator_id, request_id], ensure_ascii=False,
                                       separators=(",", ":"))
            operation_id = sha256(operation_key.encode("utf-8")).hexdigest()
            normalized = followup_data.model_dump(mode="json", exclude={"request_id"})
            # Mongo stores UTC with millisecond precision. Equivalent offsets
            # must describe the same scheduled instant on a replay.
            normalized["scheduled_date"] = as_utc(followup_data.scheduled_date).isoformat(timespec="milliseconds")
            fingerprint = sha256(json.dumps(normalized, sort_keys=True, ensure_ascii=False,
                                            separators=(",", ":")).encode("utf-8")).hexdigest()
            operation = {"creator_id": creator_id, "request_id": request_id, "fingerprint": fingerprint}
        # 按生效 schema（schemas/followup.py FollowUpRecordCreate）约定：
        # description -> 存储字段 notes，related_records -> 存储字段 health_record_ids，
        # created_by 缺省时回退到必填的 provider_id（路由层缺省回退当前用户）。
        # S1 起扩展数据停止写 metadata.*：provider_id / template_id / reminder_before
        # 直接落顶层正式字段（FollowUpRecordDB 已声明，全部 Optional）。
        followup_metadata = dict(followup_data.metadata or {})
        followup_metadata.pop("provider_id", None)

        # 创建随访记录对象
        followup_record = FollowUpRecord(
            patient_id=followup_data.patient_id,
            created_by=followup_data.created_by or followup_data.provider_id,
            follow_up_type=followup_data.follow_up_type,
            scheduled_date=followup_data.scheduled_date,
            notes=followup_data.description,
            # questions 为 pydantic 模型，须转 dict 才能落库
            questions=[q.model_dump() for q in followup_data.questions],
            health_record_ids=followup_data.related_records,
            metadata=followup_metadata,
        )
        if operation_id is not None:
            followup_record.creation_operation_id = operation_id
        # 正式扩展字段落顶层（存储模型 __init__ 未声明，to_mongo 复制 __dict__ 带出）
        followup_record.provider_id = followup_data.provider_id
        if followup_data.template_id:
            followup_record.template_id = followup_data.template_id
        if followup_data.reminder_before is not None:
            followup_record.reminder_before = followup_data.reminder_before

        async def store(session=None):
            if direct_assignment:
                context = await patient_domain_context(self.db, session=session)
                creator, patient = await self._assigned_provider(context, followup_data.patient_id, followup_record.created_by)
                target, _ = await self._assigned_provider(context, followup_data.patient_id, followup_data.provider_id)
                await self._fence_provider_change(context, patient, (creator, target), session)
                followup_record.provider_assignment_verified = True
            if followup_data.source_alert_id is not None:
                followup_record.source_alert_id = await self._verified_source_alert(
                    followup_data.patient_id, followup_data.source_alert_id, session=session)
            if operation is not None:
                operations = self.db["followup_create_requests"]
                prior = await operations.find_one({"_id": operation_id}, session=session)
                if prior is not None:
                    if any(prior.get(key) != value for key, value in operation.items()):
                        raise AppBaseException("本次随访请求与已有内容不一致，请重新核对后创建", status_code=409,
                                               error_code="FOLLOWUP_CREATE_REQUEST_CONFLICT")
                    existing = await self.followup_records.find_one({"_id": prior.get("followup_id")}, session=session)
                    if existing is None or existing.get("deleted"):
                        raise AppBaseException("此请求关联的随访已不可用，请刷新列表核对", status_code=409,
                                               error_code="FOLLOWUP_CREATE_RECORD_UNAVAILABLE")
                    if (existing.get("patient_id") != followup_data.patient_id
                            or existing.get("created_by") != creator_id
                            or existing.get("creation_operation_id") != operation_id):
                        raise AppBaseException("随访请求记录不一致，请联系管理员核对", status_code=409,
                                               error_code="FOLLOWUP_CREATE_RECORD_CONFLICT")
                    return followup_from_mongo(existing)
                await operations.insert_one({"_id": operation_id, **operation,
                                             "followup_id": ObjectId(followup_record._id)}, session=session)
            result = await self.followup_records.insert_one(followup_record.to_mongo(), session=session)
            if direct_assignment:
                await self._write_audit(result.inserted_id, followup_record.created_by, "followup_provider_assigned", {
                    "provider_id": followup_data.provider_id, "related_alert_id": followup_data.source_alert_id,
                }, session)
            followup_record._id = str(result.inserted_id)
            return followup_record

        # A racing ledger insert can lose against the same deterministic _id. After a
        # transaction abort, reread in a fresh transaction so the winner is
        # visible. For an existing caller-owned transaction propagate the error
        # and let its owner retry the whole transaction.
        for attempt in range(5):
            try:
                needs_transaction = direct_assignment or operation is not None
                record = await run_followup_transaction(self.db, store) if needs_transaction and session is None else await store(session)
                return map_followup_record_to_response(record)
            except (DuplicateKeyError, AppBaseException) as error:
                cause = error.__cause__ if isinstance(error, AppBaseException) else error
                duplicate = isinstance(cause, DuplicateKeyError)
                transient = bool(getattr(cause, "has_error_label", lambda _: False)("TransientTransactionError"))
                if operation is None or session is not None or not (duplicate or transient) or attempt == 4:
                    raise

    async def get_followup_record(self, followup_id: str) -> Optional[FollowUpRecordResponse]:
        """获取随访记录

        Args:
            followup_id: 随访记录ID

        Returns:
            Optional[FollowUpRecordResponse]: 随访记录响应，不存在则返回None
        """
        if not ObjectId.is_valid(followup_id):
            return None
        # 查询数据库
        followup_doc = await self.followup_records.find_one({"_id": ObjectId(followup_id)})
        if not followup_doc:
            return None

        records = await self._responses_with_source_review([followup_doc])
        return records[0]

    async def list_followup_records(
        self,
        patient_id: str,
        status: Optional[List[str]] = None,
        follow_up_type: Optional[str] = None,
        start_date: Optional[datetime] = None,
        end_date: Optional[datetime] = None,
        skip: int = 0,
        limit: int = 100
    ) -> List[FollowUpRecordResponse]:
        """列出患者的随访记录

        Args:
            patient_id: 患者ID
            status: 状态列表过滤
            follow_up_type: 随访类型过滤
            start_date: 开始日期过滤
            end_date: 结束日期过滤
            skip: 分页偏移量
            limit: 每页数量

        Returns:
            List[FollowUpRecordResponse]: 随访记录响应列表
        """
        # 构建查询条件
        query = {"patient_id": patient_id, "deleted": {"$ne": True}}

        if status:
            query["status"] = {"$in": status}

        if follow_up_type:
            query["follow_up_type"] = follow_up_type

        date_query = {}
        if start_date:
            date_query["$gte"] = start_date
        if end_date:
            date_query["$lte"] = end_date

        if date_query:
            query["scheduled_date"] = date_query

        return await self._list_records(query, skip=skip, limit=limit)

    async def list_followups_for_provider(
        self,
        provider_id: str,
        status: Optional[str] = None,
        skip: int = 0,
        limit: int = 100,
        patient_ids: Optional[List[str]] = None,
    ) -> List[FollowUpRecordResponse]:
        """列出责任医护（创建人维度）的随访记录

        doctor_router GET /follow-ups 的转调入口：与 canonical 列表接口
        （list_followup_records）同源同形状，仅查询维度不同
        （服务层写入的创建人字段是 created_by）。

        Args:
            provider_id: 责任医护ID（按 created_by 匹配）
            status: 单状态过滤
            skip: 分页偏移量
            limit: 每页数量

        Returns:
            List[FollowUpRecordResponse]: 随访记录响应列表
        """
        query = {"deleted": {"$ne": True}, "$or": [
            {"handoff_operation": {"$type": "string"}, "provider_id": provider_id},
            {"provider_assignment_verified": True, "provider_id": provider_id},
            {"handoff_operation": None, "provider_assignment_verified": {"$ne": True}, "created_by": provider_id},
        ]}
        if patient_ids is not None:
            query["patient_id"] = {"$in": patient_ids}
        if status:
            query["status"] = status

        return await self._list_records(query, skip=skip, limit=limit)

    async def list_all_followups(
        self,
        patient_id: Optional[str] = None,
        status: Optional[str] = None,
        skip: int = 0,
        limit: int = 100,
        patient_ids: Optional[List[str]] = None,
    ) -> List[FollowUpRecordResponse]:
        """列出随访记录（健康管理师全量视图，可按患者/状态过滤）

        health_manager_router GET /follow-ups 的转调入口。

        Args:
            patient_id: 患者ID，不提供则返回全部患者的随访
            status: 单状态过滤
            skip: 分页偏移量
            limit: 每页数量

        Returns:
            List[FollowUpRecordResponse]: 随访记录响应列表
        """
        query = {"deleted": {"$ne": True}}
        if patient_ids is not None:
            query["patient_id"] = {"$in": patient_ids}
        if patient_id:
            if patient_ids is not None and patient_id not in patient_ids:
                return []
            query["patient_id"] = patient_id
        if status:
            query["status"] = status

        return await self._list_records(query, skip=skip, limit=limit)

    async def metric_status_sample(self, patient_id: str, *, limit: int = 500):
        """Read bounded raw status facts after caller-side patient authorization.

        Historical/unknown spellings must reach the conservative metric instead
        of being rejected by the writable node DTO. No node data is changed.
        """
        if not patient_id or not 1 <= limit <= 500:
            raise ValueError("invalid follow-up metric sample")
        return await self.followup_records.find(
            {"patient_id": patient_id, "deleted": {"$ne": True}}, {"_id": 0, "status": 1}
        ).sort("scheduled_date", 1).limit(limit).to_list(length=limit)

    async def get_upcoming_followups(self, patient_id: Optional[str] = None, days: int = 7, patient_ids: Optional[List[str]] = None) -> List[FollowUpRecordResponse]:
        """获取即将到来的随访记录

        Args:
            patient_id: 患者ID，不提供则获取所有患者的即将到来的随访
            days: 未来几天内的随访

        Returns:
            List[FollowUpRecordResponse]: 随访记录响应列表
        """
        # 构建查询条件
        query = {
            "status": {"$in": ["scheduled", "rescheduled"]},
            "scheduled_date": {
                "$gte": datetime.utcnow(),
                "$lte": datetime.utcnow() + timedelta(days=days)
            },
            "deleted": {"$ne": True}
        }

        if patient_ids is not None:
            query["patient_id"] = {"$in": patient_ids}
        if patient_id:
            if patient_ids is not None and patient_id not in patient_ids:
                return []
            query["patient_id"] = patient_id

        return await self._list_records(query)

    async def count_upcoming(self, patient_id: str, since: Optional[datetime] = None) -> int:
        """统计患者即将到来的随访数量（健康档案统计域转调入口）

        Args:
            patient_id: 患者ID
            since: 起始时间，缺省为当前时刻

        Returns:
            int: 已排期且 scheduled_date 不早于 since 的随访数量
        """
        query = {
            "patient_id": patient_id,
            "status": "scheduled",
            "deleted": {"$ne": True},
        }
        if since is not None:
            query["scheduled_date"] = {"$gte": since}
        return await self.followup_records.count_documents(query)

    async def get_followups_by_health_record(self, record_id: str, patient_id: Optional[str] = None) -> List[FollowUpRecordResponse]:
        """获取与健康档案关联的随访记录

        Args:
            record_id: 健康档案ID

        Returns:
            List[FollowUpRecordResponse]: 随访记录响应列表
        """
        # 查询数据库
        query = {"health_record_ids": record_id, "deleted": {"$ne": True}}
        if patient_id is not None:
            query["patient_id"] = patient_id
        return await self._list_records(query, direction=-1)

    # -------- 事务化更新 / 状态流转 --------

    async def _mutate(self, followup_id, operation, *, session=None):
        if not ObjectId.is_valid(followup_id):
            return None

        async def transact(session):
            doc = await self.followup_records.find_one(
                {"_id": ObjectId(followup_id), "deleted": {"$ne": True}}, session=session)
            if doc is None:
                return None
            return await operation(doc, session)

        if session is not None:
            return await transact(session)
        return await run_followup_transaction(self.db, transact)

    @staticmethod
    def _require_open(doc, *, allow_review=False):
        allowed = {"scheduled", "awaiting_fill", "rescheduled"}
        if allow_review:
            allowed.add("in_review")
        if doc["status"] not in allowed:
            raise followup_conflict("当前随访状态不允许此操作")

    @staticmethod
    def _require_action_version(doc, expected_version):
        if expected_version is not None and doc.get("mutation_version", 0) != expected_version:
            raise followup_conflict()

    @staticmethod
    def _is_action_replay(doc, expected_version, status, evidence, operator_key, operator_id, reason_key, reason):
        return (
            expected_version is not None and doc.get("mutation_version", 0) == expected_version + 1
            and doc["status"] == status and isinstance(evidence, dict)
            and str(evidence.get(operator_key)) == str(operator_id)
            and evidence.get(reason_key) == (reason or "").strip()
        )

    async def _write_node(self, doc, values, session):
        if ("scheduled_date" in values and as_utc(values["scheduled_date"]) != as_utc(doc.get("scheduled_date"))
                and "appointment_response" not in values and doc.get("appointment_response")):
            values = {**values, "appointment_response": None}
        result = await self.followup_records.update_one(
            followup_version_filter(doc), {"$set": values, "$inc": {"mutation_version": 1}},
            session=session)
        if result.matched_count != 1:
            raise followup_conflict()
        return {**doc, **values, "mutation_version": doc.get("mutation_version", 0) + 1}

    async def _write_audit(self, resource_id, user_id, action, details, session):
        """在同一事务内写审计日志（audit_logs 集合，落库形状与 AuditLogService 一致）。

        FU01 S5（D-2 默认决策）：手工录入与审阅动作必须记审计且与节点写入
        原子提交——审计不得先于业务写提交（失败残留），也不得落后（丢失）。
        集合惰性获取：HealthRecordService 组合本服务时传入的是无 audit_logs
        预置键的假库，只有审计路径需要该集合。
        """
        log_dict = AuditLogCreate(
            user_id=str(user_id) if user_id is not None else "unknown",
            action=action, resource_type="followup_record",
            resource_id=str(resource_id), status="success", details=details,
        ).model_dump()
        log_dict["created_at"] = datetime.now(timezone.utc)
        await self.db["audit_logs"].insert_one(log_dict, session=session)

    async def _assigned_provider(self, context, patient_id, identifier, *, expected_role=None):
        account = await resolve_unique_account(self.db, identifier, session=context.session)
        if (not account or account.get("role") not in {"doctor", "health_manager"} or account.get("is_active") is not True
                or str(account["_id"]) != str(identifier) or (expected_role and account["role"] != expected_role)):
            raise AppBaseException("请选择已获该患者管理权限的有效医护", status_code=403,
                                   error_code="FOLLOWUP_HANDOFF_TARGET_FORBIDDEN")
        patient = await context.ensure_patient_access(patient_id, identifier, account["role"])
        if not context.is_canonical and patient.get("is_active") is False:
            raise AppBaseException("患者已停用，请核查责任归属", status_code=403, error_code="FOLLOWUP_HANDOFF_FORBIDDEN")
        return account, patient

    async def _fence_provider_change(self, context, patient, accounts, session):
        if context.is_canonical:
            for account in accounts:
                await AccountFenceStore(self.db).bump(str(account["_id"]), "followup_handoff", session=session)
            await PatientFenceStore(self.db).bump(context.entity_id(patient), "followup_handoff", session=session)
            return
        for document in (*accounts, patient):
            await legacy_document_fence(self.db.users, document, "_access_fence", session=session,
                error_code="FOLLOWUP_HANDOFF_FENCE_INVALID", error_message="移交授权并发状态异常",
                mismatch_code="FOLLOWUP_HANDOFF_ACCESS_CHANGED", mismatch_message="移交授权已变化，请重试")

    async def _handoff_scope(self, doc, actor, session=None):
        if actor.role not in {"doctor", "health_manager"}:
            raise AppBaseException("仅责任医护可以移交随访", status_code=403, error_code="FOLLOWUP_HANDOFF_FORBIDDEN")
        context = await patient_domain_context(self.db, session=session)
        account, patient = await self._assigned_provider(context, doc["patient_id"], actor.id, expected_role=actor.role)
        return context, patient, account

    @staticmethod
    def _require_handoff_owner(doc, actor):
        if _followup_provider(doc) != str(actor.id):
            raise AppBaseException("只有当前责任医护可以移交随访", status_code=403, error_code="FOLLOWUP_HANDOFF_FORBIDDEN")

    async def handoff_candidates(self, followup_id, actor):
        if not ObjectId.is_valid(followup_id):
            return None
        doc = await self.followup_records.find_one({"_id": ObjectId(followup_id), "deleted": {"$ne": True}})
        if not doc:
            return None
        context, patient, _ = await self._handoff_scope(doc, actor)
        self._require_handoff_owner(doc, actor)
        if doc["status"] not in HANDOFF_STATUSES:
            raise followup_conflict("当前随访状态不允许移交")
        roles = {role: {str(value) for value in patient.get(context.assignment_field(role)) or []}
                 for role in ("doctor", "health_manager")}
        groups = await load_identity_groups(self.db, set.union(*roles.values()),
                                            projection={"role": 1, "is_active": 1, "full_name": 1, "name": 1, "username": 1})
        choices = []
        for accounts in groups.values():
            if len(accounts) != 1:
                continue
            account = accounts[0]
            identifier, role = str(account["_id"]), account.get("role")
            if identifier in roles.get(role, set()) and str(actor.id) != identifier and account.get("is_active") is True:
                choices.append(FollowUpHandoffCandidate(id=identifier, role=role,
                    name=account.get("full_name") or account.get("name") or account.get("username") or identifier))
        return sorted(choices, key=lambda item: (item.name, item.id))

    async def handoff_followup(self, followup_id, data, actor):
        fingerprint = _request_fingerprint("handoff", {"actor_id": str(actor.id), **data.model_dump()})

        async def operation(doc, session):
            context, patient, current_account = await self._handoff_scope(doc, actor, session)
            if doc.get("handoff_operation") == fingerprint and doc.get("mutation_version", 0) == data.expected_version + 1:
                return map_followup_record_to_response(followup_from_mongo(doc))
            self._require_action_version(doc, data.expected_version)
            self._require_handoff_owner(doc, actor)
            if doc["status"] not in HANDOFF_STATUSES:
                raise followup_conflict("当前随访状态不允许移交")
            from app.integrations.forms.models import TASK_STATUS_SESSION_CREATED, TASK_STATUS_SUBMITTED, TASK_STATUS_WAITING_FILL
            in_flight = await self.db[_FILL_TASKS_COLLECTION].find_one({
                "followup_visit_id": {"$in": [str(doc["_id"]), doc["_id"]]}, "patient_id": doc["patient_id"],
                "task_type": {"$ne": "patient_self"}, "status": {"$in": [
                    TASK_STATUS_SESSION_CREATED, TASK_STATUS_WAITING_FILL, TASK_STATUS_SUBMITTED,
                ]},
            }, {"_id": 1}, session=session)
            if in_flight:
                raise AppBaseException("该随访有绑定原填报人身份的代填问卷。请先核实提交或取消该任务，再移交随访。",
                    status_code=409, error_code="FOLLOWUP_HANDOFF_FILL_IN_PROGRESS", details={"task_id": str(in_flight["_id"])})
            if identity_key(data.provider_id) == identity_key(actor.id):
                raise followup_conflict("请选择另一位已授权医护")
            target, _ = await self._assigned_provider(context, doc["patient_id"], data.provider_id)
            await self._fence_provider_change(context, patient, (current_account, target), session)
            updated = await self._write_node(doc, {"provider_id": data.provider_id,
                "handoff_operation": fingerprint, "updated_at": datetime.now(timezone.utc)}, session)
            await self._write_audit(followup_id, actor.id, "followup_handoff", {
                "previous_provider_id": _followup_provider(doc), "provider_id": data.provider_id,
                "reason": data.reason, "related_alert_id": doc.get("source_alert_id"),
            }, session)
            return map_followup_record_to_response(followup_from_mongo(updated))

        return await self._mutate(followup_id, operation)

    async def _create_successor(self, doc, date, notes, session, provider_id=None):
        """只继承新访视的处方配置；答案、结果、审阅和任务引用从空状态开始。

        visit_code 不继承：同一患者各节点 visit_code 唯一（设计稿 §4.4 验收口径），
        复评/改期新节点由 S4 填报联动按其自身 visit_code 关联。
        provider_id：缺省继承原节点责任医护，显式传入时覆盖（S6 复评可换人）。
        """
        source = followup_from_mongo(doc)
        record = FollowUpRecord(
            patient_id=source.patient_id, created_by=source.created_by,
            follow_up_type=source.follow_up_type, scheduled_date=date, notes=notes,
            questions=deepcopy(source.questions), health_record_ids=deepcopy(source.health_record_ids),
            reminder_settings=deepcopy(source.reminder_settings))
        legacy = source.metadata or {}
        for field in ("provider_id", "template_id", "reminder_before", "form_binding"):
            value = getattr(source, field, None)
            if value is None:
                value = legacy.get(field)
            if value is not None:
                setattr(record, field, deepcopy(value))
        if provider_id is not None:
            record.provider_id = provider_id
        if _exclusive_provider(doc) or (provider_id is not None and provider_id != _followup_provider(doc)):
            record.provider_assignment_verified = True
        if getattr(source, "source_alert_id", None) is not None:
            record.source_alert_id = source.source_alert_id
        record.previous_visit_id = str(doc["_id"])
        record.mutation_version = 0
        child = record.to_mongo()
        await self.followup_records.insert_one(child, session=session)
        return str(child["_id"])

    async def update_followup_record(self, followup_id, followup_data):
        async def operation(doc, session):
            self._require_open(doc, allow_review=True)
            if followup_data.provider_id is not None and followup_data.provider_id != _followup_provider(doc):
                raise followup_conflict("更换责任医护请使用随访移交")
            if followup_data.status and followup_data.status.value != doc["status"]:
                raise followup_conflict("随访状态变更必须使用对应的领域操作接口")
            values = {"updated_at": datetime.utcnow()}
            mapping = {"description": "notes", "related_records": "health_record_ids"}
            for key, value in followup_data.model_dump(exclude_unset=True).items():
                if value is not None:
                    if key == "metadata":
                        value = {name: details for name, details in value.items() if name != "provider_id"}
                        if "provider_id" not in doc and (doc.get("metadata") or {}).get("provider_id"):
                            values["provider_id"] = _followup_provider(doc)
                    values[mapping.get(key, key)] = value.value if hasattr(value, "value") else value
            updated = await self._write_node(doc, values, session)
            return map_followup_record_to_response(followup_from_mongo(updated))
        return await self._mutate(followup_id, operation)

    async def complete_followup(self, followup_id, data, *, operator_id=None):
        """无表单随访的手工结果录入（FU01 S5，原 complete 端点降级语义）。

        D-2 默认决策（2026-11-09，见设计稿实施记录）：允许手工录入随访结果，
        但——
        - 节点只转 in_review（待医护审阅），completed 只能由 review 审阅通过
          置达（设计稿 §4.2「旧 complete 端点不得再直达 completed」）；
        - completion_data 带显式 source=manual_entry，区别于外部表单填报；
        - 清除旧 effective_response 当前引用并归档旧证据，保留 fill_task_ids；
          有效答卷只能来自任务 confirm 路径，手工录入不冒充表单答卷；
        - 同一事务写审计（action=followup_manual_entry）。
        - expected_version 绑定读取时的内容；同轮请求重试只返回直接产生的
          版本，退回后必须重新读取。相同内容的新轮录入使用新的版本号。
        """
        # 未显式提交的actual_date由服务端生成；不参与重试指纹。
        fingerprint = _request_fingerprint("complete", {
            "request": data.model_dump(exclude_unset=True), "operator_id": operator_id})
        async def operation(doc, session):
            version = doc.get("mutation_version", 0) or 0
            if (doc.get("completion_operation") == fingerprint
                    and version == data.expected_version + 1):
                return map_followup_record_to_response(followup_from_mongo(doc))
            if version != data.expected_version:
                raise followup_conflict("随访内容已更新，请重新读取后提交录入")
            self._require_open(doc, allow_review=True)
            now = datetime.utcnow()
            values = {
                "status": "in_review", "actual_date": data.actual_date,
                "answers": [a.model_dump() for a in data.answers],
                "notes": data.notes or doc.get("notes", ""), "updated_at": now,
                "completion_data": {"completed_at": now, "result": data.follow_up_result,
                                    "notes": data.notes, "source": "manual_entry"},
                "follow_up_result": data.follow_up_result, "completion_operation": fingerprint,
                "effective_response": None,
            }
            # T73 随访小结：录入时可一并提交结构化小结（增量字段，存量文档无此键不受影响）
            if data.summary is not None:
                values["followup_summary"] = _summary_storage(data.summary, operator_id, now)
            values.update(followup_submission_fields(doc, values, source="manual_entry",
                submitted_by=operator_id, submitted_at=now))
            # 更新父节点获得写冲突保护后，才建立后继及时间线；全部同一事务。
            updated = await self._write_node(doc, values, session)
            if data.next_follow_up_date:
                child_id = await self._create_successor(
                    doc, data.next_follow_up_date, f"基于上次随访({followup_id})创建的后续随访", session)
                await self.followup_records.update_one(
                    {"_id": doc["_id"]}, {"$set": {"next_follow_up_id": child_id, "next_visit_id": child_id}}, session=session)
                updated.update(next_follow_up_id=child_id, next_visit_id=child_id)
            await self._write_audit(
                followup_id,
                operator_id or doc.get("provider_id") or doc.get("created_by"),
                "followup_manual_entry",
                {"decision": "manual_entry", "source": "manual_entry",
                 "result": data.follow_up_result},
                session)
            return map_followup_record_to_response(followup_from_mongo(updated))
        return await self._mutate(followup_id, operation)

    async def _verified_external_review_evidence(self, doc, session, *, fence=True):
        """Approval uses persisted confirmation bound to this patient/visit, never client evidence."""
        reference = followup_evidence_value(doc, "effective_response") or {}
        task_id = str(reference.get("task_id") or "")
        if not ObjectId.is_valid(task_id):
            raise followup_conflict("当前答卷缺少有效的本地确认任务，请退回重新提交")
        task = await self.db[_FILL_TASKS_COLLECTION].find_one(
            {"_id": ObjectId(task_id)}, session=session)
        from app.integrations.forms.models import has_reconciliation_discrepancy, has_source_change
        if has_reconciliation_discrepancy(task or {}, reference.get("response_id")):
            raise followup_conflict("历史对账发现外部答卷差异，请核实来源后重新提交")
        if has_source_change(task or {}, reference.get("response_id")):
            raise followup_conflict("外部答卷来源已发生变更，请退回并重新提交")
        confirmation = (task or {}).get("confirmation") or {}
        if (not task or task.get("status") != "confirmed"
                or str(task.get("patient_id")) != str(doc.get("patient_id"))
                or str(task.get("followup_visit_id")) != str(doc["_id"])
                or confirmation.get("response_id") != reference.get("response_id")
                or confirmation.get("remote_status") not in {"submitted", "restored"}):
            raise followup_conflict("当前答卷与本地确认证据不一致，请退回重新提交")
        if task.get("task_type") == "patient_self":
            patient_self = task.get("patient_self") or {}
            context = task.get("reviewed_context") or {}
            version = context.get("version_ref") or {}
            expected_version = {key: version.get(key) for key in
                                ("form_id", "family_id", "version", "definition_sha256")}
            if (confirmation.get("fill_mode") != "patient_self"
                    or patient_self.get("status") != "submitted"
                    or patient_self.get("source_status") != "submitted"
                    or patient_self.get("source_session_id") != confirmation.get("session_uuid")
                    or patient_self.get("source_response_id") != confirmation.get("response_id")
                    or confirmation.get("is_voided") is not False
                    or confirmation.get("user_id", object()) is not None
                    or confirmation.get("questionnaire_version_ref") != expected_version
                    or not isinstance(confirmation.get("snapshot_sha256"), str)
                    or len(confirmation["snapshot_sha256"]) != 64
                    or not (patient_self.get("patient_actor_id")
                            and patient_self.get("patient_actor_subject")
                            and patient_self.get("patient_issuer"))):
                raise followup_conflict("患者本人答卷快照与患者任务不一致，请重新核验")
            from app.integrations.forms.patient_self import _response_snapshot_digest
            if _response_snapshot_digest(confirmation) != confirmation["snapshot_sha256"]:
                raise followup_conflict("患者本人答卷快照校验失败，请重新核验")
        from app.integrations.forms.change_sync import has_unreflected_source_change
        from app.integrations.forms.service import require_task_reviewed_context, FormIntegrationError
        try:
            link, _ = await require_task_reviewed_context(self.db, task, session=session)
        except FormIntegrationError as exc:
            raise followup_conflict("当前答卷的患者关联或问卷审核已失效，请重新核实") from exc
        if await has_unreflected_source_change(self.db, task, confirmation, link["source_origin"], session=session):
            raise followup_conflict("外部答卷来源已发生变更，请退回并重新提交")
        visit_code = doc.get("visit_code")
        if visit_code and any(value != visit_code for value in (
                task.get("visit_code"), reference.get("visit_code"),
                confirmation.get("visit_code")) if value is not None):
            raise followup_conflict("当前答卷的访视引用不一致，请退回重新提交")
        if fence:
            # Conflict with a source change recorded while the review transaction is open.
            locked = await self.db[_FILL_TASKS_COLLECTION].update_one(
                {"_id": task["_id"]}, {"$inc": {"mutation_version": 1}}, session=session)
            if locked.matched_count != 1:
                raise followup_conflict("当前答卷任务已变更，请重新加载随访")
        return deepcopy(confirmation)

    async def handoff_review_evidence(self, followup_id, actor):
        if not ObjectId.is_valid(followup_id):
            return None
        doc = await self.followup_records.find_one({"_id": ObjectId(followup_id), "deleted": {"$ne": True}})
        if not doc:
            return None
        await self._handoff_scope(doc, actor)
        self._require_handoff_owner(doc, actor)
        if (not _exclusive_provider(doc) or doc["status"] != "in_review"
                or current_followup_evidence(doc).get("source") != "external_form"):
            raise followup_conflict("当前随访没有可审阅的移交答卷")
        confirmation = await self._verified_external_review_evidence(doc, None, fence=False)
        answers = [{"question_id": row["question_id"], "answer_text": row.get("answer_text")}
                   for row in confirmation.get("answers") or [] if isinstance(row, dict)
                   and type(row.get("question_id")) is int
                   and (row.get("answer_text") is None or isinstance(row["answer_text"], str))]
        if not answers:
            raise followup_conflict("本次答卷缺少可查看的已核实回答")
        reference = followup_evidence_value(doc, "effective_response") or {}
        approved = {key: confirmation[key] for key in ("response_id", "session_uuid", "remote_status", "visit_code",
                    "submitted_at", "verified_at") if key in confirmation}
        result = {"id": str(reference["task_id"]), "patientId": str(doc["patient_id"]), "status": "confirmed",
                  "followupVisitId": followup_id, "mutationVersion": doc.get("mutation_version", 0),
                  "session": {"sessionUuid": confirmation.get("session_uuid"), "responseId": confirmation["response_id"], "expiresAt": None},
                  "confirmation": {**approved, "answers": answers}, "evidenceSource": "external_form"}
        if confirmation.get("fill_mode") == "patient_self":
            version = confirmation["questionnaire_version_ref"]
            result.update(evidenceSource="patient_self", versionRef=version, remoteRefs={"questionnaire_id": version["form_id"]})
        return result

    async def review_followup(self, followup_id, data, *, reviewer_id, reviewer_role="doctor"):
        """医护审阅（FU01 S5，设计稿 §4.3）。

        - 仅 in_review 节点可审阅；completed 只能由 approved 决定置达；
        - 审阅人必须是责任医护（provider_id / created_by）本人或 admin，
          患者归属校验已在路由层执行；
        - 每次审阅追加 review.history[] 证据链（reviewer/decision/comment/evidence）；
        - returned：节点回 awaiting_fill，清除 effective_response（旧任务保持
          confirmed 终态，需新建填报任务重填，设计稿 §2.2 耦合规则）；
        - expected_version 绑定实际读到的内容，避免读取旧内容却批准新内容；
        - 幂等仅限直接结果版本；节点再变更后旧请求返回409，不能跨轮重放。
        """
        fingerprint = _request_fingerprint("review", {
            "expected_version": data.expected_version,
            "decision": data.decision.value, "comment": data.comment,
            "evidence": data.evidence, "reviewer_id": reviewer_id})
        async def operation(doc, session):
            version = doc.get("mutation_version", 0) or 0
            if (doc.get("review_operation") == fingerprint
                    and version == data.expected_version + 1):
                return map_followup_record_to_response(followup_from_mongo(doc))
            if version != data.expected_version:
                raise followup_conflict("随访内容已更新，请重新读取后审阅")
            if not _review_responsible(doc, reviewer_id, reviewer_role):
                raise AppBaseException("只有责任医护本人或管理员可以审阅该随访",
                                       status_code=403, error_code="FOLLOWUP_REVIEW_FORBIDDEN")
            if _exclusive_provider(doc) and reviewer_role != "admin":
                await self._handoff_scope(doc, SimpleNamespace(id=reviewer_id, role=reviewer_role), session)
            if doc["status"] == "completed" and data.decision is ReviewDecision.RETURNED:
                if not (data.comment or "").strip():
                    raise followup_conflict("请填写已完成随访退回复核的原因")
                ref = followup_evidence_value(doc, "effective_response") or {}
                task_id = str(ref.get("task_id") or "")
                task = await self.db[_FILL_TASKS_COLLECTION].find_one(
                    {"_id": ObjectId(task_id)}, session=session) if ObjectId.is_valid(task_id) else None
                if not self._source_review_event(doc, task):
                    raise followup_conflict("已完成的随访仅在来源答卷发生变化后可退回复核")
            elif doc["status"] != "in_review":
                raise followup_conflict("只有待审阅(in_review)状态的随访可以审阅")
            evidence_state = current_followup_evidence(doc)
            if (data.decision is ReviewDecision.APPROVED
                    and evidence_state["source"] not in {"manual_entry", "external_form"}):
                raise followup_conflict("当前随访证据来源缺失或冲突，请退回并重新提交后审阅")
            verified_confirmation = None
            if (data.decision is ReviewDecision.APPROVED
                    and evidence_state["source"] == "external_form"):
                verified_confirmation = await self._verified_external_review_evidence(doc, session)
            now = datetime.utcnow()
            history = list((doc.get("review") or {}).get("history") or [])
            entry = {
                "review_id": str(ObjectId()), "reviewer_id": reviewer_id,
                "reviewer_role": reviewer_role, "reviewed_at": now,
                "reviewed_version": data.expected_version,
                "current_evidence": evidence_state,
                "decision": data.decision.value, "comment": data.comment,
                "evidence": data.evidence,
            }
            if data.decision is ReviewDecision.RETURNED and evidence_state["source"] == "external_form":
                entry["previous_response"] = deepcopy(followup_evidence_value(doc, "effective_response"))
            history.append(entry)
            if verified_confirmation is not None:
                entry["verified_confirmation"] = verified_confirmation
            review = {"history": history, "decision": data.decision.value,
                      "reviewed_at": now, "reviewer_id": reviewer_id}
            values = {"review": review, "review_operation": fingerprint, "updated_at": now,
                      "submission_history": submission_history_with_legacy(doc)}
            if data.decision is ReviewDecision.APPROVED:
                # 审阅通过：completed + actual_date=reviewed_at（设计稿 §4.3）
                values["status"] = "completed"
                values["actual_date"] = now
            else:
                # 审阅退回：待重新填报；有效答卷清空，历史保留在各任务确认证据中
                values["status"] = "awaiting_fill"
                values["effective_response"] = None
                values.update(current_evidence=None, completion_data=None, answers=[],
                              follow_up_result=None, actual_date=None)
            updated = await self._write_node(doc, values, session)
            await self._write_audit(
                followup_id, reviewer_id, "followup_review",
                {"decision": data.decision.value, "comment": data.comment,
                 "review_id": entry["review_id"],
                 "evidence": data.evidence}, session)
            return map_followup_record_to_response(followup_from_mongo(updated))
        return await self._mutate(followup_id, operation)

    async def cancel_followup(self, followup_id, data):
        fingerprint = _request_fingerprint("cancel", data.model_dump(exclude={"expected_version"}))
        async def operation(doc, session):
            if doc.get("cancellation_operation") == fingerprint and (
                data.expected_version is None or doc.get("mutation_version", 0) == data.expected_version + 1
            ):
                return map_followup_record_to_response(followup_from_mongo(doc))
            self._require_action_version(doc, data.expected_version)
            self._require_open(doc)
            if doc.get("next_visit_id") or doc.get("next_follow_up_id"):
                raise followup_conflict("该随访已有后继节点，不能重复创建")
            now = datetime.utcnow()
            values = {
                "status": "canceled", "notes": f"已取消: {data.cancel_reason}",
                "updated_at": now, "cancellation_operation": fingerprint,
                "cancellation_data": {"canceled_at": now, "canceled_by": data.canceled_by,
                                      "reason": data.cancel_reason, "reschedule_date": data.reschedule_date},
            }
            updated = await self._write_node(doc, values, session)
            if data.reschedule_date:
                child_id = await self._create_successor(
                    doc, data.reschedule_date,
                    f"由于取消原随访({followup_id})而重新安排的随访: {data.cancel_reason}", session)
                await self.followup_records.update_one(
                    {"_id": doc["_id"]}, {"$set": {"next_follow_up_id": child_id, "next_visit_id": child_id}}, session=session)
                updated.update(next_follow_up_id=child_id, next_visit_id=child_id)
            return map_followup_record_to_response(followup_from_mongo(updated))
        return await self._mutate(followup_id, operation)

    async def reschedule_followup(self, followup_id, data):
        fingerprint = _request_fingerprint("reschedule", data.model_dump(exclude={"expected_version"}))
        async def operation(doc, session):
            self._require_open(doc)
            same_date = _request_fingerprint("date", {"date": doc["scheduled_date"]}) == _request_fingerprint("date", {"date": data.new_date})
            if doc.get("reschedule_operation") == fingerprint and same_date and (
                data.expected_version is None or (
                    doc["status"] == "rescheduled" and doc.get("mutation_version", 0) == data.expected_version + 1
                )
            ):
                return map_followup_record_to_response(followup_from_mongo(doc))
            self._require_action_version(doc, data.expected_version)
            if data.provider_id is not None and data.provider_id != _followup_provider(doc):
                raise followup_conflict("更换责任医护请使用随访移交")
            values = self._reschedule_values(doc, data.new_date, data.reason, fingerprint)
            updated = await self._write_node(doc, values, session)
            return map_followup_record_to_response(followup_from_mongo(updated))
        return await self._mutate(followup_id, operation)

    @staticmethod
    def _reschedule_values(doc, date, reason, fingerprint):
        now = datetime.utcnow()
        metadata = deepcopy(doc.get("metadata") or {})
        metadata.update(reschedule_reason=reason, reschedule_time=now)
        return {"status": "rescheduled", "scheduled_date": date,
                "notes": f"{doc.get('notes', '')}\n重新安排原因: {reason}",
                "updated_at": now, "metadata": metadata, "reschedule_operation": fingerprint}

    async def _save_appointment_response(self, doc, entry, actor, session, *, reschedule=None):
        values = {"appointment_response": entry,
                  "appointment_response_history": [*(doc.get("appointment_response_history") or []), entry],
                  "updated_at": datetime.now(timezone.utc)}
        if reschedule:
            values.update(reschedule)
        updated = await self._write_node(doc, values, session)
        await self._write_audit(doc["_id"], actor.id, "followup_appointment_response",
                                {"state": entry["state"]}, session)
        return map_followup_record_to_response(followup_from_mongo(updated))

    async def respond_to_appointment(self, followup_id, data, actor):
        if actor.role != "patient":
            raise AppBaseException("仅患者本人可以回应随访安排", status_code=403, error_code="FOLLOWUP_APPOINTMENT_ROLE")

        async def operation(doc, session):
            await ensure_followup_patient_access(self.db, doc["patient_id"], actor, session=session)
            self._require_open(doc)
            now = datetime.utcnow()
            original = as_utc(doc["scheduled_date"])
            proposed = as_utc(data.proposed_date)
            if not original or original <= now:
                raise followup_conflict("随访时间已过，请联系康复团队")
            if data.response == "reschedule_requested":
                if not proposed or proposed <= now or proposed == original or not data.reason:
                    raise AppBaseException("请填写改期说明和不同于原安排的未来时间",
                                           status_code=422, error_code="FOLLOWUP_APPOINTMENT_INPUT")
            elif proposed or data.reason:
                raise AppBaseException("确认参加无需填写建议时间和改期说明",
                                       status_code=422, error_code="FOLLOWUP_APPOINTMENT_INPUT")
            previous = doc.get("appointment_response") or {}
            if (previous.get("state") == data.response and as_utc(previous.get("original_date")) == original
                    and as_utc(previous.get("proposed_date")) == proposed and previous.get("reason", "") == data.reason):
                return map_followup_record_to_response(followup_from_mongo(doc))
            if doc.get("mutation_version", 0) != data.expected_version:
                raise followup_conflict()
            if previous.get("state") == "reschedule_requested":
                raise followup_conflict("已有待处理的改期申请，请等待医护回复")
            entry = {"state": data.response, "original_date": original,
                     "proposed_date": proposed, "requested_at": now, "reason": data.reason}
            return await self._save_appointment_response(doc, entry, actor, session)

        return await self._mutate(followup_id, operation)

    async def decide_appointment_request(self, followup_id, data, actor):
        if actor.role not in {"doctor", "health_manager"}:
            raise AppBaseException("需要医疗人员权限", status_code=403, error_code="FOLLOWUP_APPOINTMENT_ROLE")

        async def operation(doc, session):
            await ensure_followup_patient_access(self.db, doc["patient_id"], actor, write=True, session=session)
            if doc["status"] not in {*FOLLOWUP_REMINDER_STATUSES, "overdue"}:
                raise followup_conflict("本次随访已结束，不能处理改期")
            current = doc.get("appointment_response") or {}
            if (doc.get("mutation_version", 0) == data.expected_version + 1
                    and current.get("state") == data.decision and current.get("decision_note") == data.note):
                return map_followup_record_to_response(followup_from_mongo(doc))
            if (doc.get("mutation_version", 0) != data.expected_version or current.get("state") != "reschedule_requested"
                    or as_utc(current.get("original_date")) != as_utc(doc["scheduled_date"])):
                raise followup_conflict("改期申请或随访安排已变化，请刷新后查看")
            now = datetime.utcnow()
            proposed = as_utc(current.get("proposed_date"))
            reschedule = None
            if data.decision == "reschedule_accepted":
                if not proposed or proposed <= now:
                    raise followup_conflict("患者建议的时间已过，请联系患者重新确认时间")
                reason = data.note or current["reason"]
                reschedule = self._reschedule_values(doc, proposed, reason,
                    _request_fingerprint("appointment_decision", data.model_dump()))
            entry = {**current, "state": data.decision, "decided_at": now, "decision_note": data.note}
            return await self._save_appointment_response(doc, entry, actor, session, reschedule=reschedule)

        return await self._mutate(followup_id, operation)

    # -------- FU01 S6：复评链（设计稿 §4.4）与 D-3 逾期/失访状态机（结构先行） --------

    # 复评允许的来源状态：已结束或可补救的节点；lost 是终态（设计稿 §2.2
    # 状态机无出边），不能从失访认定节点发起复评
    _REEVALUABLE_STATUSES = {"completed", "canceled", "missed", "overdue"}

    async def re_evaluate_followup(self, followup_id, data, *, operator_id=None, session=None):
        """复评 = 新建节点（FU01 S6，设计稿 §4.4）。

        - 复制 form_binding / questions / follow_up_type 与责任人、模板、
          提醒配置（_create_successor），写 previous_visit_id；原节点只回写
          next_visit_id / next_follow_up_id 链接字段，不覆盖不改写其余内容（A06）；
        - 原节点须处于可复评状态（completed/canceled/missed/overdue）；
          lost 无出边，不能发起复评；
          进行中的节点应走改期或取消流程；
        - 已有后继节点时拒绝重复创建（并发下由乐观版本保护串行化）；
        - 幂等：相同请求指纹重试返回同一后继节点，不产生分叉。
        """
        fingerprint = _request_fingerprint("re_evaluate", {
            "scheduled_date": data.scheduled_date, "reason": data.reason,
            "provider_id": data.provider_id, "operator_id": operator_id})
        notes = f"复评随访(基于原随访 {followup_id})" + (f": {data.reason}" if data.reason else "")
        async def operation(doc, session):
            if doc.get("re_evaluate_operation") == fingerprint:
                child = await self.followup_records.find_one(
                    {"previous_visit_id": str(doc["_id"])}, session=session)
                if child:
                    return map_followup_record_to_response(followup_from_mongo(child))
            if doc.get("next_visit_id") or doc.get("next_follow_up_id"):
                raise followup_conflict("该随访已有后继节点，不能重复创建")
            if doc["status"] not in self._REEVALUABLE_STATUSES:
                raise followup_conflict("只有已结束的随访节点可以发起复评")
            if data.provider_id is not None and data.provider_id != _followup_provider(doc):
                context = await patient_domain_context(self.db, session=session)
                creator, patient = await self._assigned_provider(context, doc["patient_id"], operator_id)
                target, _ = await self._assigned_provider(context, doc["patient_id"], data.provider_id)
                accounts = (creator,) if creator["_id"] == target["_id"] else (creator, target)
                await self._fence_provider_change(context, patient, accounts, session)
            now = datetime.utcnow()
            # 版本预留写：并发冲突在原节点乐观写处暴露，失败事务连子节点一起回滚
            await self._write_node(doc, {"updated_at": now,
                                         "re_evaluate_operation": fingerprint}, session)
            child_id = await self._create_successor(
                doc, data.scheduled_date, notes, session, provider_id=data.provider_id)
            await self.followup_records.update_one(
                {"_id": doc["_id"]},
                {"$set": {"next_follow_up_id": child_id, "next_visit_id": child_id}}, session=session)
            await self._write_audit(
                followup_id, operator_id or doc.get("provider_id") or doc.get("created_by"),
                "followup_re_evaluate",
                {"child_visit_id": child_id, "reason": data.reason,
                 "provider_id": data.provider_id or _followup_provider(doc)}, session)
            child = await self.followup_records.find_one(
                {"_id": ObjectId(child_id)}, session=session)
            return map_followup_record_to_response(followup_from_mongo(child))
        return await self._mutate(followup_id, operation, session=session)

    async def mark_overdue(self, followup_id, *, operator_id=None, reason=None, expected_version=None):
        """逾期状态转换（D-3 结构先行，阈值口径待 FU03）：open 状态 → overdue。

        overdue = 超窗口未填、可补救（可经补填/催办回到 awaiting_fill，
        失访认定走 mark_lost）。定时检查与提醒重试属 FU03，本方法只提供
        状态机转换与证据字段；幂等：已是 overdue 直接返回当前节点。
        """
        async def operation(doc, session):
            prior = (doc.get("metadata") or {}).get("overdue") or {}
            if self._is_action_replay(doc, expected_version, "overdue", prior, "operator_id", operator_id, "reason", reason):
                return map_followup_record_to_response(followup_from_mongo(doc))
            self._require_action_version(doc, expected_version)
            if doc["status"] == "overdue":
                return map_followup_record_to_response(followup_from_mongo(doc))
            self._require_open(doc)
            now = datetime.utcnow()
            metadata = deepcopy(doc.get("metadata") or {})
            # source=manual 区别于自动标记（run_automated_disposition_scan 落
            # source=automated）；存量手工标记无 source，前端按 operator_id 视为手工
            metadata["overdue"] = {"marked_at": now, "operator_id": operator_id, "source": "manual"}
            if isinstance(reason, str) and reason.strip():
                metadata["overdue"]["reason"] = reason.strip()
            updated = await self._write_node(
                doc, {"status": "overdue", "metadata": metadata, "updated_at": now}, session)
            return map_followup_record_to_response(followup_from_mongo(updated))
        return await self._mutate(followup_id, operation)

    async def mark_lost(self, followup_id, *, operator_id=None, reason=None, expected_version=None):
        """失访认定（D-3 结构先行，认定人口径待 FU03）：仅 overdue → lost（终态）。

        幂等：已是 lost 直接返回当前节点；非 overdue 节点拒绝认定。
        """
        async def operation(doc, session):
            prior = (doc.get("metadata") or {}).get("lost") or {}
            if self._is_action_replay(doc, expected_version, "lost", prior, "recognized_by", operator_id, "reason", reason):
                return map_followup_record_to_response(followup_from_mongo(doc))
            self._require_action_version(doc, expected_version)
            if doc["status"] == "lost":
                return map_followup_record_to_response(followup_from_mongo(doc))
            if doc["status"] != "overdue":
                raise followup_conflict("只有逾期(overdue)节点可以认定失访(lost)")
            now = datetime.utcnow()
            metadata = deepcopy(doc.get("metadata") or {})
            # source=manual 区别于自动认定（见 _automated_lost_mark）；存量认定无
            # source，前端按 recognized_by 视为人工认定
            metadata["lost"] = {"recognized_at": now, "recognized_by": operator_id, "source": "manual"}
            if isinstance(reason, str) and reason.strip():
                metadata["lost"]["reason"] = reason.strip()
            updated = await self._write_node(
                doc, {"status": "lost", "metadata": metadata, "updated_at": now}, session)
            return map_followup_record_to_response(followup_from_mongo(updated))
        return await self._mutate(followup_id, operation)

    async def resolve_effective_response(self, followup_id):
        """按有效答卷规则重算节点选定答卷（FU01 S6 验收：选取可解释）。

        只读核验入口：遍历节点 fill_task_ids 反向索引，跨访视任务（
        followup_visit_id 不属本节点）一律排除；选定结果不回写节点——
        effective_response 仍只能由任务 confirm 路径写入。无节点返回 None。
        """
        if not ObjectId.is_valid(followup_id):
            return None
        doc = await self.followup_records.find_one(
            {"_id": ObjectId(followup_id), "deleted": {"$ne": True}})
        if not doc:
            return None
        tasks = []
        for task_id in doc.get("fill_task_ids") or []:
            query_id = (ObjectId(str(task_id))
                        if ObjectId.is_valid(str(task_id)) else task_id)
            task = await self.db[_FILL_TASKS_COLLECTION].find_one({"_id": query_id})
            if task is None:
                continue
            if str(task.get("followup_visit_id") or "") != str(doc["_id"]):
                continue  # 跨访视答卷不可互相污染（设计稿 §4.4）
            tasks.append(task)
        return select_effective_response(tasks)

    # -------- T73：逾期自动标记 / 失访自动判定 / 失访恢复 / 随访小结 --------

    async def get_disposition_rules(self) -> Dict[str, Any]:
        """读取自动逾期/失访规则（followup_rule_configs 单例文档；缺省回默认值）。

        默认阈值「口径待临床确认」：overdue_days=1、lost_days=30、lost_reminders=3。
        """
        doc = await self.db[DISPOSITION_RULES_COLLECTION].find_one(
            {"_id": DISPOSITION_RULES_DOC_ID})
        return validated_disposition_rules(doc)

    async def update_disposition_rules(
            self, patch: FollowUpDispositionRulesUpdate) -> Dict[str, Any]:
        """更新自动规则（整体校验后 upsert 单例文档，返回生效规则）。"""
        current = await self.db[DISPOSITION_RULES_COLLECTION].find_one(
            {"_id": DISPOSITION_RULES_DOC_ID}) or {}
        merged = validated_disposition_rules(
            {**current, **{k: v for k, v in patch.model_dump(exclude_unset=True).items()
                           if v is not None}})
        if current:
            await self.db[DISPOSITION_RULES_COLLECTION].update_one(
                {"_id": DISPOSITION_RULES_DOC_ID}, {"$set": merged})
        else:
            # 配置单例文档并发更新为 last-write-wins（非临床数据，无需事务）
            await self.db[DISPOSITION_RULES_COLLECTION].insert_one(
                {"_id": DISPOSITION_RULES_DOC_ID, **merged})
        return merged

    def automated_overdue_cursor(self, now, rules: Dict[str, Any]):
        """逾期自动标记候选游标：open 状态且计划日已过 overdue_days 天。

        复用提醒扫描的 reminder_due_scan (status, scheduled_date) 索引与游标模式
        （见 ensure_reminder_scan_index）；批量上限 scan_batch 防止大集合长扫描。
        """
        cutoff = now - timedelta(days=rules["overdue_days"])
        return self.followup_records.find(
            {"deleted": {"$ne": True},
             "status": {"$in": list(_AUTOMATED_OVERDUE_SOURCE_STATUSES)},
             "scheduled_date": {"$lte": cutoff}},
        ).sort([("scheduled_date", 1), ("_id", 1)]).limit(rules["scan_batch"])

    def automated_lost_cursor(self, now, rules: Dict[str, Any]):
        """失访自动判定候选游标（宽筛）：overdue 且计划日超 lost_days。

        观察窗口精确判定（以逾期标记时间起算，见 _lost_overdue_since）在扫描
        循环内完成；恢复过的节点再次逾期后获得全新窗口（marked_at 重置）。
        """
        cutoff = now - timedelta(days=rules["lost_days"])
        return self.followup_records.find(
            {"deleted": {"$ne": True}, "status": "overdue",
             "scheduled_date": {"$lte": cutoff}},
        ).sort([("scheduled_date", 1), ("_id", 1)]).limit(rules["scan_batch"])

    async def count_delivered_patient_reminders(self, followup_id) -> int:
        """患者侧提醒已投递次数（DELIVERIES 台账 persisted 记录数）。"""
        return await self.db[FOLLOWUP_REMINDER_DELIVERIES].count_documents(
            {"followup_id": str(followup_id), "slot": "patient", "status": "persisted"})

    async def _automated_overdue_mark(self, doc, now, rules) -> bool:
        """原子置 overdue：条件更新内联全部前置条件，多 worker 竞争只有一个赢家。

        不用事务（无多文档写入），matched_count==1 即本 worker 完成标记；
        metadata.overdue 以 dotted path 整体覆写——open 状态节点正常不含手工
        逾期标记（手工标记必然已置 overdue），残留覆盖仅影响异常脏数据。
        """
        cutoff = now - timedelta(days=rules["overdue_days"])
        result = await self.followup_records.update_one(
            {"_id": doc["_id"],
             "status": {"$in": list(_AUTOMATED_OVERDUE_SOURCE_STATUSES)},
             "deleted": {"$ne": True},
             "scheduled_date": {"$lte": cutoff}},
            {"$set": {"status": "overdue", "updated_at": now,
                      "metadata.overdue": {"marked_at": now, "operator_id": None,
                                           "source": "automated",
                                           "rule_overdue_days": rules["overdue_days"]}}})
        return result.matched_count == 1

    async def _automated_lost_mark(self, doc, now, rules, delivered) -> bool:
        """原子置 lost（仅 overdue 来源；手工 metadata.overdue 保留不动）。"""
        result = await self.followup_records.update_one(
            {"_id": doc["_id"], "status": "overdue", "deleted": {"$ne": True}},
            {"$set": {"status": "lost", "updated_at": now,
                      "metadata.lost": {"recognized_at": now, "recognized_by": None,
                                        "source": "automated", "rule_lost_days": rules["lost_days"],
                                        "delivered_reminders": delivered}}})
        return result.matched_count == 1

    @staticmethod
    def _lost_overdue_since(doc):
        """失访观察窗口起点：逾期标记时间优先，缺省回退计划日期
        （兼容无 metadata.overdue 的存量 overdue 节点）。恢复过的节点再次
        逾期时 marked_at 重置，获得全新的失访观察窗口。"""
        return ((doc.get("metadata") or {}).get("overdue") or {}).get("marked_at") \
            or doc.get("scheduled_date")

    async def run_automated_disposition_scan(self, now=None,
                                             rules: Optional[Dict[str, Any]] = None):
        """后台扫描入口：逾期自动标记 + 失访自动判定（游标模式，逐条原子标记）。

        每轮重读规则文档（含 enabled 总开关）；两个阶段都为幂等条件更新，
        多 worker 并发扫描安全，失败重扫不会重复计数（matched_count 判定）。
        失访窗口从逾期标记时间起算（见 _lost_overdue_since），游标仅按
        计划日期做宽筛（scan_batch 兜底），窗口判定在应用侧完成。
        """
        now = now or datetime.utcnow()
        if rules is None:
            rules = await self.get_disposition_rules()
        result = {"enabled": bool(rules.get("enabled")),
                  "overdue_marked": 0, "lost_marked": 0}
        if not rules.get("enabled"):
            return result
        async for doc in self.automated_overdue_cursor(now, rules):
            if await self._automated_overdue_mark(doc, now, rules):
                result["overdue_marked"] += 1
        lost_cutoff = now - timedelta(days=rules["lost_days"])
        async for doc in self.automated_lost_cursor(now, rules):
            # 宽筛游标命中但逾期观察窗口未满（如恢复后重新逾期）：跳过
            overdue_since = self._lost_overdue_since(doc)
            if isinstance(overdue_since, datetime) and overdue_since > lost_cutoff:
                continue
            delivered = await self.count_delivered_patient_reminders(doc["_id"])
            if delivered < rules["lost_reminders"]:
                continue
            if await self._automated_lost_mark(doc, now, rules, delivered):
                result["lost_marked"] += 1
        return result

    async def restore_lost(self, followup_id, *, operator_id=None, reason=None, expected_version=None):
        """失访人工恢复（T73）：lost -> awaiting_fill（回到待填写，可继续补填）。

        恢复是失访终态唯一的人工出口；恢复后节点回到 open 集合，若患者继续
        无响应将按规则再次进入 overdue -> lost 流转。恢复动作写审计
        （action=followup_lost_restore），恢复信息记入 metadata.lost
        （restored_at / restored_by / restore_reason）。
        """
        async def operation(doc, session):
            prior = (doc.get("metadata") or {}).get("lost") or {}
            if self._is_action_replay(doc, expected_version, "awaiting_fill", prior, "restored_by", operator_id, "restore_reason", reason):
                return map_followup_record_to_response(followup_from_mongo(doc))
            self._require_action_version(doc, expected_version)
            if doc["status"] != "lost":
                raise followup_conflict("只有失访(lost)节点可以人工恢复")
            now = datetime.utcnow()
            metadata = deepcopy(doc.get("metadata") or {})
            lost = dict(metadata.get("lost") or {})
            lost.update({"restored_at": now, "restored_by": operator_id})
            if isinstance(reason, str) and reason.strip():
                lost["restore_reason"] = reason.strip()
            metadata["lost"] = lost
            values = {"status": "awaiting_fill", "metadata": metadata, "updated_at": now}
            updated = await self._write_node(doc, values, session)
            await self._write_audit(
                followup_id, operator_id, "followup_lost_restore",
                {"restored_to": "awaiting_fill", "reason": (reason or "").strip() or None},
                session)
            return map_followup_record_to_response(followup_from_mongo(updated))
        return await self._mutate(followup_id, operation)

    async def set_followup_summary(self, followup_id, summary: FollowUpSummaryPayload,
                                   *, operator_id=None):
        """随访小结（T73）：对待审阅/已完成节点写结构化小结（结论、下次计划建议、
        异常记录）。重复提交覆盖旧小结（audit 留痕），非 in_review/completed 拒绝。
        """
        async def operation(doc, session):
            if doc["status"] not in {"in_review", "completed"}:
                raise followup_conflict("随访小结只能在待审阅或已完成的随访上填写")
            now = datetime.utcnow()
            values = {"followup_summary": _summary_storage(summary, operator_id, now),
                      "updated_at": now}
            updated = await self._write_node(doc, values, session)
            await self._write_audit(
                followup_id, operator_id, "followup_summary_update",
                {"recorded_at": now}, session)
            return map_followup_record_to_response(followup_from_mongo(updated))
        return await self._mutate(followup_id, operation)
