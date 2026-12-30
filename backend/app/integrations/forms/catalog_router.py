"""Administrator-only directory reader; no mutation or frontend actor claims."""
import os
import ssl
from datetime import datetime, timezone
from typing import Literal, Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, Body, Depends, HTTPException, Path, Query, Request, Response

from pydantic import BaseModel, ConfigDict, Field, StrictBool

from app.core.auth import get_current_active_user
from app.db.mongodb import get_database, get_db
from .client import FormPlatformClient, FormPlatformError
from . import catalog_service as service
from .people_import import annotate_links, assign_imported_role, import_project_people, list_imported_people, roster_page, set_imported_care
from .sync_runs import count_runs, list_runs, load_failed_import, record_run, summarize_runs
from . import project_sync

router = APIRouter(prefix="/integrations/forms/catalog", tags=["form-catalog"])
MAX_ID = 9223372036854775807


async def require_catalog_admin(current_user=Depends(get_current_active_user)):
    if current_user.role != "admin":
        raise HTTPException(403, detail={"error": "FORM_CATALOG_ADMIN_REQUIRED",
                                         "message": "源目录仅供管理员核实关联"})
    return current_user


def get_catalog_client():
    try:
        # An isolated catalog must not redirect fill tasks or change cursors.
        keys = ("FORM_CATALOG_BASE_URL", "FORM_CATALOG_CLIENT_ID",
                "FORM_CATALOG_CLIENT_SECRET", "FORM_CATALOG_CERT")
        if any(k in os.environ for k in keys):
            if not all(os.getenv(k) for k in keys):
                raise FormPlatformError("Incomplete catalog configuration")
            url, identity, secret, cert = (os.environ[k] for k in keys)
            client = FormPlatformClient(url, identity, secret, timeout_seconds=10,
                                        verify_tls=ssl.create_default_context(cafile=cert))
        else:
            client = FormPlatformClient.from_settings()
        origin = urlsplit(client.source_origin)
    except (FormPlatformError, OSError, ValueError):
        raise HTTPException(503, detail={"error": "FORM_PLATFORM_NOT_CONFIGURED",
                                         "message": "表单平台目录集成尚未配置"}) from None
    # Administrative patient references require real TLS; never inherit the
    # old pilot transport override or follow a configured HTTP endpoint.
    if (not client._client_id or not client._client_secret
            or origin.scheme != "https" or not origin.hostname or origin.username or origin.password
            or origin.query or origin.fragment or not client._verify_tls):
        raise HTTPException(503, detail={"error": "FORM_PLATFORM_CONFIGURATION_INVALID",
                                         "message": "表单平台目录需要受信任的 HTTPS 配置"})
    return client


def _query(request, response, allowed):
    if any(key not in allowed or len(request.query_params.getlist(key)) != 1 for key in request.query_params):
        raise HTTPException(422, detail={"error": "INVALID_CATALOG_PARAMETERS",
                                         "message": "目录查询含未知或重复参数"})
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"


@router.get("/projects")
async def projects(request: Request, response: Response,
                   limit: int = Query(50, ge=1, le=200),
                   cursor: Optional[str] = Query(None, min_length=1, max_length=2048, pattern=r"^[A-Za-z0-9_-]+={0,2}$"),
                   _=Depends(require_catalog_admin), client=Depends(get_catalog_client)):
    _query(request, response, {"limit", "cursor"})
    return await service.projects(client, limit=limit, cursor=cursor)


@router.get("/projects/{project_id}/centers")
async def centers(request: Request, response: Response, project_id: int = Path(gt=0, le=MAX_ID),
                  limit: int = Query(50, ge=1, le=200),
                  cursor: Optional[str] = Query(None, min_length=1, max_length=2048, pattern=r"^[A-Za-z0-9_-]+={0,2}$"),
                  _=Depends(require_catalog_admin), client=Depends(get_catalog_client)):
    _query(request, response, {"limit", "cursor"})
    return await service.centers(client, project_id, limit=limit, cursor=cursor)


