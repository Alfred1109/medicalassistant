from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, ConfigDict, StringConstraints
from pymongo.errors import PyMongoError

from app.core.agent_scope import AGENT_SCOPE_KEYS, load_agent_scope, save_agent_scope
from app.core.auth import get_current_active_user
from app.core.exceptions import AppBaseException
from app.db.mongodb import get_database
from app.services.patient_assistant_service import PatientAssistant

router = APIRouter(prefix="/patient-assistant/conversation", tags=["patient-assistant"])


class AgentScopeUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    published_plans: bool
    approved_intake: bool
    approved_followups: bool
    daily_records: bool
    pose_analyses: bool
    confirmed_chart: bool


@router.get("/data-scope")
async def get_data_scope(response: Response, actor=Depends(get_current_active_user), db=Depends(get_database)):
    response.headers["Cache-Control"] = "no-store"
    if actor.role not in {"admin", "doctor", "health_manager"}:
        raise AppBaseException("无权查看智能体数据范围配置", status_code=403, error_code="ROLE_NOT_ALLOWED")
    data = await load_agent_scope(db)
    data["can_edit"] = actor.role == "admin"
    return data


@router.put("/data-scope")
async def update_data_scope(payload: AgentScopeUpdate, response: Response,
                            actor=Depends(get_current_active_user), db=Depends(get_database)):
    response.headers["Cache-Control"] = "no-store"
    if actor.role != "admin":
        raise AppBaseException("仅平台管理员可修改智能体数据范围", status_code=403, error_code="ROLE_NOT_ALLOWED")
    values = {key: getattr(payload, key) for key in AGENT_SCOPE_KEYS}
    saved = await save_agent_scope(db, values, str(actor.id))
    saved["can_edit"] = True
    return saved


class SendMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_id: Annotated[str, StringConstraints(min_length=16, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")]
    content: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1200)]
    plan_version_id: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{24}$")] | None = None


@router.get("")
async def history(response: Response, before: Annotated[str | None, Query(pattern=r"^[1-9][0-9]{0,18}$")] = None,
                  actor=Depends(get_current_active_user), db=Depends(get_database)):
    response.headers["Cache-Control"] = "no-store"
    try:
        return await PatientAssistant(db).history(actor, before)
    except PyMongoError:
        raise AppBaseException("暂时无法读取对话，请稍后重试", status_code=503,
                               error_code="PATIENT_ASSISTANT_STORAGE") from None


@router.post("/messages")
async def send(payload: SendMessage, response: Response,
               actor=Depends(get_current_active_user), db=Depends(get_database)):
    response.headers["Cache-Control"] = "no-store"
    try:
        return await PatientAssistant(db).send(actor, payload.request_id, payload.content, payload.plan_version_id)
    except PyMongoError:
        raise AppBaseException("对话暂时无法保存，请用同一请求重试", status_code=503,
                               error_code="PATIENT_ASSISTANT_STORAGE") from None
