"""Explicit clinical drafts and immutable patient-visible publication contracts."""
import re
from datetime import datetime, timezone
from typing import Literal
from urllib.parse import urlsplit
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator
from app.schemas.rehab_plan_structure import (
    PrescriptionSchedule, PrescriptionCourse, DietInterventionFields,
    MedicationInterventionFields, PsychologyInterventionFields,
)


class PublicationContent(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=200)
    description: str = Field(min_length=1, max_length=5000)
    goal: str = Field(min_length=1, max_length=2000)
    start_date: datetime
    end_date: datetime | None = None
    frequency: str | None = Field(default=None, max_length=500)
    patient_instructions: str | None = Field(default=None, max_length=5000)

    @field_validator("start_date", "end_date")
    @classmethod
    def aware_utc(cls, value):
        if value is not None:
            if value.tzinfo is None or value.utcoffset() is None:
                raise ValueError("publication dates require an explicit timezone")
            return value.astimezone(timezone.utc)
        return value

    @model_validator(mode="after")
    def chronological(self):
        if self.end_date is not None and self.end_date < self.start_date:
            raise ValueError("end_date must not precede start_date")
        return self


InterventionType = Literal[
    "diet",
    "exercise",
    "medication",
    "psychology",
    "questionnaire",
    "monitoring",
    "education",
    "physiotherapy",
]


class PublicationItem(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    item_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{24}$")
    intervention_type: InterventionType
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=5000)
    training_slots: list[str] | None = Field(default=None, max_length=366)

    @field_validator("training_slots")
    @classmethod
    def training_times(cls, slots, info):
        if slots is None:
            return None
        if info.data.get("intervention_type") != "exercise" or len(set(slots)) != len(slots):
            raise ValueError("只有运动处方可以安排训练，时间不能重复")
        for slot in slots:
            if datetime.strptime(slot, "%Y-%m-%dT%H:%M").isoformat(timespec="minutes") != slot:
                raise ValueError("训练时间须精确到分钟")
        return sorted(slots)

    schedule: PrescriptionSchedule | None = None
    course: PrescriptionCourse | None = None
    # T72 增量字段：执行要求（每行一条的医护执行口径，只随处方下发）
    execution_requirements: list[str] | None = Field(default=None, max_length=50, min_length=1)
    contraindications: list[str] | None = Field(default=None, max_length=100)
    applicability_conditions: list[str] | None = Field(default=None, max_length=100)
    patient_instructions: str | None = Field(default=None, max_length=5000)
    guidance_video_url: str | None = Field(default=None, max_length=500)
    guidance_image_urls: list[str] | None = Field(default=None, max_length=9)
    questionnaire_task_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{24}$")
    questionnaire_phase: Literal["before_training", "after_training"] | None = None
    diet_fields: DietInterventionFields | None = None
    medication_fields: MedicationInterventionFields | None = None
    psychology_fields: PsychologyInterventionFields | None = None

    @field_validator("guidance_video_url")
    @classmethod
    def guidance_video(cls, value):
        if value is None:
            return None
        if re.fullmatch(r"/api/rehabilitation/exercises/media/[0-9a-f]{32}\.(mp4|webm)", value):
            return value
        parsed = urlsplit(value)
        if parsed.scheme in {"http", "https"} and parsed.netloc:
            return value
        raise ValueError("guidance video must be an uploaded file or an http(s) address")

    @field_validator("guidance_image_urls")
    @classmethod
    def guidance_images(cls, value):
        if not value:
            return None
        for entry in value:
            if not isinstance(entry, str) or len(entry) > 500:
                raise ValueError("guidance image url is invalid")
            if re.fullmatch(r"/api/rehabilitation/exercises/media/[0-9a-f]{32}\.(jpg|jpeg|png|webp)", entry):
                continue
            parsed = urlsplit(entry)
            if parsed.scheme in {"http", "https"} and parsed.netloc:
                continue
            raise ValueError("guidance image must be an uploaded file or an http(s) address")
        return value

    @field_validator("execution_requirements")
    @classmethod
    def non_empty_requirements(cls, value):
        if value is None:
            return None
        if any(not entry.strip() or len(entry) > 500 for entry in value):
            raise ValueError("execution requirements must be non-empty lines of at most 500 characters")
        return value

    @model_validator(mode="after")
    def matching_fields_and_positive_schedule(self):
        if self.intervention_type == "questionnaire":
            if not self.questionnaire_task_id:
                raise ValueError("问卷步骤需要关联患者自填任务")
            if self.guidance_video_url or self.guidance_image_urls:
                raise ValueError("问卷步骤通过自填任务执行")
        elif self.questionnaire_task_id or self.questionnaire_phase:
            raise ValueError("问卷任务及填写阶段只能用于问卷步骤")
        for kind in ("diet", "medication", "psychology"):
            if getattr(self, kind + "_fields") is not None and self.intervention_type != kind:
                raise ValueError("intervention-specific fields must match the intervention type")
        if self.schedule:
            for name in ("sets", "reps", "repetitions", "duration_minutes", "days_per_week"):
                value = getattr(self.schedule, name)
                if value is not None and (value <= 0 or (name == "days_per_week" and value > 7)):
                    raise ValueError("schedule quantities must be positive and days_per_week cannot exceed seven")
        return self


class OperationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    request_id: str = Field(min_length=8, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")


class SavePublicationDraft(OperationRequest):
    expected_draft_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{24}$")
    expected_draft_revision: int | None = Field(default=None, ge=0, strict=True)
    content: PublicationContent
    items: list[PublicationItem] = Field(default_factory=list, max_length=200)

    @model_validator(mode="after")
    def expectation_pair(self):
        if (self.expected_draft_id is None) != (self.expected_draft_revision is None):
            raise ValueError("draft identity and revision must be supplied together")
        identities = [item.item_id for item in self.items if item.item_id]
        if len(set(identities)) != len(identities):
            raise ValueError("duplicate prescription item")
        task_ids = [item.questionnaire_task_id for item in self.items if item.questionnaire_task_id]
        if len(set(task_ids)) != len(task_ids):
            raise ValueError("同一份问卷任务在一个训练方案中只能出现一次")
        return self


class GenerationBasis(BaseModel):
    model_config = ConfigDict(extra="forbid")
    followup_id: str = Field(pattern=r"^[0-9a-f]{24}$")
    review_id: str = Field(pattern=r"^[0-9a-f]{24}$")
    submission_id: str = Field(pattern=r"^[0-9a-f]{24}$")
    version: int = Field(ge=0, strict=True)
    source: Literal["manual_entry", "external_form"]
    response_id: int | None = Field(default=None, gt=0, strict=True)
    response_revision: int | None = Field(default=None, gt=0, strict=True)


class GenerationDraftRequest(OperationRequest):
    expected_draft_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{24}$")
    expected_draft_revision: int | None = Field(default=None, ge=0, strict=True)
    content: PublicationContent
    basis: GenerationBasis
    replace_generated: StrictBool = False

    @model_validator(mode="after")
    def expectation_pair(self):
        if (self.expected_draft_id is None) != (self.expected_draft_revision is None):
            raise ValueError("draft identity and revision must be supplied together")
        return self


class GenerateComprehensiveDraft(GenerationDraftRequest):
    pass


class GeneratePublicationDraft(GenerationDraftRequest):
    reviewed_summary: str = Field(min_length=1, max_length=2000)


class ReviewedDraftRule(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    source: Literal["manual_entry", "external_form"]
    definition_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    question_id: str = Field(min_length=1, max_length=100)
    equals: str = Field(min_length=1, max_length=300)
    clinical_reference: str = Field(min_length=1, max_length=500)
    item: PublicationItem
    confirmed: StrictBool

    @model_validator(mode="after")
    def approved_item(self):
        if not self.confirmed:
            raise ValueError("请明确签认规则及其来源")
        if self.item.item_id is not None or self.item.intervention_type == "questionnaire":
            raise ValueError("规则须引用饮食、运动、用药或心理候选")
        if not self.item.description and not self.item.patient_instructions:
            raise ValueError("规则须提供已经核实的候选内容")
        return self


class PublishDraft(OperationRequest):
    draft_id: str = Field(pattern=r"^[0-9a-f]{24}$")
    expected_draft_revision: int = Field(ge=0, strict=True)
    expected_publication_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{24}$")
    confirmed: StrictBool
    # T72 签署声明确认：可选增量字段；前端签署对话框勾选后必须显式为 true，
    # 传 false 直接拒绝（历史调用方不传仍兼容——发布本身自带的 confirmed
    # 确认是签署行为的最低要求）。
    declaration_acknowledged: StrictBool | None = None
    medication_reconciled: StrictBool | None = None
    training_replacement_confirmed: StrictBool | None = None
    confirmation_note: str = Field(min_length=1, max_length=2000)

    @field_validator("confirmed")
    @classmethod
    def explicit_confirmation(cls, value):
        if value is not True:
            raise ValueError("the clinician must explicitly confirm the complete publication")
        return value

    @field_validator("declaration_acknowledged")
    @classmethod
    def signed_declaration(cls, value):
        if value is False:
            raise ValueError("the signature declaration must be acknowledged when supplied")
        return value


class WithdrawPublication(OperationRequest):
    action: Literal["withdraw", "cancel", "archive"] = "withdraw"
    expected_publication_id: str = Field(pattern=r"^[0-9a-f]{24}$")
    reason: str = Field(min_length=1, max_length=2000)


class CompletePublication(OperationRequest):
    expected_publication_id: str = Field(pattern=r"^[0-9a-f]{24}$")
    reassessment_id: str = Field(pattern=r"^[0-9a-f]{24}$")
    expected_reassessment_version: int = Field(ge=0, strict=True)
    confirmed: StrictBool
    note: str = Field(min_length=1, max_length=2000)

    @field_validator("confirmed")
    @classmethod
    def explicit_confirmation(cls, value):
        if not value:
            raise ValueError("the responsible doctor must explicitly confirm completion")
        return value
