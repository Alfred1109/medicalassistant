"""显式账号绑定管理端点（T64，canonical 患者域波次 6）。

为「无账号临床患者」提供人工核实后的登录账号绑定/解绑工作流：
管理员核实账号与临床患者的真实对应关系后，建立带独立
`explicit_binding` origin 的 verified `patient_account_links` 链接
（reviewer + evidence + 时间审计齐全）；患者以该账号登录后
`resolve_self` 打通自助通路。

权限形态与 system_admin_router 的账号管理一致：仅 admin（管理端点，
操作对象是全局账号关系，非归属范围语义）。仓储语义（互斥、停用状态机、
fail-closed 校验）全部委托 patients/repository，本文件不建立第二套写路径。

注意：本路由尚未挂载到 app.main（挂载属于接线批次，需在 main.py 增加
include_router(prefix="/api")）；端点契约由
tests/test_patient_account_binding_api.py 以独立 FastAPI 应用覆盖。
"""
import logging
from datetime import datetime

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.auth import get_current_active_user
from app.db.mongodb import get_database
from app.patients.repository import ClinicalPatientRepository, PatientDomainError

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/patients/account-bindings", tags=["patient-account-bindings"])


def _private_response(response: Response):
    # 绑定关系属敏感管理数据：禁止缓存/落 Referer。
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"


class AccountBindingCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    patient_id: str = Field(min_length=1, max_length=64)
    account_id: str = Field(min_length=24, max_length=24)
    reviewer: str = Field(min_length=1, max_length=200)
    evidence_reference: str = Field(min_length=1, max_length=1024)

    @field_validator("patient_id")
    @classmethod
    def require_patient_id(cls, value):
        if not value.strip():
            raise ValueError("patient_id is required")
        return value


class AccountBindingAutoLinkRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    reviewer: str = Field(min_length=1, max_length=200)
    evidence_reference: str = Field(default="auto-link-batch", min_length=1, max_length=1024)
    dry_run: bool = True


class AccountBindingDisable(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    reviewer: str = Field(min_length=1, max_length=200)
    evidence_reference: str = Field(min_length=1, max_length=1024)


class AccountBindingResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    patient_id: str
    account_id: str
    status: str
    source: str
    reviewer: str | None = None
    evidence_reference: str | None = None
    bound_at: datetime | None = None
    disabled_at: datetime | None = None
    patient_name: str | None = None
    account_name: str | None = None
    account_email: str | None = None


def _binding_response(document, *, patient_name=None, account_name=None, account_email=None) -> AccountBindingResponse:
    # audit 为创建时的单条审计 dict；停用后为追加式 list（最近一条在末尾）。
    audit = document.get("audit") or {}
    if isinstance(audit, list):
        audit = audit[-1] if audit else {}
    return AccountBindingResponse(
        patient_id=document["patient_id"], account_id=document["account_id"],
        status=document["status"], source=document["source"],
        reviewer=audit.get("reviewer"), evidence_reference=audit.get("evidence_reference"),
        bound_at=document.get("bound_at"), disabled_at=document.get("disabled_at"),
        patient_name=patient_name, account_name=account_name, account_email=account_email)


# PatientDomainError → HTTP：与仓储错误语义一一对应，fail-closed 错误
# （域状态不可用/索引缺失）如实 503，不降级为 500 或静默空响应。
_BINDING_ERROR_STATUS = {
    "PATIENT_REVIEW_REQUIRED": 422,
    "INVALID_PATIENT_REVIEW_REFERENCE": 422,
    "INVALID_PATIENT_ACCOUNT": 422,
    "PATIENT_NOT_FOUND": 404,
    "PATIENT_ACCOUNT_LINK_NOT_FOUND": 404,
    "PATIENT_ACCOUNT_LINK_CONFLICT": 409,
    "PATIENT_DOMAIN_NOT_MIGRATED": 503,
    "PATIENT_DOMAIN_STATE_UNAVAILABLE": 503,
    "PATIENT_DOMAIN_INDEX_MISSING": 503,
    "PATIENT_DOMAIN_INDEX_CHECK_FAILED": 503,
}


def _require_admin(current_user) -> None:
    if getattr(current_user, "role", None) != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="权限不足")


def _map_domain_error(error: PatientDomainError) -> HTTPException:
    code = getattr(error, "code", "PATIENT_DOMAIN_ERROR")
    return HTTPException(status_code=_BINDING_ERROR_STATUS.get(code, 500),
                         detail={"error": code, "message": str(error)})


