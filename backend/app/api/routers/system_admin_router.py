from fastapi import APIRouter, Depends, HTTPException, Response, status, Query
from typing import Literal, Annotated, List, Optional
from pydantic import BaseModel, ConfigDict, Field, model_validator
from app.schemas.user import (
    UserResponse, DoctorCreate, PatientCreate, HealthManagerCreate,
)
from app.core.auth import get_current_user
from app.core.exceptions import AppBaseException
from app.core.patient_identity import load_identity_groups
from app.patients.legacy import LegacyPatientIdentityError
from app.services.user_service import UserService
from motor.motor_asyncio import AsyncIOMotorDatabase
from app.api.dependencies import get_database
from app.db.crud_services import PatientCRUD
from app.models.user import Patient
from app.directory.appearance import PlatformWrite, save_platform_appearance
from app.directory.records import (
    create_tag, delete_tag, list_tags, set_account_active, set_organization_active, set_patient_tags,
)
from bson import ObjectId
import logging
import re
from datetime import datetime

logger = logging.getLogger(__name__)

router = APIRouter()

# 系统管理员功能路由
# 角色守卫与 user_router 的管理员判断保持一致（current_user.role != "admin" -> 403）。
# 用户读/写能力复用 user_service 既有实现，不在本路由建立第二套写路径。

async def _require_admin(current_user: UserResponse) -> None:
    if current_user.role != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="权限不足")


def _created_at_date(doc: dict) -> str:
    created = doc.get("created_at")
    if isinstance(created, datetime):
        return created.strftime("%Y-%m-%d")
    return ""


# 医生管理
@router.get("/doctors", response_model=List[dict])
async def get_doctors(
    doctor_status: Optional[str] = Query(None, alias="status"),
    department: Optional[str] = None,
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=1000),
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """获取医生列表（真实数据，来自 users 集合 role=doctor；空库返回 []，不再回退模拟数据）"""
    await _require_admin(current_user)

    try:
        user_service = UserService(db)
        return await user_service.get_doctors(
            status=doctor_status, department=department, skip=skip, limit=limit
        )
    except HTTPException:
        raise
    except AppBaseException:
        # 业务异常（含适配器 503）保留全局处理器语义，不降级为 500
        raise
    except Exception as e:
        logger.error(f"获取医生列表失败: {e}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"获取医生列表失败: {e}"
        )


@router.post("/doctors", status_code=status.HTTP_201_CREATED, response_model=UserResponse)
async def create_doctor(
    doctor_data: DoctorCreate,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """创建新医生账号（走 user_service.create_user，含密码哈希，真实落库 users 集合）"""
    await _require_admin(current_user)

    try:
        user_service = UserService(db)
        return await user_service.create_user(doctor_data)
    except ValueError as e:
        # 邮箱重复等业务约束冲突
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e))
    except HTTPException:
        raise
    except AppBaseException:
        raise
    except Exception as e:
        logger.error(f"创建医生账号失败: {e}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"创建医生账号失败: {e}"
        )


async def _list_patients_page_unambiguous(
    db: AsyncIOMotorDatabase, skip: int, limit: int, query: Optional[dict] = None
) -> list:
    """管理端患者列表页读取：按页取 role=patient 文档后做标识歧义防护。

    管理端列表为全量患者（非归属范围），LegacyPatientRepository 无对应
    方法；此处用适配器同源的 load_identity_groups 口径对页内患者做
    同 identity key 多文档分组，歧义时上抛 LegacyPatientIdentityError
    （PATIENT_IDENTITY_AMBIGUOUS/503），不静默择一。
    """
    docs = await db.users.find(query or {"role": "patient"}).sort("_id", 1).skip(skip).limit(limit).to_list(length=limit)
    groups = await load_identity_groups(db, [doc["_id"] for doc in docs])
    if any(len(entries) > 1 for entries in groups.values()):
        raise LegacyPatientIdentityError()
    return docs


