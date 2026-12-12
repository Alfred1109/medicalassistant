"""Encounter revisions and separately confirmed, patient-wide facts. Never a prescription."""
from datetime import date, datetime, timezone
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.clinical import intake, workspace
from app.core.patient_access import patient_domain_context
from app.core.patient_identity import resolve_unique_account
from app.db.transactions import run_transaction_with_dedup_retry

Detail = Annotated[str, Field(max_length=2000)]


class ChartEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    request_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    revision: int = Field(strict=True, ge=0, le=2147483647)
    visit_date: str = Field(pattern=r"^\d{4}-\d\d-\d\d$")
    source: Literal["interview", "document", "consultation"]
    new_encounter: bool = Field(default=False, strict=True)
    complaint: Detail = Field(min_length=1)
    illness: Detail = ""
    history: Detail = ""
    family: Detail = ""
    allergies: Literal["unknown", "denied", "reported"]
    allergy_detail: Detail = ""
    medication: Detail = ""
    findings: Detail = ""
    diagnosis: Detail = ""
    function: Detail = ""

    @model_validator(mode="after")
    def check(self):
        if date.fromisoformat(self.visit_date) > datetime.now(ZoneInfo("Asia/Shanghai")).date():
            raise ValueError("记录日期不能晚于今天")
        if (self.allergies == "reported") != bool(self.allergy_detail):
            raise ValueError("过敏情况与详情不一致")
        return self


Term = Annotated[str, Field(min_length=1, max_length=100)]


