"""Patient identity lookup, self-chosen password activation, and upstream archive sync.

Security properties:
- Never stores or logs plaintext ID card numbers (uses HMAC-SHA256 blind lookup hash).
- Never uses the last 6 digits of an ID card number as a password.
- Requires exact name verification against the upstream archive before activation.
- Enforces minimum 8-character self-chosen password and per-identity failure lockout.
"""
import hashlib
import hmac
import re
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Optional

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Response
from jose import jwt
from pydantic import BaseModel, ConfigDict, Field

from app.core.config import settings
from app.core.patient_access import patient_domain_mode
from app.core.permissions import ROLE_PERMISSIONS
from app.db.mongodb import get_database
from app.integrations.forms.client import FormPlatformClient, FormPlatformError
from app.patients.repository import PATIENTS, ClinicalPatientRepository, source_key
from app.patients.schemas import SourcePatientIdentity
from app.services.user_service import UserService

router = APIRouter(prefix="/integrations/forms/patient-identity", tags=["patient-identity"])

_ID_WEIGHTS = (7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2)
_ID_CHECKS = "10X98765432"
_LOCK_MAX_FAILURES = 5
_LOCK_SECONDS = 600
_failed_attempts: dict[str, tuple[int, float]] = {}


def _no_store(response: Response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"


def normalize_id_card(value: str) -> str:
    return (value or "").strip().upper()


def is_valid_id_card(value: str) -> bool:
    normalized = normalize_id_card(value)
    if not re.fullmatch(r"\d{17}[\dX]", normalized):
        return False
    try:
        datetime.strptime(normalized[6:14], "%Y%m%d")
    except ValueError:
        return False
    checksum = sum(int(d) * w for d, w in zip(normalized[:17], _ID_WEIGHTS)) % 11
    return normalized[-1] == _ID_CHECKS[checksum]


def identity_lookup_hash(id_card_no: str) -> str:
    normalized = normalize_id_card(id_card_no)
    secret = settings.SECRET_KEY.get_secret_value() if hasattr(settings.SECRET_KEY, "get_secret_value") else str(settings.SECRET_KEY)
    return hmac.new(secret.encode("utf-8"), f"patient-id:{normalized}".encode("utf-8"), hashlib.sha256).hexdigest()


def _validate_strong_password(password: str, id_card_no: str) -> None:
    if len(password) < 8:
        raise HTTPException(422, detail={"code": "WEAK_PASSWORD", "message": "密码长度至少需要 8 位。"})
    normalized = normalize_id_card(id_card_no)
    if password.strip().upper() in {normalized, normalized[-6:], normalized[-8:]}:
        raise HTTPException(422, detail={"code": "WEAK_PASSWORD", "message": "请勿使用身份证号或其后几位作为密码。"})


def _check_lockout(identity_hash: str) -> None:
    record = _failed_attempts.get(identity_hash)
    if not record:
        return
    count, until = record
    now = time.monotonic()
    if count >= _LOCK_MAX_FAILURES and until > now:
        retry = max(1, int(until - now))
        raise HTTPException(429, detail={"code": "IDENTITY_LOCKED", "message": f"尝试次数过多，请 {retry} 秒后再试。"})
    if until <= now:
        _failed_attempts.pop(identity_hash, None)


def _record_failure(identity_hash: str) -> None:
    now = time.monotonic()
    count, until = _failed_attempts.get(identity_hash, (0, 0.0))
    if until <= now:
        count = 0
    count += 1
    _failed_attempts[identity_hash] = (count, now + _LOCK_SECONDS if count >= _LOCK_MAX_FAILURES else now + 300)


def _clear_failures(identity_hash: str) -> None:
    _failed_attempts.pop(identity_hash, None)


def _get_client() -> FormPlatformClient:
    try:
        return FormPlatformClient.from_settings()
    except (FormPlatformError, OSError, ValueError):
        raise HTTPException(503, detail={"code": "FORM_PLATFORM_NOT_CONFIGURED", "message": "问卷平台集成尚未配置。"}) from None


class IdentityLookupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=100)
    id_card_no: str = Field(min_length=18, max_length=18)


class IdentityActivateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=100)
    id_card_no: str = Field(min_length=18, max_length=18)
    password: str = Field(min_length=8, max_length=128)


class IdentityRegisterRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=100)
    id_card_no: str = Field(min_length=18, max_length=18)
    password: str = Field(min_length=8, max_length=128)
    phone: Optional[str] = Field(default=None, max_length=32)


class IdentityLoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    id_card_no: str = Field(min_length=18, max_length=18)
    password: str = Field(min_length=1, max_length=128)


