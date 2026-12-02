"""Patient-reported intake proposals and explicit clinical review."""
from datetime import datetime, timezone
from typing import Annotated, Literal

from bson import ObjectId
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from . import workspace

COLLECTION = "clinical_patient_intakes"
ReportId = Annotated[str, Field(pattern=r"^[0-9a-fA-F]{24}$")]


class IntakeSubmission(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    expected_revision: int = Field(ge=0, strict=True)
    kidney_type: Literal["non_dialysis", "hemodialysis", "peritoneal_dialysis", "transplant", "unsure"]
    treatment: str = Field(default="", max_length=500)
    access: str = Field(default="", max_length=500)
    concerns: str = Field(min_length=1, max_length=1000)
    goal: str = Field(min_length=1, max_length=1000)
    report_ids: list[ReportId] = Field(default_factory=list, max_length=6)


class IntakeReview(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    expected_revision: int = Field(ge=1, strict=True)
    decision: Literal["approved", "returned"]
    note: str = Field(min_length=1, max_length=1000)


async def _patient_identifier(db, actor, patient_id):
    _, identifier, scope = await workspace._patient_scope(db, actor, patient_id)
    workspace._require_clinical_scope(scope)
    return identifier


def _conflict():
    return HTTPException(409, detail={"code": "INTAKE_CONFLICT", "message": "入组资料状态已变化，请刷新核对。"})


def _public(record):
    if record is None:
        return None
    def public_revision(revision):
        review = revision["review"]
        return {
            "revision": revision["revision"], "proposal": revision["proposal"],
            "submitted_at": revision["submitted_at"],
            "review": {key: review[key] for key in ("decision", "note", "reviewed_at")} if review else None,
        }
    return {
        **public_revision(record), "status": record["status"],
        "history": [public_revision(archived) for archived in record["history"]],
    }


async def get_intake(db, actor, patient_id):
    identifier = await _patient_identifier(db, actor, patient_id)
    return _public(await db[COLLECTION].find_one({"_id": identifier}))


async def submit_intake(db, actor, patient_id, payload: IntakeSubmission):
    if actor.role != "patient":
        raise HTTPException(403, detail={"code": "PATIENT_REQUIRED"})
    identifier = await _patient_identifier(db, actor, patient_id)
    collection = db[COLLECTION]
    current = await collection.find_one({"_id": identifier})
    revision = payload.expected_revision
    if (current is None and revision != 0) or (
        current is not None and (current["revision"] != revision or current["status"] != "returned")
    ):
        raise _conflict()

    proposal = payload.model_dump(exclude={"expected_revision"})
    proposal["report_ids"] = list(dict.fromkeys(report_id.lower() for report_id in payload.report_ids))
    for report_id in proposal["report_ids"]:
        report = await db.clinical_reports.find_one({"_id": ObjectId(report_id), "patient_id": identifier}, {"_id": 1})
        if report is None:
            raise HTTPException(422, detail={"code": "INVALID_INTAKE_REPORT", "message": "请选择本人已提交的报告。"})

    values = {
        "revision": revision + 1, "status": "pending", "proposal": proposal,
        "submitted_at": datetime.now(timezone.utc), "submitted_by": str(actor.id), "review": None,
    }
    if current is None:
        record = {"_id": identifier, **values, "history": []}
        try:
            await collection.insert_one(record)
        except DuplicateKeyError as error:
            raise _conflict() from error
    else:
        archived = {key: current[key] for key in ("revision", "proposal", "submitted_at", "submitted_by", "review")}
        record = await collection.find_one_and_update(
            {"_id": identifier, "revision": revision, "status": "returned"},
            {"$set": values, "$push": {"history": archived}},
            return_document=ReturnDocument.AFTER,
        )
        if record is None:
            raise _conflict()
    return _public(record)


async def review_intake(db, actor, patient_id, payload: IntakeReview):
    if actor.role != "doctor":
        raise HTTPException(403, detail={"code": "DOCTOR_REQUIRED"})
    identifier = await _patient_identifier(db, actor, patient_id)
    review = {
        "decision": payload.decision, "note": payload.note,
        "reviewed_at": datetime.now(timezone.utc), "reviewed_by": str(actor.id),
    }
    record = await db[COLLECTION].find_one_and_update(
        {"_id": identifier, "revision": payload.expected_revision, "status": "pending"},
        {"$set": {"status": payload.decision, "review": review}, "$inc": {"revision": 1}},
        return_document=ReturnDocument.AFTER,
    )
    if record is None:
        raise _conflict()
    return _public(record)
