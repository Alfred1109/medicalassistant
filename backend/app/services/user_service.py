from typing import List, Dict, Any, Optional, Set
from datetime import datetime, timedelta, timezone
from passlib.context import CryptContext
from jose import JWTError, jwt
from motor.motor_asyncio import AsyncIOMotorDatabase
from bson.objectid import ObjectId
from bson import errors
import bcrypt
import secrets
from hashlib import sha256
import logging
import math
from fastapi import HTTPException, status, Request

from app.core.user_record import revoke_account_sessions
from app.core.config import settings
from app.core.patient_access import patient_assignment_field
from app.schemas.user import UserCreate, UserUpdate, UserResponse, Token, PermissionAssignment, TokenResponse
from app.core.permissions import ROLE_PERMISSIONS, Permission
from app.db.mongodb import get_database
from app.services.audit_log_service import AuditLogService
from app.integrations.identity.access import reject_legacy_credentials

logger = logging.getLogger(__name__)

# Password hashing context
pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")

class UserService:
    def __init__(self, db: AsyncIOMotorDatabase):
        self.db = db
        self.collection = db.users
        self.audit_service = AuditLogService(db)
        # 初始化时不能在同步函数中调用异步方法，需要在外部调用
        
    async def create_user(self, user_data: UserCreate) -> UserResponse:
        """Create a new user"""
        # Check if user with this email already exists
        existing_user = await self.get_user_by_email(user_data.email)
        if existing_user:
            raise ValueError("Email already registered")
        
        # Hash the password
        hashed_password = self._get_password_hash(user_data.password)
        
        # 获取角色默认权限
        default_permissions = ROLE_PERMISSIONS.get(user_data.role, [])
        permissions = list(set(default_permissions + (user_data.permissions or [])))
        
        # Prepare base user document
        user_doc = {
            "name": user_data.name,
            "email": user_data.email,
            "hashed_password": hashed_password,
            "role": user_data.role,
            "permissions": permissions,
            "is_active": user_data.is_active,
            "created_at": datetime.utcnow(),
            "updated_at": datetime.utcnow()
        }
        
        # 添加角色特定的字段
        if user_data.role == "doctor":
            user_doc.update({
                "specialty": user_data.specialty,
                "license_number": user_data.license_number,
                "professional_title": user_data.professional_title,
                "department": user_data.department,
                "patients": []
            })
        elif user_data.role == "health_manager":
            user_doc.update({
                "certification": user_data.certification,
                "specialty_areas": user_data.specialty_areas or [],
                "education": user_data.education or {},
                "patients": []
            })
        elif user_data.role == "patient":
            user_doc.update({
                "medical_info": user_data.medical_info or {},
                "emergency_contact": user_data.emergency_contact or {},
                "demographic_info": user_data.demographic_info or {},
                "practitioners": [],
                "health_managers": [],
                "rehabilitation_plans": []
            })
        
        # Insert user
        result = await self.collection.insert_one(user_doc)
        
        # Get created user
        created_user = await self.get_user_by_id(str(result.inserted_id))
        return created_user
        
    async def get_user_by_id(self, user_id: str) -> Optional[UserResponse]:
        """Get user by ID"""
        logging.info(f"UserService: 尝试通过ID '{user_id}' (类型: {type(user_id)}) 获取用户")
        try:
            obj_id = ObjectId(user_id)
            logging.info(f"UserService: 成功将 user_id '{user_id}' 转换为 ObjectId: '{obj_id}'")
            user = await self.collection.find_one({"_id": obj_id})
            if user:
                logging.info(f"UserService: 数据库中找到用户: {user.get('email')}")
                return self._map_user_to_schema(user)
            else:
                logging.warning(f"UserService: 数据库中未找到ID为 '{obj_id}' 的用户")
                return None
        except errors.InvalidId as e:
            logging.error(f"UserService: user_id '{user_id}' 不是有效的 ObjectId. 错误: {e}")
            return None
        except Exception as e:
            logging.error(f"UserService: 通过ID获取用户时发生错误: {e}")
            raise
        
    async def get_user_by_email(self, email: str) -> Optional[Dict[str, Any]]:
        """Get user by email"""
        try:
            user = await self.collection.find_one({"email": email})
            return user
        except Exception as e:
            logger.error(f"Error getting user by email: {e}")
            return None
        
    async def update_user(self, user_id: str, user_data: UserUpdate) -> Optional[UserResponse]:
        """Update user details"""
        # 畸形 ID 与读路径语义一致：视为用户不存在（与 get_user_by_id 的 InvalidId 处理对齐）
        if not ObjectId.is_valid(user_id):
            logger.warning(f"update_user: user_id '{user_id}' 不是有效的 ObjectId，视为用户不存在")
            return None
        update_data = {k: v for k, v in user_data.model_dump().items() if v is not None}
        
        if "password" in update_data:
            update_data["hashed_password"] = self._get_password_hash(update_data.pop("password"))
        
        if update_data.get("is_active") is False:
            update_data.update(revoke_account_sessions())
        elif "hashed_password" in update_data:
            update_data["refresh_tokens"] = []
            update_data["native_session_required"] = True

        # 处理权限更新
        if "permissions" in update_data:
            # 获取当前用户
            current_user = await self.collection.find_one({"_id": ObjectId(user_id)})
            if not current_user:
                return None
            
            # 获取角色默认权限
            role = update_data.get("role", current_user.get("role", "patient"))
            default_permissions = ROLE_PERMISSIONS.get(role, [])
            
            # 合并默认权限和自定义权限
            permissions = list(set(default_permissions + update_data["permissions"]))
            update_data["permissions"] = permissions
        
        update_data["updated_at"] = datetime.utcnow()

        if "role" in update_data:
            from app.db.transactions import run_transaction
            from app.services.conversation_policy import ConversationPolicy
            user_oid = ObjectId(user_id)

            async def update_role_transaction(session):
                current = await self.collection.find_one({"_id": user_oid}, session=session)
                if not current:
                    return False
                if current.get("role") != update_data["role"]:
                    update_data.update(revoke_account_sessions())
                    await ConversationPolicy.mark_care_conversations_before_role_change(
                        self.db, current, current.get("role"), session=session)
                changed = await self.collection.update_one(
                    {"_id": user_oid, "role": current.get("role")},
                    {"$set": update_data}, session=session)
                if changed.matched_count != 1:
                    raise ValueError("角色在并发更新中已变化，请重新加载后重试")
                return True

            updated = await run_transaction(
                self.db, update_role_transaction,
                error_code="USER_ROLE_CHANGE_TRANSACTION_UNAVAILABLE",
                error_message="角色变更未能安全提交，请重试；数据库必须支持副本集事务")
            if not updated:
                return None
        else:
            await self.collection.update_one(
                {"_id": ObjectId(user_id)}, {"$set": update_data})

        return await self.get_user_by_id(user_id)

    async def change_own_password(self, user_id: str, current_password: str, new_password: str) -> None:
        """Change a bcrypt password. Accounts without one keep the external password."""
        if not ObjectId.is_valid(user_id):
            raise HTTPException(status_code=404, detail="用户不存在")
        user = await self.collection.find_one({"_id": ObjectId(user_id)})
        if not user:
            raise HTTPException(status_code=404, detail="用户不存在")
        stored = user.get("hashed_password") or ""
        if not isinstance(stored, str) or not stored.startswith("$2"):
            raise HTTPException(status_code=409, detail={"code": "PASSWORD_NOT_LOCAL",
                                                         "message": "这个账号的密码由问卷系统管理，这里不能修改。"})
        if not self._verify_password(current_password, stored):
            raise HTTPException(status_code=400, detail={"code": "WRONG_PASSWORD", "message": "当前密码不正确。"})
        if len(new_password) < 8:
            raise HTTPException(status_code=422, detail={"code": "PASSWORD_TOO_SHORT", "message": "新密码至少 8 位。"})
        changed = await self.collection.update_one(
            {"_id": user["_id"], "hashed_password": stored, "is_active": {"$ne": False}},
            {"$set": {"hashed_password": self._get_password_hash(new_password),
                      "refresh_tokens": [], "native_session_required": True, "updated_at": datetime.utcnow()}})
        if not changed.matched_count:
            raise HTTPException(409, "账号已变化，请重新登录")

    async def save_avatar(self, user_id: str, content: bytes, content_type: str) -> None:
        if not ObjectId.is_valid(user_id):
            raise HTTPException(status_code=404, detail="用户不存在")
        content_type = (content_type or "").split(";", 1)[0].strip().lower()
        if content_type not in {"image/jpeg", "image/png"} or not content or len(content) > 512 * 1024:
            raise HTTPException(status_code=422, detail={"code": "INVALID_AVATAR"})
        updated = await self.collection.update_one(
            {"_id": ObjectId(user_id)},
            {"$set": {"avatar_bytes": content, "avatar_type": content_type, "updated_at": datetime.utcnow()}})
        if updated.matched_count != 1:
            raise HTTPException(status_code=404, detail="用户不存在")

    async def read_avatar(self, user_id: str):
        if not ObjectId.is_valid(user_id):
            return None
        user = await self.collection.find_one({"_id": ObjectId(user_id)}, {"avatar_bytes": 1, "avatar_type": 1})
        if not user or not user.get("avatar_bytes"):
            return None
        return user["avatar_bytes"], user.get("avatar_type") or "image/jpeg"

    async def update_user_permissions(
        self, 
        user_id: str, 
        permissions: List[str], 
        operator_id: str,
        request: Optional[Request] = None
    ) -> Optional[UserResponse]:
        """
        更新用户权限
        
        参数:
        - user_id: 目标用户ID
        - permissions: 要设置的权限列表
        - operator_id: 执行操作的用户ID
        - request: HTTP请求对象（可选，用于获取IP地址）
        """
        # 畸形 ID 与读路径语义一致：视为用户不存在
        if not ObjectId.is_valid(user_id):
            logger.warning(f"update_user_permissions: user_id '{user_id}' 不是有效的 ObjectId，视为用户不存在")
            return None

        # 获取当前用户
        user = await self.collection.find_one({"_id": ObjectId(user_id)})
        if not user:
            return None
        
        # 获取原有的用户自定义权限
        current_permissions = user.get("permissions", [])
        
        # 获取角色默认权限
        role = user.get("role", "patient")
        default_permissions = ROLE_PERMISSIONS.get(role, [])
        
        # 合并默认权限和自定义权限
        all_permissions = list(set(default_permissions + permissions))
        
        # 计算新增和移除的权限
        added_permissions = [p for p in permissions if p not in current_permissions]
        removed_permissions = [p for p in current_permissions if p not in permissions]
        
        # 更新用户权限
        await self.collection.update_one(
            {"_id": ObjectId(user_id)},
            {
                "$set": {
                    "permissions": all_permissions,
                    "updated_at": datetime.utcnow()
                }
            }
        )
        
        # 获取IP地址
        ip_address = None
        if request and hasattr(request, 'client') and request.client:
            ip_address = request.client.host
        
        # 记录审计日志-权限变更
        try:
            # 记录权限添加操作
            for permission in added_permissions:
                await self.audit_service.log_permission_change(
                    user_id=operator_id,
                    target_user_id=user_id,
                    permission=permission,
                    action="grant",
                    ip_address=ip_address,
                    details={
                        "role": role,
                        "operation": "grant_permission"
                    }
                )
            
            # 记录权限移除操作
            for permission in removed_permissions:
                await self.audit_service.log_permission_change(
                    user_id=operator_id,
                    target_user_id=user_id,
                    permission=permission,
                    action="revoke",
                    ip_address=ip_address,
                    details={
                        "role": role,
                        "operation": "revoke_permission"
                    }
                )
        except Exception as e:
            # 记录日志错误但不影响业务流程
            logger.error(f"Failed to create audit log for permission update: {str(e)}")
        
        return await self.get_user_by_id(user_id)
    
    async def has_permission(self, user_id: str, permission: str) -> bool:
        """检查用户是否具有指定权限"""
        # 畸形 ID 视为用户不存在，即无权限
        if not ObjectId.is_valid(user_id):
            logger.warning(f"has_permission: user_id '{user_id}' 不是有效的 ObjectId，视为无权限")
            return False

        user = await self.collection.find_one({"_id": ObjectId(user_id)})
        if not user:
            return False
        
        # 管理员拥有所有权限
        if user.get("role") == "admin":
            return True
        
        # 检查用户权限列表
        user_permissions = user.get("permissions", [])
        if permission in user_permissions:
            return True
        
        # 检查角色默认权限
        role = user.get("role", "patient")
        default_permissions = ROLE_PERMISSIONS.get(role, [])
        if permission in default_permissions:
            return True
        
        return False
        
    async def list_users(self, role: Optional[str] = None, skip: int = 0, limit: int = 100) -> List[UserResponse]:
        """List users with optional filtering by role"""
        query = {}
        if role:
            query["role"] = role
        
        users = await self.db.users.find(query).skip(skip).limit(limit).to_list(length=limit)
        return [self._map_user_to_schema(user) for user in users]
        
    async def get_doctors(self, 
                          status: Optional[str] = None, 
                          department: Optional[str] = None, 
                          skip: int = 0, 
                          limit: int = 100) -> List[Dict[str, Any]]:
        """
        获取医生列表，支持按状态和科室筛选
        """
        logging.info(f"获取医生列表: status={status}, department={department}, skip={skip}, limit={limit}")
        
        try:
            # 检查数据库连接状态
            if self.db is None:
                logging.error("数据库连接未初始化")
                raise ValueError("数据库连接未初始化")
                
            # 检查数据库连接是否有效
            try:
                # 尝试一个简单的数据库操作来验证连接是否正常
                await self.db.command('ping')
                logging.info("数据库连接正常")
            except Exception as conn_err:
                logging.error(f"数据库连接异常: {str(conn_err)}")
                raise ValueError(f"数据库连接异常: {str(conn_err)}")
                
            # 检查集合名称
            try:
                collection_names = await self.db.list_collection_names()
                logging.info(f"可用集合: {collection_names}")
                
                if 'users' not in collection_names:
                    logging.warning("users集合不存在")
            except Exception as coll_err:
                logging.error(f"获取集合列表失败: {str(coll_err)}")
                # 继续执行，可能只是权限问题
                
            # 基础查询：角色为医生
            query = {"role": "doctor"}
            
            # 添加筛选条件
            if status:
                query["metadata.status"] = status
            
            if department:
                query["department"] = department
            
            logging.info(f"医生查询条件: {query}")
            
            # 执行查询
            try:
                doctor_docs = await self.db.users.find(query).skip(skip).limit(limit).to_list(length=limit)
                
                # 记录查询结果
                doctor_count = len(doctor_docs)
                logging.info(f"查询到 {doctor_count} 条医生记录")
                if doctor_count > 0:
                    logging.info(f"第一条医生记录: {doctor_docs[0]}")
                else:
                    logging.warning(f"未找到符合条件的医生记录")
                
                # 转换为前端需要的格式
                doctors = []
                for doc in doctor_docs:
                    # 获取元数据信息，确保即使不存在也返回空字典
                    metadata = doc.get("metadata", {}) or {}
                    
                    doctor = {
                        "id": str(doc["_id"]),
                        "name": doc.get("name", ""),
                        "avatar": "",  # 默认空，将来可以扩展
                        "department": doc.get("department", ""),
                        "title": doc.get("professional_title", ""),
                        "specialty": doc.get("specialty", ""),
                        "email": doc.get("email", ""),
                        "phone": metadata.get("phone", ""),
                        "patients": metadata.get("patients_count", 0),
                        "status": metadata.get("status", "在职"),
                        "joinDate": metadata.get("join_date", ""),
                        "certifications": metadata.get("certifications", []),
                    }
                    doctors.append(doctor)
                
                logging.info(f"返回 {len(doctors)} 条格式化医生数据")
                if doctors:
                    logging.debug(f"第一条格式化医生数据: {doctors[0]}")
                
                return doctors
            except Exception as query_err:
                logging.error(f"执行医生数据查询失败: {str(query_err)}")
                raise ValueError(f"查询医生数据失败: {str(query_err)}")
                
        except Exception as e:
            logging.error(f"获取医生列表过程中发生异常: {str(e)}")
            logging.exception("详细异常堆栈:")
            # 在这种情况下，可以考虑返回模拟数据，而不是直接抛出异常
            # 但为了更好的调试，这里选择将异常往上传递
            raise
    
    async def deactivate_user(self, user_id: str) -> bool:
        """停用用户账户"""
        # 畸形 ID 与读路径语义一致：视为用户不存在（返回 False，路由层转 404）
        if not ObjectId.is_valid(user_id):
            logger.warning(f"deactivate_user: user_id '{user_id}' 不是有效的 ObjectId，视为用户不存在")
            return False

        result = await self.collection.update_one(
            {"_id": ObjectId(user_id)},
            {"$set": {"is_active": False, **revoke_account_sessions(), "updated_at": datetime.utcnow()}}
        )
        return result.modified_count > 0
    
    async def activate_user(self, user_id: str) -> bool:
        """激活用户账户"""
        # 畸形 ID 与读路径语义一致：视为用户不存在（返回 False，路由层转 404）
        if not ObjectId.is_valid(user_id):
            logger.warning(f"activate_user: user_id '{user_id}' 不是有效的 ObjectId，视为用户不存在")
            return False

        result = await self.collection.update_one(
            {"_id": ObjectId(user_id)},
            {"$set": {"is_active": True, "updated_at": datetime.utcnow()}}
        )
        return result.modified_count > 0
        
    async def authenticate_user(self, email: str, password: str) -> Optional[Dict[str, Any]]:
        """Authenticate a user"""
        reject_legacy_credentials()
        logger.info(f"[AUTH] 开始认证用户: {email}")
        user = await self.get_user_by_email(email)
        
        if not user:
            logger.warning(f"[AUTH] 认证失败：邮箱 {email} 未找到")
            return None
        
        # Every account, including isolated demo accounts, authenticates against
        # its stored password hash. Never accept credentials by email alone.
        if not self._verify_password(password, user.get("hashed_password")):
            logger.warning(f"[AUTH] 认证失败：邮箱 {email} 密码错误")
            return None
        
        logger.info(f"[AUTH] 邮箱 {email} 密码验证成功，正在检查账户状态...")
        
        # 检查用户是否激活
        if not user.get("is_active", True):
            logger.warning(f"[AUTH] 认证失败：用户 {email} 账户已停用")
            raise ValueError("用户账户已停用")
        logger.info(f"[AUTH] 用户 {email} 账户已激活，正在更新最后登录时间...")
        
        # 更新最后登录时间
        try:
            await self.collection.update_one(
                {"_id": user["_id"]},
                {"$set": {"last_login": datetime.utcnow()}}
            )
            logger.info(f"[AUTH] 用户 {email} 最后登录时间已更新")
        except Exception as e:
            logger.error(f"[AUTH] 更新用户 {email} 最后登录时间失败: {e}")
            # 即使这里失败，认证流程也可能继续，取决于业务需求
            # 但如果因为这个卡住，日志会显示

        logger.info(f"[AUTH] 用户 {email} 认证成功")
        return user
        
    async def create_token(self, user: Dict[str, Any]) -> Token:
        return await self._start_session(user, renewable=False)

    async def create_token_with_refresh(self, user: Dict[str, Any]) -> TokenResponse:
        return await self._start_session(user, renewable=True)

    async def _start_session(self, user, *, renewable):
        reject_legacy_credentials()
        now = datetime.utcnow()
        sid = secrets.token_urlsafe(32)
        minutes = await self._session_minutes()
        lifetime = (timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS) if renewable
                    else timedelta(minutes=minutes))
        deadline = now + lifetime
        entry = {"sid": sid, "created_at": now, "expires_at": min(deadline, now + timedelta(minutes=minutes))}
        refresh = None
        if renewable:
            refresh = jwt.encode({"sub": str(user["_id"]), "sid": sid, "exp": deadline,
                                  "token_type": "refresh"}, settings.SECRET_KEY, algorithm=settings.ALGORITHM)
            entry["token_hash"] = sha256(refresh.encode()).hexdigest()
        # Keep independent device sessions. Prune expired entries in the same atomic write.
        result = await self.collection.update_one(
            {"_id": user["_id"], "is_active": {"$ne": False}, "role": user["role"],
             "hashed_password": user.get("hashed_password"), "session_generation": user.get("session_generation")},
            [{"$set": {"refresh_tokens": {"$concatArrays": [
                {"$filter": {"input": {"$ifNull": ["$refresh_tokens", []]}, "as": "item",
                             "cond": {"$gt": ["$$item.expires_at", now]}}}, [entry]]}}}])
        if not result.matched_count:
            raise ValueError("账号状态已变化，请重新登录")
        return self._session_response(user, sid, refresh, minutes * 60)

    def _session_response(self, user, sid, refresh, seconds):
        payload = {"sub": str(user["_id"]), "sid": sid, "token_type": "access",
                   "exp": datetime.utcnow() + timedelta(seconds=seconds),
                   "email": user["email"], "role": user["role"], "permissions": user.get("permissions", [])}
        fields = dict(access_token=jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM),
                      token_type="bearer", user=self._map_user_to_schema(user))
        if refresh is None:
            return Token(**fields)
        return TokenResponse(**fields, refresh_token=refresh, expires_in=seconds)

    async def revoke_session(self, user_id: str, sid: str):
        await self.collection.update_one({"_id": ObjectId(user_id)},
                                         {"$pull": {"refresh_tokens": {"sid": sid}}})

    async def refresh_access_token(self, refresh_token: str) -> TokenResponse:
        """使用刷新令牌获取新的访问令牌"""
        reject_legacy_credentials()
        try:
            # 解析刷新令牌
            payload = jwt.decode(refresh_token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM],
                                 options={"require_exp": True})
            expiry = payload.get("exp")
            try:
                valid_expiry = isinstance(expiry, (int, float)) and not isinstance(expiry, bool) and math.isfinite(expiry)
            except OverflowError:
                valid_expiry = False
            if not valid_expiry:
                raise ValueError("无效的刷新令牌有效期")
            
            # 检查令牌类型
            if payload.get("token_type") != "refresh":
                raise ValueError("无效的刷新令牌类型")
            
            user_id = payload.get("sub")
            if not isinstance(user_id, str) or not ObjectId.is_valid(user_id):
                raise ValueError("刷新令牌中没有用户ID")
            
            # 从数据库获取用户
            user = await self.get_user_by_id(user_id)
            if not user or not user.is_active:
                raise ValueError("用户不存在或已停用")
                
            sid = payload.get("sid")
            if "sid" in payload and (not isinstance(sid, str) or not sid):
                raise ValueError("无效的会话")
            match = ({"sid": sid, "token_hash": sha256(refresh_token.encode()).hexdigest()}
                     if sid else {"token": refresh_token})
            user_data = await self.collection.find_one(
                {
                    "_id": ObjectId(user_id),
                    "is_active": {"$ne": False},
                    "refresh_tokens": {"$elemMatch": {
                        **match,
                        "expires_at": {"$gt": datetime.utcnow()}
                    }}
                }
            )
            
            if not user_data:
                # 令牌可能已过期或已被撤销
                raise ValueError("刷新令牌已过期或已被撤销")
            
            if not sid:
                # Consume a pre-session token once when upgrading an existing login.
                removed = await self.collection.update_one(
                    {"_id": user_data["_id"], "refresh_tokens.token": refresh_token},
                    {"$pull": {"refresh_tokens": match}})
                if not removed.modified_count:
                    raise ValueError("旧会话已失效")
                return await self.create_token_with_refresh(user_data)
            minutes = await self._session_minutes()
            now = datetime.utcnow()
            seconds = min(minutes * 60, int(expiry - now.replace(tzinfo=timezone.utc).timestamp()))
            if seconds <= 0:
                raise ValueError("会话已过期")
            # Never reopen a logged-out or timed-out session in a concurrent refresh.
            renewed = await self.collection.update_one(
                {"_id": user_data["_id"], "is_active": {"$ne": False},
                 "refresh_tokens": {"$elemMatch": {**match, "expires_at": {"$gt": now}}}},
                {"$set": {"refresh_tokens.$.expires_at": now + timedelta(seconds=seconds)}})
            if not renewed.matched_count:
                raise ValueError("会话已失效")
            return self._session_response(user_data, sid, refresh_token, seconds)
            
        except (JWTError, TypeError) as e:
            # 令牌解析错误
            raise ValueError("无效的刷新令牌") from e
        
    async def assign_practitioner(self, patient_id: str, practitioner_id: str) -> Optional[UserResponse]:
        """Assign a practitioner to a patient"""
        # 畸形 ID 与读路径语义一致：视为用户不存在（get_user_by_id 对 InvalidId 返回 None）
        if not ObjectId.is_valid(patient_id) or not ObjectId.is_valid(practitioner_id):
            logger.warning(
                f"assign_practitioner: patient_id '{patient_id}' 或 practitioner_id "
                f"'{practitioner_id}' 不是有效的 ObjectId，视为用户不存在"
            )
            return None

        # Get patient and practitioner to verify they exist
        patient = await self.get_user_by_id(patient_id)
        practitioner = await self.get_user_by_id(practitioner_id)
        
        if not patient or not practitioner or patient.role != "patient" or practitioner.role not in ["doctor", "health_manager"]:
            return None
        
        # 确定应该更新的字段（角色输入域已由上方守卫限定为
        # {"doctor", "health_manager"}，patient_assignment_field 的未知角色
        # 抛错收紧在此不可达，行为逐字等价——redundancy review 批次 1）
        field_to_update = patient_assignment_field(practitioner.role)

        # Update patient record with practitioner ID
        await self.collection.update_one(
            {"_id": ObjectId(patient_id)},
            {"$addToSet": {field_to_update: practitioner_id}, "$set": {"updated_at": datetime.utcnow()}}
        )
        
        # 同时更新医生/健管师的患者列表
        await self.collection.update_one(
            {"_id": ObjectId(practitioner_id)},
            {"$addToSet": {"patients": patient_id}, "$set": {"updated_at": datetime.utcnow()}}
        )
        
        return await self.get_user_by_id(patient_id)
    
    async def remove_practitioner(self, patient_id: str, practitioner_id: str) -> Optional[UserResponse]:
        """移除患者的医生/健管师关联"""
        # 畸形 ID 与读路径语义一致：视为用户不存在（get_user_by_id 对 InvalidId 返回 None）
        if not ObjectId.is_valid(patient_id) or not ObjectId.is_valid(practitioner_id):
            logger.warning(
                f"remove_practitioner: patient_id '{patient_id}' 或 practitioner_id "
                f"'{practitioner_id}' 不是有效的 ObjectId，视为用户不存在"
            )
            return None

        # Get patient and practitioner to verify they exist
        patient = await self.get_user_by_id(patient_id)
        practitioner = await self.get_user_by_id(practitioner_id)
        
        if not patient or not practitioner or patient.role != "patient":
            return None
        
        # 确定应该更新的字段。
        # 登记待收敛（redundancy review 批次 1）：与 assign_practitioner 不同，
        # 本方法未校验 practitioner.role（上方守卫只验证 patient.role），角色
        # 输入域含非标角色（admin/patient/任意账号都可被传入）——改调
        # patient_assignment_field 会把「未知角色静默落在 health_managers 的
        # no-op pull」变成抛 PatientAccessError，属行为收紧且输入域不安全，
        # 故保留原裸三元；待路由/服务层补齐 practitioner 角色校验后再收敛。
        field_to_update = "practitioners" if practitioner.role == "doctor" else "health_managers"

        # 从患者记录中移除医生/健管师ID
        await self.collection.update_one(
            {"_id": ObjectId(patient_id)},
            {"$pull": {field_to_update: practitioner_id}, "$set": {"updated_at": datetime.utcnow()}}
        )
        
        # 同时从医生/健管师的患者列表中移除患者
        await self.collection.update_one(
            {"_id": ObjectId(practitioner_id)},
            {"$pull": {"patients": patient_id}, "$set": {"updated_at": datetime.utcnow()}}
        )
        
        return await self.get_user_by_id(patient_id)
        
    # Helper methods
    async def _session_minutes(self) -> int:
        from app.operations.runtime import session_timeout_minutes
        return await session_timeout_minutes(self.db, settings.ACCESS_TOKEN_EXPIRE_MINUTES)

    def _get_password_hash(self, password: str) -> str:
        """Hash a password"""
        # Use bcrypt for password hashing
        salt = bcrypt.gensalt()
        hashed = bcrypt.hashpw(password.encode(), salt)
        return hashed.decode()
        
    def _verify_password(self, plain_password: str, hashed_password: str) -> bool:
        """Malformed or missing stored hashes cannot authenticate an account."""
        if not isinstance(plain_password, str) or not isinstance(hashed_password, str):
            return False
        try:
            return bcrypt.checkpw(plain_password.encode(), hashed_password.encode())
        except (ValueError, TypeError):
            return False
        
    def _map_user_to_schema(self, user: Dict[str, Any]) -> UserResponse:
        """Map a user document to a UserResponse schema"""
        from app.core.user_record import user_response_from_document
        return user_response_from_document(user)
