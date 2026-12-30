"""
仪表盘数据服务
处理患者仪表盘相关的数据获取与处理逻辑
"""
import json
from app.services.device_health_data import observed_vital_query
from datetime import datetime, timezone
from typing import Dict, List, Any
from motor.motor_asyncio import AsyncIOMotorClient
from types import SimpleNamespace

from app.core.patient_access import resolve_self_patient_entity
from app.services.rehab_publication_service import RehabPublicationService
from app.services.rehab_feedback_service import RehabFeedbackService
from app.integrations.forms import patient_self
from app.directory.records import list_pending_consent_summaries

class DashboardService:
    """仪表盘数据服务类"""

    @staticmethod
    async def get_all_dashboard_data(db: AsyncIOMotorClient, user_id: str) -> Dict[str, Any]:
        """获取用户的所有仪表盘数据"""
        result = {}
        
        # 获取健康指标数据
        health_metrics = await DashboardService.get_health_metrics(db, user_id)
        result["health_metrics"] = health_metrics

        # 获取待办事项
        result["todo_items"] = await DashboardService.get_todo_items(db, user_id)
        
        # 患者康复内容只来自当前本人可见的已发布版本；历史 raw progress 不参与首页。
        result["published_rehab_plans"] = await RehabPublicationService(db).patient_list(
            SimpleNamespace(id=user_id, role="patient"), skip=0, limit=5)
        
        return result
    
    @staticmethod
    async def get_health_metrics(db: AsyncIOMotorClient, user_id: str) -> List[Dict[str, Any]]:
        """Project the patient's recorded vital signs without inventing a status or trend."""
        patient_id = await resolve_self_patient_entity(
            db, SimpleNamespace(id=user_id, role="patient"))
        cursor = db.health_data.find(observed_vital_query(patient_id))
        rows = await cursor.sort("recorded_at", -1).limit(10).to_list(length=10)
        result = []
        for row in rows:
            data = row.get("data") or {}
            meta = row.get("metadata") or {}
            value = data.get("value")
            flags = (row.get("metadata") or {}).get("quality_flags") or []
            if not isinstance(flags, list) or not all(isinstance(flag, str) for flag in flags):
                flags = ["invalid_quality_flags"]
            if isinstance(value, dict):
                # Preserve compound values without attempting clinical interpretation.
                value = json.dumps(value, ensure_ascii=False)
            result.append({"id": str(row["_id"]), "type": data.get("type"),
                           "name": data.get("type"), "value": value,
                           "unit": data.get("unit"), "timestamp": row.get("recorded_at"),
                           "source": row.get("source"),
                           "measurement_source": meta.get("measurement_source"),
                           "synced_at": row.get("created_at") if row.get("source") == "device" else None,
                           "quality_flags": flags})
        return result
    
    @staticmethod
    async def get_todo_items(db: AsyncIOMotorClient, user_id: str) -> List[Dict[str, Any]]:
        """Read the stored items used by existing dashboard clients."""
        rows = await db.todo_items.find({"user_id": user_id}).to_list(length=10)
        for row in rows:
            row["id"] = str(row.pop("_id"))
        return rows

    @staticmethod
    async def get_todo_center(db: AsyncIOMotorClient, actor, *, include_questionnaires: bool = True) -> Dict[str, Any]:
        """Aggregate stored patient actions without creating local TODO copies.

        Each source is isolated so a failed integration does not hide other
        actionable items. Submitted/closed questionnaire tasks are deliberately
        excluded; only assigned or active patient tasks can be acted on.
        """
        items: List[Dict[str, Any]] = []
        source_errors: List[str] = []

        try:
            skip = 0
            while include_questionnaires:
                page = await patient_self.list_tasks(db, actor, skip=skip, limit=100, actionable_only=True)
                rows = page.get("items", [])
                for task in rows:
                    if task.get("status") not in {"assigned", "active"}:
                        continue
                    task_id = task.get("id")
                    if not task_id:
                        continue
                    items.append({
                        "id": f"questionnaire:{task_id}",
                        "type": "questionnaire",
                        "title": task.get("questionnaireTitle") or task.get("visitName") or "患者问卷",
                        "description": "请完成待填写的患者问卷。",
                        "status": "pending",
                        "created_at": task.get("createdAt"),
                        "href": f"/app/patient/questionnaires/{task_id}",
                    })
                skip += len(rows)
                if skip >= page.get("total", 0) or not rows:
                    break
                if skip > 10000:
                    source_errors.append("questionnaires_incomplete")
                    break
        except Exception:
            source_errors.append("questionnaires_unavailable")

        try:
            documents = await list_pending_consent_summaries(db, actor)
            for document in documents:
                if not document.get("id"):
                    continue
                document_id = str(document["id"])
                created_at = document.get("created_at")
                if isinstance(created_at, datetime):
                    utc = created_at.replace(tzinfo=timezone.utc) if created_at.tzinfo is None else created_at.astimezone(timezone.utc)
                    created_at = utc.isoformat().replace("+00:00", "Z")
                items.append({
                    "id": f"consent:{document_id}",
                    "type": "consent",
                    "title": document.get("title") or "知情同意文档",
                    "description": "请查看并处理待签署的知情同意文档。",
                    "status": "pending",
                    "created_at": created_at,
                    "href": f"/app/patient/documents/{document_id}",
                })
        except Exception:
            source_errors.append("consents_unavailable")

        items.sort(key=lambda item: str(item.get("created_at") or ""), reverse=True)
        training_items = []
        try:
            training = await RehabFeedbackService(db).pending_supplements(actor)
            if len(training) > 1000:
                source_errors.append("training_incomplete")
            for row in training[:1000]:
                plan_id, feedback_id = row["plan_id"], str(row["_id"])
                review = row.get("clinical_review") or {}
                created_at = review.get("reviewed_at") or row.get("created_at")
                if isinstance(created_at, datetime):
                    created_at = created_at.replace(tzinfo=created_at.tzinfo or timezone.utc).isoformat()
                training_items.append({
                    "id": f"training-supplement:{feedback_id}", "type": "training_supplement",
                    "title": (row.get("plan") or {}).get("name") or "补交训练视频",
                    "description": review.get("note") or "请根据医护意见补交训练视频和说明。",
                    "status": "pending", "created_at": created_at,
                    "plan_id": plan_id, "feedback_id": feedback_id,
                    "prescription_item_id": row.get("prescription_item_id"),
                    "href": f"/app/rehab-plans/{plan_id}#feedback-{feedback_id}",
                })
        except Exception:
            source_errors.append("training_unavailable")
        return {"items": training_items + items, "source_errors": source_errors}

    @staticmethod
    async def append_routine(db, actor, result):
        """Suggestions for the current account, not scheduled prescription requirements."""
        import os
        from zoneinfo import ZoneInfo
        from app.clinical import intake
        proposal = None
        try:
            pid = await resolve_self_patient_entity(db, actor)
            proposal = await intake.get_intake(db, actor, pid)
            if not proposal or proposal["status"] == "returned":
                result["items"].append(dict(id="intake", type="intake", title="补充入组资料",
                    description="记录目前的情况和康复目标", status="pending", href="/app/patient/clinical?action=intake"))
            if os.getenv("REHAB_DEMO_JOURNEY") == "1":
                from app.tools.demo_runtime import sandbox
                await sandbox(db)
                async for row in db.demo_questionnaires.find({"patient_id": pid, "answer": None}):
                    result["items"].append(dict(id="demo:" + str(row["_id"]), type="questionnaire",
                        title="模拟 · " + row["title"], description=row["question"], status="pending",
                        href="/app/patient/questionnaires"))
        except Exception:
            result["source_errors"].append("intake_unavailable")
        try:
            # A daily log remains available to everyone, but is only a task during active care.
            plans = await RehabPublicationService(db).visible_patient_plans(actor, None)
            if not await db.rehab_plans.find_one({**plans, "status": {"$in": ["active", "draft"]}}, {"_id": 1}):
                try:
                    await DashboardService._waiting_stage(db, plans, proposal, result)
                except Exception:
                    result["source_errors"].append("care_stage_unavailable")
                return
            day = datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat()
            if not await db["patientmanager.daily_records"].find_one(
                    {"user_id": str(actor.id), "date": {"$regex": "^" + day + "(T| |$)"}}, {"_id": 1}):
                result["items"].append(dict(id="diary:" + day, type="diary", title="今日记录",
                    description="记录疼痛、心情和睡眠", status="pending", href="/app/patient/daily-records?action=today"))
        except Exception:
            result["source_errors"].append("diary_unavailable")

    @staticmethod
    async def _waiting_stage(db, visible, proposal, result):
        """Only public milestones for the authenticated patient, never draft details."""
        from app.services.rehab_preparation import has_reviewed_icf

        patient_id = visible["patient_id"]
        latest = await db.rehab_plans.find_one(
            {**visible, "status": "completed"}, {"_id": 1, "published_version_id": 1},
            sort=[("published_at", -1), ("_id", -1)])
        if latest:
            plan_id = str(latest["_id"])
            outcome = await db.rehab_progress_reports.find_one({
                "patient_id": patient_id, "plan_id": plan_id, "kind": "outcome",
                "status": "published", "snapshot.publication_id": latest["published_version_id"],
            }, {"_id": 1}, sort=[("end_date", -1), ("published_at", -1), ("_id", -1)])
            if outcome:
                result["outcome_plan_id"] = plan_id
                result["outcome_report_id"] = str(outcome["_id"])
        elif proposal and proposal["status"] == "pending":
            result["care_stage"] = "intake_review"
        elif proposal and proposal["status"] == "approved":
            reviewed = await has_reviewed_icf(db, patient_id)
            result["care_stage"] = "awaiting_plan" if reviewed else "awaiting_assessment"
