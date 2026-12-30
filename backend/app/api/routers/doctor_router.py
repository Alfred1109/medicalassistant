from fastapi import APIRouter, Depends, HTTPException, Query, status
from typing import Annotated, List, Optional
import json
from app.services.device_health_data import observed_vital_query
from app.services.work_statistics import collect_work_statistics, WorkStatisticsOperatorNotFound
from app.schemas.user import UserResponse
from app.schemas.followup import FollowUpRecordCreate, FollowUpRecordResponse
from app.api.dependencies import get_current_user, get_database, format_mongo_doc, get_health_record_for_patient, get_followup_service
from motor.motor_asyncio import AsyncIOMotorDatabase
from app.db.crud_services import PatientCRUD
from app.models.user import Patient
from app.core.patient_access import ensure_patient_access, PatientAccessError
from app.core.exceptions import AppBaseException
from app.services.followup_service import FollowupService
from app.core.followup_access import ensure_followup_patient_access, followup_patient_scope
from bson.objectid import ObjectId

router = APIRouter()


def _emergency_contact(value):
    if isinstance(value, str):
        return value or "未设置"
    if isinstance(value, dict) and value:
        return json.dumps(value, ensure_ascii=False, default=str)
    return "未设置"


async def load_provider_health_record(db, patient_id, operator_id, role):
    """医护查看一名归属患者的健康档案。医生与健康管理师共用这一份读取。"""
    patient = await ensure_patient_access(db, patient_id, str(operator_id), role)
    record = await get_health_record_for_patient(patient_id, db)
    cursor = db["health_data"].find(observed_vital_query(patient_id))
    facts = await cursor.sort("recorded_at", -1).limit(100).to_list(length=100)
    vital_signs = [format_mongo_doc(fact) for fact in facts]
    if not record:
        return {
            "id": patient_id,
            "name": patient.get("name", "未知患者"),
            "age": patient.get("age", 0),
            "gender": patient.get("gender", "未知"),
            "height": patient.get("height", 0),
            "weight": patient.get("weight", 0),
            "bloodType": patient.get("blood_type", "未知"),
            "allergies": patient.get("allergies", []),
            "emergencyContact": _emergency_contact(patient.get("emergency_contact")),
            "medicalHistory": [],
            "rehabHistory": [],
            "medications": [],
            "vitalSigns": vital_signs
        }
    return {
        "id": record.get("id") or record.get("_id") or patient_id,
        "name": record.get("name", patient.get("name", "未知患者")),
        "age": record.get("age", 0),
        "gender": record.get("gender", "未知"),
        "height": record.get("height", 0),
        "weight": record.get("weight", 0),
        "bloodType": record.get("blood_type", "未知"),
        "allergies": record.get("allergies", []),
        "emergencyContact": _emergency_contact(record.get("emergency_contact", patient.get("emergency_contact"))),
        "medicalHistory": record.get("medical_history", []),
        "rehabHistory": record.get("rehab_history", []),
        "medications": record.get("medications", []),
        "vitalSigns": vital_signs
    }


async def load_provider_monitoring(db, patient_id, operator_id, role):
    """医护查看一名归属患者的监测快照。无数据时计数为 0。"""
    if not ObjectId.is_valid(patient_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到患者信息")
    await ensure_patient_access(db, patient_id, str(operator_id), role)
    plans_collection = db["rehab_plans"]
    total_plans = await plans_collection.count_documents({"patient_id": patient_id})
    active_plans = await plans_collection.count_documents(
        {"patient_id": patient_id, "status": "active"})
    completed_plans = await plans_collection.count_documents(
        {"patient_id": patient_id, "status": "completed"})
    return {
        "implemented": True,
        "patientId": patient_id,
        "boundDevices": await db["devices"].count_documents({"patient_id": patient_id}),
        "rehabPlans": {
            "total": total_plans,
            "active": active_plans,
            "completed": completed_plans,
        },
    }


# 医生功能路由

# 患者管理
@router.get("/patients", response_model=List[dict])
async def get_doctor_patients(
    skip: int = Query(0, description="分页偏移量，缺省 0（不翻页）"),
    limit: Optional[int] = Query(
        None, description="每页数量（1-200）；缺省不传=一次性全量（legacy）"
                          "/canonical 域默认前 100 条按 patient_id 排序"),
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database),
    q: Annotated[Optional[str], Query(max_length=100)] = None,
):
    """获取医生管理的患者列表

    T59 分页预适配：skip/limit 为可选参数，缺省（不传）与既有一次性全量
    行为完全一致。显式分页时两域执行同一约束（skip≥0、1≤limit≤200），
    越界返回 503 INVALID_PATIENT_PAGINATION（校验在服务层统一执行，
    不在 Query 层拦截，保证错误码与 canonical 仓库语义一致）。
    q 在授权患者中按姓名、编号、诊断或状态查找，匹配后再分页。
    """
    if current_user.role != "doctor":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="权限不足")

    # 从数据库获取患者数据
    patient_crud = PatientCRUD(db, Patient)

    try:
        # 获取当前医生的所有患者
        doctor_id = current_user.id
        patients_data = await patient_crud.find_by_doctor_id(
            doctor_id, skip=skip, limit=limit, keyword=q or "")
    except AppBaseException:
        # 适配器的患者标识歧义（PATIENT_IDENTITY_AMBIGUOUS/503）等业务异常
        # 保留全局处理器语义，不降级为 500
        raise
    except Exception as e:
        # 记录错误并如实上抛为 500，绝不返回模拟患者
        print(f"获取患者数据时出错: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="获取患者列表失败，请稍后重试"
        )

    # 空库/该医生暂无关联患者：如实返回空列表（不再返回 mock_i 模拟数据）
    return patients_data

