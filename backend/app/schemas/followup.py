"""
随访（FU01 领域）schema 定义

S1 切片（docs/wp3-fu01-domain-design-draft-2026-11-07.md §五 S1、§2.4）：
以第二代骨架（原 schemas/health_record.py:465-555 的运行时生效定义）为唯一契约
拆出本文件，pydantic v2 风格改写；第一代同名定义已从 health_record.py 删除。
随访路由直接从本模块导入契约。
"""
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_serializer
from typing import Any, Dict, List, Literal, Optional
from datetime import datetime
from enum import Enum

from .base import PyObjectId, TimestampModel
from app.core.followup_semantics import FollowUpStatus
from app.core.utc_time import format_utc_timestamp


# 随访类型枚举
class FollowUpType(str, Enum):
    PHONE = "phone"                           # 电话随访
    ONLINE = "online"                         # 线上随访
    ONSITE = "onsite"                         # 门诊随访
    HOME_VISIT = "home_visit"                 # 家庭访视
    REMOTE_MONITORING = "remote_monitoring"   # 远程监测
    GROUP = "group"                           # 小组随访
    OTHER = "other"                           # 其他


class FollowUpQuestion(BaseModel):
    """随访问题"""
    question_id: str
    question_text: str
    question_type: str  # text, number, choice, multiple_choice, scale
    options: Optional[List[Dict[str, str]]] = None
    required: bool = False
    order: int


class FollowUpAnswer(BaseModel):
    """随访回答"""
    question_id: str
    answer_value: Any
    answer_text: Optional[str] = None
    answered_at: datetime = Field(default_factory=datetime.now)

    @field_serializer("answered_at", when_used="json")
    def serialize_answered_at(self, value: datetime) -> str:
        return format_utc_timestamp(value)


class FollowUpTemplate(BaseModel):
    """随访模板"""
    id: PyObjectId = Field(default_factory=PyObjectId, alias="_id")
    name: str
    description: Optional[str] = None
    follow_up_type: str
    questions: List[FollowUpQuestion] = []
    created_by: str
    created_at: datetime = Field(default_factory=datetime.now)
    updated_at: Optional[datetime] = None
    active: bool = True


class FollowUpBase(BaseModel):
    """随访记录基础模型"""
    patient_id: str
    follow_up_type: str
    scheduled_date: datetime
    provider_id: str
    description: str
    questions: List[FollowUpQuestion] = []
    related_records: List[str] = []
    source_alert_id: Optional[str] = Field(default=None, pattern=r"^[0-9a-fA-F]{24}$")
    metadata: Dict[str, Any] = {}


class FollowUpRecordCreate(FollowUpBase):
    """创建随访记录请求"""
    request_id: Optional[str] = Field(default=None, min_length=8, max_length=96, pattern=r"^[A-Za-z0-9_-]+$")
    template_id: Optional[str] = None
    created_by: Optional[str] = None
    reminder_before: Optional[int] = None  # 提前多少分钟提醒


class FollowUpRecordUpdate(BaseModel):
    """更新随访记录请求"""
    follow_up_type: Optional[str] = None
    scheduled_date: Optional[datetime] = None
    provider_id: Optional[str] = None
    description: Optional[str] = None
    questions: Optional[List[FollowUpQuestion]] = None
    related_records: Optional[List[str]] = None
    metadata: Optional[Dict[str, Any]] = None
    status: Optional[FollowUpStatus] = None
    reminder_before: Optional[int] = None


# 随访小结（T73）：单次随访的结构化小结，落 followup_records 顶层增量字段
# followup_summary（存量文档缺省为 None，无 metadata 回退键）
class FollowUpSummaryPayload(BaseModel):
    """随访小结请求体：结论必填，下次计划建议与异常记录可选。"""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    conclusion: str = Field(min_length=1, max_length=2000)
    next_plan_suggestion: Optional[str] = Field(default=None, max_length=2000)
    abnormal_findings: Optional[str] = Field(default=None, max_length=2000)


