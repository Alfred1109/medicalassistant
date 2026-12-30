from datetime import date
"""Patient feedback is separate from editing or publishing clinical plans."""
from typing import Literal
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse

from app.core.auth import get_current_active_user
from app.db.mongodb import get_database
from app.schemas.rehab_feedback import (ClinicalFeedbackReview, FeedbackAttachment,
    PatientFeedbackCreate, PatientFeedbackPage, PatientFeedbackResult, PatientFeedbackSupplement,
    PoseAnalysisResponse, PoseReanalyzeRequest)
from app.schemas.rehab_training_cycle import (TrainingCycleAcceptance, TrainingCycleCreate,
    TrainingCycleUpdate)
from app.services.meal_recognition import recognize_meal
from app.services.pose_analysis_service import PoseAnalysisService
from app.services.rehab_feedback_service import RehabFeedbackService
from app.services.rehab_training_cycle_service import RehabTrainingCycleService

router = APIRouter(prefix="/rehabilitation/plans", tags=["康复执行反馈"])


def private(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"


@router.get("/training-review-queue")
async def training_review_queue(response: Response, skip: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100),
                                actor=Depends(get_current_active_user), db=Depends(get_database)):
    result = await RehabFeedbackService(db).training_review_queue(actor, skip=skip, limit=limit)
    private(response)
    return result


@router.post("/{plan_id}/patient-feedback", response_model=PatientFeedbackResult, response_model_exclude_unset=True)
async def submit_patient_feedback(plan_id: str, payload: PatientFeedbackCreate, response: Response,
                                  actor=Depends(get_current_active_user), db=Depends(get_database)):
    result = await RehabFeedbackService(db).submit(plan_id, payload, actor)
    private(response)
    response.status_code = 201 if result.created else 200
    return result


@router.get("/{plan_id}/patient-feedback", response_model=PatientFeedbackPage)
async def list_patient_feedback(plan_id: str, response: Response,
                               version_id: str | None = Query(None, pattern=r"^[0-9a-fA-F]{24}$"),
                               prescription_item_id: str | None = Query(None, pattern=r"^[0-9a-fA-F]{24}$"),
                               feedback_id: str | None = Query(None, pattern=r"^[0-9a-fA-F]{24}$"),
                               review_status: Literal["pending", "return_for_supplement", "verified"] | None = None,
                               journal: bool = False, day: date | None = None,
                               category: Literal["exercise", "diet", "medication", "psychology"] | None = None,
                               skip: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100),
                               actor=Depends(get_current_active_user), db=Depends(get_database)):
    result = await RehabFeedbackService(db).list(plan_id, actor, version_id=version_id,
        prescription_item_id=prescription_item_id, feedback_id=feedback_id, review_status=review_status,
        skip=skip, limit=limit, journal=journal, day=day, category=category)
    private(response)
    return result


@router.post("/{plan_id}/patient-feedback/meal-draft")
async def meal_draft(plan_id: str, response: Response, file: UploadFile = File(...),
                     version_id: str = Form(..., pattern=r"^[0-9a-fA-F]{24}$"),
                     item_id: str = Form(..., pattern=r"^[0-9a-fA-F]{24}$"),
                     correction: str = Form("", max_length=1500),
                     actor=Depends(get_current_active_user), db=Depends(get_database)):
    private(response)
    return await recognize_meal(db, actor, plan_id, version_id, item_id,
                                await file.read(8 * 1024 * 1024 + 1), correction.strip())


@router.post("/{plan_id}/patient-feedback/media", response_model=FeedbackAttachment)
async def upload_feedback_media(plan_id: str, response: Response, file: UploadFile = File(...),
                                actor=Depends(get_current_active_user), db=Depends(get_database)):
    saved = await RehabFeedbackService(db).save_media(
        plan_id, actor, await file.read(), file.content_type or "", file.filename or "附件")
    private(response)
    return saved


@router.get("/{plan_id}/patient-feedback/media/{media_id}")
async def read_feedback_media(plan_id: str, media_id: str,
                              actor=Depends(get_current_active_user), db=Depends(get_database)):
    path, content_type = await RehabFeedbackService(db).open_media(plan_id, media_id, actor)
    result = FileResponse(path, media_type=content_type)
    result.headers["Cache-Control"] = "no-store"
    result.headers["Referrer-Policy"] = "no-referrer"
    return result