async def _issue_patient_token(db, user_doc: dict) -> dict:
    """Issue a standard access token for a verified patient account (works even when OIDC is enabled for staff)."""
    now = datetime.utcnow()
    sid = secrets.token_urlsafe(32)
    minutes = int(settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    expires_at = now + timedelta(minutes=minutes)
    entry = {"sid": sid, "created_at": now, "expires_at": expires_at}
    await db.users.update_one(
        {"_id": user_doc["_id"]},
        {"$push": {"refresh_tokens": entry}},
    )
    claims = {
        "sub": str(user_doc["_id"]),
        "sid": sid,
        "token_type": "access",
        "exp": expires_at,
        "email": user_doc["email"],
        "role": "patient",
        "permissions": list(user_doc.get("permissions") or ROLE_PERMISSIONS.get("patient", [])),
    }
    token = jwt.encode(claims, settings.SECRET_KEY, algorithm=settings.ALGORITHM)
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {
            "id": str(user_doc["_id"]),
            "name": user_doc.get("name") or "",
            "role": "patient",
            "email": user_doc["email"],
        },
    }


async def _ensure_clinical_patient(db, *, source_origin: str, source: dict, patient_id: int,
                                   name: str, user_id: str, phone: Optional[str] = None) -> Optional[str]:
    mode = await patient_domain_mode(db)
    if mode != "canonical":
        return None
    identity = SourcePatientIdentity.model_validate({
        "origin": source_origin,
        "system": source.get("system") or "rehab-questionnaire",
        "environment": source.get("environment") or "production",
        "patient_id": patient_id,
    })
    key = source_key(identity)
    existing = await db[PATIENTS].find_one({"source_key": key})
    if existing:
        clinical_id = str(existing["_id"])
    else:
        doc = await ClinicalPatientRepository(db).create_from_source(
            identity, reviewer="patient-self-activation",
            evidence_reference=f"identity-activation:{patient_id}",
            name=name,
        )
        clinical_id = doc["patient_id"]
    await db.users.update_one(
        {"_id": ObjectId(user_id)},
        {"$set": {"clinical_patient_id": clinical_id, **({"phone": phone} if phone else {})}},
    )
    return clinical_id


@router.post("/lookup", dependencies=[Depends(_no_store)])
async def lookup_patient_identity(payload: IdentityLookupRequest, db=Depends(get_database)):
    normalized = normalize_id_card(payload.id_card_no)
    if not is_valid_id_card(normalized):
        raise HTTPException(422, detail={"code": "INVALID_ID_CARD", "message": "身份证号格式无效。"})
    id_hash = identity_lookup_hash(normalized)
    _check_lockout(id_hash)

    local_user = await db.users.find_one({"identity_lookup_hash": id_hash, "role": "patient"})
    if local_user:
        stored_name = (local_user.get("name") or "").strip()
        if stored_name and not hmac.compare_digest(stored_name.encode("utf-8"), payload.name.encode("utf-8")):
            _record_failure(id_hash)
            raise HTTPException(403, detail={"code": "IDENTITY_MISMATCH", "message": "姓名与证件信息不匹配。"})
        _clear_failures(id_hash)
        return {
            "status": "has_account",
            "has_local_account": True,
            "upstream_exists": True,
            "matched": True,
            "name": stored_name or payload.name,
        }

    client = _get_client()
    try:
        result = await client.lookup_patient_by_identity(name=payload.name, id_card_no=normalized)
    except FormPlatformError as exc:
        raise HTTPException(502, detail={"code": "SOURCE_UNAVAILABLE", "message": "暂时无法查询问卷平台档案，请稍后再试。"}) from exc

    if result.get("exists") and not result.get("matched"):
        _record_failure(id_hash)
        raise HTTPException(403, detail={"code": "IDENTITY_MISMATCH", "message": "姓名与问卷平台档案不匹配。"})

    _clear_failures(id_hash)
    if result.get("matched"):
        return {
            "status": "archive_exists",
            "has_local_account": False,
            "upstream_exists": True,
            "matched": True,
            "name": result.get("name") or payload.name,
            "gender": result.get("gender"),
            "birth_date": result.get("birth_date"),
        }
    return {
        "status": "not_found",
        "has_local_account": False,
        "upstream_exists": False,
        "matched": False,
    }


