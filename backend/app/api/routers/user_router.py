from typing import List, Optional, Dict, Any
from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile, status, Body, Query, Path
from pydantic import BaseModel, ConfigDict, Field
from fastapi.security import OAuth2PasswordRequestForm
from datetime import datetime, timedelta
import logging
import json
from bson import ObjectId

from app.api.dependencies import get_user_service, get_current_active_user, get_current_user
from app.services.account_center import account_center
from app.integrations.identity.access import SESSION_COOKIE
from app.integrations.identity.service import digest
from app.services.user_service import UserService
from app.schemas.user import (
    UserCreate, UserUpdate, SelfUserUpdate, UserResponse, Token, TokenResponse, RefreshTokenRequest,
    DoctorResponse, PatientResponse, HealthManagerResponse, PermissionAssignment,
    Organization, DoctorCreate, PatientCreate, HealthManagerCreate,
    DoctorUpdate, PatientUpdate, HealthManagerUpdate
)
from app.core.permissions import require_permission, Permission, PermissionChecker
from app.integrations.identity.access import reject_legacy_credentials

logger = logging.getLogger(__name__)

router = APIRouter()

@router.post("/login", response_model=Token, dependencies=[Depends(reject_legacy_credentials)])
async def login(
    request: Request,
    form_data: OAuth2PasswordRequestForm = Depends(),
    user_service: UserService = Depends(get_user_service)
):
    """用户登录并获取访问令牌"""
    # Log a unique identifier for the request if available, or client IP
    client_host = request.client.host if request.client else "unknown_client"
    username = form_data.username
    password = form_data.password
    logger.info(f"Login attempt for user: '{username}' from {client_host}")
    logger.debug(f"Received login form data - username: '{username}', password_provided: {'yes' if password else 'no'}")

    try:
        logger.info(f"Calling user_service.authenticate_user for '{username}'")
        user = await user_service.authenticate_user(username, password)
        logger.info(f"user_service.authenticate_user returned for '{username}'. User found: {'yes' if user else 'no'}")

        if not user:
            logger.warning(f"Authentication failed for '{username}': User not found or password mismatch.")
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="用户名或密码不正确",
                headers={"WWW-Authenticate": "Bearer"},
            )
        
        logger.info(f"User '{username}' authenticated successfully. Creating token.")
        token = await user_service.create_token(user)
        logger.info(f"Token created successfully for '{username}'. Returning token.")
        return token
    except ValueError as e:
        logger.error(f"ValueError during login for '{username}': {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(e),
            headers={"WWW-Authenticate": "Bearer"},
        )
    except HTTPException as http_exc:
        logger.error(f"HTTPException during login for '{username}': {http_exc.detail}, status: {http_exc.status_code}")
        raise http_exc
    except Exception as e:
        logger.error(f"Unexpected error during login for '{username}': {str(e)}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="登录过程中发生内部错误",
        )

@router.post("/login/refresh", response_model=TokenResponse, dependencies=[Depends(reject_legacy_credentials)])
async def login_with_refresh(
    request: Request, 
    form_data: OAuth2PasswordRequestForm = Depends(),
    user_service: UserService = Depends(get_user_service)
):
    """用户登录并获取带刷新令牌的访问令牌"""
    client_host = request.client.host if request.client else "unknown_client"
    username = form_data.username
    password = form_data.password
    logger.info(f"Login with refresh attempt for user: '{username}' from {client_host}")

    try:
        user = await user_service.authenticate_user(username, password)
        if not user:
            logger.warning(f"Authentication failed for '{username}': User not found or password mismatch.")
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="用户名或密码不正确",
                headers={"WWW-Authenticate": "Bearer"},
            )
        
        logger.info(f"User '{username}' authenticated successfully. Creating token with refresh.")
        token = await user_service.create_token_with_refresh(user)
        logger.info(f"Token with refresh created successfully for '{username}'.")
        return token
    except HTTPException:
        raise
    except ValueError:
        raise HTTPException(401, detail="登录凭据无效或账号不可用") from None
    except Exception as e:
        logger.error(f"Error during login with refresh for '{username}': {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="登录过程中发生内部错误",
        )

