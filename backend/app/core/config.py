from pydantic_settings import BaseSettings
from pydantic import BaseModel, ConfigDict, AnyHttpUrl, Field, SecretStr, field_validator
from typing import List, Optional, Union, Dict
import os
from dotenv import load_dotenv
import secrets
import re

if os.getenv("REHAB_LOCAL_DEMO") != "1":
    load_dotenv()


def _read_env_values(path: str) -> Dict[str, str]:
    values: Dict[str, str] = {}
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            text = line.strip()
            if not text or text.startswith("#") or "=" not in text:
                continue
            key, value = text.split("=", 1)
            values[key.strip()] = value.strip().strip("'\"")
    return values


def _apply_local_text_model() -> None:
    """Fill unset model and mail settings from this project, then the questionnaire env."""
    here = os.path.dirname(__file__)
    candidates = [
        os.getenv("LLM_ENV_FILE", ""),
        os.path.abspath(os.path.join(here, "..", "..", ".env")),
        os.path.abspath(os.path.join(here, "..", "..", "..", "..", "康复问卷管理系统", ".env")),
    ]
    found: Dict[str, str] = {}
    for path in candidates:
        if not path or not os.path.isfile(path):
            continue
        for key, value in _read_env_values(path).items():
            found.setdefault(key, value)
    aliases = {
        "LLM_API_KEY": ("QUESTIONNAIRE_AI_TEXT_API_KEY",),
        "LLM_API_BASE_URL": ("QUESTIONNAIRE_AI_TEXT_BASE_URL",),
        "LLM_API_MODEL": ("QUESTIONNAIRE_AI_TEXT_MODEL",),
        "VISION_API_KEY": ("QUESTIONNAIRE_AI_VISION_API_KEY",),
        "VISION_API_BASE_URL": ("QUESTIONNAIRE_AI_VISION_BASE_URL",),
        "VISION_API_MODEL": ("QUESTIONNAIRE_AI_VISION_MODEL",),
        "MAIL_SERVER": (),
        "MAIL_PORT": (),
        "MAIL_USE_SSL": (),
        "MAIL_USE_TLS": (),
        "MAIL_USERNAME": (),
        "MAIL_PASSWORD": (),
        "MAIL_DEFAULT_SENDER": (),
    }
    for name, extras in aliases.items():
        if os.getenv(name):
            continue
        for key in (name, *extras):
            if found.get(key):
                os.environ[name] = found[key]
                break


# Never import sibling projects’ model or mail settings in the isolated demo.
if os.getenv("REHAB_LOCAL_DEMO") != "1":
    _apply_local_text_model()


def vision_configuration():
    """Return the independent vision provider configuration when complete."""
    key, base_url, model = (os.getenv(name) for name in
                            ("VISION_API_KEY", "VISION_API_BASE_URL", "VISION_API_MODEL"))
    return (key, base_url, model) if key and base_url and model else None


class ProjectConsentTemplate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, strict=True)
    origin: str = Field(pattern=r"^https://[^/]+$")
    project_id: int = Field(gt=0)
    key: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    version: str = Field(pattern=r"^[a-zA-Z0-9_.-]{1,40}$")
    title: str = Field(min_length=1, max_length=120)
    body: str = Field(min_length=1, max_length=20000)
    active: bool = True
    delivery_enabled: bool = False