@router.get("/{plan_id}/patient-feedback/media/{media_id}/pose-preview")
async def pose_preview(plan_id: str, media_id: str, response: Response,
                       actor=Depends(get_current_active_user), db=Depends(get_database)):
    path, kind = await RehabFeedbackService(db).open_media(plan_id, media_id, actor)
    private(response)
    image = await PoseAnalysisService(db).preview(plan_id, media_id, path) if kind.startswith("video/") else None
    if not image:
        raise HTTPException(status_code=404, detail="暂无骨架画面")
    return {"image": image}


@router.get("/{plan_id}/patient-feedback/media/{media_id}/pose-analysis", response_model=PoseAnalysisResponse)
async def read_feedback_media_pose_analysis(plan_id: str, media_id: str, response: Response,
                                            actor=Depends(get_current_active_user), db=Depends(get_database)):
    result = await RehabFeedbackService(db).get_media_pose_analysis(plan_id, media_id, actor)
    private(response)
    return result


@router.post("/{plan_id}/patient-feedback/media/{media_id}/pose-analysis/reanalyze", response_model=PoseAnalysisResponse)
async def reanalyze_feedback_media_pose(plan_id: str, media_id: str, response: Response,
                                        payload: PoseReanalyzeRequest | None = None,
                                        actor=Depends(get_current_active_user), db=Depends(get_database)):
    result = await RehabFeedbackService(db).reanalyze_media_pose(
        plan_id, media_id, actor,
        exercise_name=payload.exercise_name if payload else None,
        body_part=payload.body_part if payload else None,
    )
    private(response)
    return result


@router.get("/{plan_id}/patient-feedback/{feedback_id}/pose-analyses")
async def read_feedback_pose_analyses(plan_id: str, feedback_id: str, response: Response,
                                      actor=Depends(get_current_active_user), db=Depends(get_database)):
    result = await RehabFeedbackService(db).get_feedback_pose_analyses(plan_id, feedback_id, actor)
    private(response)
    return result


@router.post("/{plan_id}/patient-feedback/{feedback_id}/reviews/{revision}/read")
async def read_patient_review(plan_id: str, feedback_id: str, revision: int, response: Response,
                              actor=Depends(get_current_active_user), db=Depends(get_database)):
    private(response)
    return await RehabFeedbackService(db).read_review(plan_id, feedback_id, revision, actor)


@router.post("/{plan_id}/patient-feedback/{feedback_id}/review")
async def review_patient_feedback(plan_id: str, feedback_id: str, payload: ClinicalFeedbackReview,
                                  response: Response, actor=Depends(get_current_active_user),
                                  db=Depends(get_database)):
    result = await RehabFeedbackService(db).review(plan_id, feedback_id, payload, actor)
    private(response)
    return result


@router.post("/{plan_id}/patient-feedback/{feedback_id}/supplements")
async def supplement_patient_feedback(plan_id: str, feedback_id: str, payload: PatientFeedbackSupplement,
                                      response: Response, actor=Depends(get_current_active_user),
                                      db=Depends(get_database)):
    result = await RehabFeedbackService(db).supplement(plan_id, feedback_id, payload, actor)
    private(response)
    response.status_code = 201 if result["created"] else 200
    return result


@router.get("/{plan_id}/training-cycles")
async def list_training_cycles(plan_id: str, response: Response,
                               skip: int = Query(0, ge=0), limit: int = Query(200, ge=1, le=200),
                               actor=Depends(get_current_active_user), db=Depends(get_database)):
    result = await RehabTrainingCycleService(db).list(plan_id, actor, skip=skip, limit=limit)
    private(response)
    return result


@router.post("/{plan_id}/training-cycles")
async def create_training_cycle(plan_id: str, payload: TrainingCycleCreate, response: Response,
                               actor=Depends(get_current_active_user), db=Depends(get_database)):
    result = await RehabTrainingCycleService(db).create(plan_id, actor, payload)
    private(response)
    response.status_code = 201 if result["created"] else 200
    return result


@router.put("/{plan_id}/training-cycles/{cycle_id}")
async def update_training_cycle(plan_id: str, cycle_id: str, payload: TrainingCycleUpdate,
                                response: Response, actor=Depends(get_current_active_user),
                                db=Depends(get_database)):
    result = await RehabTrainingCycleService(db).update(plan_id, cycle_id, actor, payload)
    private(response)
    return result


@router.post("/{plan_id}/training-cycles/{cycle_id}/acceptance")
async def accept_training_cycle(plan_id: str, cycle_id: str, payload: TrainingCycleAcceptance,
                                response: Response, actor=Depends(get_current_active_user),
                                db=Depends(get_database)):
    result = await RehabTrainingCycleService(db).accept(plan_id, cycle_id, actor, payload)
    private(response)
    return result