class CompleteFollowUpRequest(BaseModel):
    """完成随访请求"""
    expected_version: int = Field(..., ge=0, description="读取到的节点 mutation_version；旧节点为0")
    actual_date: datetime = Field(default_factory=datetime.now)
    answers: List[FollowUpAnswer] = []
    notes: Optional[str] = None
    follow_up_result: str = "completed"
    next_follow_up_date: Optional[datetime] = None
    summary: Optional[FollowUpSummaryPayload] = None  # T73 随访小结（可选一并提交）


class CancelFollowUpRequest(BaseModel):
    """取消随访请求"""
    cancel_reason: str
    canceled_by: Optional[str] = None
    reschedule_date: Optional[datetime] = None
    expected_version: Optional[int] = Field(default=None, ge=0)


class RescheduleFollowUpRequest(BaseModel):
    """重新安排随访请求"""
    new_date: datetime
    reason: str
    provider_id: Optional[str] = None
    expected_version: Optional[int] = Field(default=None, ge=0)


class FollowUpHandoffRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    expected_version: int = Field(ge=0, strict=True)
    provider_id: str = Field(min_length=1, max_length=128)
    reason: str = Field(min_length=1, max_length=500)


class FollowUpHandoffCandidate(BaseModel):
    id: str
    name: str
    role: Literal["doctor", "health_manager"]


class FollowUpAppointmentResponseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    expected_version: int = Field(ge=0)
    response: Literal["confirmed", "reschedule_requested"]
    proposed_date: Optional[AwareDatetime] = None
    reason: str = Field(default="", max_length=500)


class FollowUpAppointmentDecisionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    expected_version: int = Field(ge=0)
    decision: Literal["reschedule_accepted", "reschedule_declined"]
    note: str = Field(default="", max_length=500)


class FollowUpAppointmentResponse(BaseModel):
    state: Literal["confirmed", "reschedule_requested", "reschedule_accepted", "reschedule_declined"]
    original_date: datetime
    proposed_date: Optional[datetime] = None
    requested_at: datetime
    reason: str = ""
    decided_at: Optional[datetime] = None
    decision_note: str = ""

    @field_serializer("original_date", "proposed_date", "requested_at", "decided_at", when_used="json")
    def serialize_appointment_timestamps(self, value: Optional[datetime]) -> Optional[str]:
        return format_utc_timestamp(value) if value is not None else None


# 审阅决定（FU01 S5，设计稿 §4.3）：approved=审阅通过（唯一可置 completed 的路径）、
# returned=审阅退回（节点回 awaiting_fill，需新建填报任务重填）
class ReviewDecision(str, Enum):
    APPROVED = "approved"
    RETURNED = "returned"


class ReviewFollowUpRequest(BaseModel):
    """随访审阅请求（FU01 S5）

    evidence 携带答卷确认证据摘要（task_id / response_id / revision /
    definition_hash / submitted_at / verified_at）；无表单随访的手工录入
    审阅可省略 evidence（录入证据在 completion_data.source=manual_entry）。
    """
    expected_version: int = Field(..., ge=0, description="审阅内容对应的 mutation_version；旧节点为0")
    decision: ReviewDecision
    comment: Optional[str] = None
    evidence: Optional[Dict[str, Any]] = None


class FollowUpDispositionRequest(BaseModel):
    """医护手工标记逾期 / 认定失访 / 人工恢复失访（写明原因，入审计）。

    自动逾期标记与失访判定由后台扫描按规则配置执行
    （followup_rule_configs，默认阈值口径待临床确认），本请求是人工通道。
    """
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    reason: str = Field(min_length=1, max_length=500)
    expected_version: Optional[int] = Field(default=None, ge=0)