class Settings(BaseSettings):
    FORM_PLATFORM_CONSENT_TEMPLATES: List[ProjectConsentTemplate] = []

    @field_validator("FORM_PLATFORM_CONSENT_TEMPLATES")
    @classmethod
    def unique_project_versions(cls, templates):
        versions = {(t.origin, t.project_id, t.key, t.version) for t in templates}
        active = {(t.origin, t.project_id, t.key) for t in templates if t.active}
        if len(versions) != len(templates) or len(active) != sum(t.active for t in templates):
            raise ValueError("Each consent template requires distinct versions and at most one active version")
        return templates


    # API Settings
    API_V1_STR: str = "/api"
    PROJECT_NAME: str = "Medical Rehabilitation Assistant"
    ENVIRONMENT: str = os.getenv("ENVIRONMENT", "development")
    DEBUG: bool = os.getenv("DEBUG", "False").lower() in ("true", "1", "t")
    API_VERSION: str = "0.1.0"
    # Trusted deployment configuration, never inferred from public proxy headers.
    # The proxy strips this prefix before forwarding to the /api and /ws routes.
    MEDICALASSISTANT_ROOT_PATH: str = ""

    @field_validator("MEDICALASSISTANT_ROOT_PATH")
    def validate_root_path(cls, value: str) -> str:
        if value in {"", "/"}:
            return ""
        if (not re.fullmatch(r"(?:/[A-Za-z0-9._~-]+)+", value)
                or any(part in {".", ".."} for part in value.split("/"))):
            raise ValueError("MEDICALASSISTANT_ROOT_PATH must be an absolute path without trailing slash or traversal")
        return value
    
    # CORS Settings
    BACKEND_CORS_ORIGINS: List[str] = ["*"]
    
    @field_validator("BACKEND_CORS_ORIGINS", mode='before')
    def assemble_cors_origins(cls, v: Union[str, List[str]]) -> Union[List[str], str]:
        if isinstance(v, str) and not v.startswith("["):
            return [i.strip() for i in v.split(",")]
        elif isinstance(v, (list, str)):
            return v
        raise ValueError(v)
        
    # MongoDB Settings
    MONGODB_URL: str = "mongodb://localhost:27017"
    MONGODB_DB_NAME: str = os.getenv("DATABASE_NAME", "rehab_assistant")
    # MongoDB连接池设置
    MONGODB_MAX_CONNECTIONS: int = int(os.getenv("MONGODB_MAX_CONNECTIONS", "10"))
    MONGODB_MIN_CONNECTIONS: int = int(os.getenv("MONGODB_MIN_CONNECTIONS", "1"))
    MONGODB_MAX_IDLE_TIME_MS: int = int(os.getenv("MONGODB_MAX_IDLE_TIME_MS", "60000"))
    MONGODB_WAIT_QUEUE_TIMEOUT_MS: int = int(os.getenv("MONGODB_WAIT_QUEUE_TIMEOUT_MS", "2000"))
    MONGODB_CONNECT_TIMEOUT_MS: int = int(os.getenv("MONGODB_CONNECT_TIMEOUT_MS", "5000"))
    MONGODB_SERVER_SELECTION_TIMEOUT_MS: int = int(os.getenv("MONGODB_SERVER_SELECTION_TIMEOUT_MS", "30000"))
    # Explicit release switch; enabled dispatch requires replica-set transactions.
    FOLLOWUP_REMINDERS_ENABLED: bool = False
    FOLLOWUP_REMINDERS_POLL_SECONDS: int = 30

    @field_validator("FOLLOWUP_REMINDERS_POLL_SECONDS")
    def validate_reminder_poll(cls, value):
        if not 1 <= value <= 300:
            raise ValueError("reminder polling must be between 1 and 300 seconds")
        return value
    
    # Authentication Settings
    SECRET_KEY: str = secrets.token_urlsafe(32)
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60 * 24 * 7  # 7 days
    REFRESH_TOKEN_EXPIRE_DAYS: int = 30  # 30 days
    # 携带访问令牌的 cookie 名：WebSocket 认证与审计身份提取在缺少
    # Authorization 头/查询参数时的回退通道。代码库中此前无任何
    # set_cookie 或既定 cookie 名，取中性默认值 "access_token"。
    TOKEN_COOKIE_NAME: str = "access_token"
    
    # LLM/Agent Settings
    DEFAULT_LLM_MODEL: str = os.getenv("DEFAULT_LLM_MODEL", "gpt-4-turbo")
    OPENAI_API_KEY: Optional[str] = os.getenv("OPENAI_API_KEY")
    ANTHROPIC_API_KEY: Optional[str] = os.getenv("ANTHROPIC_API_KEY")
    
    # 用户认证相关
    FIRST_SUPERUSER: str = "admin@example.com"
    FIRST_SUPERUSER_PASSWORD: str = "admin123"
    
    # 测试用户
    TEST_USER: str = "test@example.com"
    TEST_USER_PASSWORD: str = "password123"
    
    # 表单平台（113.44 康复问卷管理系统）集成配置
    # 服务端对服务端凭证认证；SECRET 为 SecretStr 避免日志泄露
    FORM_PLATFORM_BASE_URL: str = os.getenv("FORM_PLATFORM_BASE_URL", "")
    FORM_PLATFORM_CLIENT_ID: str = os.getenv("FORM_PLATFORM_CLIENT_ID", "")
    FORM_PLATFORM_CLIENT_SECRET: Optional[SecretStr] = (
        SecretStr(os.getenv("FORM_PLATFORM_CLIENT_SECRET")) if os.getenv("FORM_PLATFORM_CLIENT_SECRET") else None
    )
    FORM_PLATFORM_TIMEOUT_SECONDS: float = float(os.getenv("FORM_PLATFORM_TIMEOUT_SECONDS", "10"))
    # 仅隔离联调的自签名证书场景允许关闭校验；生产必须保持 True
    FORM_PLATFORM_VERIFY_TLS: bool = os.getenv("FORM_PLATFORM_VERIFY_TLS", "True").lower() in ("true", "1", "t")
    FEDERATED_AUTHORITY_PUBLIC: str = ""
    FEDERATED_RESEARCH_USERS: str = ""
    FORM_CHANGE_SYNC_ENABLED: bool = False
    FORM_CHANGE_SYNC_POLL_SECONDS: int = Field(default=30, ge=1, le=300)
    FORM_PROJECT_SYNC_ENABLED: bool = True
    FORM_PROJECT_SYNC_POLL_SECONDS: int = Field(default=300, ge=30, le=3600)
    # Independent secret for source-platform authorization checks on patient-owned fill actions.
    REHAB_SELF_FILL_CALLBACK_SECRET: Optional[SecretStr] = (
        SecretStr(os.getenv("REHAB_SELF_FILL_CALLBACK_SECRET"))
        if os.getenv("REHAB_SELF_FILL_CALLBACK_SECRET") else None
    )

    # LLM API配置
    LLM_API_KEY: Optional[SecretStr] = None
    LLM_API_BASE_URL: str = "https://ark.cn-beijing.volces.com/api/v3"
    LLM_API_MODEL: str = "deepseek-v3-241226"
    # Opt in only for compatible providers (e.g. local Qwen via Ollama).
    AGENT_DISABLE_REASONING: bool = False
    # Optional reasoning effort forwarded to OpenAI-compatible reasoning models (e.g. "low" for TokenHub glm-5.3-flash).
    LLM_REASONING_EFFORT: Optional[str] = None
    
    # 系统日志级别
    LOG_LEVEL: str = os.getenv("LOG_LEVEL", "INFO")
    LOG_PATH: str = os.getenv("LOG_PATH", "logs")
    
    # API响应格式
    API_RESPONSE_INCLUDE_REQUEST_ID: bool = True
    API_RESPONSE_INCLUDE_PROCESS_TIME: bool = True
    API_RESPONSE_INCLUDE_VERSION: bool = True
    
    # 操作限制
    MAX_PAGE_SIZE: int = 100
    DEFAULT_PAGE_SIZE: int = 20
    API_RATE_LIMIT: int = int(os.getenv("API_RATE_LIMIT", "100"))  # 每分钟请求数
    FILE_UPLOAD_MAX_SIZE: int = 10 * 1024 * 1024  # 10MB
    
    # 数据转换
    AUTO_CAMEL_CASE: bool = True  # 自动将响应数据转为驼峰命名
    
    # 缓存设置
    CACHE_ENABLED: bool = os.getenv("CACHE_ENABLED", "False").lower() in ("true", "1", "t")
    CACHE_TTL_SECONDS: int = int(os.getenv("CACHE_TTL_SECONDS", "300"))  # 5分钟
    
    # 健康检查
    HEALTH_CHECK_INCLUDE_DB: bool = True
    
    # 数据库优化配置
    ENABLE_SLOW_QUERY_MONITORING: bool = os.getenv("ENABLE_SLOW_QUERY_MONITORING", "False").lower() == "true"
    SLOW_QUERY_THRESHOLD_MS: int = int(os.getenv("SLOW_QUERY_THRESHOLD_MS", "200"))
    ENABLE_QUERY_CACHE: bool = os.getenv("ENABLE_QUERY_CACHE", "True").lower() == "true"
    QUERY_CACHE_TTL_SECONDS: int = int(os.getenv("QUERY_CACHE_TTL_SECONDS", "300"))
    
    # 文件存储配置
    UPLOAD_DIR: str = os.getenv("UPLOAD_DIR", "uploads")
    MAX_UPLOAD_SIZE_MB: int = int(os.getenv("MAX_UPLOAD_SIZE_MB", "10"))  # 10MB

    # WS04 跨 worker WebSocket 分发模式（docs/wp5-ws04-multiworker-design-draft-2026-11-07.md
    # 方案 A2 + C1 护栏）：
    # - local（默认）：单 worker 进程内直连分发，行为与多 worker 化之前一致；
    # - bus：写侧事件帧发布到 ws_events capped 集合，读侧 tailable cursor 跨 worker 分发。
    EVENT_BUS_MODE: str = os.getenv("EVENT_BUS_MODE", "local")
    
    # 日志配置
    LOG_FILE: str = os.getenv("LOG_FILE", "logs/app.log")
    
    # 缓存配置
    REDIS_HOST: str = os.getenv("REDIS_HOST", "localhost")
    REDIS_PORT: int = int(os.getenv("REDIS_PORT", "6379"))
    REDIS_PASSWORD: str = os.getenv("REDIS_PASSWORD", "")
    REDIS_DB: int = int(os.getenv("REDIS_DB", "0"))
    
    model_config = {
        "case_sensitive": True
    }


settings = Settings()