@router.post("/logout", dependencies=[Depends(reject_legacy_credentials)])
async def logout_native(request: Request, user=Depends(get_current_user), service=Depends(get_user_service)):
    sid = request.state.native_sid
    if sid:
        await service.revoke_session(user.id, sid)
    return {"revoked": bool(sid)}


@router.post("/refresh-token", response_model=TokenResponse, dependencies=[Depends(reject_legacy_credentials)])
async def refresh_token(
    request: Request,
    refresh_request: RefreshTokenRequest,
    user_service: UserService = Depends(get_user_service)
):
    """使用刷新令牌获取新的访问令牌"""
    client_host = request.client.host if request.client else "unknown_client"
    logger.info(f"Token refresh request from {client_host}")
    
    try:
        token_response = await user_service.refresh_access_token(refresh_request.refresh_token)
        logger.info(f"Token refreshed successfully")
        return token_response
    except ValueError as e:
        logger.warning(f"Token refresh failed: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(e),
            headers={"WWW-Authenticate": "Bearer"},
        )
    except Exception as e:
        logger.error(f"Unexpected error during token refresh: {str(e)}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="刷新令牌过程中发生错误",
        )

@router.get("/me/account")
async def my_account(request: Request, response: Response, user=Depends(get_current_active_user),
                     service=Depends(get_user_service)):
    response.headers["Cache-Control"] = "no-store"
    return await account_center(service.db, user, native=getattr(request.state, "native_sid", None),
                                browser=digest(request.cookies.get(SESSION_COOKIE, "")))


@router.delete("/me/account/sessions/{target}")
async def end_sessions(request: Request, target: str = Path(pattern="^(all|[a-f0-9]{64})$"),
                       user=Depends(get_current_active_user), service=Depends(get_user_service)):
    return await account_center(service.db, user, target=target, native=getattr(request.state, "native_sid", None),
                                browser=digest(request.cookies.get(SESSION_COOKIE, "")))


@router.get("/me", response_model=UserResponse)
async def get_current_user_info(
    current_user: UserResponse = Depends(get_current_user)
):
    """获取当前登录用户信息"""
    return current_user

@router.put("/me", response_model=UserResponse)
async def update_current_user(
    user_data: SelfUserUpdate,
    current_user: UserResponse = Depends(get_current_user),
    user_service: UserService = Depends(get_user_service)
):
    """更新旧版本地显示名；账户与凭据不通过此接口修改。"""
    return await user_service.update_user(current_user.id, UserUpdate(**user_data.model_dump(exclude_unset=True)))


class PasswordChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    current_password: str = Field(min_length=1, max_length=200)
    new_password: str = Field(min_length=8, max_length=200)


@router.post("/me/password", dependencies=[Depends(reject_legacy_credentials)])
async def change_own_password(
    payload: PasswordChange,
    current_user: UserResponse = Depends(get_current_user),
    user_service: UserService = Depends(get_user_service)
):
    """Local bcrypt passwords only. Questionnaire accounts stay unchanged."""
    await user_service.change_own_password(current_user.id, payload.current_password, payload.new_password)
    return {"changed": True}


@router.post("/me/avatar")
async def upload_avatar(
    file: UploadFile = File(...),
    current_user: UserResponse = Depends(get_current_user),
    user_service: UserService = Depends(get_user_service)
):
    content = await file.read()
    await user_service.save_avatar(current_user.id, content, file.content_type or "")
    return {"has_avatar": True}


@router.get("/me/avatar")
async def own_avatar(
    current_user: UserResponse = Depends(get_current_user),
    user_service: UserService = Depends(get_user_service)
):
    stored = await user_service.read_avatar(current_user.id)
    if stored is None:
        raise HTTPException(status_code=404, detail="还没有头像")
    content, content_type = stored
    return Response(content=content, media_type=content_type, headers={"Cache-Control": "private, no-store"})

@router.get("/{user_id}", response_model=UserResponse)
async def get_user(
    user_id: str,
    user_service: UserService = Depends(get_user_service),
    current_user: UserResponse = Depends(get_current_user),
    _: None = Depends(require_permission(Permission.USER_READ))
):
    """根据ID获取用户信息(需要权限)"""
    user = await user_service.get_user_by_id(user_id)
    if not user:
        raise HTTPException(status_code=404, detail="用户不存在")
    return user