async def _patient_search_filter(db: AsyncIOMotorDatabase, keyword: Optional[str]) -> dict:
    """构造与患者管理页可见字段一致的账号搜索条件。"""
    query: dict = {"role": "patient"}
    keyword = (keyword or "").strip()
    if not keyword:
        return query

    pattern = re.escape(keyword)
    doctors = await db.users.find({
        "role": "doctor", "name": {"$regex": pattern, "$options": "i"}
    }, {"_id": 1}).to_list(length=None)
    practitioner_ids = [value for doc in doctors for value in (doc["_id"], str(doc["_id"]))]
    matches = [
        {"name": {"$regex": pattern, "$options": "i"}},
        {"medical_info.diagnosis": {"$regex": pattern, "$options": "i"}},
        {"$expr": {"$regexMatch": {
            "input": {"$toString": "$_id"}, "regex": pattern, "options": "i"
        }}},
    ]
    if practitioner_ids:
        matches.append({"practitioners": {"$in": practitioner_ids}})
    query["$or"] = matches
    return query


# 患者管理
@router.get("/clinical-patients", response_model=List[dict])
async def list_clinical_patients(
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
    q: Annotated[Optional[str], Query(max_length=100)] = None,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database),
):
    """目录供管理员选择真实临床患者，包含没有登录账号的档案。"""
    await _require_admin(current_user)
    return await PatientCRUD(db, Patient).find_assigned_patients(
        str(current_user.id), "admin", skip=skip, limit=limit, keyword=q or "")


@router.get("/patients", response_model=List[dict])
async def get_patients(
    response: Response,
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=1000),
    q: Optional[str] = Query(None, max_length=100),
    tag: Optional[str] = Query(None, max_length=40),
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """获取患者账号列表；保留数组响应，通过响应头提供当前筛选条件下的总数。"""
    await _require_admin(current_user)

    try:
        patient_filter = await _patient_search_filter(db, q)
        if tag and tag.strip():
            patient_filter["tags"] = tag.strip()
        docs = await _list_patients_page_unambiguous(db, skip, limit, patient_filter)
        total = await db.users.count_documents(patient_filter)
        response.headers["X-Total-Count"] = str(total)
    except AppBaseException:
        # 患者标识歧义（LegacyPatientIdentityError/503）保留全局处理器语义，不降级为 500
        raise
    except Exception as e:
        logger.error(f"查询患者列表失败: {e}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"查询患者列表失败: {e}"
        )

    # 解析主治医生姓名：患者的 practitioners 存医生 ID，按页批量查一次
    practitioner_ids = []
    for doc in docs:
        practitioner_ids.extend(doc.get("practitioners", []) or [])
    id_to_name = await _resolve_user_names(db, practitioner_ids)

    patients = []
    for doc in docs:
        demographic = doc.get("demographic_info") or {}
        medical_info = doc.get("medical_info") or {}
        practitioner_names = [
            id_to_name[pid] for pid in (doc.get("practitioners") or []) if pid in id_to_name
        ]
        patients.append({
            "id": str(doc["_id"]),
            "name": doc.get("name", ""),
            "age": demographic.get("age"),
            "gender": demographic.get("gender", ""),
            "contact_number": demographic.get("contact_number", ""),
            "email": doc.get("email", ""),
            "address": demographic.get("address", ""),
            "diagnosis": medical_info.get("diagnosis", ""),
            "doctor_assigned": "、".join(practitioner_names),
            # users 集合无治疗方案/入院日期数据源，如实留空，不发明数据
            "treatment_plan": "",
            "admission_date": "",
            "status": "正常" if doc.get("is_active", True) else "停用",
            "tags": [str(item) for item in (doc.get("tags") or []) if isinstance(item, str)],
        })
    return patients