@router.post("/activate", dependencies=[Depends(_no_store)])
async def activate_existing_patient(payload: IdentityActivateRequest, db=Depends(get_database)):
    normalized = normalize_id_card(payload.id_card_no)
    if not is_valid_id_card(normalized):
        raise HTTPException(422, detail={"code": "INVALID_ID_CARD", "message": "身份证号格式无效。"})
    _validate_strong_password(payload.password, normalized)
    id_hash = identity_lookup_hash(normalized)
    _check_lockout(id_hash)

    existing_user = await db.users.find_one({"identity_lookup_hash": id_hash, "role": "patient"})
    if existing_user:
        raise HTTPException(409, detail={"code": "ACCOUNT_EXISTS", "message": "该患者账号已激活，请直接登录。"})

    client = _get_client()
    try:
        result = await client.lookup_patient_by_identity(name=payload.name, id_card_no=normalized)
    except FormPlatformError as exc:
        raise HTTPException(502, detail={"code": "SOURCE_UNAVAILABLE", "message": "暂时无法核验问卷平台档案，请稍后再试。"}) from exc

    if not result.get("matched"):
        _record_failure(id_hash)
        raise HTTPException(403, detail={"code": "IDENTITY_MISMATCH", "message": "未找到匹配的问卷平台档案，或姓名不一致。"})

    _clear_failures(id_hash)
    user_service = UserService(db)
    now = datetime.now(timezone.utc)
    user_id = ObjectId()
    synthetic_email = f"patient-{id_hash[:16]}@local.rehabman.invalid"
    doc = {
        "_id": user_id,
        "email": synthetic_email,
        "name": result.get("name") or payload.name,
        "role": "patient",
        "hashed_password": user_service._get_password_hash(payload.password),
        "is_active": True,
        "permissions": list(ROLE_PERMISSIONS.get("patient", [])),
        "identity_lookup_hash": id_hash,
        "identity_verified_at": now,
        "source_patient_id": result.get("patient_id"),
        "source_patient_archive_id": result.get("patient_archive_id"),
        "source_origin": client.source_origin,
        "phone": result.get("phone"),
        "created_at": now,
        "updated_at": now,
    }
    await db.users.insert_one(doc)
    await _ensure_clinical_patient(
        db, source_origin=client.source_origin, source=result.get("source") or {},
        patient_id=int(result["patient_id"]), name=doc["name"], user_id=str(user_id),
        phone=result.get("phone"),
    )
    return await _issue_patient_token(db, doc)


@router.post("/register", status_code=201, dependencies=[Depends(_no_store)])
async def register_and_sync_patient(payload: IdentityRegisterRequest, db=Depends(get_database)):
    normalized = normalize_id_card(payload.id_card_no)
    if not is_valid_id_card(normalized):
        raise HTTPException(422, detail={"code": "INVALID_ID_CARD", "message": "身份证号格式无效。"})
    _validate_strong_password(payload.password, normalized)
    id_hash = identity_lookup_hash(normalized)
    _check_lockout(id_hash)

    existing_user = await db.users.find_one({"identity_lookup_hash": id_hash, "role": "patient"})
    if existing_user:
        raise HTTPException(409, detail={"code": "ACCOUNT_EXISTS", "message": "该患者账号已存在，请直接登录。"})

    client = _get_client()
    try:
        result = await client.create_patient_archive(
            name=payload.name, id_card_no=normalized, phone=payload.phone,
        )
    except FormPlatformError as exc:
        if exc.status_code == 409:
            _record_failure(id_hash)
            raise HTTPException(409, detail={"code": "IDENTITY_CONFLICT", "message": "该证件号已在问卷平台建档且姓名不一致。"}) from exc
        raise HTTPException(502, detail={"code": "SOURCE_UNAVAILABLE", "message": "同步创建问卷平台档案失败，请稍后再试。"}) from exc

    _clear_failures(id_hash)
    user_service = UserService(db)
    now = datetime.now(timezone.utc)
    user_id = ObjectId()
    synthetic_email = f"patient-{id_hash[:16]}@local.rehabman.invalid"
    doc = {
        "_id": user_id,
        "email": synthetic_email,
        "name": result.get("name") or payload.name,
        "role": "patient",
        "hashed_password": user_service._get_password_hash(payload.password),
        "is_active": True,
        "permissions": list(ROLE_PERMISSIONS.get("patient", [])),
        "identity_lookup_hash": id_hash,
        "identity_verified_at": now,
        "source_patient_id": result.get("patient_id"),
        "source_patient_archive_id": result.get("patient_archive_id"),
        "source_origin": client.source_origin,
        "phone": payload.phone,
        "created_at": now,
        "updated_at": now,
    }
    await db.users.insert_one(doc)
    await _ensure_clinical_patient(
        db, source_origin=client.source_origin, source=result.get("source") or {},
        patient_id=int(result["patient_id"]), name=doc["name"], user_id=str(user_id),
        phone=payload.phone,
    )
    session = await _issue_patient_token(db, doc)
    return {**session, "upstream_created": bool(result.get("created"))}


@router.post("/login", dependencies=[Depends(_no_store)])
async def login_patient_by_identity(payload: IdentityLoginRequest, db=Depends(get_database)):
    normalized = normalize_id_card(payload.id_card_no)
    if not is_valid_id_card(normalized):
        raise HTTPException(422, detail={"code": "INVALID_ID_CARD", "message": "身份证号格式无效。"})
    id_hash = identity_lookup_hash(normalized)
    _check_lockout(id_hash)

    user_doc = await db.users.find_one({"identity_lookup_hash": id_hash, "role": "patient"})
    user_service = UserService(db)
    if not user_doc or not user_doc.get("is_active", True) or not user_service._verify_password(
        payload.password, user_doc.get("hashed_password") or ""
    ):
        _record_failure(id_hash)
        raise HTTPException(401, detail={"code": "INVALID_CREDENTIALS", "message": "身份证号或密码不正确。"})

    _clear_failures(id_hash)
    return await _issue_patient_token(db, user_doc)