@router.get("/projects/{project_id}/subjects")
async def subjects(request: Request, response: Response, project_id: int = Path(gt=0, le=MAX_ID),
                   center_id: Optional[int] = Query(None, gt=0, le=MAX_ID),
                   status: Literal["all", "screening", "enrolled", "completed", "withdrawn"] = "all",
                   limit: int = Query(50, ge=1, le=200),
                   cursor: Optional[str] = Query(None, min_length=1, max_length=2048, pattern=r"^[A-Za-z0-9_-]+={0,2}$"),
                   _=Depends(require_catalog_admin), client=Depends(get_catalog_client), include_names: bool = False):
    _query(request, response, {"limit", "cursor", "center_id", "status", "include_names"})
    page = await service.subjects(client, project_id, center_id=center_id, status=status, limit=limit, cursor=cursor)
    if include_names and center_id and page["data"]:
        # Restrict names to the authorized source page. Never match on names or codes alone.
        people = await list_imported_people(await get_db(), client.source_origin, project_id)
        names = {(p["subject_id"], p["subject_code"]): p["name"] for p in people
                 if p["source_kind"] == "subject" and p.get("center_id") == center_id}
        for row in page["data"]:
            row["display_name"] = names.get((row["subject_id"], row["code"]))
    return page


@router.get("/projects/{project_id}/forms")
async def forms(request: Request, response: Response, project_id: int = Path(gt=0, le=MAX_ID),
                status: Literal["active", "closed", "all"] = "active",
                limit: int = Query(50, ge=1, le=200),
                cursor: Optional[str] = Query(None, min_length=1, max_length=2048, pattern=r"^[A-Za-z0-9_-]+={0,2}$"),
                _=Depends(require_catalog_admin), client=Depends(get_catalog_client)):
    _query(request, response, {"limit", "cursor", "status"})
    return await service.forms(client, project_id, status=status, limit=limit, cursor=cursor)


@router.get("/projects/{project_id}/centers/{center_id}/subjects/{subject_id}/patient-reference")
async def patient_reference(request: Request, response: Response,
                            project_id: int = Path(gt=0, le=MAX_ID), center_id: int = Path(gt=0, le=MAX_ID),
                            subject_id: int = Path(gt=0, le=MAX_ID),
                            _=Depends(require_catalog_admin), client=Depends(get_catalog_client)):
    _query(request, response, set())
    return await service.patient_reference(client, project_id, center_id, subject_id)


@router.get("/projects/{project_id}/forms/{form_id}/version")
async def form_version(request: Request, response: Response,
                       project_id: int = Path(gt=0, le=MAX_ID), form_id: int = Path(gt=0, le=MAX_ID),
                       version: Optional[int] = Query(None, gt=0, le=MAX_ID),
                       _=Depends(require_catalog_admin), client=Depends(get_catalog_client)):
    _query(request, response, {"version"})
    return await service.form_version(client, project_id, form_id, version=version)


class ImportedRoleRequest(BaseModel):
    project_id: int | None = Field(default=None, gt=0, le=MAX_ID)
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    role: str = Field(pattern=r"^(unassigned|patient|doctor|health_manager)$")
    expected_role: str | None = Field(default=None, pattern=r"^(unassigned|patient|doctor|health_manager)$")
    evidence_reference: str = Field(min_length=1, max_length=256)


class ImportedCareRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    practitioner_id: str = Field(min_length=24, max_length=24)
    assigned: StrictBool
    evidence_reference: str = Field(min_length=1, max_length=256)


@router.post("/projects/{project_id}/people/search")
@router.get("/projects/{project_id}/people")
async def imported_people(request: Request, response: Response, project_id: int = Path(gt=0, le=MAX_ID),
                          skip: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100),
                          search: str = Body("", embed=True, max_length=100),
                          progress: Literal["linked", "pending", "unassigned", "incomplete", ""] = "",
                          kind: Literal["subject", "member", ""] = "",
                          role: Literal["patient", "doctor", "health_manager", "unassigned", ""] = "",
                          center_id: Optional[int] = Query(None, gt=0, le=MAX_ID),
                          order: Literal["name", "kind", "role", "center"] = "name",
                          _=Depends(require_catalog_admin), client=Depends(get_catalog_client),
                          db=Depends(get_database)):
    _query(request, response, {"skip", "limit", "kind", "center_id", "role", "order", "progress"})
    people = await list_imported_people(db, client.source_origin, project_id)
    if not request.query_params and request.method == "GET":
        return {"people": people}
    await annotate_links(db, client.source_origin, project_id, people)
    return roster_page(people, progress=progress, skip=skip, limit=limit, search=search, kind=kind,
                       center_id=center_id, role=role, order=order)