@router.get("/", response_model=List[UserResponse])
async def list_users(
    role: Optional[str] = None,
    skip: int = 0,
    limit: int = 100,
    user_service: UserService = Depends(get_user_service),
    current_user: UserResponse = Depends(get_current_user),
    _: None = Depends(require_permission(Permission.USER_READ))
):
    """列出用户(可按角色筛选)"""
    return await user_service.list_users(role, skip, limit)

@router.post("/create", response_model=UserResponse)
async def create_user(
    user_data: UserCreate,
    user_service: UserService = Depends(get_user_service),
    current_user: UserResponse = Depends(get_current_user),
    _: None = Depends(require_permission(Permission.USER_CREATE))
):
    """创建新用户(管理员权限)"""
    return await user_service.create_user(user_data)

@router.put("/{user_id}", response_model=UserResponse)
async def update_user(
    user_id: str,
    user_data: UserUpdate,
    user_service: UserService = Depends(get_user_service),
    current_user: UserResponse = Depends(get_current_user),
    _: None = Depends(require_permission(Permission.USER_UPDATE))
):
    """更新用户信息(需要权限)"""
    user = await user_service.get_user_by_id(user_id)
    if not user:
        raise HTTPException(status_code=404, detail="用户不存在")
        
    # 如果非管理员尝试修改他人为管理员，禁止操作
    if user_data.role == "admin" and current_user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="只有管理员可以创建或修改管理员账户"
        )
        
    return await user_service.update_user(user_id, user_data)

@router.delete("/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_user(
    user_id: str,
    user_service: UserService = Depends(get_user_service),
    current_user: UserResponse = Depends(get_current_user),
    _: None = Depends(require_permission(Permission.USER_DELETE))
):
    """删除用户(需要权限)"""
    # 实际上只是停用账号，不真正删除数据
    result = await user_service.deactivate_user(user_id)
    if not result:
        raise HTTPException(status_code=404, detail="用户不存在")
    return None

@router.post("/permissions", response_model=UserResponse)
async def update_user_permissions(
    permission_data: PermissionAssignment,
    user_service: UserService = Depends(get_user_service),
    current_user: UserResponse = Depends(get_current_user),
    _: None = Depends(require_permission(Permission.USER_UPDATE))
):
    """更新用户权限(需要管理员权限)"""
    # 检查更新者权限
    if current_user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="只有管理员可以修改用户权限"
        )
        
    # 更新权限
    user = await user_service.update_user_permissions(
        permission_data.user_id,
        permission_data.permissions,
        operator_id=current_user.id,
    )
    
    if not user:
        raise HTTPException(status_code=404, detail="用户不存在")
    return user

@router.post("/activate/{user_id}", response_model=UserResponse)
async def activate_user(
    user_id: str,
    user_service: UserService = Depends(get_user_service),
    current_user: UserResponse = Depends(get_current_user),
    _: None = Depends(require_permission(Permission.USER_UPDATE))
):
    """激活已停用的用户账户(需要管理员权限)"""
    await user_service.activate_user(user_id)
    user = await user_service.get_user_by_id(user_id)
    if not user:
        raise HTTPException(status_code=404, detail="用户不存在")
    return user

@router.post("/patients/{patient_id}/practitioners", response_model=UserResponse)
async def assign_practitioner(
    patient_id: str,
    practitioner_id: str,
    user_service: UserService = Depends(get_user_service),
    current_user: UserResponse = Depends(get_current_user),
    _: None = Depends(require_permission(Permission.PATIENT_UPDATE))
):
    """为患者分配医生/健康管理师"""
    result = await user_service.assign_practitioner(patient_id, practitioner_id)
    if not result:
        raise HTTPException(status_code=404, detail="患者或医疗人员不存在")
    return result

@router.delete("/patients/{patient_id}/practitioners/{practitioner_id}", response_model=UserResponse)
async def remove_practitioner(
    patient_id: str,
    practitioner_id: str,
    user_service: UserService = Depends(get_user_service),
    current_user: UserResponse = Depends(get_current_user),
    _: None = Depends(require_permission(Permission.PATIENT_UPDATE))
):
    """移除患者的医生/健康管理师关联"""
    result = await user_service.remove_practitioner(patient_id, practitioner_id)
    if not result:
        raise HTTPException(status_code=404, detail="患者或医疗人员不存在")
    return result
