"""Draft and publish a patient-facing report for one plan and reporting period."""
from datetime import date, datetime, time, timedelta, timezone
from hashlib import sha256
from math import isfinite
from zoneinfo import ZoneInfo

from app.services.rehab_feedback_snapshot import snapshot_feedback_type
from app.services import rehab_outcomes
from app.episodes.scope import evidence_filter
from app.core.patient_access import patient_domain_context, resolve_self_patient_entity
from app.core.patient_identity import identity_candidates
from app.services.device_health_data import SOURCE_AUTOMATED_SIMULATED
from app.services.rehab_publication_service import (
    RehabPublicationService, error, now_utc, public_content, run_rehab_transaction, utc_iso,
)
from app.services.rehab_training_cycle_service import PATIENT_REPORT, REPORT_SCHEMA


SHANGHAI = ZoneInfo("Asia/Shanghai")
STAFF = {"doctor", "health_manager"}
ACTIVE_PLAN = {"published_version_id": {"$type": "string"},
               "status": {"$nin": ["cancelled", "canceled", "archived"]}}
VITALS = {
    "blood_pressure": "血压", "heart_rate": "心率", "blood_oxygen": "血氧",
    "blood_pressure_systolic": "收缩压", "blood_pressure_diastolic": "舒张压",
    "oxygen_saturation": "血氧", "temperature": "体温", "body_temperature": "体温", "weight": "体重",
    "blood_glucose": "血糖", "respiratory_rate": "呼吸频率",
}


def _bounds(start, end):
    return {"$gte": datetime.combine(date.fromisoformat(start), time.min, SHANGHAI).astimezone(timezone.utc),
            "$lt": datetime.combine(date.fromisoformat(end) + timedelta(days=1), time.min, SHANGHAI).astimezone(timezone.utc)}


def _measurement(data):
    def number(value):
        return isinstance(value, (float, int)) and not isinstance(value, bool) and isfinite(value)

    value = data.get("value")
    if number(value):
        formatted = str(value)
    elif isinstance(value, dict) and all(number(value.get(key)) for key in ("systolic", "diastolic")):
        formatted = f"{value['systolic']}/{value['diastolic']}"
    elif isinstance(value, str) and len(value) <= 32 and value.replace(".", "", 1).isdigit():
        formatted = value
    else:
        return None
    return formatted, str(data.get("unit") or "")[:24]