async def _resolve_user_names(db: AsyncIOMotorDatabase, user_ids: List[str]) -> dict:
    """按 ID 批量解析用户姓名，非法/不存在 ID 静默跳过（不阻断列表返回）。

    账号层展示辅助：输入是患者文档 practitioners 里的主治医生账号 ID
    （ ObjectId 字面），不是患者标识，无需适配器双字面兼容；
    查询失败降级为姓名留空（页面展示列），不做 503/500 中断。
    """
    valid_ids = [ObjectId(uid) for uid in user_ids if ObjectId.is_valid(uid)]
    if not valid_ids:
        return {}
    try:
        docs = await db.users.find({"_id": {"$in": valid_ids}}).to_list(length=len(valid_ids))
    except Exception as e:
        logger.warning(f"解析用户姓名失败，主治医生列将留空: {e}")
        return {}
    return {str(doc["_id"]): doc.get("name", "") for doc in docs}


@router.post("/patients", status_code=status.HTTP_201_CREATED, response_model=UserResponse)
async def create_patient(
    patient_data: PatientCreate,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """创建新患者账号（走 user_service.create_user，含密码哈希，真实落库 users 集合）"""
    await _require_admin(current_user)

    try:
        user_service = UserService(db)
        return await user_service.create_user(patient_data)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e))
    except HTTPException:
        raise
    except AppBaseException:
        raise
    except Exception as e:
        logger.error(f"创建患者账号失败: {e}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"创建患者账号失败: {e}"
        )


# 健康管理师管理
@router.get("/health-managers", response_model=List[dict])
async def get_health_managers(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=1000),
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """获取健康管理师列表（真实数据，来自 users 集合 role=health_manager）"""
    await _require_admin(current_user)

    try:
        docs = await db.users.find({"role": "health_manager"}).skip(skip).limit(limit).to_list(length=limit)
    except AppBaseException:
        raise
    except Exception as e:
        logger.error(f"查询健康管理师列表失败: {e}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"查询康复治疗师列表失败: {e}"
        )

    managers = []
    for doc in docs:
        metadata = doc.get("metadata") or {}
        specialty_areas = doc.get("specialty_areas") or []
        managers.append({
            "id": str(doc["_id"]),
            "name": doc.get("name", ""),
            "department": doc.get("department", ""),
            "title": doc.get("certification", ""),
            "specialty": "、".join(specialty_areas) if specialty_areas else doc.get("specialty", ""),
            "email": doc.get("email", ""),
            "phone": metadata.get("phone", ""),
            "patients": len(doc.get("patients") or []),
            "status": "在职" if doc.get("is_active", True) else "停用",
            "join_date": _created_at_date(doc),
        })
    return managers


@router.post("/health-managers", status_code=status.HTTP_201_CREATED, response_model=UserResponse)
async def create_health_manager(
    manager_data: HealthManagerCreate,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """创建新健康管理师账号（走 user_service.create_user，含密码哈希，真实落库 users 集合）"""
    await _require_admin(current_user)

    try:
        user_service = UserService(db)
        return await user_service.create_user(manager_data)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e))
    except HTTPException:
        raise
    except AppBaseException:
        raise
    except Exception as e:
        logger.error(f"创建健康管理师账号失败: {e}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"创建康复治疗师账号失败: {e}"
        )


# 组织机构
def _flatten_address(address) -> str:
    """组织地址在前端按字符串渲染；模型中为结构化 dict，此处平铺为可读字符串"""
    if not address:
        return ""
    if isinstance(address, str):
        return address
    if isinstance(address, dict):
        if address.get("detail"):
            return str(address["detail"])
        return " ".join(str(v) for v in address.values() if v)
    return str(address)


def _org_to_row(doc: dict) -> dict:
    contact_info = doc.get("contact_info") or {}
    return {
        "id": str(doc["_id"]),
        "name": doc.get("name", ""),
        "type": doc.get("type", ""),
        "address": _flatten_address(doc.get("address")),
        "contact_person": contact_info.get("person") or contact_info.get("name", ""),
        "contact_phone": contact_info.get("phone", ""),
        "status": "active" if doc.get("active", True) else "inactive",
    }


