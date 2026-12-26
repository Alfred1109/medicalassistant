"""Patient rehabilitation reports over the existing clinical authorization boundary."""
from fastapi import APIRouter, Depends, Query, Response

from app.api.routers.rehab_publication_router import private
from app.core.auth import get_current_active_user
from app.db.mongodb import get_database
from app.schemas.rehab_report import ReportPeriod, ReportReview
from app.services.rehab_publication_service import error
from app.services.rehab_report_service import RehabReportService
from app.services.rehab_preparation import list_preparation


router = APIRouter(prefix="/rehabilitation/reports", tags=["康复报告"], dependencies=[Depends(private)])


def service(db=Depends(get_database)):
    return RehabReportService(db)


@router.get("/preparation")
async def preparation(skip: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=50),
                      actor=Depends(get_current_active_user), db=Depends(get_database)):
    return await list_preparation(db, actor, skip, limit)


@router.get("")
async def list_reports(patient_id: str | None = None, plan_id: str | None = None,
                       skip: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=50),
                       actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.list(actor, patient_id, plan_id, skip, limit)


@router.get("/patients/{patient_id}/plans")
async def report_plans(patient_id: str, actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.plans(patient_id, actor)


@router.get("/patients/{patient_id}/journey")
async def journey(patient_id: str, plan_id: str | None = None,
                  actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.journey(patient_id, actor, plan_id)


@router.post("/patients/{patient_id}/readiness")
async def readiness(patient_id: str, body: ReportPeriod,
                    actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.readiness(patient_id, actor, body)


@router.post("/patients/{patient_id}")
async def generate(patient_id: str, body: ReportPeriod,
                   actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.generate(patient_id, actor, body)


@router.get("/{report_id}")
async def detail(report_id: str, actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.detail(report_id, actor)


@router.post("/{report_id}/compose")
async def compose(report_id: str, revision: int = Query(ge=1),
                  actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.compose(report_id, actor, revision)


@router.put("/{report_id}/draft")
async def save(report_id: str, body: ReportReview,
               actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.review(report_id, actor, body, publish=False)


@router.post("/{report_id}/publish")
async def publish(report_id: str, body: ReportReview,
                  actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.review(report_id, actor, body, publish=True)


@router.get("/{report_id}/pdf")
async def pdf(report_id: str, actor=Depends(get_current_active_user), svc=Depends(service)):
    from starlette.concurrency import run_in_threadpool
    from app.api.rehab_report_pdf import render_report

    report = await svc.detail(report_id, actor)
    if report["status"] != "published":
        raise error("REHAB_REPORT_PUBLISH_REQUIRED", "报告发布后可下载")
    filename = f"rehab-report-{report['start_date']}-{report['end_date']}.pdf"
    return Response(await run_in_threadpool(render_report, report), media_type="application/pdf",
                    headers={"Content-Disposition": f'attachment; filename="{filename}"',
                             "Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
