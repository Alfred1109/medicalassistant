"""Opt-in isolated exercises, not a substitute for MedVault identity or confirmation."""
from datetime import datetime, timezone
import os

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from app.core.auth import get_current_active_user
from app.core.config import settings
from app.core.patient_access import resolve_self_patient_entity
from app.db.mongodb import get_database
from app.integrations.forms.catalog_router import get_catalog_client
from app.tools.demo_catalog import DemoCatalog
from app.tools.seed_demo import validate_target


async def sandbox(db=Depends(get_database)):
    validate_target(settings.MONGODB_URL.removesuffix("/?directConnection=true"), db.name)
    if not await db.demo_seed_manifest.find_one({
        "_id": "synthetic-demo-v1", "synthetic_only": True, "state": "ready", "journey": True}):
        raise HTTPException(404)
    return db


async def catalog(db=Depends(sandbox)):
    return DemoCatalog(db)


async def owner(response: Response, actor=Depends(get_current_active_user), db=Depends(sandbox)):
    response.headers["Cache-Control"] = "no-store"
    if actor.role != "patient":
        raise HTTPException(403)
    return await resolve_self_patient_entity(db, actor)


class Answer(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    answer: str = Field(min_length=1, max_length=300)


router = APIRouter(prefix="/api/demo/questionnaires")


@router.get("")
async def forms(pid=Depends(owner), db=Depends(sandbox)):
    return [dict(id=str(row["_id"]), title=row["title"], question=row["question"], answer=row["answer"],
                 issued_at=row["issued_at"].replace(tzinfo=timezone.utc))
            async for row in db.demo_questionnaires.find({"patient_id": pid}).sort("issued_at", -1)]


@router.get("/patients/{patient_id}")
async def staff_forms(patient_id: str, response: Response, actor=Depends(get_current_active_user),
                      db=Depends(sandbox)):
    from app.services.rehab_report_service import RehabReportService

    response.headers["Cache-Control"] = "no-store"
    service = RehabReportService(db)
    service._staff(actor)
    pid = await service._patient(patient_id, actor)
    return await forms(pid, db)


@router.post("/{identifier}")
async def answer(identifier: str, payload: Answer, pid=Depends(owner), db=Depends(sandbox)):
    if not ObjectId.is_valid(identifier):
        raise HTTPException(404)
    key = {"_id": ObjectId(identifier), "patient_id": pid}
    result = await db.demo_questionnaires.update_one({**key, "answer": None}, {"$set": {
        "answer": payload.answer, "submitted_at": datetime.now(timezone.utc)}})
    if not result.matched_count and not await db.demo_questionnaires.find_one({**key, "answer": payload.answer}):
        raise HTTPException(409, "任务不可用或已提交")
    return {"submitted": True}


def register(app):
    if (os.getenv("REHAB_LOCAL_DEMO") != "1" or os.getenv("MEDICALASSISTANT_HOST") != "127.0.0.1"
            or not settings.MONGODB_URL.endswith("/?directConnection=true")):
        raise RuntimeError("Simulation requires the local demo launcher")
    validate_target(settings.MONGODB_URL.removesuffix("/?directConnection=true"), settings.MONGODB_DB_NAME)
    app.dependency_overrides[get_catalog_client] = catalog
    app.include_router(router)