@router.get("/organizations", response_model=List[dict])
async def get_organizations(
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """获取组织机构列表（真实数据，来自 organizations 集合；空库返回 []）"""
    await _require_admin(current_user)

    try:
        docs = await db.organizations.find({}).to_list(length=1000)
    except AppBaseException:
        raise
    except Exception as e:
        logger.error(f"查询组织机构列表失败: {e}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"查询组织机构列表失败: {e}"
        )
    return [_org_to_row(doc) for doc in docs]


class OrganizationCreate(BaseModel):
    name: str
    description: Optional[str] = None
    type: str = "hospital"
    address: Optional[dict] = None
    contact_info: Optional[dict] = None
    parent_id: Optional[str] = None


@router.post("/organizations", status_code=status.HTTP_201_CREATED)
async def create_organization(
    org_data: OrganizationCreate,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """创建新组织机构（真实落库 organizations 集合）"""
    await _require_admin(current_user)

    doc = {
        "name": org_data.name,
        "description": org_data.description or "",
        "type": org_data.type,
        "address": org_data.address or {},
        "contact_info": org_data.contact_info or {},
        "parent_id": org_data.parent_id,
        "admin_ids": [],
        "tags": [],
        "active": True,
        "created_at": datetime.utcnow(),
        "updated_at": datetime.utcnow(),
    }
    try:
        result = await db.organizations.insert_one(doc)
    except AppBaseException:
        raise
    except Exception as e:
        logger.error(f"创建组织机构失败: {e}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"创建组织机构失败: {e}"
        )
    doc["_id"] = result.inserted_id
    return _org_to_row(doc)


# 标签管理
# 标签读写统一委托 directory.records，持久化到 tags 集合。
class TagWrite(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=40)
    category: str = Field(min_length=1, max_length=40)
    color: str = ""


class PatientTagsWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tags: List[str] = Field(default_factory=list, max_length=20)


class ActiveChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    active: bool


class AccountActiveChange(ActiveChange):
    expected_role: Literal["doctor", "patient", "health_manager"] | None = None


@router.get("/tags", response_model=List[dict])
async def get_tags(
    category: Optional[str] = None,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """获取已保存的标签。"""
    await _require_admin(current_user)
    return await list_tags(db, category)


@router.post("/tags", status_code=status.HTTP_201_CREATED)
async def add_tag(
    tag_data: TagWrite,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """保存标签。同名同类不能重复。"""
    await _require_admin(current_user)
    return await create_tag(db, tag_data.name, tag_data.category, tag_data.color)


@router.delete("/tags/{tag_id}")
async def remove_tag(
    tag_id: str,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    await _require_admin(current_user)
    return await delete_tag(db, tag_id)


@router.put("/patients/{patient_id}/tags")
async def update_patient_tags(
    patient_id: str,
    payload: PatientTagsWrite,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """更新患者分层标签。"""
    await _require_admin(current_user)
    return await set_patient_tags(db, patient_id, payload.tags)


@router.put("/accounts/{user_id}/active")
async def account_active(
    user_id: str,
    payload: AccountActiveChange,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """停用或恢复医生、患者、健管师账号。不删除已有临床记录。"""
    await _require_admin(current_user)
    return await set_account_active(db, user_id, payload.active, expected_role=payload.expected_role)


@router.put("/organizations/{organization_id}/active")
async def organization_active(
    organization_id: str,
    payload: ActiveChange,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    await _require_admin(current_user)
    return await set_organization_active(db, organization_id, payload.active)


class OperationsWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    maintenance_mode: bool
    session_timeout_minutes: int = Field(ge=15, le=480)
    data_retention_days: int = Field(ge=7, le=3650)
    backup_frequency: str
    log_level: str
    login_notifications: bool

    @model_validator(mode="before")
    @classmethod
    def ignore_retired_registration_setting(cls, values):
        # 已打开的旧版设置页仍可能提交此字段，允许它继续保存其余设置。
        if isinstance(values, dict) and "allow_registration" in values:
            return {key: value for key, value in values.items() if key != "allow_registration"}
        return values


class SecuritySettings(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    session_timeout_minutes: int = Field(ge=15, le=480)
    login_notifications: bool


class SystemSettings(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    maintenance_mode: bool
    data_retention_days: int = Field(ge=7, le=3650)
    backup_frequency: Literal["hourly", "daily", "weekly", "monthly"]
    log_level: Literal["debug", "info", "warning", "error"]


class OperationsChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected: SecuritySettings | SystemSettings
    values: SecuritySettings | SystemSettings


@router.patch("/settings/operations")
async def change_operation_settings(payload: OperationsChange, current_user: UserResponse = Depends(get_current_user),
                                    db: AsyncIOMotorDatabase = Depends(get_database)):
    await _require_admin(current_user)
    if type(payload.expected) is not type(payload.values):
        raise HTTPException(422, detail={"code": "INVALID_OPERATIONS"})
    from app.operations.runtime import save_operations
    return await save_operations(db, payload.values, expected=payload.expected.model_dump())


@router.put("/settings/appearance")
async def update_platform_appearance(payload: PlatformWrite, response: Response,
                                     current_user: UserResponse = Depends(get_current_user),
                                     db: AsyncIOMotorDatabase = Depends(get_database)):
    await _require_admin(current_user)
    response.headers["Cache-Control"] = "no-store"
    return await save_platform_appearance(db, current_user, payload)


@router.get("/settings/operations")
async def read_operation_settings(current_user: UserResponse = Depends(get_current_user),
                                  db: AsyncIOMotorDatabase = Depends(get_database)):
    await _require_admin(current_user)
    from app.operations.runtime import read_operations
    return await read_operations(db)


@router.put("/settings/operations")
async def write_operation_settings(payload: OperationsWrite, current_user: UserResponse = Depends(get_current_user),
                                   db: AsyncIOMotorDatabase = Depends(get_database)):
    """保存维护模式、会话时长、日志级别等设置，并按保留天数清理日志和通知。"""
    await _require_admin(current_user)
    from app.operations.runtime import save_operations
    return await save_operations(db, payload)


@router.get("/settings/backup")
async def download_backup(current_user: UserResponse = Depends(get_current_user),
                          db: AsyncIOMotorDatabase = Depends(get_database)):
    """受限业务导出：移除部分凭据，仍含患者信息，不能用于恢复。"""
    await _require_admin(current_user)
    from app.operations.runtime import build_backup
    return await build_backup(db)


# 设备查看
@router.get("/devices", response_model=List[dict])
async def get_devices(
    device_status: Optional[str] = Query(None, alias="status"),
    device_type: Optional[str] = Query(None, alias="type"),
    current_user: UserResponse = Depends(get_current_user)
):
    """获取设备列表

    桩端点（恒 []）：前端管理端页面未调用此接口，设备域实现归属 device 域
    （/api/devices，device_router）。待设备域提供管理端查询能力后再接线。
    """
    if current_user.role != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="权限不足")
    return []


# 数据可视化
@router.get("/visualization/overview", response_model=dict)
async def get_visualization_overview(current_user: UserResponse = Depends(get_current_user)):
    """获取系统概览数据可视化

    桩端点（恒 {}）：前端未调用；系统概览统计已由 analytics 域真实实现，
    待前端接线后应改为复用 analytics_service 聚合，而非在本路由重复实现。
    """
    if current_user.role != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="权限不足")
    return {}


@router.get("/visualization/user-activities", response_model=dict)
async def get_user_activities(
    time_range: Optional[str] = "month",
    current_user: UserResponse = Depends(get_current_user)
):
    """获取用户活动数据可视化

    桩端点（恒 {}）：前端未调用；用户活动统计可由 audit_log/analytics 域聚合，
    待前端接线后再实现，不在本路由重复造轮子。
    """
    if current_user.role != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="权限不足")
    return {}