async def _import_and_record(db, client, actor, project_id):
    doc_id, lease, previous = await project_sync.acquire_project_lease(db, client.source_origin, project_id)
    started = datetime.now(timezone.utc)
    try:
        result = await import_project_people(db, client, actor, project_id)
    except HTTPException as exc:
        detail = exc.detail if isinstance(exc.detail, dict) else {}
        await record_run(db, kind="people_import", project_id=project_id, actor_id=str(actor.id),
                         status="failed", started_at=started, error_code=detail.get("code") or "IMPORT_FAILED",
                         message=detail.get("message") or "")
        await project_sync._release_lease(db, doc_id, lease, {
            "status": "failed",
            "last_error_code": detail.get("code") or "IMPORT_FAILED",
            "last_error_message": detail.get("message") or "",
            "consecutive_failures": int(previous.get("consecutive_failures") or 0) + 1,
        })
        raise
    except Exception:
        await project_sync._release_lease(db, doc_id, lease, {
            "status": "failed",
            "last_error_code": "IMPORT_FAILED",
            "last_error_message": "导入失败，请稍后重试。",
            "consecutive_failures": int(previous.get("consecutive_failures") or 0) + 1,
        })
        raise
    run = await record_run(db, kind="people_import", project_id=project_id, actor_id=str(actor.id),
                           status="succeeded", started_at=started, created=result["created"],
                           existing=result["existing"])
    finished = datetime.now(timezone.utc)
    await project_sync._release_lease(db, doc_id, lease, {
        "status": "succeeded",
        "last_success_at": finished,
        "last_people_sync_at": finished,
        "last_people_result": {"created": result["created"], "existing": result["existing"]},
        "last_error_code": None,
        "last_error_message": "",
        "consecutive_failures": 0,
    })
    return {**result, "run": run}


@router.post("/projects/{project_id}/people/import")
async def import_people(request: Request, response: Response, project_id: int = Path(gt=0, le=MAX_ID),
                        actor=Depends(require_catalog_admin), client=Depends(get_catalog_client),
                        db=Depends(get_database)):
    _query(request, response, set())
    return await _import_and_record(db, client, actor, project_id)


class ProjectSyncConfigRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    auto_sync_enabled: StrictBool
    project_name: Optional[str] = Field(default=None, max_length=200)
    interval_seconds: Optional[int] = Field(default=None, ge=30, le=3600)


class ProjectSyncTriggerRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    project_name: Optional[str] = Field(default=None, max_length=200)
    sync_people: StrictBool = True
    sync_forms: StrictBool = True


@router.get("/project-sync")
async def all_project_sync_states(request: Request, response: Response,
                                  _=Depends(require_catalog_admin), client=Depends(get_catalog_client),
                                  db=Depends(get_database)):
    _query(request, response, set())
    return {"projects": await project_sync.list_project_sync_states(db, source_origin=client.source_origin)}


@router.get("/projects/{project_id}/sync")
async def project_sync_state(request: Request, response: Response, project_id: int = Path(gt=0, le=MAX_ID),
                             _=Depends(require_catalog_admin), client=Depends(get_catalog_client),
                             db=Depends(get_database)):
    _query(request, response, set())
    return await project_sync.get_project_sync_state(db, client.source_origin, project_id)


@router.put("/projects/{project_id}/sync")
async def update_project_sync(request: Request, response: Response, payload: ProjectSyncConfigRequest,
                              project_id: int = Path(gt=0, le=MAX_ID),
                              _=Depends(require_catalog_admin), client=Depends(get_catalog_client),
                              db=Depends(get_database)):
    _query(request, response, set())
    return await project_sync.set_project_auto_sync(
        db, client.source_origin, project_id,
        enabled=payload.auto_sync_enabled,
        project_name=payload.project_name,
        interval_seconds=payload.interval_seconds,
    )


