"""Rule preparation, center sign-off and clinical quality report reconciliation."""
from fastapi import APIRouter, Depends, Query, Response
from fastapi.responses import HTMLResponse

from app.core.auth import get_current_active_user
from app.db.mongodb import get_database
from app.schemas.clinical_quality import (
    CenterAuthorization, GenerateRequest, ReconcileRequest, RuleDraft, SigningRequest,
)
from app.services.clinical_quality_service import ClinicalQualityService


def service(db=Depends(get_database)):
    return ClinicalQualityService(db)


router = APIRouter(prefix="/clinical", tags=["正式质控"])


@router.get("/authorizations")
async def authorizations(project_id: int = Query(gt=0, le=9223372036854775807),
                         actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.authorizations(actor, project_id)


@router.post("/authorizations")
async def authorize(payload: CenterAuthorization, actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.set_authorization(actor, payload)


@router.get("/rules")
async def rules(project_id: int = Query(gt=0, le=9223372036854775807),
                actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.list_rules(actor, project_id)


@router.post("/rules")
async def create_rule(payload: RuleDraft, actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.create_rule(actor, payload)


@router.post("/rules/{rule_id}/sign/{center_id}")
async def sign(rule_id: str, center_id: int, payload: SigningRequest,
               actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.sign(actor, rule_id, center_id, payload.note)


@router.post("/rules/{rule_id}/retire")
async def retire(rule_id: str, payload: SigningRequest,
                 actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.retire(actor, rule_id, payload.note)


@router.get("/reports")
async def reports(project_id: int = Query(gt=0, le=9223372036854775807),
                  skip: int = Query(0, ge=0), limit: int = Query(30, ge=1, le=100),
                  actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.list_reports(actor, project_id, skip, limit)


@router.post("/reports")
async def generate(payload: GenerateRequest, actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.generate(actor, payload)


@router.get("/reports/{report_id}")
async def report(report_id: str, actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.report(actor, report_id)


@router.post("/reports/{report_id}/compare")
async def comparison(report_id: str, payload: ReconcileRequest,
                     actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.compare(actor, report_id, payload)


@router.get("/reports/{report_id}/report.csv")
async def export_report(report_id: str, actor=Depends(get_current_active_user), svc=Depends(service)):
    data = await svc.report(actor, report_id, include_export=True)
    return Response(data, media_type="text/csv; charset=utf-8",
                    headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
                             "Content-Disposition": 'attachment; filename="clinical-quality-report.csv"'})


@router.get("/reports/{report_id}/print")
async def printable_report(report_id: str, actor=Depends(get_current_active_user), svc=Depends(service)):
    html = await svc.report(actor, report_id, include_export=True, printable=True)
    return HTMLResponse(html, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
                                      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"})


@router.post("/reports/{report_id}/notify")
async def notify_findings(report_id: str, payload: SigningRequest,
                          actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.notify_findings(actor, report_id, payload.note)