@router.get("", dependencies=[Depends(_private_response)])
async def list_account_bindings(
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
    status_filter: str | None = Query(default=None, alias="status"),
    current_user=Depends(get_current_active_user),
    db=Depends(get_database),
):
    """只读列表：返回患者账号绑定记录并补充患者姓名与账号信息。"""
    _require_admin(current_user)
    query = {}
    if status_filter in {"verified", "disabled"}:
        query["status"] = status_filter
    col = db.patient_account_links
    cursor = col.find(query).sort("bound_at", -1)
    if hasattr(cursor, "skip"):
        cursor = cursor.skip(skip)
    if hasattr(cursor, "limit"):
        cursor = cursor.limit(limit)
    docs = [doc async for doc in cursor]
    total = await col.count_documents(query) if hasattr(col, "count_documents") else len(docs)

    patient_ids = [d["patient_id"] for d in docs if d.get("patient_id")]
    account_oids = [ObjectId(d["account_id"]) for d in docs if d.get("account_id") and ObjectId.is_valid(d["account_id"])]

    patient_names = {}
    if patient_ids:
        async for p in db.clinical_patients.find({"patient_id": {"$in": patient_ids}}, {"patient_id": 1, "name": 1}):
            patient_names[p["patient_id"]] = p.get("name")
    account_info = {}
    if account_oids:
        async for u in db.users.find({"_id": {"$in": account_oids}}, {"name": 1, "email": 1}):
            account_info[str(u["_id"])] = (u.get("name"), u.get("email"))

    items = []
    for doc in docs:
        a_name, a_email = account_info.get(doc.get("account_id"), (None, None))
        items.append(_binding_response(
            doc,
            patient_name=patient_names.get(doc.get("patient_id")),
            account_name=a_name,
            account_email=a_email,
        ).model_dump())
    return {"items": items, "total": total, "skip": skip, "limit": limit}


@router.get("/options", dependencies=[Depends(_private_response)])
async def account_binding_options(
    current_user=Depends(get_current_active_user),
    db=Depends(get_database),
):
    """供管理端新建绑定弹窗使用的临床患者与患者登录账号下拉选项。"""
    _require_admin(current_user)
    patients = []
    cursor_p = db.clinical_patients.find({}, {"patient_id": 1, "name": 1, "status": 1})
    if hasattr(cursor_p, "limit"):
        cursor_p = cursor_p.limit(200)
    async for p in cursor_p:
        pid = p.get("patient_id") or str(p.get("_id"))
        patients.append({"id": pid, "name": p.get("name") or "未命名患者", "status": p.get("status")})

    accounts = []
    cursor_a = db.users.find({"role": "patient"}, {"name": 1, "email": 1, "is_active": 1})
    if hasattr(cursor_a, "limit"):
        cursor_a = cursor_a.limit(200)
    async for u in cursor_a:
        accounts.append({
            "id": str(u["_id"]),
            "name": u.get("name") or "未命名账号",
            "email": u.get("email") or "",
            "is_active": u.get("is_active", True),
        })
    return {"patients": patients, "accounts": accounts}


