"""Patient self-reports against a confirmed, published prescription snapshot."""
import re
from datetime import date, datetime, timezone
from enum import Enum
from typing import Any, Dict, List, Literal
from uuid import UUID

from bson import ObjectId
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.rehab_plan_structure import DOSE_TIME_PATTERN


class PatientExecutionStatus(str, Enum):
    COMPLETED = "completed"
    PARTIAL = "partial"
    NOT_DONE = "not_done"


class MealEstimate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    kcal: float = Field(gt=0, le=10000)
    protein_g: float = Field(ge=0, le=1000)
    fat_g: float = Field(ge=0, le=1000)
    carbs_g: float = Field(ge=0, le=2000)

    @model_validator(mode="after")
    def check_energy(self):
        rough = 4 * (self.protein_g + self.carbs_g) + 9 * self.fat_g
        if not rough or abs(rough - self.kcal) > max(20, self.kcal * 0.35):
            raise ValueError("inconsistent estimate")
        return self


class MealDraft(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    food_and_portions: str = Field(min_length=1, max_length=1500)
    estimate: MealEstimate


class DietDiaryEntry(BaseModel):
    """A patient-reported meal without inferred nutrients or medical conclusions."""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    meal_type: Literal["breakfast", "lunch", "dinner", "snack", "other"]
    food_and_portions: str = Field(min_length=1, max_length=1500)


class ConfirmedMeal(DietDiaryEntry):
    # Patient-reported estimates, not verified nutrition measurements.
    estimate: MealEstimate
    estimate_confirmed: Literal[True]


class MedicationDoseEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scheduled_date: date
    scheduled_time: str = Field(pattern=DOSE_TIME_PATTERN)
    status: Literal["taken", "skipped"]


class PatientFeedbackCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    event_id: UUID
    version_id: str
    prescription_item_id: str
    training_slot: str | None = Field(default=None, min_length=16, max_length=16)
    execution_status: PatientExecutionStatus
    feelings: str = Field(default="", max_length=2000)
    performed_at: datetime
    media_ids: List[str] = Field(default_factory=list, max_length=4)
    diet_log: ConfirmedMeal | DietDiaryEntry | None = None
    medication_log: MedicationDoseEntry | None = None

    @model_validator(mode="after")
    def requires_feedback_details(self):
        if isinstance(self.diet_log, ConfirmedMeal) and not self.media_ids:
            raise ValueError("meal estimate requires a photo")
        if self.diet_log is None and self.medication_log is None and not self.feelings:
            raise ValueError("a patient comment is required without a diet diary entry")
        if self.medication_log is not None:
            expected_status = (PatientExecutionStatus.COMPLETED if self.medication_log.status == "taken"
                               else PatientExecutionStatus.NOT_DONE)
            if self.diet_log is not None or self.media_ids or self.execution_status != expected_status:
                raise ValueError("invalid medication self-report details")
        return self

    @field_validator("media_ids")
    @classmethod
    def distinct_media(cls, value):
        if len(set(value)) != len(value) or any(not re.fullmatch(r"[a-f0-9]{32}", item) for item in value):
            raise ValueError("media identifiers must be distinct stored files")
        return value

    @field_validator("version_id", "prescription_item_id")
    @classmethod
    def valid_identifier(cls, value):
        if not ObjectId.is_valid(value):
            raise ValueError("a valid snapshot identifier is required")
        return str(ObjectId(value))

    @field_validator("performed_at")
    @classmethod
    def utc_milliseconds(cls, value):
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("performed_at must include a timezone")
        value = value.astimezone(timezone.utc)
        return value.replace(microsecond=value.microsecond // 1000 * 1000)


class FeedbackAttachment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    content_type: str
    name: str


class PatientFeedbackResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    event_id: str
    plan_id: str
    version_id: str
    prescription_item_id: str
    training_slot: str | None = Field(default=None, min_length=16, max_length=16)
    execution_status: PatientExecutionStatus
    feelings: str
    performed_at: datetime
    attachments: List[FeedbackAttachment] = Field(default_factory=list)
    recorded_by: str
    created_at: datetime
    cycle_id: str | None = None
    intervention_type: Literal["diet", "exercise", "medication", "psychology"] | None = None
    diet_log: ConfirmedMeal | DietDiaryEntry | None = None
    medication_log: MedicationDoseEntry | None = None
    review_history: List[dict] | None = None
    clinical_review: dict | None = None
    supplements: List[dict] = Field(default_factory=list)


class ClinicalFeedbackReview(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    status: Literal["verified", "return_for_supplement"]
    note: str = Field(default="", max_length=2000)
    expected_revision: int = Field(ge=0, strict=True)

    @model_validator(mode="after")
    def returned_requires_reason(self):
        if self.status == "return_for_supplement" and not self.note.strip():
            raise ValueError("a return note is required")
        return self


class PatientFeedbackSupplement(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    event_id: UUID
    note: str = Field(min_length=1, max_length=2000)
    media_ids: List[str] = Field(default_factory=list, max_length=4)

    @field_validator("media_ids")
    @classmethod
    def distinct_media(cls, value):
        if len(set(value)) != len(value) or any(not re.fullmatch(r"[a-f0-9]{32}", item) for item in value):
            raise ValueError("media identifiers must be distinct stored files")
        return value


class PatientFeedbackResult(BaseModel):
    feedback: PatientFeedbackResponse
    created: bool
    pose_binding_pending: bool = False


class ExecutionWeek(BaseModel):
    completed: int
    records: int
    training_days: int


class FeedbackOverviewDay(BaseModel):
    date: str
    count: int = Field(ge=0)


class FeedbackReviewCounts(BaseModel):
    pending: int = Field(ge=0)
    return_for_supplement: int = Field(ge=0)
    verified: int = Field(ge=0)


class FeedbackOverview(BaseModel):
    days: List[FeedbackOverviewDay]
    review_counts: FeedbackReviewCounts


class PatientFeedbackPage(BaseModel):
    week: ExecutionWeek | None = None
    overview: FeedbackOverview | None = None
    items: List[PatientFeedbackResponse]
    total: int = Field(ge=0)
    skip: int = Field(ge=0)
    limit: int = Field(ge=1, le=100)


class PoseAnalysisResponse(BaseModel):
    has_preview: bool = False
    media_id: str
    plan_id: str
    patient_id: str
    feedback_id: str | None = None
    prescription_item_id: str | None = None
    exercise_name: str = ""
    body_part: str = ""
    status: Literal["pending", "processing", "completed", "failed"]
    video_meta: Dict[str, Any] | None = None
    quality: Dict[str, Any] | None = None
    joint_rom: Dict[str, Any] | None = None
    evaluation: Dict[str, Any] | None = None
    error: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None
    completed_at: datetime | None = None


class PoseReanalyzeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    exercise_name: str | None = Field(default=None, max_length=120)
    body_part: str | None = Field(default=None, max_length=80)
