"""Patient rehabilitation report requests."""
from typing import Literal
from datetime import date, datetime
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, model_validator


class ReportPeriod(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["progress", "outcome"] = "progress"
    plan_id: str = Field(pattern=r"^[a-f0-9]{24}$")
    start_date: date
    end_date: date
    refresh_revision: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def validate_period(self):
        today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
        if self.start_date > self.end_date or self.end_date > today:
            raise ValueError("请选择截至今天的有效日期区间")
        if (self.end_date - self.start_date).days >= 366:
            raise ValueError("报告周期最多 366 天")
        return self


class ReportReview(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    expected_revision: int = Field(ge=1)
    conclusion: str = Field(max_length=2000)
    next_steps: str = Field(max_length=2000)