class FactReview(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    request_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    revision: int = Field(strict=True, ge=1)
    fact_version: int = Field(strict=True, ge=0)
    diagnoses: list[Term] = Field(max_length=40)
    allergens: list[Term] = Field(max_length=40)
    prohibited: list[Term] = Field(max_length=40)
    reason: str = Field(min_length=1, max_length=300)
    confirmed: bool = Field(strict=True)

    @model_validator(mode="after")
    def require_confirmation(self):
        if not self.confirmed:
            raise ValueError("需要医生明确确认")
        return self


async def _confirm(db, viewer, pid, current, head, review, session):
    version = review.fact_version + 1
    key = {"patient": pid, "version": version}
    record = {**review.model_dump(exclude={"request_id", "fact_version", "confirmed"}),
              "author": str(viewer["_id"]), "author_name": viewer.get("name") or "负责医生",
              "version": version}
    if current != review.revision or (head or {}).get("fact_version", 0) != review.fact_version:
        old = await db.clinical_fact_versions.find_one({"_id": key}, session=session)
        if old and old["request_id"] == review.request_id and old["record"] == record:
            return {"version": version}
        raise HTTPException(409, "病历或已确认事实已更新，请重新核对")
    await db.clinical_fact_versions.insert_one({
        "_id": key, "patient_id": pid, "request_id": review.request_id, "record": record,
        "at": workspace._now()}, session=session)
    await db.clinical_charts.update_one({"_id": pid}, {"$set": {
        "fact_version": version, "confirmed_facts": record}}, session=session)
    return {"version": version}


async def _timeline(db, pid, session):
    visits = {}
    async for row in db.clinical_chart_versions.find({"patient_id": pid}, {
            "revision": 1, "encounter": 1, "content.visit_date": 1, "content.complaint": 1,
            "author_name": 1}, session=session).sort("revision", -1):
        # Pre-encounter charts were a single stream of revisions.
        encounter = row.get("encounter", 1)
        visit = visits.setdefault(encounter, {"encounter": encounter, "revisions": [],
            "date": row["content"]["visit_date"], "complaint": row["content"]["complaint"][:90],
            "author": row["author_name"]})
        visit["revisions"].append(row["revision"])
    return sorted(visits.values(), key=lambda v: (v["date"], v["encounter"]), reverse=True)


async def _references(db, pid, role, session):
    visibility = ["all", "medical_staff"]
    if role == "doctor":
        visibility.append("doctor_only")
    query = {"patient_id": pid, "record_type": "medical_record", "deleted": {"$ne": True},
             "visibility": {"$in": visibility}, "content": {"$type": "string"}}
    records = await db.health_records.find(query, {"_id": 0, "title": 1, "content": 1},
                                           session=session).sort([("created_at", -1), ("_id", -1)]).to_list(3)
    reported = await db[intake.COLLECTION].find_one({"_id": pid}, {
        "_id": 0, "status": 1, "proposal.concerns": 1, "proposal.goal": 1}, session=session)
    return {"records": records, "intake": reported}


async def chart(db, actor, patient_id, entry=None, *, revision=None, summary=False):
    if actor.role not in ("doctor", "health_manager"):
        raise HTTPException(403, "仅负责医护可访问病历")
    if isinstance(entry, FactReview) and actor.role != "doctor":
        raise HTTPException(403, "仅负责医生可确认临床事实")
    if isinstance(entry, ChartEntry) and entry.source == "consultation" and actor.role != "doctor":
        raise HTTPException(403, "仅医生可记录本人接诊")

    async def transact(session):
        context = await patient_domain_context(db, session=session)
        patient, pid, scope = await workspace._patient_scope(db, actor, patient_id, session=session, context=context)
        workspace._require_clinical_scope(scope)
        if not context.is_canonical and patient.get("is_active") is not True:
            raise HTTPException(404, "患者档案不可用")
        viewer = await resolve_unique_account(db, str(actor.id), session=session)
        if not viewer or viewer.get("role") != actor.role or viewer.get("is_active") is not True:
            raise HTTPException(403, "账号状态已变化")
        head = await db.clinical_charts.find_one({"_id": pid}, session=session)
        current = head["revision"] if head else 0
        if not entry:
            if summary:
                if revision is not None:
                    raise HTTPException(422, "概览仅支持当前病历")
                facts = (head or {}).get("confirmed_facts")
                return {"patient_id": pid, "revision": current,
                        "confirmed_facts": {k: facts[k] for k in (
                            "version", "revision", "author_name", "diagnoses", "allergens", "prohibited"
                        )} if facts else None,
                        "timeline": await _timeline(db, pid, session)}
            version = revision if revision is not None else current
            row = None
            if version:
                row = await db.clinical_chart_versions.find_one(
                    {"_id": {"patient": pid, "revision": version}}, {"_id": 0, "request_id": 0}, session=session)
                if not row:
                    raise HTTPException(404, "病历版本不存在")
                if row["at"].tzinfo is None:
                    row["at"] = row["at"].replace(tzinfo=timezone.utc)
            history = []
            if not revision and head and head.get("fact_version"):
                async for event in db.clinical_fact_versions.find(
                        {"patient_id": pid}, {"record": 1, "at": 1}, session=session).sort("record.version", -1):
                    history.append({**event["record"], "at": event["at"].replace(tzinfo=timezone.utc)})
            return {"patient_id": pid, "revision": current, "record": row, "fact_history": history,
                    "timeline": await _timeline(db, pid, session),
                    "confirmed_facts": (head or {}).get("confirmed_facts") if not revision else None,
                    "references": None if revision else await _references(db, pid, actor.role, session)}

        await workspace._fence_report_access(db, actor, pid, session)
        if isinstance(entry, FactReview):
            return await _confirm(db, viewer, pid, current, head, entry, session)
        key = {"patient": pid, "revision": entry.revision + 1}
        content = entry.model_dump(exclude={"request_id", "revision", "new_encounter"})
        author = str(actor.id)
        receipt = {"patient_id": pid, "revision": entry.revision + 1}
        if current != entry.revision:
            prior = await db.clinical_chart_versions.find_one({"_id": key}, session=session)
            if prior and prior["author"] == author and prior["request_id"] == entry.request_id and prior["content"] == content and prior.get("new_encounter", False) == entry.new_encounter:
                return receipt
            raise HTTPException(409, "病历已有新版本，请重新核对")
        encounter = current + 1 if entry.new_encounter else (head or {}).get("encounter", 1)
        await db.clinical_chart_versions.insert_one({
            "encounter": encounter, "new_encounter": entry.new_encounter,
            "_id": key, **receipt, "request_id": entry.request_id, "author": author,
            "author_name": viewer.get("name") or author, "role": actor.role,
            "at": workspace._now(), "content": content}, session=session)
        await db.clinical_charts.update_one({"_id": pid}, {"$set": {
            "revision": current + 1, "encounter": encounter}}, upsert=True, session=session)
        return receipt

    return await run_transaction_with_dedup_retry(db, transact, error_code="CHART_UNAVAILABLE",
                                                   error_message="病历读写未确认，请重试")
