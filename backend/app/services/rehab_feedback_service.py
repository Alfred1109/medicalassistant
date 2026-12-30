"""One authoritative, immutable patient self-report stream.

Reports use rehab_execution_events with a protected event namespace and explicit
type. They are observations by the patient, never inferred adherence or diagnosis.
"""
from __future__ import annotations

import hashlib
import json
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from bson import ObjectId
from pymongo.errors import DuplicateKeyError, PyMongoError

from app.services.rehab_feedback_snapshot import snapshot_feedback_type
from app.core.exceptions import AppBaseException
from app.core.logging import app_logger as logger
from app.core.patient_access import PatientAccessError, is_domain_state_unavailable, patient_domain_context
from app.patients.repository import ACCOUNT_LINKS
from app.schemas.rehab_feedback import (
    ClinicalFeedbackReview, PatientFeedbackCreate, PatientFeedbackPage,
    PatientFeedbackResponse, PatientFeedbackSupplement,
    PatientFeedbackResult,
)
from app.services.pose_analysis_service import PoseAnalysisService
from app.services.rehab_training_tasks import validate_submission
from app.services.notification_service import NotificationService
from app.services.rehab_publication_service import RehabPublicationService, run_rehab_transaction

PATIENT_REPORT = "patient_report"
REPORT_NAMESPACE = "patient-report:"
REPORT_SCHEMA = 1
SHANGHAI = ZoneInfo("Asia/Shanghai")
EVENT_INDEX = "uniq_plan_event_id"
MEDIA_DIR = Path(__file__).resolve().parents[2] / "data" / "patient-feedback"
MEDIA_TYPES = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp",
               "video/mp4": ".mp4", "video/webm": ".webm"}
REVIEWABLE_EXECUTION = ["completed", "partial"]
UNINITIALIZED_REVIEW = {"clinical_review": {"$in": [None, {}]}}
PENDING_REVIEW = {"$or": [{"clinical_review.status": "pending"}, UNINITIALIZED_REVIEW]}


def _can_review_scheduled_training(actor):
    return actor.role == "health_manager"


def _error(code, message, status=409):
    return AppBaseException(message, status_code=status, error_code=code)


def _utc(value):
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _request_data(payload):
    data = {"version_id": payload.version_id,
            "prescription_item_id": payload.prescription_item_id,
            "execution_status": payload.execution_status.value,
            "feelings": payload.feelings,
            "performed_at": payload.performed_at.isoformat()}
    if payload.training_slot:
        data["training_slot"] = payload.training_slot
    if payload.media_ids:
        data["media_ids"] = sorted(payload.media_ids)
    if payload.diet_log is not None:
        data["diet_log"] = payload.diet_log.model_dump()
    if payload.medication_log is not None:
        data["medication_log"] = payload.medication_log.model_dump(mode="json")
    return data


