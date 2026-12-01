"""Validation for explicitly signed clinical quality criteria and report operations."""
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, field_validator, model_validator

PositiveId = Annotated[StrictInt, Field(gt=0, le=9223372036854775807)]
Ratio = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]
Evidence = Annotated[str, Field(min_length=1, max_length=500)]
Token = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{16,80}$")]
Count = Annotated[StrictInt, Field(ge=0, le=100_000)]


class Request(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class IcfCriteria(Request):
    codes: list[Annotated[str, Field(pattern=r"^[bsde][0-9]{1,4}$")]] = Field(min_length=1, max_length=20)
    attainment_qualifier: StrictInt = Field(ge=0, le=4)
    attainment_rate: Ratio
    improvement_points: StrictInt = Field(ge=-4, le=4)
    improvement_rate: Ratio

    @model_validator(mode="after")
    def unique_codes(self):
        if len(self.codes) != len(set(self.codes)):
            raise ValueError("ICF 类目必须唯一")
        return self


class FollowupCriteria(Request):
    completion_rate: Ratio
    overdue_rate: Ratio
    lost_rate: Ratio


class RuleDraft(Request):
    title: Annotated[str, Field(min_length=1, max_length=100)]
    evidence_reference: Evidence
    project_id: PositiveId
    center_ids: list[PositiveId] = Field(min_length=1, max_length=10)
    icf: IcfCriteria | None = None
    followup: FollowupCriteria | None = None
    operation_id: Token

    @model_validator(mode="after")
    def validate_scope(self):
        if len(self.center_ids) != len(set(self.center_ids)) or not (self.icf or self.followup):
            raise ValueError("请选择互不重复的中心和至少一组指标")
        self.center_ids.sort()
        return self


class SigningRequest(Request):
    note: Evidence
    confirm: StrictBool

    @field_validator("confirm")
    @classmethod
    def require_confirmation(cls, value):
        if value is not True:
            raise ValueError("请明确确认后提交")
        return value


class GenerateRequest(Request):
    rule_id: Annotated[str, Field(pattern=r"^[0-9a-f]{24}$")]
    center_ids: list[PositiveId] = Field(min_length=1, max_length=10)
    start: datetime
    end: datetime
    patient_id: Annotated[str, Field(min_length=1, max_length=128)] | None = None
    operation_id: Token

    @model_validator(mode="after")
    def unique_centers(self):
        if len(self.center_ids) != len(set(self.center_ids)):
            raise ValueError("中心不能重复")
        self.center_ids.sort()
        return self


class ReferenceCounts(Request):
    metric: Literal["icf_attainment", "icf_improvement", "followup_completion", "followup_overdue", "followup_lost"]
    numerator: Count
    denominator: Count

    @model_validator(mode="after")
    def valid_counts(self):
        if self.numerator > self.denominator:
            raise ValueError("分子不能大于分母")
        return self


class ReconcileRequest(Request):
    counts: list[ReferenceCounts] = Field(min_length=1, max_length=5)
    evidence_reference: Evidence
    operation_id: Token


class CenterAuthorization(Request):
    project_id: PositiveId
    center_id: PositiveId
    account_id: Annotated[str, Field(min_length=1, max_length=128)]
    evidence_reference: Evidence
    active: StrictBool
    operation_id: Token