@router.post("/projects/{project_id}/sync")
async def trigger_project_sync(request: Request, response: Response,
                               project_id: int = Path(gt=0, le=MAX_ID),
                               payload: Optional[ProjectSyncTriggerRequest] = Body(default=None),
                               actor=Depends(require_catalog_admin), client=Depends(get_catalog_client),
                               db=Depends(get_database)):
    _query(request, response, set())
    body = payload or ProjectSyncTriggerRequest()
    return await project_sync.sync_project_once(
        db, client, actor, project_id,
        project_name=body.project_name,
        sync_people=body.sync_people,
        sync_forms=body.sync_forms,
    )


@router.get("/projects/{project_id}/synced-forms")
async def synced_forms(request: Request, response: Response, project_id: int = Path(gt=0, le=MAX_ID),
                       _=Depends(require_catalog_admin), client=Depends(get_catalog_client),
                       db=Depends(get_database)):
    _query(request, response, set())
    return await project_sync.list_project_forms(db, client.source_origin, project_id)


@router.get("/runs/summary")
async def integration_summary(request: Request, response: Response, _=Depends(require_catalog_admin),
                              db=Depends(get_database)):
    _query(request, response, set())
    return {"projects": await summarize_runs(db)}


@router.get("/runs")
async def integration_runs(request: Request, response: Response,
                           project_id: Optional[int] = Query(None, gt=0, le=MAX_ID),
                           kind: Optional[Literal["people_import", "forms_sync"]] = Query(None),
                           skip: int = Query(0, ge=0),
                           limit: int = Query(50, ge=1, le=200),
                           _=Depends(require_catalog_admin),
                           db=Depends(get_database)):
    _query(request, response, {"project_id", "kind", "skip", "limit"})
    runs = await list_runs(db, limit=limit, skip=skip, project_id=project_id, kind=kind)
    total = await count_runs(db, project_id=project_id, kind=kind)
    return {"runs": runs, "total": total, "skip": skip, "limit": limit}


@router.post("/runs/{run_id}/retry")
async def retry_integration_run(request: Request, response: Response, run_id: str,
                                actor=Depends(require_catalog_admin), client=Depends(get_catalog_client),
                                db=Depends(get_database)):
    _query(request, response, set())
    failed = await load_failed_import(db, run_id)
    if failed.get("kind") == "forms_sync":
        result = await project_sync.sync_project_once(
            db, client, actor, failed["project_id"], sync_people=False, sync_forms=True
        )
        return {"forms": result["forms"], "state": result["state"]}
    return await _import_and_record(db, client, actor, failed["project_id"])


@router.post("/people/{user_id}/role")
async def imported_role(request: Request, response: Response, payload: ImportedRoleRequest, user_id: str,
                        actor=Depends(require_catalog_admin), db=Depends(get_database)):
    _query(request, response, set())
    return await assign_imported_role(db, actor, user_id, payload.role, payload.evidence_reference,
                                      expected_role=payload.expected_role, project_id=payload.project_id)


@router.post("/people/{user_id}/care")
async def imported_care(request: Request, response: Response, payload: ImportedCareRequest, user_id: str,
                        actor=Depends(require_catalog_admin), db=Depends(get_database)):
    _query(request, response, set())
    return await set_imported_care(db, actor, user_id, payload.practitioner_id,
                                   assigned=payload.assigned, evidence_reference=payload.evidence_reference)


class StaffPreview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    account_id: str
    name: str
    role: str
    member_name: str
    member_ref: str
    project_id: int
    revision: str


class StaffAccountRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    member_ref: str = Field(pattern=r"^user:[0-9]{1,20}$")
    email: str | None = Field(default=None, min_length=3, max_length=254)
    expected: StaffPreview | None = None
    evidence_reference: str = Field(default="", max_length=256)


@router.post("/projects/{project_id}/staff-account")
async def link_staff_account(request: Request, response: Response, payload: StaffAccountRequest,
                             project_id: int = Path(gt=0, le=MAX_ID),
                             actor=Depends(require_catalog_admin), client=Depends(get_catalog_client),
                             db=Depends(get_database)):
    from .people_import import staff_account
    _query(request, response, set())
    if payload.expected and not payload.evidence_reference:
        raise HTTPException(422, detail="请填写核实依据")
    return await staff_account(db, client.source_origin, project_id, actor, payload, client=client)