def _fingerprint(payload):
    return hashlib.sha256(json.dumps(_request_data(payload), sort_keys=True,
        ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def _validate_medication_occurrence(payload, version, item, now):
    dose = payload.medication_log
    if dose is None:
        return
    fields = item.get("medication_fields") or {}
    daily_times = fields.get("daily_dose_times") if isinstance(fields, dict) else None
    if item.get("intervention_type") != "medication" or not isinstance(daily_times, list) or dose.scheduled_time not in daily_times:
        raise _error("REHAB_MEDICATION_SLOT_REQUIRED", "请选择医生已签发的用药时点", 422)
    signature = version.get("signature")
    if (not isinstance(signature, dict) or signature.get("signed_by_role") != "doctor"
            or signature.get("medication_reconciled") is not True):
        raise _error("REHAB_PUBLICATION_INVALID", "用药时点缺少医生用药核对记录，请联系医护核查", 503)

    scheduled = datetime.fromisoformat(f"{dose.scheduled_date.isoformat()}T{dose.scheduled_time}").replace(tzinfo=SHANGHAI)
    snapshot = version.get("snapshot")
    start = snapshot.get("start_date") if isinstance(snapshot, dict) else None
    end = snapshot.get("end_date") if isinstance(snapshot, dict) else None
    published = version.get("published_at")
    if not isinstance(start, datetime) or not isinstance(published, datetime) or (end is not None and not isinstance(end, datetime)):
        raise _error("REHAB_PUBLICATION_INVALID", "用药方案日期异常，请联系医护核对", 503)
    if (scheduled < max(_utc(start), _utc(published)) or scheduled > now
            or (end is not None and scheduled > _utc(end)) or payload.performed_at != scheduled):
        raise _error("REHAB_MEDICATION_SLOT_OUTSIDE_WINDOW", "仅可记录方案有效期内已到达的用药时点", 422)


def _response(document, *, include_reviews=False):
    """An explicit projection: never return old events or internal metadata."""
    try:
        if document.get("event_type") != PATIENT_REPORT or document.get("schema_version") != REPORT_SCHEMA:
            raise ValueError("not a patient report")
        return PatientFeedbackResponse(
            id=str(document["_id"]), event_id=document["client_event_id"],
            plan_id=document["plan_id"], version_id=document["version_id"],
            prescription_item_id=document["prescription_item_id"],
            training_slot=document.get("training_slot"),
            execution_status=document["execution_status"], feelings=document["feelings"],
            performed_at=_utc(document["performed_at"]), recorded_by=document["recorded_by"],
            created_at=_utc(document["created_at"]),
            attachments=document.get("attachments") or [], cycle_id=document.get("cycle_id"),
            intervention_type=document.get("intervention_type"),
            diet_log=document.get("diet_log"),
            medication_log=document.get("medication_log"),
            **({"review_history": [RehabFeedbackService._review_projection(review)
                                   for review in (document.get("clinical_review") or {}).get("history", [])]}
               if include_reviews else {}),
            clinical_review=RehabFeedbackService._review_projection(document.get("clinical_review")),
            supplements=[RehabFeedbackService._supplement_projection(item)
                         for item in document.get("supplements") or []])
    except (KeyError, TypeError, ValueError, AttributeError):
        raise _error("REHAB_FEEDBACK_INVALID_HISTORY", "反馈历史格式异常，请联系管理员核查", 503) from None


async def ensure_feedback_indexes(db):
    """An absent/unsafe unique index is an error, never a best-effort write."""
    try:
        await db.rehab_execution_events.create_index(
            [("plan_id", 1), ("event_id", 1)], unique=True, name=EVENT_INDEX)
        spec = (await db.rehab_execution_events.index_information()).get(EVENT_INDEX, {})
        if (spec.get("key") != [("plan_id", 1), ("event_id", 1)]
                or spec.get("unique") is not True or spec.get("partialFilterExpression")
                or spec.get("sparse")):
            raise ValueError("unsafe event index")
    except (PyMongoError, ValueError, AttributeError):
        raise _error("REHAB_FEEDBACK_INDEX_UNAVAILABLE", "反馈唯一索引不可用，暂不能保存", 503) from None


def _training_review_sources():
    """Resolve the same frozen item and training day used by review/supplement writes."""
    return [
        {"$set": {
            "plan_oid": {"$convert": {"input": "$plan_id", "to": "objectId", "onError": None, "onNull": None}},
            "day": {"$dateToString": {"date": "$performed_at", "format": "%Y-%m-%d", "timezone": "Asia/Shanghai"}},
        }},
        {"$lookup": {"from": "rehab_plans", "localField": "plan_oid", "foreignField": "_id",
            "let": {"patient": "$patient_id"},
            "pipeline": [{"$match": {"published_version_id": {"$type": "string"}, "deleted": {"$ne": True},
                "status": {"$nin": ["cancelled", "canceled", "archived"]},
                "completion": {"$exists": False},
                "$expr": {"$eq": ["$patient_id", "$$patient"]}}}, {"$project": {"name": 1}}],
            "as": "plan"}},
        {"$unwind": "$plan"},
        *snapshot_feedback_type(exercise_only=True),
        {"$lookup": {"from": "rehab_training_cycles", "localField": "plan_id", "foreignField": "plan_id",
            "let": {"day": "$day"},
            "pipeline": [{"$match": {"$expr": {"$and": [
                {"$lte": ["$start_date", "$$day"]}, {"$gte": ["$end_date", "$$day"]},
            ]}}}, {"$project": {"status": 1}}, {"$limit": 2}], "as": "cycle"}},
        {"$match": {"cycle.1": {"$exists": False}, "cycle.status": {"$ne": "accepted"}}},
    ]


class RehabFeedbackService:
    def __init__(self, db):
        # 患者资料读取（存在性/可用性/医护归属）不在此处直查 users，统一委托
        # RehabPublicationService._authorize（域分派：legacy 经患者读取适配器，
        # canonical 经 clinical_patients + 链接解析）。本服务其余读取以
        # plan.patient_id 为域内身份锚点；recorded_by 的解析规则见
        # _identity_query 注释（legacy 同文档假设 / canonical 链接解析）。
        self.db = db
        self.events = db.rehab_execution_events
        self.publication = RehabPublicationService(db)

    async def training_day(self, actor, day):
        """Count self-reports, not sessions completed or clinical approvals."""
        start = datetime.combine(day, datetime.min.time(), tzinfo=SHANGHAI)

        async def read(session):
            scope = await self.publication.visible_patient_plans(actor, session)
            plans = self.publication.plans.find({**scope, "deleted": {"$ne": True}}, {"_id": 1}, session=session)
            ids = [str(plan["_id"]) async for plan in plans]
            counts = {"completed": 0, "partial": 0, "not_done": 0}
            events = self.events.aggregate([
                {"$match": {"patient_id": scope["patient_id"], "plan_id": {"$in": ids},
                            "recorded_by": str(actor.id), "event_type": PATIENT_REPORT, "schema_version": REPORT_SCHEMA,
                            "execution_status": {"$in": list(counts)},
                            "performed_at": {"$gte": start, "$lt": start + timedelta(days=1)}}},
                *snapshot_feedback_type(exercise_only=True),
                {"$group": {"_id": "$execution_status", "count": {"$sum": 1}}},
            ], session=session)
            async for row in events:
                counts[row["_id"]] = row["count"]
            return {"date": day.isoformat(), "counts": counts}

        return await run_rehab_transaction(self.db, read)

    @staticmethod
    def _review_projection(value):
        if not isinstance(value, dict):
            return {"status": "pending", "revision": 0, "note": "", "reviewed_at": None}
        reviewed_at = value.get("reviewed_at")
        return {"status": value.get("status", "pending"),
                "revision": value.get("revision", 0), "note": value.get("note", ""),
                "reviewed_at": _utc(reviewed_at) if isinstance(reviewed_at, datetime) else None}

    @staticmethod
    def _supplement_projection(value):
        return {"id": value["id"], "event_id": value["event_id"],
                "note": value["note"], "submitted_at": _utc(value["submitted_at"]),
                "attachments": value.get("attachments") or []}

    async def _plan(self, plan_id, *, session=None):
        if not ObjectId.is_valid(plan_id):
            raise _error("REHAB_PLAN_NOT_FOUND", "康复方案不存在", 404)
        plan = await self.db.rehab_plans.find_one({"_id": ObjectId(plan_id)}, session=session)
        if not plan or not isinstance(plan.get("patient_id"), str):
            raise _error("REHAB_PLAN_NOT_FOUND", "康复方案不存在", 404)
        return plan

    async def _identity_query(self, plan, *, session=None, context=None):
        # DOMAIN-BRANCH: 反馈身份锚点按域分派（canonical 全量后，legacy 同文档
        # 分支可整体删除；域分派读取下沉内核，同一请求内只读一次域状态）。
        # - legacy 同文档假设：plan.patient_id 同时是患者实体 ID 与患者账号 ID
        #   （recorded_by 锚点，提交路径的 _authorize 已确保账号与患者同文档）。
        # - canonical：recorded_by 经 patient_account_links 显式解析（verified
        #   链接），不再把 plan.patient_id 当账号 ID。提交路径中链接核验已由
        #   发布域授权（resolve_self）完成；无链接患者没有可锚定的反馈身份，
        #   在此 fail-closed 抛 503，绝不回退同 ID 假设（无链接患者无法提交
        #   反馈是预期形态）。
        if context is None:
            context = await patient_domain_context(self.db, session=session)
        patient_id = plan["patient_id"]
        # domain-dispatch: 迁移完成后可删
        if context.is_canonical:
            recorded_by = await context.linked_account_id(patient_id)
            if recorded_by is None:
                raise _error("REHAB_PATIENT_ACCOUNT_UNAVAILABLE",
                             "该患者尚未关联患者账号，无法定位反馈身份", 503)
        else:
            # LEGACY-SHAPE: legacy 同文档假设——plan.patient_id 即患者账号 ID。
            recorded_by = str(ObjectId(patient_id)) if ObjectId.is_valid(patient_id) else patient_id
        return {"plan_id": str(plan["_id"]), "patient_id": patient_id,
                "recorded_by": recorded_by, "event_type": PATIENT_REPORT,
                "schema_version": REPORT_SCHEMA}

    async def _feedback_intervention_type(self, document, session=None):
        version_id = document.get("version_id")
        if not isinstance(version_id, str) or not ObjectId.is_valid(version_id):
            raise _error("REHAB_FEEDBACK_INVALID_HISTORY", "反馈方案版本无效，无法核验", 503)
        version = await self.db.rehab_plan_versions.find_one({"_id": ObjectId(version_id),
            "plan_id": document.get("plan_id"), "workflow": "patient_publication",
            "status": {"$in": ["published", "withdrawn"]}},
            {"items_snapshot": 1}, session=session)
        if not version:
            raise _error("REHAB_FEEDBACK_INVALID_HISTORY", "反馈方案版本不存在，无法核验", 503)
        item = next((item for item in version.get("items_snapshot", [])
                     if isinstance(item, dict) and item.get("item_id") == document.get("prescription_item_id")), None)
        if not item or item.get("intervention_type") not in {"exercise", "diet", "medication", "psychology"}:
            raise _error("REHAB_FEEDBACK_INVALID_HISTORY", "反馈处方项无效，无法核验", 503)
        return item["intervention_type"]

    async def _cycle_for_feedback(self, plan_id, performed_at, session=None):
        local_day = _utc(performed_at).astimezone(SHANGHAI).date().isoformat()
        cycles = await self.db.rehab_training_cycles.find({"plan_id": plan_id,
            "start_date": {"$lte": local_day}, "end_date": {"$gte": local_day}}, session=session).to_list(length=2)
        if len(cycles) > 1:
            raise _error("REHAB_TRAINING_CYCLE_OVERLAP", "存在重叠训练周期，暂不能记录训练", 503)
        return cycles[0] if cycles else None

    async def submit(self, plan_id, payload: PatientFeedbackCreate, actor):
        if getattr(actor, "role", None) != "patient":
            raise _error("REHAB_FEEDBACK_PATIENT_REQUIRED", "仅患者本人可以提交执行反馈", 403)
        await ensure_feedback_indexes(self.db)
        dose = payload.medication_log
        scheduled = payload.training_slot and payload.execution_status.value in {"completed", "partial"}
        if scheduled:
            event_id = f"{REPORT_NAMESPACE}training:{actor.id}:{payload.prescription_item_id}:{payload.training_slot}"
        elif dose is None:
            event_id = f"{REPORT_NAMESPACE}{actor.id}:{payload.event_id}"
        else:
            # Existing unique (plan_id, event_id) index also protects this occurrence.
            event_id = (f"{REPORT_NAMESPACE}dose:{payload.version_id}:{payload.prescription_item_id}:"
                        f"{dose.scheduled_date.isoformat()}:{dose.scheduled_time}")
        fingerprint = _fingerprint(payload)

        async def transaction(session):
            plan = await self._plan(plan_id, session=session)
            # 域分派一次读取：发布域授权与反馈身份锚点复用同一上下文
            # （事务内透传 session，状态读取落在同一事务快照内）。
            context = await patient_domain_context(self.db, session=session)
            await self.publication._authorize(plan, actor, session, write=False, fence=True,
                                              context=context)
            existing = await self.events.find_one({"plan_id": str(plan["_id"]),
                                                    "event_id": event_id}, session=session)
            if existing is not None:
                expected = {**(await self._identity_query(plan, session=session, context=context)), "event_id": event_id,
                            "request_fingerprint": fingerprint, "client_event_id": str(payload.event_id)}
                if any(existing.get(key) != value for key, value in expected.items()):
                    if scheduled:
                        raise _error("REHAB_TRAINING_SLOT_RECORDED", "本次训练已提交，请刷新查看回执")
                    if dose is not None:
                        raise _error("REHAB_MEDICATION_SLOT_RECORDED", "该次用药已记录，请查看已有回执")
                    raise _error("REHAB_FEEDBACK_EVENT_CONFLICT", "此提交标识已用于其他内容，请重新核对")
                return PatientFeedbackResult(feedback=_response(existing), created=False)
            self.publication.require_open_for_completion(plan)

            if plan.get("deleted") or plan.get("status") in {"cancelled", "canceled", "archived"}:
                raise _error("REHAB_FEEDBACK_PLAN_INACTIVE", "该方案已结束或撤回，不能提交新的反馈")
            if plan.get("published_version_id") != payload.version_id:
                raise _error("REHAB_FEEDBACK_VERSION_CHANGED", "已发布方案已变化，请刷新后重新确认")
            version = await self.db.rehab_plan_versions.find_one({
                "_id": ObjectId(payload.version_id), "plan_id": str(plan["_id"]),
                "patient_id": plan["patient_id"], "workflow": "patient_publication",
                "status": "published"}, session=session)
            if not version:
                raise _error("REHAB_FEEDBACK_VERSION_CHANGED", "该发布版本已不可用，请刷新方案")
            snapshots = version.get("items_snapshot")
            item_snapshot = next((
                item for item in snapshots if isinstance(item, dict) and item.get("item_id") == payload.prescription_item_id
            ), None) if isinstance(snapshots, list) else None
            if item_snapshot is None:
                raise _error("REHAB_FEEDBACK_ITEM_MISMATCH", "该处方项不属于已确认的发布版本")
            intervention_type = item_snapshot.get("intervention_type")
            if intervention_type == "questionnaire":
                raise _error("REHAB_QUESTIONNAIRE_FOLLOW_TASK", "请通过问卷步骤填写并提交答卷", 422)
            meal = payload.diet_log
            if meal is not None and intervention_type != "diet":
                raise _error("REHAB_DIET_ITEM_REQUIRED", "饮食记录只能关联已发布的饮食干预", 422)
            now = datetime.now(timezone.utc)
            validate_submission(item_snapshot, payload, now, version.get("snapshot") or {})
            _validate_medication_occurrence(payload, version, item_snapshot, now)
            # A real write serializes feedback against publication/withdrawal.
            # Mongo no-op writes cannot provide this guarantee.
            # （R1-A2 收敛：_publication_fence 载体复用 publication._touch_plan
            # 的唯一实现，消除同一字段两套错误码——503 栅栏形态码由
            # REHAB_FEEDBACK_INVALID_FENCE 统一为 REHAB_PUBLICATION_INVALID
            # （前端未消费旧码）；CAS miss 保留本域 409 码
            # REHAB_FEEDBACK_VERSION_CHANGED，经 conflict_code 参数化注入。）
            await self.publication._touch_plan(plan, session, extra_query={
                "patient_id": plan["patient_id"],
                "published_version_id": payload.version_id,
                "status": plan.get("status"), "deleted": plan.get("deleted")},
                conflict_code="REHAB_FEEDBACK_VERSION_CHANGED",
                conflict_message="方案已变化，请刷新后重新确认")
            attachments = await self._claim_media(plan, event_id, payload.media_ids, session)
            if meal is not None and any(not item["content_type"].startswith("image/") for item in attachments):
                raise _error("REHAB_DIET_PHOTO_INVALID", "随餐附件请使用 JPG、PNG 或 WebP 图片", 422)
            if payload.performed_at > now:
                raise _error("REHAB_FEEDBACK_FUTURE_TIME", "执行时间不能晚于当前时间", 422)
            if (intervention_type == "exercise"
                    and payload.execution_status.value in {"completed", "partial"}
                    and not any(item["content_type"].startswith("video/") for item in attachments)):
                raise _error("REHAB_FEEDBACK_VIDEO_REQUIRED", "已执行或部分执行的训练必须上传训练视频", 422)
            cycle = None
            if intervention_type == "exercise":
                cycle = await self._cycle_for_feedback(str(plan["_id"]), payload.performed_at, session=session)
                configured_cycles = await self.db.rehab_training_cycles.find_one(
                    {"plan_id": str(plan["_id"])}, {"_id": 1}, session=session)
                if configured_cycles and cycle is None:
                    raise _error("REHAB_TRAINING_CYCLE_REQUIRED", "本次训练时间不在医护设置的训练周期内", 422)
            if cycle and cycle.get("status") == "accepted":
                raise _error("REHAB_TRAINING_CYCLE_ACCEPTED", "该训练周期已验收，不能再添加训练反馈")
            created_at = now.replace(microsecond=now.microsecond // 1000 * 1000)
            document = {"_id": ObjectId(), **(await self._identity_query(plan, session=session, context=context)),
                "event_id": event_id, "client_event_id": str(payload.event_id),
                "request_fingerprint": fingerprint, "version_id": payload.version_id,
                "version_no": version.get("version_no"),
                "prescription_item_id": payload.prescription_item_id,
                "intervention_type": intervention_type,
                "execution_status": payload.execution_status.value, "feelings": payload.feelings,
                "performed_at": payload.performed_at, "created_at": created_at,
                "attachments": attachments, "source": "patient_self_report",
                "cycle_id": cycle["_id"] if cycle else None,
                "clinical_review": {"status": "pending", "revision": 0,
                                    "note": "", "history": []}, "supplements": []}
            if payload.training_slot:
                document.update(training_slot=payload.training_slot, training_name=item_snapshot["name"])
            if meal is not None:
                document["diet_log"] = meal.model_dump()
            if dose is not None:
                document["medication_log"] = dose.model_dump(mode="json")
            await self.events.insert_one(document, session=session)
            return PatientFeedbackResult(feedback=_response(document), created=True)

        for attempt in range(3):
            try:
                result = await run_rehab_transaction(self.db, transaction)
                break
            except AppBaseException as error:
                if not isinstance(error.__cause__, DuplicateKeyError) or attempt == 2:
                    raise
        feedback = result.feedback
        if feedback.intervention_type == "exercise":
            videos = [item.id for item in feedback.attachments if item.content_type.startswith("video/")]
            if videos and not await self._ensure_pose_binding(feedback, videos):
                result.pose_binding_pending = True
        return result

    async def review(self, plan_id, feedback_id, payload: ClinicalFeedbackReview, actor):
        if getattr(actor, "role", None) not in {"doctor", "health_manager"}:
            raise _error("REHAB_CLINICIAN_REQUIRED", "需要医护核验权限", 403)
        if not ObjectId.is_valid(feedback_id):
            raise _error("REHAB_FEEDBACK_NOT_FOUND", "训练反馈不存在", 404)

        async def write(session):
            plan = await self._plan(plan_id, session=session)
            await self.publication._authorize(plan, actor, session, write=True, fence=True)
            document = await self.events.find_one({"_id": ObjectId(feedback_id),
                "plan_id": str(plan["_id"]), "event_type": PATIENT_REPORT,
                "schema_version": REPORT_SCHEMA}, session=session)
            if not document:
                raise _error("REHAB_FEEDBACK_NOT_FOUND", "训练反馈不存在", 404)
            current = document.get("clinical_review") or {"status": "pending", "revision": 0,
                                                           "note": "", "history": []}
            if current.get("status") != "pending":
                raise _error("REHAB_FEEDBACK_REVIEW_CONFLICT", "该反馈已核验，请刷新后查看")
            if current.get("revision", 0) != payload.expected_revision:
                raise _error("REHAB_FEEDBACK_REVIEW_CONFLICT", "反馈核验状态已变化，请刷新后重试")
            if await self._feedback_intervention_type(document, session=session) != "exercise":
                raise _error("REHAB_FEEDBACK_REVIEW_NOT_EXERCISE", "此核验流程只适用于运动训练反馈", 422)
            if document.get("execution_status") not in {"completed", "partial"}:
                raise _error("REHAB_FEEDBACK_REVIEW_NOT_REQUIRED", "未执行的训练反馈无需视频核验", 422)
            if document.get("training_slot") and not _can_review_scheduled_training(actor):
                raise _error("REHAB_THERAPIST_REQUIRED", "定时训练由负责的治疗师提交指导意见", 403)
            if document.get("training_slot") and not payload.note.strip():
                raise _error("REHAB_TRAINING_NOTE_REQUIRED", "请填写本次训练的指导意见", 422)
            if payload.status == "verified":
                attachments = list(document.get("attachments") or [])
                for supplement in document.get("supplements") or []:
                    attachments.extend(supplement.get("attachments") or [])
                if not any(item.get("content_type", "").startswith("video/") for item in attachments):
                    raise _error("REHAB_FEEDBACK_VIDEO_REQUIRED", "没有训练视频，不能核验通过；请退回患者补充", 422)
            cycle = await self._cycle_for_feedback(str(plan["_id"]), document["performed_at"], session=session)
            if cycle and cycle.get("status") == "accepted":
                raise _error("REHAB_TRAINING_CYCLE_ACCEPTED", "该训练周期已验收，不能再修改核验")
            stamp = datetime.now(timezone.utc)
            item = {"status": payload.status, "revision": payload.expected_revision + 1,
                    "note": payload.note.strip(), "reviewed_at": stamp,
                    "reviewed_by": str(actor.id)}
            history = list(current.get("history") or []) + [item]
            review = {**item, "history": history}
            await self.publication._touch_plan(plan, session)
            revision_filter = {"_id": document["_id"], "$or": [
                {"clinical_review.revision": payload.expected_revision},
                UNINITIALIZED_REVIEW]}
            result = await self.events.update_one(revision_filter,
                {"$set": {"clinical_review": review}}, session=session)
            if result.matched_count != 1:
                raise _error("REHAB_FEEDBACK_REVIEW_CONFLICT", "反馈核验状态已变化，请刷新后重试")
            identity = await self._identity_query(plan, session=session)
            if any(document.get(key) != value for key, value in identity.items()):
                raise _error("REHAB_FEEDBACK_IDENTITY_CHANGED", "患者关联已变化，请重新核对")
            notice_id = await NotificationService.create_notification(
                self.db, "训练反馈", "你有一条新的训练反馈。", "system:training-review", "康复团队", "system",
                document["recorded_by"], notification_type="task", related_entity_type="training_feedback",
                related_entity_id=f"{plan_id}:{feedback_id}:{item['revision']}", time=stamp, session=session)
            return {"feedback": _response({**document, "clinical_review": review})}, notice_id
        response, notice_id = await run_rehab_transaction(self.db, write)
        try:
            await NotificationService.deliver_notification(self.db, notice_id, email=False)
        except Exception as exc:
            logger.warning("Training notification saved, realtime delivery failed (%s)", type(exc).__name__)
        return response

    async def read_review(self, plan_id, feedback_id, revision, actor):
        if actor.role != "patient" or not ObjectId.is_valid(feedback_id) or revision < 1:
            raise _error("REHAB_FEEDBACK_FORBIDDEN", "无法查看该训练意见", 403)

        async def read(session):
            plan = await self._plan(plan_id, session=session)
            await self.publication._authorize(plan, actor, session)
            identity = await self._identity_query(plan, session=session)
            if not await self.events.find_one({**identity, "_id": ObjectId(feedback_id),
                    "clinical_review.history": {"$elemMatch": {"revision": revision,
                        "status": {"$in": ["verified", "return_for_supplement"]}}}}, session=session):
                raise _error("REHAB_FEEDBACK_REVIEW_CONFLICT", "反馈核验状态已变化，请刷新")
            await self.db.notifications.update_one({
                "recipient_id": str(actor.id), "sender_id": "system:training-review",
                "related_entity_type": "training_feedback", "related_entity_id": f"{plan_id}:{feedback_id}:{revision}",
                "read": False}, {"$set": {"read": True}}, session=session)
            return {"read": True}
        return await run_rehab_transaction(self.db, read)

    async def supplement(self, plan_id, feedback_id, payload: PatientFeedbackSupplement, actor):
        if getattr(actor, "role", None) != "patient":
            raise _error("REHAB_FEEDBACK_PATIENT_REQUIRED", "仅患者本人可以补充训练材料", 403)
        if not ObjectId.is_valid(feedback_id):
            raise _error("REHAB_FEEDBACK_NOT_FOUND", "训练反馈不存在", 404)
        await ensure_feedback_indexes(self.db)
        supplement_event_id = f"patient-supplement:{actor.id}:{payload.event_id}"
        fingerprint = hashlib.sha256(json.dumps([payload.note, sorted(payload.media_ids)],
            ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()

        async def write(session):
            plan = await self._plan(plan_id, session=session)
            context = await patient_domain_context(self.db, session=session)
            await self.publication._authorize(plan, actor, session, write=False, fence=True,
                                              context=context)
            document = await self.events.find_one({"_id": ObjectId(feedback_id),
                "plan_id": str(plan["_id"]), "recorded_by": str(actor.id),
                "event_type": PATIENT_REPORT, "schema_version": REPORT_SCHEMA}, session=session)
            if not document:
                raise _error("REHAB_FEEDBACK_NOT_FOUND", "训练反馈不存在", 404)
            existing = next((item for item in document.get("supplements", [])
                             if item.get("event_id") == supplement_event_id), None)
            if existing:
                if existing.get("request_fingerprint") != fingerprint:
                    raise _error("REHAB_FEEDBACK_EVENT_CONFLICT", "此补充标识已用于其他内容")
                return {"feedback": _response(document), "created": False}
            current = document.get("clinical_review") or {"status": "pending", "revision": 0,
                                                           "note": "", "history": []}
            if current.get("status") != "return_for_supplement":
                raise _error("REHAB_FEEDBACK_SUPPLEMENT_UNEXPECTED", "当前反馈不需要补充材料")
            if await self._feedback_intervention_type(document, session=session) != "exercise":
                raise _error("REHAB_FEEDBACK_SUPPLEMENT_UNEXPECTED", "此补充流程只适用于运动训练反馈", 422)
            cycle = await self._cycle_for_feedback(str(plan["_id"]), document["performed_at"], session=session)
            if cycle and cycle.get("status") == "accepted":
                raise _error("REHAB_TRAINING_CYCLE_ACCEPTED", "该训练周期已验收，不能再补充")
            attachments = await self._claim_media(plan, supplement_event_id, payload.media_ids, session)
            if (document.get("execution_status") in {"completed", "partial"}
                    and not any(item["content_type"].startswith("video/") for item in attachments)):
                raise _error("REHAB_FEEDBACK_VIDEO_REQUIRED", "训练补充材料必须包含视频", 422)
            stamp = datetime.now(timezone.utc)
            supplement = {"id": str(ObjectId()), "event_id": supplement_event_id,
                "request_fingerprint": fingerprint, "note": payload.note,
                "submitted_at": stamp, "attachments": attachments}
            review = {"status": "pending", "revision": current.get("revision", 0) + 1,
                "note": "", "reviewed_at": None, "history": list(current.get("history") or [])}
            await self.publication._touch_plan(plan, session)
            result = await self.events.update_one({"_id": document["_id"],
                "clinical_review.revision": current.get("revision", 0),
                "clinical_review.status": "return_for_supplement"},
                {"$push": {"supplements": supplement}, "$set": {"clinical_review": review}},
                session=session)
            if result.matched_count != 1:
                raise _error("REHAB_FEEDBACK_REVIEW_CONFLICT", "反馈状态已变化，请刷新后重试")
            updated = {**document, "supplements": list(document.get("supplements") or []) + [supplement],
                       "clinical_review": review}
            return {"feedback": _response(updated), "created": True}
        result = await run_rehab_transaction(self.db, write)
        # A replay can refer to an earlier supplement, never assume it is the last one.
        fb = result["feedback"]
        saved = next(item for item in fb.supplements if item["event_id"] == supplement_event_id)
        videos = [item["id"] for item in saved["attachments"]
                  if str(item.get("content_type", "")).startswith("video/")]
        if videos and not await self._ensure_pose_binding(fb, videos):
            result["pose_binding_pending"] = True
        return result

    async def training_gaps(self, plan_id, patient_id, version_id, session):
        """Count self-reports, not missed sessions. Resolve training from frozen items."""
        now = datetime.now(timezone.utc)
        rows = await self.events.aggregate([
            {"$match": {"plan_id": plan_id, "patient_id": patient_id, "version_id": version_id,
                        "event_type": PATIENT_REPORT, "schema_version": REPORT_SCHEMA,
                        "performed_at": {"$gte": now - timedelta(days=14), "$lte": now},
                        "execution_status": {"$in": ["partial", "not_done"]}}},
            *snapshot_feedback_type(exercise_only=True),
            {"$group": {"_id": "$execution_status", "count": {"$sum": 1}}},
        ], session=session).to_list(length=2)
        return {row["_id"]: row["count"] for row in rows}

    async def has_unverified_training(self, plan_id, session):
        rows = await self.events.aggregate([
            {"$match": {"plan_id": plan_id, "event_type": PATIENT_REPORT, "schema_version": REPORT_SCHEMA,
                        "execution_status": {"$in": REVIEWABLE_EXECUTION},
                        "clinical_review.status": {"$ne": "verified"}}},
            *snapshot_feedback_type(exercise_only=True),
            {"$limit": 1}, {"$project": {"_id": 1}},
        ], session=session).to_list(length=1)
        return bool(rows)

    async def pending_supplements(self, actor):
        if getattr(actor, "role", None) != "patient":
            raise _error("REHAB_FEEDBACK_PATIENT_REQUIRED", "仅患者本人可查看待补充训练", 403)
        context = await patient_domain_context(self.db)
        patient_id = await context.resolve_self_patient_entity(actor)
        await self.publication._authorize({"patient_id": patient_id}, actor, None, context=context)
        # A pending item must belong to the bound account and a currently visible plan.
        # Filter before projection, independent of publication or feedback list pagination.
        return await self.events.aggregate([
            {"$match": {"patient_id": patient_id, "recorded_by": str(actor.id),
                "event_type": PATIENT_REPORT, "schema_version": REPORT_SCHEMA,
                "performed_at": {"$type": "date"},
                "execution_status": {"$in": ["completed", "partial"]},
                "clinical_review.status": "return_for_supplement"}},
            *_training_review_sources(),
            {"$sort": {"clinical_review.reviewed_at": -1, "_id": -1}},
            {"$limit": 1001},
            {"$project": {"plan_id": 1, "plan.name": {"$ifNull": ["$version.snapshot.name", "$plan.name"]},
                "prescription_item_id": 1,
                "clinical_review.note": 1, "clinical_review.reviewed_at": 1, "created_at": 1}},
        ]).to_list(length=1001)

    async def _canonical_training_pairs(self, context, filter_query, session):
        candidate_ids = await self.events.distinct("patient_id", filter_query, session=session)
        links = self.db[ACCOUNT_LINKS].find({"patient_id": {"$in": candidate_ids}, "status": "verified"},
            {"patient_id": 1, "account_id": 1}, session=session)
        pairs = []
        async for link in links:
            patient_id, account_id = link.get("patient_id"), link.get("account_id")
            if not isinstance(patient_id, str) or not isinstance(account_id, str) or not account_id:
                continue
            try:
                patient_actor = SimpleNamespace(id=account_id, role="patient")
                await context.resolve_self_patient_entity(patient_actor, patient_id)
            except PatientAccessError as failure:
                if is_domain_state_unavailable(failure):
                    raise
                continue
            pairs.append({"patient_id": patient_id, "recorded_by": account_id})
        return pairs

    async def training_review_queue(self, actor, *, skip=0, limit=20):
        if getattr(actor, "role", None) not in {"doctor", "health_manager"}:
            raise _error("REHAB_CLINICIAN_REQUIRED", "需要医护核验权限", 403)
        if skip < 0 or not 1 <= limit <= 100:
            raise _error("REHAB_FEEDBACK_PAGINATION", "分页参数无效", 422)

        async def read(session):
            account = await self.publication._account(str(actor.id), session)
            if not account or account.get("is_active") is not True or account.get("role") != actor.role:
                raise _error("REHAB_ACCOUNT_UNAVAILABLE", "当前账号不可用", 403)
            context = await patient_domain_context(self.db, session=session)
            patients = await context.assigned_scope_ids(str(actor.id), actor.role, extra_query={"is_active": True})
            if not patients:
                return {"items": [], "total": 0}
            query = {
                "patient_id": {"$in": patients}, "event_type": PATIENT_REPORT, "schema_version": REPORT_SCHEMA,
                "execution_status": {"$in": REVIEWABLE_EXECUTION}, "performed_at": {"$type": "date"},
                **PENDING_REVIEW,
            }
            # The work queue contains actionable reviews only. Keep the plan history
            # visible to the whole assigned team, including doctors tracking progress.
            if not _can_review_scheduled_training(actor):
                query["training_slot"] = None
            identity = {"$expr": {"$eq": ["$recorded_by", {"$ifNull": [
                {"$toString": {"$convert": {"input": "$patient_id", "to": "objectId", "onError": None, "onNull": None}}},
                "$patient_id",
            ]}]}}
            if context.is_canonical:
                pairs = await self._canonical_training_pairs(context, query, session)
                if not pairs:
                    return {"items": [], "total": 0}
                identity = {"$or": pairs}
            results = await self.events.aggregate([
                {"$match": query}, {"$match": identity},
                *_training_review_sources(),
                {"$sort": {"performed_at": 1, "_id": 1}},
                {"$facet": {"items": [{"$skip": skip}, {"$limit": limit}, {"$project": {
                    "patient_id": 1, "plan_id": 1, "performed_at": 1,
                    "plan_name": {"$ifNull": ["$version.snapshot.name", {"$ifNull": ["$plan.name", "康复方案"]}]},
                    "item_name": "$version.item.name",
                }}], "count": [{"$count": "total"}]}},
            ], session=session).to_list(length=1)
            page = results[0]
            names = {}
            for patient_id in {row["patient_id"] for row in page["items"]}:
                patient = await context.load_patient_doc(patient_id)
                names[patient_id] = patient.get("name") or patient.get("full_name")
            return {"items": [{
                "id": str(row["_id"]), "patient_id": row["patient_id"], "patient_name": names[row["patient_id"]],
                "plan_id": row["plan_id"], "plan_name": row["plan_name"], "item_name": row.get("item_name"),
                "performed_at": _utc(row["performed_at"]),
            } for row in page["items"]], "total": page["count"][0]["total"] if page["count"] else 0}

        return await run_rehab_transaction(self.db, read)

    async def list(self, plan_id, actor, *, version_id=None, prescription_item_id=None,
                   feedback_id=None, review_status=None, skip=0, limit=20,
                   journal=False, day=None, category=None):
        plan = await self._plan(plan_id)
        # 域分派一次读取：发布域授权与反馈身份锚点复用同一上下文。
        context = await patient_domain_context(self.db)
        await self.publication._authorize(plan, actor, None, write=False, fence=False, context=context)
        if skip < 0 or not 1 <= limit <= 100:
            raise _error("REHAB_FEEDBACK_PAGINATION", "分页参数无效", 422)
        query = await self._identity_query(plan, context=context)
        if version_id:
            if not ObjectId.is_valid(version_id):
                raise _error("REHAB_FEEDBACK_FILTER", "反馈版本筛选无效", 422)
            query["version_id"] = str(ObjectId(version_id))
        if prescription_item_id:
            if not ObjectId.is_valid(prescription_item_id):
                raise _error("REHAB_FEEDBACK_FILTER", "反馈处方筛选无效", 422)
            query["prescription_item_id"] = str(ObjectId(prescription_item_id))
        if feedback_id:
            if not ObjectId.is_valid(feedback_id):
                raise _error("REHAB_FEEDBACK_FILTER", "反馈记录筛选无效", 422)
            query["_id"] = ObjectId(feedback_id)
        review_stages = []
        if review_status:
            if review_status not in {"pending", "return_for_supplement", "verified"}:
                raise _error("REHAB_FEEDBACK_FILTER", "核验状态筛选无效", 422)
            clinician = getattr(actor, "role", None) in {"doctor", "health_manager"}
            if not clinician and review_status != "return_for_supplement":
                raise _error("REHAB_CLINICIAN_REQUIRED", "需要医护核验权限", 403)
            if review_status == "pending":
                query.update(PENDING_REVIEW)
                query["performed_at"] = {"$type": "date"}
                review_stages = _training_review_sources()
            else:
                query["clinical_review.status"] = review_status
                if clinician:
                    review_stages = snapshot_feedback_type(exercise_only=True)
            if clinician:
                query["execution_status"] = {"$in": REVIEWABLE_EXECUTION}
        filters = {}
        if category:
            filters["_feedback_type"] = category
        if day:
            start = datetime.combine(day, datetime.min.time(), tzinfo=SHANGHAI)
            filters["performed_at"] = {"$gte": start, "$lt": start + timedelta(days=1)}
        selection = [{"$match": filters}] if filters else []
        facets = {"items": [*selection, {"$skip": skip}, {"$limit": limit}],
                  "count": [*selection, {"$count": "total"}]}
        facets["overview_days"] = [*selection, {"$match": {"performed_at": {"$type": "date"}}},
            {"$group": {"_id": {"$dateToString": {"date": "$performed_at", "format": "%Y-%m-%d",
                                                     "timezone": "Asia/Shanghai"}}, "count": {"$sum": 1}}},
            {"$sort": {"_id": -1}}, {"$limit": 7}]
        pending = {"$or": [{"$eq": ["$clinical_review.status", "pending"]},
                           {"$eq": [{"$ifNull": ["$clinical_review", None]}, None]},
                           {"$eq": ["$clinical_review", {}]}]}
        facets["overview_reviews"] = [*selection,
            *([] if category or review_stages else snapshot_feedback_type()),
            {"$match": {"_feedback_type": "exercise", "execution_status": {"$in": REVIEWABLE_EXECUTION}}},
            {"$group": {"_id": None,
                "pending": {"$sum": {"$cond": [pending, 1, 0]}},
                "return_for_supplement": {"$sum": {"$cond": [{"$eq": ["$clinical_review.status", "return_for_supplement"]}, 1, 0]}},
                "verified": {"$sum": {"$cond": [{"$eq": ["$clinical_review.status", "verified"]}, 1, 0]}}}}]
        if journal:
            now = datetime.now(SHANGHAI)
            monday = now.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=now.weekday())
            # The weekly overview is for this plan, independent of the selected day/category.
            facets["week"] = [
                {"$match": {"performed_at": {"$gte": monday, "$lte": now}}},
                # Without a type filter only this week's rows require snapshot resolution.
                *([] if category or review_stages else snapshot_feedback_type()),
                {"$group": {"_id": {"$dateToString": {"date": "$performed_at", "format": "%Y-%m-%d",
                                                     "timezone": "Asia/Shanghai"}},
                            "records": {"$sum": 1},
                            "completed": {"$sum": {"$cond": [{"$eq": ["$execution_status", "completed"]}, 1, 0]}},
                            "trained": {"$max": {"$cond": [{"$and": [
                                {"$eq": ["$_feedback_type", "exercise"]},
                                {"$in": ["$execution_status", ["completed", "partial"]]}]}, 1, 0]}}}}
            ]
        rows = await self.events.aggregate([
            {"$match": query}, *review_stages, *(snapshot_feedback_type() if category and not review_stages else []),
            {"$sort": {"performed_at" if journal else "created_at": -1, "_id": -1}},
            {"$facet": facets}
        ]).to_list(length=1)
        page = rows[0] if rows else {"items": [], "count": []}
        # Every returned historical report must still point to its exact frozen
        # publication and item; do not relabel untyped/foreign event history.
        identifiers = [item.get("version_id") for item in page["items"]]
        if any(not isinstance(value, str) or not ObjectId.is_valid(value) for value in identifiers):
            raise _error("REHAB_FEEDBACK_INVALID_HISTORY", "反馈版本引用异常", 503)
        identifiers = set(identifiers)
        versions = await self.db.rehab_plan_versions.find({"_id": {"$in": [ObjectId(value) for value in identifiers]},
            "plan_id": str(plan["_id"]), "patient_id": plan["patient_id"],
            "workflow": "patient_publication", "status": {"$in": ["published", "withdrawn"]}},
            {"items_snapshot.item_id": 1, "items_snapshot.intervention_type": 1}).to_list(length=len(identifiers)) if identifiers else []
        version_items = {str(version["_id"]): {entry.get("item_id") for entry in version.get("items_snapshot", [])
                         if isinstance(entry, dict)} for version in versions}
        for item in page["items"]:
            if item.get("prescription_item_id") not in version_items.get(item["version_id"], set()):
                raise _error("REHAB_FEEDBACK_INVALID_HISTORY", "反馈处方引用异常", 503)
            version = next((row for row in versions if str(row["_id"]) == item["version_id"]), None)
            snapshot_item = next((entry for entry in version.get("items_snapshot", [])
                                  if isinstance(entry, dict) and entry.get("item_id") == item["prescription_item_id"]), None) if version else None
            if not snapshot_item or snapshot_item.get("intervention_type") not in {"diet", "exercise", "medication", "psychology"}:
                raise _error("REHAB_FEEDBACK_INVALID_HISTORY", "反馈处方类型异常", 503)
            item["intervention_type"] = snapshot_item["intervention_type"]
        days = page.get("week", [])
        week = {"records": sum(row["records"] for row in days),
                "completed": sum(row["completed"] for row in days),
                "training_days": sum(row["trained"] for row in days)} if journal else None
        daily = {row["_id"]: row["count"] for row in page.get("overview_days", [])}
        last = date.fromisoformat(max(daily)) if daily else None
        overview = {"days": [{"date": (last - timedelta(days=offset)).isoformat(),
                              "count": daily.get((last - timedelta(days=offset)).isoformat(), 0)}
                             for offset in range(6, -1, -1)] if last else [],
                    "review_counts": {key: (page.get("overview_reviews") or [{}])[0].get(key, 0)
                                      for key in ("pending", "return_for_supplement", "verified")}}
        return PatientFeedbackPage(week=week, overview=overview, items=[_response(item, include_reviews=bool(feedback_id and actor.role == "patient")) for item in page["items"]],
            total=page["count"][0]["total"] if page["count"] else 0, skip=skip, limit=limit)

    async def _claim_media(self, plan, event_id, media_ids, session):
        attachments = []
        for media_id in media_ids:
            row = await self.db.patient_feedback_media.find_one(
                {"_id": media_id, "plan_id": str(plan["_id"]), "patient_id": plan["patient_id"]}, session=session)
            if not row:
                raise _error("REHAB_FEEDBACK_MEDIA_MISSING", "图片或视频还没有保存，请重新上传", 422)
            bound = row.get("bound_event_id")
            if bound not in (None, event_id):
                raise _error("REHAB_FEEDBACK_MEDIA_USED", "该图片或视频已经用于另一条反馈", 409)
            if bound is None:
                updated = await self.db.patient_feedback_media.update_one(
                    {"_id": media_id, "bound_event_id": None},
                    {"$set": {"bound_event_id": event_id}}, session=session)
                if updated.matched_count != 1:
                    raise _error("REHAB_FEEDBACK_MEDIA_USED", "该图片或视频已经用于另一条反馈", 409)
            attachments.append({"id": media_id, "content_type": row["content_type"], "name": row.get("name") or "附件"})
        return attachments

    async def save_media(self, plan_id, actor, content: bytes, content_type: str, filename: str):
        if getattr(actor, "role", None) != "patient":
            raise _error("REHAB_FEEDBACK_PATIENT_REQUIRED", "仅患者本人可以上传任务检查附件", 403)
        plan = await self._plan(plan_id)
        await self.publication._authorize(plan, actor, None, write=False, fence=False)
        self.publication.require_open_for_completion(plan)
        content_type = (content_type or "").split(";", 1)[0].strip().lower()
        suffix = MEDIA_TYPES.get(content_type)
        limit = 8 * 1024 * 1024 if content_type.startswith("image/") else 20 * 1024 * 1024
        if suffix is None or not content or len(content) > limit:
            raise _error("REHAB_FEEDBACK_MEDIA_INVALID", "请上传 8MB 以内的 JPG、PNG、WebP，或 20MB 以内的 MP4、WebM", 422)
        media_id = uuid.uuid4().hex
        MEDIA_DIR.mkdir(parents=True, exist_ok=True)
        file_path = MEDIA_DIR / f"{media_id}{suffix}"
        file_path.write_bytes(content)
        name = (filename or "附件")[:80]
        await self.db.patient_feedback_media.insert_one({
            "_id": media_id, "plan_id": str(plan["_id"]), "patient_id": plan["patient_id"],
            "content_type": content_type, "name": name, "suffix": suffix, "size": len(content),
            "bound_event_id": None, "created_at": datetime.now(timezone.utc)})
        if content_type.startswith("video/"):
            await PoseAnalysisService(self.db).enqueue_media_analysis(
                media_id=media_id,
                plan_id=str(plan["_id"]),
                patient_id=plan["patient_id"],
                file_path=str(file_path),
                content_type=content_type,
            )
        return {"id": media_id, "content_type": content_type, "name": name}

    async def open_media(self, plan_id, media_id, actor):
        plan = await self._plan(plan_id)
        await self.publication._authorize(plan, actor, None, write=False, fence=False)
        if not isinstance(media_id, str) or len(media_id) != 32:
            raise _error("REHAB_FEEDBACK_MEDIA_MISSING", "附件不存在", 404)
        row = await self.db.patient_feedback_media.find_one(
            {"_id": media_id, "plan_id": str(plan["_id"]), "patient_id": plan["patient_id"]})
        if not row:
            raise _error("REHAB_FEEDBACK_MEDIA_MISSING", "附件不存在", 404)
        if getattr(actor, "role", None) != "patient" and not row.get("bound_event_id"):
            raise _error("REHAB_FEEDBACK_MEDIA_MISSING", "附件不存在", 404)
        path = MEDIA_DIR / f"{media_id}{row.get('suffix') or ''}"
        if not path.is_file():
            raise _error("REHAB_FEEDBACK_MEDIA_MISSING", "附件文件不存在", 404)
        return path, row["content_type"]

    async def _ensure_pose_binding(self, feedback: PatientFeedbackResponse, video_ids: list[str]) -> bool:
        """The committed, authorized feedback is the durable source for any retry."""
        try:
            version = await self.db.rehab_plan_versions.find_one(
                {"_id": ObjectId(feedback.version_id), "plan_id": feedback.plan_id},
                {"items_snapshot": 1, "patient_id": 1})
            item = next((row for row in (version or {}).get("items_snapshot", [])
                         if isinstance(row, dict) and row.get("item_id") == feedback.prescription_item_id
                         and row.get("intervention_type") == "exercise"), None)
            if not item or not version.get("patient_id"):
                return False
            return await PoseAnalysisService(self.db).bind_feedback_context(
                media_ids=video_ids, feedback_id=feedback.id, plan_id=feedback.plan_id,
                patient_id=version["patient_id"],
                prescription_item_id=feedback.prescription_item_id,
                exercise_name=str(item.get("name") or ""), body_part=str(item.get("body_part") or ""),
                guidance_video_url=str(item.get("guidance_video_url") or ""))
        except Exception as exc:
            # This optional analysis cannot roll back a committed patient report.
            # Neither the patient text nor local video paths belong in this log.
            logger.warning("Pose binding deferred after feedback commit (%s)", type(exc).__name__)
            return False

    async def _authorized_media_row(self, plan_id: str, media_id: str, actor):
        plan = await self._plan(plan_id)
        await self.publication._authorize(plan, actor, None, write=False, fence=False)
        if not isinstance(media_id, str) or len(media_id) != 32:
            raise _error("REHAB_FEEDBACK_MEDIA_MISSING", "附件不存在", 404)
        row = await self.db.patient_feedback_media.find_one(
            {"_id": media_id, "plan_id": str(plan["_id"]), "patient_id": plan["patient_id"]})
        if not row:
            raise _error("REHAB_FEEDBACK_MEDIA_MISSING", "附件不存在", 404)
        if getattr(actor, "role", None) != "patient" and not row.get("bound_event_id"):
            raise _error("REHAB_FEEDBACK_MEDIA_MISSING", "附件不存在", 404)
        if not str(row.get("content_type", "")).startswith("video/"):
            raise _error("REHAB_POSE_VIDEO_ONLY", "仅支持对训练视频进行骨架姿势分析", 422)
        return plan, row

    async def get_media_pose_analysis(self, plan_id: str, media_id: str, actor):
        plan, row = await self._authorized_media_row(plan_id, media_id, actor)
        pose_service = PoseAnalysisService(self.db)
        analysis = await pose_service.get_by_media_id(str(plan["_id"]), media_id)
        if analysis:
            if analysis.get("patient_id") != plan["patient_id"]:
                raise _error("REHAB_FEEDBACK_MEDIA_MISSING", "附件不存在", 404)
            return analysis
        return await self._enqueue_saved_video(plan, row, pose_service)

    @staticmethod
    async def _enqueue_saved_video(plan, row, pose_service):
        media_id = row["_id"]
        suffix = MEDIA_TYPES.get(row.get("content_type", ""))
        if (len(media_id) != 32 or any(char not in "0123456789abcdef" for char in media_id)
                or suffix not in (".mp4", ".webm") or suffix != row.get("suffix")):
            raise _error("REHAB_FEEDBACK_MEDIA_MISSING", "附件不存在", 404)
        path = MEDIA_DIR / f"{media_id}{suffix}"
        if not path.is_file():
            raise _error("REHAB_FEEDBACK_MEDIA_MISSING", "附件文件不存在", 404)
        return await pose_service.enqueue_media_analysis(
            media_id=media_id,
            plan_id=str(plan["_id"]),
            patient_id=plan["patient_id"],
            file_path=str(path),
            content_type=row["content_type"],
        )

    async def reanalyze_media_pose(self, plan_id: str, media_id: str, actor, *,
                                   exercise_name: str | None = None, body_part: str | None = None):
        if getattr(actor, "role", None) not in {"patient", "doctor", "health_manager"}:
            raise _error("REHAB_CLINICIAN_REQUIRED", "无权触发视频姿势分析", 403)
        plan, row = await self._authorized_media_row(plan_id, media_id, actor)
        path = MEDIA_DIR / f"{media_id}{row.get('suffix') or ''}"
        if not path.is_file():
            raise _error("REHAB_FEEDBACK_MEDIA_MISSING", "附件文件不存在", 404)
        return await PoseAnalysisService(self.db).reanalyze_media(
            media_id=media_id,
            plan_id=str(plan["_id"]),
            patient_id=plan["patient_id"],
            file_path=str(path),
            content_type=row["content_type"],
            exercise_name=exercise_name,
            body_part=body_part,
        )

    async def get_feedback_pose_analyses(self, plan_id: str, feedback_id: str, actor):
        plan = await self._plan(plan_id)
        context = await patient_domain_context(self.db)
        await self.publication._authorize(plan, actor, None, write=False, fence=False, context=context)
        if not ObjectId.is_valid(feedback_id):
            raise _error("REHAB_FEEDBACK_NOT_FOUND", "训练反馈不存在", 404)
        query = await self._identity_query(plan, context=context)
        query["_id"] = ObjectId(feedback_id)
        document = await self.events.find_one(query)
        if not document:
            raise _error("REHAB_FEEDBACK_NOT_FOUND", "训练反馈不存在", 404)
        video_events = {}
        for event in [document, *(document.get("supplements") or [])]:
            for item in event.get("attachments") or []:
                if str(item.get("content_type", "")).startswith("video/"):
                    video_events.setdefault(item["id"], event.get("event_id"))
        deduped = list(video_events)
        pose = PoseAnalysisService(self.db)
        items = await pose.list_by_media_ids(str(plan["_id"]), deduped)
        # A committed attachment may outlive the process that was enqueuing it.
        # Only restore jobs for files owned by this exact report or supplement.
        known = {item["media_id"] for item in items}
        for media_id, event_id in video_events.items():
            if media_id in known or not event_id:
                continue
            try:
                row = await self.db.patient_feedback_media.find_one({
                    "_id": media_id, "plan_id": str(plan["_id"]),
                    "patient_id": plan["patient_id"], "bound_event_id": event_id})
                if row:
                    items.append(await self._enqueue_saved_video(plan, row, pose))
            except Exception as exc:
                logger.warning("Pose job recovery deferred (%s)", type(exc).__name__)
        # Recover after an interrupted post-commit binding even without a second submit.
        # Never present an unbound evaluation as belonging to this exercise.
        def matches(item):
            return (item["patient_id"] == plan["patient_id"]
                    and item["feedback_id"] == str(document["_id"])
                    and item["prescription_item_id"] == document["prescription_item_id"])

        unbound = [item["media_id"] for item in items if not matches(item)]
        if unbound:
            await self._ensure_pose_binding(_response(document), unbound)
            items = await pose.list_by_media_ids(str(plan["_id"]), deduped)
        bound = [item for item in items if matches(item)]
        return {"feedback_id": feedback_id, "items": bound,
                **({"pose_binding_pending": True} if len(bound) < len(deduped) else {})}
