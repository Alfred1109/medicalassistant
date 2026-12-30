from datetime import datetime

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import PlainTextResponse, Response as BinaryResponse
from pydantic import BaseModel, ConfigDict, Field

from app.core.auth import get_current_active_user
from app.core.patient_access import ensure_self_patient_access
from app.db.mongodb import get_database
from . import chart, content_registry, intake, workspace

router = APIRouter(prefix="/clinical", tags=["clinical-workspace"])


class MaterialRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str
    body: str


class LessonRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=120)
    body: str = Field(default="", max_length=8000)


class CourseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=120)
    summary: str = Field(default="", max_length=500)
    lessons: list[LessonRequest] = Field(min_length=1, max_length=12)


class CourseAssignmentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    course_id: str = Field(min_length=24, max_length=24)
    patient_id: str = Field(min_length=1, max_length=32)


class AssignmentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    material_id: str = Field(min_length=24, max_length=24)
    patient_id: str = Field(min_length=1, max_length=32)


class FeedbackRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    feedback: str = ""


class GuidanceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    guidance: str = Field(min_length=1, max_length=1000)


class FindingRequest(BaseModel):
    expected_version: int = Field(ge=0, strict=True)
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    label: str = Field(min_length=1, max_length=80)
    value: str = Field(min_length=1, max_length=120)
    unit: str = ""


class ShareRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    target_project_id: int = Field(gt=0)
    reason: str = Field(min_length=1, max_length=500)


class CenterGrantRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    target_center_id: int = Field(gt=0)
    purpose: str = Field(min_length=1, max_length=500)
    expires_at: datetime


class IndicatorRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    label: str = Field(min_length=1, max_length=80)
    source_label: str = Field(min_length=1, max_length=80)
    unit: str = ""
    low: float | None = None
    high: float | None = None
    icf_code: str = ""


class VoiceEventRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: str


class ReviewRequest(BaseModel):
    expected_version: int = Field(ge=0, strict=True)
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    accepted: bool
    note: str = Field(min_length=1, max_length=2000)