# 自动逾期/失访规则（T73，默认阈值口径待临床确认：1 天 / 30 天 / 3 次提醒）
class FollowUpDispositionRules(BaseModel):
    """自动逾期/失访规则当前生效值。"""
    enabled: bool = True
    overdue_days: int = Field(ge=0)          # 计划日过后 N 天未完成 -> overdue
    lost_days: int = Field(ge=1)             # 计划日超 N 天仍无响应 -> lost 候选
    lost_reminders: int = Field(ge=0)        # 患者侧提醒已投递 >= M 次仍未响应
    scan_batch: int = Field(ge=1, le=1000)   # 单轮扫描处理上限


class FollowUpDispositionRulesUpdate(BaseModel):
    """规则更新请求（PUT，仅 admin）：缺省字段保持原值。"""
    model_config = ConfigDict(extra="forbid")
    enabled: Optional[bool] = None
    overdue_days: Optional[int] = Field(default=None, ge=0)
    lost_days: Optional[int] = Field(default=None, ge=1)
    lost_reminders: Optional[int] = Field(default=None, ge=0)
    scan_batch: Optional[int] = Field(default=None, ge=1, le=1000)


class ReEvaluateFollowUpRequest(BaseModel):
    """复评请求（FU01 S6，设计稿 §4.4）

    复评 = 新建节点：复制 form_binding / questions / follow_up_type 与
    责任人、模板、提醒配置，写 previous_visit_id 关联；原节点只回写
    next_visit_id 链接字段，不覆盖不改写其余内容（A06）。
    """
    scheduled_date: datetime
    reason: Optional[str] = None
    provider_id: Optional[str] = None  # 缺省继承原节点责任医护


class FollowUpRecordDB(FollowUpBase, TimestampModel):
    """数据库中的随访记录模型（followup_records 集合文档形状）

    S1 起扩展数据正式落顶层：provider_id / template_id / reminder_before /
    completion_data / cancellation_data / next_follow_up_id 全部 Optional，
    存量文档缺省免回填（读取侧按「正式字段优先、metadata.* 回退」兼容，
    见 services/followup_service.followup_from_mongo（FU01 S2 起随访域唯一入口）。
    """
    id: PyObjectId = Field(default_factory=PyObjectId, alias="_id")
    # 覆盖 FollowUpBase 必填声明：存量文档无顶层 provider_id / description
    # （存储字段为 notes），DB 模型须能直接校验存量文档
    provider_id: Optional[str] = None
    description: Optional[str] = None
    created_by: str
    status: FollowUpStatus = FollowUpStatus.SCHEDULED
    actual_date: Optional[datetime] = None
    answers: List[FollowUpAnswer] = []
    notes: Optional[str] = None
    follow_up_result: Optional[str] = None
    next_follow_up_id: Optional[str] = None
    template_id: Optional[str] = None
    reminder_before: Optional[int] = None
    completion_data: Optional[Dict[str, Any]] = None
    cancellation_data: Optional[Dict[str, Any]] = None
    # FU01 S3 节点字段增强（设计稿 §2.1 ①、§五 S3 清单）：全部 Optional，
    # 存量文档缺省免回填。与 S1 已做字段并集核对：provider_id（上）已有不重复；
    # next_visit_id 与 S1 的 next_follow_up_id 暂并存（语义同为链后继，
    # FU02 S6 复评链落地时收敛，避免本切片改写 S1 读取回退链）。
    visit_code: Optional[str] = None                      # 节点↔任务↔远端访视关联键（S4 confirm 核验）
    form_binding: Optional[Dict[str, Any]] = None         # 外部表单绑定（FU01 直传 remote_refs，WP2 升级 binding_id）
    fill_task_ids: List[PyObjectId] = []                  # 关联填报任务反向索引（1..N，多次填报全保留）
    effective_response: Optional[Dict[str, Any]] = None   # 有效答卷选定 {task_id, response_id, revision, submitted_at}（S4 回写）
    review: Optional[Dict[str, Any]] = None               # 审阅证据链（含 history[]，FU02 S5 启用）
    previous_visit_id: Optional[PyObjectId] = None        # 复评链前驱节点（FU02 S6）
    next_visit_id: Optional[PyObjectId] = None            # 复评链后继节点（FU02 S6）
    deleted: bool = False
    deleted_at: Optional[datetime] = None
    deleted_by: Optional[str] = None
    mutation_version: int = 0
    cancellation_operation: Optional[str] = None
    completion_operation: Optional[str] = None
    reschedule_operation: Optional[str] = None
    review_operation: Optional[str] = None        # S5 审阅请求幂等指纹
    re_evaluate_operation: Optional[str] = None   # S6 复评请求幂等指纹
    handoff_operation: Optional[str] = None
    provider_assignment_verified: Optional[bool] = None
    current_evidence: Optional[Dict[str, Any]] = None
    submission_history: List[Dict[str, Any]] = []
    followup_summary: Optional[Dict[str, Any]] = None  # T73 随访小结（增量字段）
    appointment_response: Optional[FollowUpAppointmentResponse] = None
    appointment_response_history: List[FollowUpAppointmentResponse] = []