# 健康档案
@router.get("/health-records/{patient_id}", response_model=dict)
async def get_patient_health_record(
    patient_id: str, 
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """获取患者健康档案"""
    if current_user.role != "doctor":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="权限不足")
    
    try:
        return await load_provider_health_record(
            db, patient_id, current_user.id, current_user.role)
    except (HTTPException, PatientAccessError):
        raise
    except Exception as e:
        print(f"获取患者健康档案时出错: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="获取健康档案失败，请稍后重试"
        )

# 随访管理
# FU01 S2 收敛：/api/doctors/follow-ups 与唯一正典入口 /api/health-records/followups
# 同源（FollowupService）同形状（FollowUpRecordResponse 响应契约），
# 删除路由层直连 followup_records 集合与 new_follow_up_id 假 ID 逻辑
@router.get("/follow-ups", response_model=List[FollowUpRecordResponse])
async def get_follow_ups(
    followup_status: Optional[str] = Query(None, alias="status"),
    current_user: UserResponse = Depends(get_current_user),
    followup_service: FollowupService = Depends(get_followup_service)
):
    """获取当前医生的随访列表（转调 FollowupService，同源同形状）"""
    if current_user.role != "doctor":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="权限不足")

    try:
        scope = await followup_patient_scope(followup_service.db, current_user)
        return await followup_service.list_followups_for_provider(
            current_user.id, status=followup_status, patient_ids=scope)
    except Exception as e:
        print(f"获取随访列表时出错: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="获取随访列表失败，请稍后重试"
        )

@router.post("/follow-ups", status_code=status.HTTP_201_CREATED, response_model=FollowUpRecordResponse)
async def create_follow_up(
    follow_up_data: FollowUpRecordCreate,
    current_user: UserResponse = Depends(get_current_user),
    followup_service: FollowupService = Depends(get_followup_service)
):
    """创建随访计划（转调 FollowupService，返回真实记录 ID 与响应契约）"""
    if current_user.role != "doctor":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="权限不足")
    # 创建人缺省为当前医生（与 canonical 创建端点一致；provider_id 为必填契约字段）
    await ensure_followup_patient_access(followup_service.db, follow_up_data.patient_id, current_user, write=True)
    follow_up_data.created_by = current_user.id
    return await followup_service.create_followup_record(follow_up_data)

# 数据监测
@router.get("/patient-monitoring/{patient_id}", response_model=dict)
async def get_patient_monitoring_data(
    patient_id: str,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """获取患者监测数据（真实聚合快照，2026-11-08 替换存根空对象）

    字段语义（均来自真实集合，无数据时如实为 0）：
    - boundDevices:  绑定到该患者的设备数（devices.patient_id）
    - rehabPlans:    该患者的康复计划总数/进行中/已完成（rehab_plans.patient_id）
    - implemented:   显式标记端点已实现真实聚合
    - start_date/end_date 参数为历史签名保留，当前快照类指标不按时间切片
    """
    if current_user.role != "doctor":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="权限不足")
    try:
        return await load_provider_monitoring(
            db, patient_id, current_user.id, current_user.role)
    except (HTTPException, PatientAccessError):
        raise
    except Exception as e:
        print(f"获取患者监测数据时出错: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="获取患者监测数据失败，请稍后重试"
        )

# 数据统计
@router.get("/statistics", response_model=dict)
async def get_doctor_statistics(
    time_range: Optional[str] = "month",
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """获取医生工作统计数据（真实聚合，2026-11-08 替换存根空对象）

    字段语义（均来自真实集合，无数据时如实为 0）：
    - patientCount: 患者 practitioners 中关联该医生的真实患者数
    - rehabPlans:   该医生作为 practitioner_id 的康复计划总数/进行中/已完成
                    （rehab_plans 集合，status: active/completed）
    - patientSelfReportsThisMonth: 所属患者本月患者自报条数及状态分布；
                    按 performed_at、上海时区月初至当前时间统计，表示自述，不代表已核验场次
    - implemented:  显式标记端点已实现真实聚合

    聚合实现与健康管理师端共用 collect_work_statistics（唯一实现）。
    """
    if current_user.role != "doctor":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="权限不足")
    try:
        statistics = await collect_work_statistics(
            db,
            operator_id=current_user.id,
            operator_role="doctor",
            plan_scope="owner",
            operator_label="医生",
        )
        statistics["timeRange"] = time_range
        return statistics
    except WorkStatisticsOperatorNotFound:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到医生信息") from None
    except (HTTPException, AppBaseException):
        # PatientAccessError 与适配器的 LegacyPatientIdentityError 均为 AppBaseException
        raise
    except Exception as e:
        print(f"获取医生统计数据时出错: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="获取医生统计数据失败，请稍后重试"
        )

# 知情同意
@router.get("/informed-consents", response_model=List[dict])
async def get_informed_consents(
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncIOMotorDatabase = Depends(get_database)
):
    """获取当前医生发出的知情同意。"""
    if current_user.role != "doctor":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="权限不足")
    from app.directory.records import list_consents
    return await list_consents(db, current_user)