@router.post("/auto-link", dependencies=[Depends(_private_response)])
async def auto_link_account_bindings(
    payload: AccountBindingAutoLinkRequest,
    current_user=Depends(get_current_active_user),
    db=Depends(get_database),
):
    """安全批量自动关联：仅关联唯一确定匹配项，重名/冲突/未匹配一律留给人工处理。"""
    _require_admin(current_user)

    existing_patient_ids = set()
    existing_account_ids = set()
    async for link in db.patient_account_links.find({}, {"patient_id": 1, "account_id": 1}):
        if link.get("patient_id"):
            existing_patient_ids.add(link["patient_id"])
        if link.get("account_id"):
            existing_account_ids.add(link["account_id"])

    patients = []
    async for p in db.clinical_patients.find({}):
        pid = p.get("patient_id") or str(p.get("_id"))
        if pid in existing_patient_ids:
            continue
        patients.append({
            "patient_id": pid,
            "name": (p.get("name") or "").strip(),
            "source_patient_id": (p.get("source") or {}).get("patient_id"),
            "source_origin": (p.get("source") or {}).get("origin"),
            "raw": p,
        })

    accounts = []
    async for u in db.users.find({"role": "patient", "is_active": {"$ne": False}}):
        aid = str(u["_id"])
        if aid in existing_account_ids:
            continue
        accounts.append({
            "account_id": aid,
            "name": (u.get("name") or "").strip(),
            "email": u.get("email") or "",
            "source_patient_id": u.get("source_patient_id"),
            "source_origin": u.get("source_origin"),
        })

    # Count names to guarantee strict uniqueness before matching by name.
    p_name_counts: dict[str, int] = {}
    for p in patients:
        if p["name"]:
            p_name_counts[p["name"]] = p_name_counts.get(p["name"], 0) + 1
    a_name_counts: dict[str, int] = {}
    for a in accounts:
        if a["name"]:
            a_name_counts[a["name"]] = a_name_counts.get(a["name"], 0) + 1

    accounts_by_source = {}
    for a in accounts:
        if a["source_patient_id"] is not None:
            key = (a["source_origin"] or "", int(a["source_patient_id"]))
            accounts_by_source.setdefault(key, []).append(a)

    accounts_by_name = {}
    for a in accounts:
        if a["name"]:
            accounts_by_name.setdefault(a["name"], []).append(a)

    used_accounts = set()
    matched = []
    ambiguous = []
    unmatched = []

    for p in patients:
        candidate = None
        reason = ""
        # Rule 1: exact upstream source_patient_id match
        if p["source_patient_id"] is not None:
            s_key = (p["source_origin"] or "", int(p["source_patient_id"]))
            hits = [a for a in accounts_by_source.get(s_key, []) if a["account_id"] not in used_accounts]
            if len(hits) == 1:
                candidate = hits[0]
                reason = "source_id"
            elif len(hits) > 1:
                ambiguous.append({"patient_id": p["patient_id"], "patient_name": p["name"], "reason": "来源 ID 对应多个账号"})
                continue

        # Rule 2: strictly unique name match across both unbound sets
        if candidate is None and p["name"]:
            if p_name_counts.get(p["name"], 0) == 1 and a_name_counts.get(p["name"], 0) == 1:
                hits = [a for a in accounts_by_name.get(p["name"], []) if a["account_id"] not in used_accounts]
                if len(hits) == 1:
                    candidate = hits[0]
                    reason = "unique_name"
            elif p_name_counts.get(p["name"], 0) > 1 or a_name_counts.get(p["name"], 0) > 1:
                ambiguous.append({"patient_id": p["patient_id"], "patient_name": p["name"], "reason": "存在重名，需人工核实"})
                continue

        if candidate is None:
            unmatched.append({"patient_id": p["patient_id"], "patient_name": p["name"] or "未命名患者"})
            continue

        used_accounts.add(candidate["account_id"])
        matched.append({
            "patient_id": p["patient_id"],
            "patient_name": p["name"] or "未命名患者",
            "account_id": candidate["account_id"],
            "account_name": candidate["name"] or "未命名账号",
            "account_email": candidate["email"],
            "match_reason": reason,
        })

    linked = 0
    failed = []
    if not payload.dry_run and matched:
        repo = ClinicalPatientRepository(db)
        for pair in matched:
            try:
                await repo.bind_account(
                    pair["patient_id"],
                    account_id=pair["account_id"],
                    reviewer=payload.reviewer,
                    evidence_reference=f"{payload.evidence_reference}:{pair['match_reason']}",
                )
                linked += 1
            except PatientDomainError as error:
                failed.append({
                    "patient_id": pair["patient_id"],
                    "patient_name": pair["patient_name"],
                    "error": getattr(error, "code", "PATIENT_DOMAIN_ERROR"),
                })

    return {
        "dry_run": payload.dry_run,
        "matched": matched,
        "linked": linked,
        "failed": failed,
        "ambiguous": ambiguous,
        "unmatched_count": len(unmatched),
        "unmatched": unmatched[:50],
    }


@router.post("", status_code=status.HTTP_201_CREATED,
             response_model=AccountBindingResponse,
             dependencies=[Depends(_private_response)])
async def create_account_binding(payload: AccountBindingCreate,
                                 current_user=Depends(get_current_active_user),
                                 db=Depends(get_database)):
    """为临床患者显式绑定登录账号（人工核实后；审计必填）。

    互斥语义：患者或账号已有任意 origin 的链接（含已停用）一律 409，
    不做隐式替换；停用链接为终态文档，重新绑定走人工核实对账流程。
    """
    _require_admin(current_user)
    try:
        link = await ClinicalPatientRepository(db).bind_account(
            payload.patient_id, account_id=payload.account_id,
            reviewer=payload.reviewer, evidence_reference=payload.evidence_reference)
    except PatientDomainError as error:
        raise _map_domain_error(error) from None
    except Exception as e:
        logger.error(f"创建患者账号绑定失败: {e}", exc_info=True)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                            detail={"error": "PATIENT_ACCOUNT_BINDING_FAILED",
                                    "message": "创建患者账号绑定失败"}) from None
    return _binding_response(link)


@router.post("/{patient_id}/disable", response_model=AccountBindingResponse,
             dependencies=[Depends(_private_response)])
async def disable_account_binding(patient_id: str, payload: AccountBindingDisable,
                                  current_user=Depends(get_current_active_user),
                                  db=Depends(get_database)):
    """停用患者的显式账号链接（复用 verified→disabled 状态机；不删除、不复活）。"""
    _require_admin(current_user)
    try:
        link = await ClinicalPatientRepository(db).disable_account_link(
            patient_id, reviewer=payload.reviewer,
            evidence_reference=payload.evidence_reference)
    except PatientDomainError as error:
        raise _map_domain_error(error) from None
    except Exception as e:
        logger.error(f"停用患者账号绑定失败: {e}", exc_info=True)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                            detail={"error": "PATIENT_ACCOUNT_BINDING_FAILED",
                                    "message": "停用患者账号绑定失败"}) from None
    return _binding_response(link)