class RehabReportService:
    def __init__(self, db):
        self.db = db
        self.publication = RehabPublicationService(db)
        self.reports = db.rehab_progress_reports

    @staticmethod
    def _staff(actor):
        if actor.role not in STAFF:
            raise error("REHAB_REPORT_STAFF_REQUIRED", "当前角色不能管理康复报告", 403)

    async def _patient(self, patient_id, actor, session=None):
        if actor.role == "patient":
            return await resolve_self_patient_entity(self.db, actor, patient_id, session=session)
        self._staff(actor)
        await self.publication._authorize({"patient_id": patient_id}, actor, session)
        return patient_id

    async def plans(self, patient_id, actor):
        self._staff(actor)
        await self._patient(patient_id, actor)
        rows = await self.db.rehab_plans.find({"patient_id": {"$in": identity_candidates([patient_id])}, **ACTIVE_PLAN},
                {"name": 1}).sort([("_id", -1)]).limit(100).to_list(length=100)
        return {"items": [{"id": str(row["_id"]), "name": row.get("name") or "康复方案"} for row in rows]}

    async def list(self, actor, patient_id, plan_id, skip, limit):
        if actor.role != "patient" and not patient_id:
            raise error("REHAB_REPORT_PATIENT_REQUIRED", "请先选择患者", 422)
        patient_id = await self._patient(patient_id, actor)
        query = {"patient_id": patient_id}
        if plan_id:
            query["plan_id"] = plan_id
        if actor.role == "patient":
            query["status"] = "published"
        rows = await self.reports.find(query).sort([("end_date", -1), ("_id", -1)]).skip(skip).limit(limit + 1).to_list(length=limit + 1)
        return {"items": [self._summary(row) for row in rows[:limit]], "has_more": len(rows) > limit}

    @staticmethod
    def _summary(row):
        return {"id": row["_id"], "kind": row.get("kind", "progress"), **{key: row[key] for key in (
            "plan_id", "start_date", "end_date", "status", "revision")},
            "plan_name": row["snapshot"]["plan_name"],
            "published_at": utc_iso(row["published_at"]) if row.get("published_at") else None}

    def _detail(self, row):
        return {**self._summary(row), "snapshot": row["snapshot"],
                "conclusion": row["conclusion"], "next_steps": row["next_steps"]}

    async def _read(self, report_id, session=None):
        row = await self.reports.find_one({"_id": report_id}, session=session)
        if not row:
            raise error("REHAB_REPORT_NOT_FOUND", "康复报告不存在", 404)
        return row

    async def detail(self, report_id, actor):
        row = await self._read(report_id)
        await self._patient(row["patient_id"], actor)
        if actor.role == "patient" and row["status"] != "published":
            raise error("REHAB_REPORT_NOT_FOUND", "康复报告不存在", 404)
        return self._detail(row)

    async def compose(self, report_id, actor, revision):
        self._staff(actor)

        async def check(session):
            row = await self._read(report_id, session)
            plan = await self.publication._plan(row["plan_id"], session)
            if str(plan["patient_id"]) != row["patient_id"]:
                raise error("REHAB_REPORT_PLAN_MISMATCH", "方案归属已变化", 409)
            patient = await self.publication._authorize(plan, actor, session, write=True)
            if row.get("kind") != "outcome" or row["status"] != "draft" or row["revision"] != revision:
                raise error("REHAB_REPORT_REVISION", "请重新打开效果报告草稿")
            current = await self._snapshot(plan, patient, row["start_date"], row["end_date"], session, "outcome")
            if current != row["snapshot"]:
                raise error("REHAB_REPORT_SOURCE_CHANGED", "资料已变化，请重新取数")
            return current

        snapshot = await run_rehab_transaction(self.db, check)
        suggestion = await rehab_outcomes.compose(snapshot)
        await run_rehab_transaction(self.db, check)
        return suggestion

    async def _snapshot(self, plan, patient, start, end, session, kind="progress"):
        version = await self.publication._published(plan, session)
        content = public_content(version["snapshot"])
        plan_id = str(plan["_id"])
        period = _bounds(start, end)
        patient_scope = {"patient_id": {"$in": identity_candidates([plan["patient_id"]])}}
        reviewed = {**patient_scope, "deleted": {"$ne": True}, "status": "completed",
                    "review.decision": "approved", "review.reviewed_at": period}
        # Legacy reports describe the patient period; retain that contract without
        # claiming that those visits are eligible for plan completion.
        references = None
        if plan.get("episode_id"):
            references = await evidence_filter(self.db, plan, session)
            reviewed["$or"] = references or [{"_id": {"$exists": False}}]
        followup_count = await self.db.followup_records.count_documents(reviewed, session=session)
        questionnaire_count = await self.db.integration_fill_tasks.count_documents(
            {**patient_scope, "status": "confirmed", "confirmed_at": period,
             "confirmation.response_id": {"$exists": True, "$ne": None},
             "source_attention.response_id": None, "source_reconciliation_attention.response_id": None},
            session=session)
        vitals = await self.db.health_data.aggregate([
            {"$match": {**patient_scope, "data_type": "vital_sign", "deleted": {"$ne": True},
                        "recorded_at": period, "data.type": {"$in": list(VITALS)},
                        "metadata.measurement_source": {"$ne": SOURCE_AUTOMATED_SIMULATED},
                        "metadata.simulated": {"$ne": True}}},
            {"$sort": {"recorded_at": -1, "_id": -1}},
            {"$group": {"_id": "$data.type", "latest": {"$first": "$data"},
                        "time": {"$first": "$recorded_at"}, "count": {"$sum": 1}}},
            {"$sort": {"_id": 1}},
        ], session=session).to_list(length=len(VITALS))
        measurements = []
        for row in vitals:
            value = _measurement(row["latest"])
            if value:
                measurements.append({"label": VITALS[row["_id"]], "value": value[0],
                                     "unit": value[1], "count": row["count"], "at": utc_iso(row["time"])})
        events = {**patient_scope, "plan_id": plan_id, "event_type": PATIENT_REPORT,
                  "schema_version": REPORT_SCHEMA, "performed_at": period}
        feedback_count = await self.db.rehab_execution_events.count_documents(events, session=session)
        verified_count = await self.db.rehab_execution_events.count_documents(
            {**events, "clinical_review.status": "verified"}, session=session)
        cycle_count = await self.db.rehab_training_cycles.count_documents(
            {"plan_id": plan_id, "start_date": {"$gte": start}, "end_date": {"$lte": end},
             "status": "accepted"}, session=session)
        extra = {}
        if kind == "outcome":
            extra["comparisons"] = await rehab_outcomes.comparisons(self.db, events, session)
            rows = await self.db.rehab_execution_events.aggregate([
                {"$match": events}, *snapshot_feedback_type(),
                {"$group": {"_id": {"type": "$_feedback_type", "status": "$execution_status",
                    "review": "$clinical_review.status", "has_diet": {"$eq": [{"$type": "$diet_log"}, "object"]}},
                    "count": {"$sum": 1}}}
            ], session=session).to_list(length=None)
            extra.update(diet_count=0, training_count=0, verified_training_count=0, missed_count=0)
            for row in rows:
                key, count = row["_id"], row["count"]
                if key.get("type") == "diet" and key.get("has_diet"):
                    extra["diet_count"] += count
                if key.get("type") == "exercise":
                    if key.get("status") in {"completed", "partial"}:
                        extra["training_count"] += count
                        if key.get("review") == "verified":
                            extra["verified_training_count"] += count
                    elif key.get("status") == "not_done":
                        extra["missed_count"] += count
            context = await patient_domain_context(self.db, session=session)
            diary_owner = (await context.linked_account_id(plan["patient_id"]) if context.is_canonical
                           else str(plan["patient_id"]))
            extra["diary_days"] = len(await self.db["patientmanager.daily_records"].aggregate([
                {"$match": {"user_id": diary_owner, "date": {"$gte": start, "$lt": (date.fromisoformat(end) + timedelta(days=1)).isoformat()}}},
                {"$group": {"_id": {"$substrCP": ["$date", 0, 10]}}}], session=session).to_list(length=366)) if diary_owner else 0
        return {**extra, **({"episode_id": plan["episode_id"], "followup_scope": "plan"} if references is not None else {}),
                "patient_name": str(patient.get("name") or "患者"), "plan_name": content["name"],
                "goal": content["goal"], "publication_id": str(version["_id"]),
                "followup_count": followup_count, "questionnaire_count": questionnaire_count,
                "measurements": measurements, "feedback_count": feedback_count,
                "verified_feedback_count": verified_count, "accepted_cycle_count": cycle_count}

    async def readiness(self, patient_id, actor, payload):
        """Preview the same period and authorization as generation, without persisting a draft."""
        self._staff(actor)

        async def read(session):
            plan = await self.publication._plan(payload.plan_id, session)
            if str(plan["patient_id"]) != patient_id:
                raise error("REHAB_REPORT_PLAN_MISMATCH", "该方案不属于所选患者", 404)
            patient = await self.publication._authorize(plan, actor, session, write=True)
            snapshot = await self._snapshot(plan, patient, payload.start_date.isoformat(),
                                            payload.end_date.isoformat(), session, "outcome")
            return {"comparison_count": len(snapshot["comparisons"]),
                    **{key: snapshot[key] for key in ("training_count", "verified_training_count",
                       "diet_count", "diary_days", "followup_count", "questionnaire_count", "accepted_cycle_count")}}

        return await run_rehab_transaction(self.db, read)

    async def journey(self, patient_id, actor, plan_id):
        from app.services.rehab_feedback_service import RehabFeedbackService
        from app.services.rehab_preparation import has_reviewed_icf
        self._staff(actor)

        async def read(session):
            await self._patient(patient_id, actor, session)
            async def exists(collection, query):
                return bool(await collection.find_one(query, {"_id": 1}, session=session))

            scope = {"patient_id": {"$in": identity_candidates([patient_id])}}
            intake = await self.db.clinical_patient_intakes.find_one(
                {"_id": patient_id}, {"status": 1}, session=session)
            facts = {
                "linked": await exists(self.db.external_patient_links,
                                       {"local_patient_id": patient_id, "status": "verified"}),
                "chart": await exists(self.db.clinical_charts, {"_id": patient_id, "revision": {"$gt": 0}}),
                "intake": (intake or {}).get("status"),
                "icf": await has_reviewed_icf(self.db, patient_id, session=session),
            }
            if not plan_id:
                return facts
            plan = await self.publication._plan(plan_id, session)
            if str(plan["patient_id"]) != patient_id or plan.get("deleted") or plan.get("status") not in (
                    "draft", "active", "completed"):
                raise error("REHAB_REPORT_PLAN_MISMATCH", "该方案不可用", 404)
            await self.publication._authorize(plan, actor, session)
            scoped = {**scope, "plan_id": plan_id}
            facts["initial"] = await exists(self.db.rehab_assessments,
                {**scoped, "assessment_type": "initial", "deleted": {"$ne": True}})
            if not plan.get("published_version_id"):
                return facts
            publication = await self.publication._published(plan, session)
            cycles = self.db.rehab_training_cycles
            complete = plan.get("status") == "completed"
            facts.update(
                published=True, completed=complete,
                exercise=any(row["intervention_type"] == "exercise" for row in publication.get("items_snapshot") or []),
                execution=await exists(self.db.rehab_execution_events, {**scoped, "event_type": PATIENT_REPORT,
                                                                        "schema_version": REPORT_SCHEMA}),
                pending_review=await RehabFeedbackService(self.db).has_unverified_training(plan_id, session),
                open_cycles=await cycles.count_documents({"plan_id": plan_id, "status": {"$ne": "accepted"}}, session=session),
                accepted=await cycles.count_documents({"plan_id": plan_id, "status": "accepted"}, session=session),
                reassessed=bool((plan.get("completion") or {}).get("reassessment")) if complete else
                           bool((await self.publication.reassessment_candidates(plan, session))["items"]),
                outcome=await exists(self.reports, {**scoped, "kind": "outcome", "status": "published",
                                                    "snapshot.publication_id": str(publication["_id"])}),
            )
            return facts

        return await run_rehab_transaction(self.db, read)

    async def generate(self, patient_id, actor, payload):
        self._staff(actor)
        start, end = payload.start_date.isoformat(), payload.end_date.isoformat()
        key = f"{patient_id}:{payload.plan_id}:{start}:{end}"
        report_id = sha256((key if payload.kind == "progress" else key + ":outcome").encode()).hexdigest()

        async def write(session):
            plan = await self.publication._plan(payload.plan_id, session)
            if str(plan["patient_id"]) != patient_id:
                raise error("REHAB_REPORT_PLAN_MISMATCH", "该方案不属于所选患者", 404)
            patient = await self.publication._authorize(plan, actor, session, write=True, fence=True)
            row = await self.reports.find_one({"_id": report_id}, session=session)
            if row and payload.refresh_revision is None:
                return self._detail(row)
            if payload.refresh_revision is not None:
                if not row or row["status"] != "draft" or row["revision"] != payload.refresh_revision:
                    raise error("REHAB_REPORT_REVISION", "报告已变化，请重新打开")
            snapshot = await self._snapshot(plan, patient, start, end, session, payload.kind)
            if row:
                row = await self._update(row, {"snapshot": snapshot}, session)
            else:
                row = {"_id": report_id, "kind": payload.kind, "plan_id": payload.plan_id, "patient_id": patient_id,
                       "start_date": start, "end_date": end, "snapshot": snapshot,
                       "conclusion": "", "next_steps": "", "revision": 1, "status": "draft",
                       "created_by": str(actor.id), "created_at": now_utc(), "updated_at": now_utc()}
                await self.reports.insert_one(row, session=session)
            return self._detail(row)

        return await run_rehab_transaction(self.db, write)

    async def _update(self, row, changes, session):
        values = {**changes, "revision": row["revision"] + 1, "updated_at": now_utc()}
        result = await self.reports.update_one({"_id": row["_id"], "revision": row["revision"], "status": "draft"},
                                               {"$set": values}, session=session)
        if result.matched_count != 1:
            raise error("REHAB_REPORT_REVISION", "报告已变化，请重新打开")
        return {**row, **values}

    async def review(self, report_id, actor, payload, *, publish):
        self._staff(actor)
        if publish and actor.role != "doctor":
            raise error("REHAB_REPORT_DOCTOR_REQUIRED", "请由负责该患者的医生发布报告", 403)
        if publish and (not payload.conclusion or not payload.next_steps):
            raise error("REHAB_REPORT_REVIEW_REQUIRED", "请填写本期结论和后续安排", 422)
        notes = {"conclusion": payload.conclusion, "next_steps": payload.next_steps}

        async def write(session):
            row = await self._read(report_id, session)
            plan = await self.publication._plan(row["plan_id"], session)
            if str(plan["patient_id"]) != row["patient_id"]:
                raise error("REHAB_REPORT_PLAN_MISMATCH", "方案归属已变化", 409)
            patient = await self.publication._authorize(plan, actor, session, write=True, fence=True)
            if (row["status"] == ("published" if publish else "draft")
                    and row["revision"] == payload.expected_revision + 1
                    and all(row[key] == value for key, value in notes.items())
                    and row.get("updated_by") == str(actor.id)):
                return self._detail(row)
            if row["status"] != "draft" or row["revision"] != payload.expected_revision:
                raise error("REHAB_REPORT_REVISION", "报告已变化，请重新打开")
            changes = {**notes, "updated_by": str(actor.id)}
            if publish:
                snapshot = await self._snapshot(plan, patient, row["start_date"], row["end_date"], session, row.get("kind", "progress"))
                if not snapshot.get("comparisons", True):
                    raise error("REPORT_EVIDENCE_MISSING", "缺少可对照记录，不能发布效果报告", 422)
                if snapshot != row["snapshot"]:
                    raise error("REHAB_REPORT_SOURCE_CHANGED", "报告资料已变化，请重新取数并核对后发布")
                changes.update(status="published", published_by=str(actor.id), published_at=now_utc())
            return self._detail(await self._update(row, changes, session))

        return await run_rehab_transaction(self.db, write)
