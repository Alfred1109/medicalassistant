"""Institution-assigned service package definitions and grant requests."""

from datetime import timezone
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator


Entitlement = Literal[
    "follow_up",
    "rehabilitation",
    "education",
    "monitoring",
    "assessment",
    "ai_assistant",
    "communication",
    "report",
]
PackageId = Annotated[str, Field(pattern=r"^[a-f0-9]{24}$")]
PatientId = Annotated[str, Field(min_length=1, max_length=128)]


class PackageDefinition(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    request_id: UUID
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=600)
    entitlements: list[Entitlement] = Field(min_length=1, max_length=8)
    duration_days: int | None = Field(default=None, ge=1, le=3650)
    target_tags: list[str] = Field(default_factory=list, max_length=10)
    service_notes: str = Field(default="", max_length=300)

    @model_validator(mode="after")
    def distinct_entitlements(self):
        if len(set(self.entitlements)) != len(self.entitlements):
            raise ValueError("服务权益不可重复")
        cleaned = []
        seen = set()
        for raw in self.target_tags:
            tag = str(raw).strip()
            if tag and tag not in seen:
                if len(tag) > 40:
                    raise ValueError("适用标签长度不能超过 40 个字符")
                seen.add(tag)
                cleaned.append(tag)
        self.target_tags = cleaned
        return self


class PackageGrant(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    request_id: UUID
    package_id: PackageId
    patient_id: PatientId
    starts_at: AwareDatetime
    ends_at: AwareDatetime

    @model_validator(mode="after")
    def valid_period(self):
        for field in ("starts_at", "ends_at"):
            value = getattr(self, field).astimezone(timezone.utc)
            setattr(self, field, value.replace(microsecond=value.microsecond // 1000 * 1000))
        if self.ends_at <= self.starts_at:
            raise ValueError("有效期结束时间须晚于开始时间")
        return self


class PackageRevoke(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    expected_request_id: UUID
    reason: str = Field(min_length=1, max_length=500)