def _file(response: Response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"


@router.get("/content-register")
async def content_register(response: Response, status: content_registry.ContentStatus | None = None,
                           skip: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=50),
                           actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await content_registry.list_references(db, actor, status=status, skip=skip, limit=limit)


@router.get("/content-register/reviewers")
async def content_reviewers(response: Response, q: str | None = Query(None, max_length=128),
                            actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await content_registry.list_reviewers(db, actor, q)


@router.post("/content-register", status_code=201)
async def create_content_reference(response: Response, payload: content_registry.ContentReference,
                                   actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await content_registry.create_reference(db, actor, payload)


@router.get("/content-register/{content_id}")
async def content_reference(content_id: str, response: Response, actor=Depends(get_current_active_user),
                            db=Depends(get_database)):
    _file(response)
    return await content_registry.view_reference(db, actor, content_id)


@router.put("/content-register/{content_id}")
async def save_content_reference(content_id: str, response: Response, payload: content_registry.SaveReference,
                                 actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await content_registry.save_reference(db, actor, content_id, payload)


@router.post("/content-register/{content_id}/submit")
async def submit_content_reference(content_id: str, response: Response, payload: content_registry.SubmitReference,
                                   actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await content_registry.submit_reference(db, actor, content_id, payload)


@router.post("/content-register/{content_id}/review")
async def review_content_reference(content_id: str, response: Response, payload: content_registry.ReviewReference,
                                   actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await content_registry.review_reference(db, actor, content_id, payload)


@router.post("/content-register/{content_id}/archive")
async def archive_content_reference(content_id: str, response: Response, payload: content_registry.ArchiveReference,
                                    actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await content_registry.archive_reference(db, actor, content_id, payload)


@router.get("/indicators")
async def indicators(response: Response, _=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await workspace.dictionary_status(db)


@router.post("/indicators", status_code=201)
async def add_indicator(payload: IndicatorRequest, response: Response, actor=Depends(get_current_active_user),
                        db=Depends(get_database)):
    _file(response)
    return await workspace.create_indicator(db, actor, label=payload.label, source_label=payload.source_label,
                                           unit=payload.unit, low=payload.low, high=payload.high,
                                           icf_code=payload.icf_code)


@router.post("/indicators/{rule_id}/retire")
async def retire_indicator(rule_id: str, response: Response, actor=Depends(get_current_active_user),
                           db=Depends(get_database)):
    _file(response)
    return await workspace.retire_indicator(db, actor, rule_id)


@router.get("/patients/{patient_id}/indicators")
async def patient_indicators(patient_id: str, response: Response, actor=Depends(get_current_active_user),
                             db=Depends(get_database)):
    _file(response)
    return await workspace.evaluate_indicators(db, actor, patient_id)


@router.get("/patients/{patient_id}/alerts")
async def patient_alerts(patient_id: str, response: Response, skip: int = 0, limit: int = 100,
                         actor=Depends(get_current_active_user), db=Depends(get_database)):
    """患者本人健康预警只读列表（T75 患者端功能面补齐）。

    授权形态：患者角色经共享 self 解析助手（ensure_self_patient_access，
    canonical 下按 verified 账号链接解析临床患者实体 ID）；医护角色沿用
    工作台同一 _patient_for 归属/项目校验；其余角色一律拒绝。只读投影，
    不暴露阈值配置内部字段，也不提供任何写路径。
    """
    _file(response)
    if actor.role == "patient":
        identifier = await ensure_self_patient_access(db, actor, patient_id)
    else:
        await workspace._patient_for(db, actor, patient_id)
        identifier = patient_id
    alerts = []
    cursor = db.health_data_alerts.find({"patient_id": identifier}).sort("recorded_at", -1)
    async for row in cursor.skip(max(skip, 0)).limit(min(max(limit, 1), 500)):
        alerts.append({
            "id": str(row.get("_id")),
            "patient_id": row.get("patient_id"),
            "data_type": row.get("data_type"),
            "value": row.get("value"),
            "vital_type": row.get("vital_type"),
            "test_name": row.get("test_name"),
            "unit": row.get("unit"),
            "alert_level": row.get("alert_level") or "warning",
            "status": row.get("status") or "active",
            "recorded_at": row.get("recorded_at"),
            "created_at": row.get("created_at"),
            "resolved_at": row.get("resolved_at"),
            "resolution_notes": row.get("resolution_notes"),
        })
    return {"alerts": alerts}


@router.get("/patients/{patient_id}/indicators.csv")
async def patient_indicators_csv(patient_id: str, actor=Depends(get_current_active_user), db=Depends(get_database)):
    result = await workspace.evaluate_indicators(db, actor, patient_id)
    return PlainTextResponse(workspace.indicators_csv(result), media_type="text/csv; charset=utf-8",
                             headers={"Cache-Control": "no-store", "Content-Disposition": "attachment; filename=indicators.csv"})


@router.get("/patients/{patient_id}/recorded-plan")
async def recorded_plan(patient_id: str, response: Response, actor=Depends(get_current_active_user),
                        db=Depends(get_database)):
    _file(response)
    return await workspace.recorded_plan_sources(db, actor, patient_id)


@router.get("/patients/{patient_id}/scope")
async def patient_scope(patient_id: str, response: Response, actor=Depends(get_current_active_user),
                        db=Depends(get_database)):
    _file(response)
    return await workspace.scope_status(db, actor, patient_id)


@router.get("/patients/{patient_id}/portrait")
async def patient_portrait(patient_id: str, response: Response, actor=Depends(get_current_active_user),
                           db=Depends(get_database)):
    _file(response)
    return await workspace.portrait(db, actor, patient_id)


def _require_patient_education_mobile(request, actor):
    if getattr(request.state, "identity_transport", None) == "mini_bearer" and actor.role != "patient":
        raise HTTPException(403, detail={"code": "ROLE_NOT_ALLOWED"})


@router.get("/education")
async def education(request: Request, response: Response, patient_id: str | None = None, actor=Depends(get_current_active_user),
                    db=Depends(get_database)):
    # Therapists can browse their own catalog on mobile, never patient assignments.
    if actor.role != "health_manager" or patient_id is not None:
        _require_patient_education_mobile(request, actor)
    _file(response)
    return {"materials": await workspace.list_materials(db, actor, patient_id),
            "courses": await workspace.list_courses(db, actor, patient_id)}


@router.post("/education", status_code=201)
async def create_education(payload: MaterialRequest, response: Response, actor=Depends(get_current_active_user),
                           db=Depends(get_database)):
    _file(response)
    return await workspace.create_material(db, actor, payload.title, payload.body)


@router.post("/education/assignments", status_code=201)
async def create_assignment(payload: AssignmentRequest, response: Response, actor=Depends(get_current_active_user),
                            db=Depends(get_database)):
    _file(response)
    return await workspace.assign_material(db, actor, payload.material_id, payload.patient_id)


@router.post("/education/assignments/{assignment_id}/read")
async def read_assignment(assignment_id: str, payload: FeedbackRequest, response: Response,
                          actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await workspace.acknowledge_material(db, actor, assignment_id, payload.feedback)


@router.post("/education/courses", status_code=201)
async def create_course(payload: CourseRequest, response: Response, actor=Depends(get_current_active_user),
                        db=Depends(get_database)):
    _file(response)
    return await workspace.create_course(db, actor, payload.title, payload.summary,
                                         [lesson.model_dump() for lesson in payload.lessons])


@router.post("/education/courses/{course_id}/lessons/{lesson_id}/media", status_code=201)
async def upload_course_media(course_id: str, lesson_id: str, response: Response, file: UploadFile = File(...),
                              actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await workspace.add_course_media(db, actor, course_id, lesson_id, filename=file.filename or "",
                                            content_type=file.content_type or "", content=await file.read())


@router.post("/education/courses/assignments", status_code=201)
async def create_course_assignment(payload: CourseAssignmentRequest, response: Response,
                                   actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await workspace.assign_course(db, actor, payload.course_id, payload.patient_id)


@router.post("/education/courses/assignments/{assignment_id}/lessons/{lesson_id}/complete")
async def complete_course_lesson(assignment_id: str, lesson_id: str, response: Response,
                                 actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await workspace.complete_course_lesson(db, actor, assignment_id, lesson_id)


@router.get("/education/media/{media_id}")
async def download_course_media(media_id: str, request: Request, actor=Depends(get_current_active_user),
                                db=Depends(get_database)):
    _require_patient_education_mobile(request, actor)
    row = await workspace.course_media_content(db, actor, media_id)
    return BinaryResponse(row["content"], media_type=row["content_type"],
                          headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


@router.post("/education/assignments/{assignment_id}/guidance")
async def assignment_guidance(assignment_id: str, payload: GuidanceRequest, response: Response,
                              actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await workspace.guide_material(db, actor, assignment_id, payload.guidance)


@router.get("/patients/{patient_id}/reports")
async def reports(patient_id: str, response: Response, actor=Depends(get_current_active_user),
                  db=Depends(get_database)):
    _file(response)
    return {"reports": await workspace.list_reports(db, actor, patient_id)}


@router.get("/patients/{patient_id}/intake")
async def patient_intake(patient_id: str, response: Response, actor=Depends(get_current_active_user),
                         db=Depends(get_database)):
    _file(response)
    return await intake.get_intake(db, actor, patient_id)


@router.post("/patients/{patient_id}/intake")
async def submit_patient_intake(patient_id: str, payload: intake.IntakeSubmission, response: Response,
                                actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await intake.submit_intake(db, actor, patient_id, payload)


@router.post("/patients/{patient_id}/intake/review")
async def review_patient_intake(patient_id: str, payload: intake.IntakeReview, response: Response,
                                actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await intake.review_intake(db, actor, patient_id, payload)


@router.post("/patients/{patient_id}/reports", status_code=201)
async def upload_report(patient_id: str, response: Response, report_date: str = Form(...),
                        stated_patient_id: str = Form(...), file: UploadFile = File(...),
                        actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    content = await file.read()
    return await workspace.add_report(db, actor, patient_id, filename=file.filename or "report",
                                      content_type=file.content_type or "", content=content,
                                      report_date=report_date, stated_patient_id=stated_patient_id)


@router.get("/patient-reports")
async def my_reports(response: Response, actor=Depends(get_current_active_user), db=Depends(get_database)):
    patient_id = await ensure_self_patient_access(db, actor)
    return await reports(patient_id, response, actor, db)


@router.post("/patient-reports", status_code=201)
async def upload_my_report(response: Response, report_date: str = Form(...), file: UploadFile = File(...),
                           actor=Depends(get_current_active_user), db=Depends(get_database)):
    patient_id = await ensure_self_patient_access(db, actor)
    _file(response)
    # Native file pickers may send a generic part type. Only accept the supported file signatures.
    content = await file.read(workspace.REPORT_MAX_BYTES + 1)
    if not content or len(content) > workspace.REPORT_MAX_BYTES:
        raise HTTPException(422, detail={"code": "INVALID_FILE_SIZE"})
    if content.startswith(b"%PDF-"):
        content_type = "application/pdf"
    elif content.startswith(b"\xff\xd8\xff"):
        content_type = "image/jpeg"
    elif content.startswith(b"\x89PNG\r\n\x1a\n"):
        content_type = "image/png"
    else:
        raise HTTPException(422, detail={"code": "UNSUPPORTED_FILE"})
    report = await workspace.add_report(db, actor, patient_id, filename=file.filename or "report",
                                       content_type=content_type, content=content, report_date=report_date,
                                       stated_patient_id=patient_id)
    return {"id": report["id"], "review_status": report["review_status"]}


@router.post("/reports/{report_id}/review")
async def report_review(report_id: str, payload: ReviewRequest, response: Response,
                        actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await workspace.review_report(db, actor, report_id, accepted=payload.accepted, note=payload.note, expected_version=payload.expected_version)


@router.post("/reports/{report_id}/findings", status_code=201)
async def report_finding(report_id: str, payload: FindingRequest, response: Response,
                         actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await workspace.add_finding(db, actor, report_id, payload.label, payload.value, payload.unit, expected_version=payload.expected_version)


@router.get("/reports/{report_id}/content")
async def download_report(report_id: str, actor=Depends(get_current_active_user), db=Depends(get_database)):
    row = await workspace.report_content(db, actor, report_id)
    return BinaryResponse(row["content"], media_type=row["content_type"],
                          headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


@router.get("/patients/{patient_id}/voice")
async def voice_notes(patient_id: str, response: Response, actor=Depends(get_current_active_user),
                      db=Depends(get_database)):
    _file(response)
    return await workspace.list_voice(db, actor, patient_id)


@router.post("/patients/{patient_id}/voice-events", status_code=201)
async def voice_event(patient_id: str, payload: VoiceEventRequest, response: Response,
                      actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await workspace.record_voice_event(db, actor, patient_id, payload.kind)


@router.post("/patients/{patient_id}/voice", status_code=201)
async def upload_voice(patient_id: str, response: Response, file: UploadFile = File(...),
                       consent: str = Form(""), browser_transcript: str = Form(""),
                       actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await workspace.add_voice(db, actor, patient_id, content_type=file.content_type or "",
                                     content=await file.read(), consent=consent == "true",
                                     browser_transcript=browser_transcript)


@router.get("/patients/{patient_id}/shares")
async def shares(patient_id: str, response: Response, actor=Depends(get_current_active_user),
                 db=Depends(get_database)):
    _file(response)
    return {"requests": await workspace.list_shares(db, actor, patient_id)}


@router.post("/patients/{patient_id}/shares", status_code=201)
async def create_share(patient_id: str, payload: ShareRequest, response: Response,
                       actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await workspace.request_share(db, actor, patient_id, payload.target_project_id, payload.reason)


@router.post("/shares/{request_id}/withdraw")
async def withdraw(request_id: str, response: Response, actor=Depends(get_current_active_user),
                   db=Depends(get_database)):
    _file(response)
    return await workspace.withdraw_share(db, actor, request_id)


@router.post("/shares/{request_id}/center-grants", status_code=201)
async def create_center_grant(request_id: str, payload: CenterGrantRequest, response: Response,
                              actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await workspace.create_center_grant(
        db, actor, request_id, payload.target_center_id, payload.purpose, payload.expires_at)


@router.post("/center-grants/{grant_id}/revoke")
async def revoke_center_grant(grant_id: str, response: Response, actor=Depends(get_current_active_user),
                              db=Depends(get_database)):
    _file(response)
    return await workspace.revoke_center_grant(db, actor, grant_id)


@router.get("/patients/{patient_id}/plan-generation")
async def plan_generation(patient_id: str, response: Response, actor=Depends(get_current_active_user),
                          db=Depends(get_database)):
    _file(response)
    return await workspace.plan_generation(db, actor, patient_id)


class TranscriptWrite(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(min_length=1, max_length=2000)


@router.post("/voice/{voice_id}/transcript")
async def transcript(voice_id: str, payload: TranscriptWrite, response: Response,
                     actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await workspace.write_transcript(db, actor, voice_id, payload.text)


@router.get("/voice/{voice_id}/content")
async def download_voice(voice_id: str, actor=Depends(get_current_active_user), db=Depends(get_database)):
    row = await workspace.voice_content(db, actor, voice_id)
    return BinaryResponse(row["content"], media_type=row["content_type"],
                          headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


@router.get("/patients/{patient_id}/chart")
async def patient_chart(patient_id: str, response: Response, revision: int | None = Query(None, ge=1, le=2147483647),
                        actor=Depends(get_current_active_user), db=Depends(get_database), summary: bool = False):
    _file(response)
    return await chart.chart(db, actor, patient_id, revision=revision, summary=summary)


@router.put("/patients/{patient_id}/chart")
async def save_patient_chart(patient_id: str, payload: chart.ChartEntry, response: Response,
                             actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await chart.chart(db, actor, patient_id, payload)


@router.put("/patients/{patient_id}/chart/facts")
async def confirm_facts(patient_id: str, payload: chart.FactReview, response: Response,
                        actor=Depends(get_current_active_user), db=Depends(get_database)):
    _file(response)
    return await chart.chart(db, actor, patient_id, payload)