class FollowUpRecordResponse(FollowUpBase, TimestampModel):
    """随访记录响应模型"""
    id: str
    mutation_version: int = 0
    provider_handed_off: bool = False
    review_responsible_ids: List[str] = Field(default_factory=list)
    source_review_required: Optional[str] = None
    created_by: str
    status: FollowUpStatus
    actual_date: Optional[datetime] = None
    answers: List[FollowUpAnswer] = []
    notes: Optional[str] = None
    follow_up_result: Optional[str] = None
    next_follow_up_id: Optional[str] = None
    template_id: Optional[str] = None
    reminder_before: Optional[int] = None
    completion_data: Optional[Dict[str, Any]] = None
    cancellation_data: Optional[Dict[str, Any]] = None
    # FU01 S5/S6 响应扩展：审阅证据链、有效答卷、复评链与节点关联键对外可见
    # （待审阅工作台/复评链验收口径，设计稿 §4.3、§4.4；全部 Optional 兼容存量响应）
    visit_code: Optional[str] = None
    review: Optional[Dict[str, Any]] = None               # 审阅证据链（含 history[]）
    effective_response: Optional[Dict[str, Any]] = None   # 有效答卷（只能由任务 confirm 写入）
    fill_task_ids: List[str] = []                         # 关联填报任务反向索引
    previous_visit_id: Optional[str] = None               # 复评链前驱
    next_visit_id: Optional[str] = None                   # 复评链后继
    current_evidence: Optional[Dict[str, Any]] = None
    submission_history: List[Dict[str, Any]] = []
    followup_summary: Optional[Dict[str, Any]] = None  # T73 随访小结（存量文档为 None）
    appointment_response: Optional[FollowUpAppointmentResponse] = None
    appointment_response_history: List[FollowUpAppointmentResponse] = []

    @field_serializer("scheduled_date", "created_at", "updated_at", "actual_date", when_used="json")
    def serialize_timestamps(self, value: Optional[datetime]) -> Optional[str]:
        return format_utc_timestamp(value) if value is not None else None

    model_config = ConfigDict(
        from_attributes=True,
        populate_by_name=True,
    )


class FollowUpWorkbenchItem(FollowUpRecordResponse):
    """医护工作台显示信息；姓名不参与授权或身份匹配。"""
    patient_name: Optional[str] = None
    provider_name: Optional[str] = None


class FollowUpWorkbenchPage(BaseModel):
    items: List[FollowUpWorkbenchItem]
    total: int = Field(ge=0)
    skip: int = Field(ge=0)
    limit: int = Field(ge=1, le=100)
    status_counts: Dict[str, int] = {}  # T73 同一过滤流的状态计数（工作台统计呈现）
