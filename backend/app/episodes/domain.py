"""Pure follow-up preparation policy. Signals never assert an outcome."""
from datetime import date, timedelta
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Identifier = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{24}$")]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Evidence(Strict):
    id: Identifier
    version: int = Field(strict=True, ge=0)


class Goal(Strict):
    target: Text
    measure: Text
    due: date


class Assignment(Strict):
    request_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{8,96}$")
    revision: int = Field(strict=True, ge=0)
    episode_id: Identifier | None = None
    goal: Goal
    evidence: list[Evidence] = Field(max_length=100)
    monitoring: Literal["active", "paused", "cancelled"]
    outcome: Literal["tracking", "achieved", "not_achieved", "unknown"] = "tracking"
    conclusion: Text | None = None

    @model_validator(mode="after")
    def consistent(self):
        if len({ref.id for ref in self.evidence}) != len(self.evidence):
            raise ValueError("重复的随访依据")
        if self.outcome != "tracking" and (not self.conclusion or not self.evidence):
            raise ValueError("评价目标需要签认结论和随访依据")
        if self.outcome == "tracking" and self.conclusion:
            raise ValueError("跟踪中不可签认结局")
        return self


SIGNALS = {
    "facts": "病历已更新，请医生复核此前确认的事实",
    "safety": "确认事实有变，请复核在用方案的禁忌与适用性",
    "stale": "关联的随访依据已变更，请重新核对",
    "missing": "尚未关联已审阅的评估依据",
    "review": "有训练反馈待核验",
    "cycle": "有已到期的训练周期待验收",
    "due": "已到目标复核日期，请准备随访",
    "publication": "尚无生效的发布版本",
}


# Stable workflow destinations, independent of translated text and model output.
_SIGNAL_STAGE = {
    "facts": "basis", "safety": "publish", "publication": "publish",
    "review": "progress", "cycle": "progress",
    "stale": "basis", "missing": "basis", "due": "followup",
}


def pending_stages(pending):
    return list(dict.fromkeys(_SIGNAL_STAGE[code] for code in pending if code in _SIGNAL_STAGE))


def plan_overview(facts):
    """Current review reasons, not outstanding queue items or clinical outcomes."""
    pending = facts["signals"]
    steps = [{"stage": stage, "reasons": [
        {"code": code, "text": SIGNALS[code]} for code in pending if _SIGNAL_STAGE.get(code) == stage
    ]} for stage in pending_stages(pending)]
    return {"steps": steps, "periods": report_periods(facts)}


def report_periods(facts):
    end = date.fromisoformat(facts["window_end_exclusive"])
    periods = []
    for offset, count in zip((28, 14), facts["report_windows"], strict=True):
        start = end - timedelta(days=offset)
        periods.append({"start": start.isoformat(), "through": (start + timedelta(days=13)).isoformat(),
                        "count": count})
    return periods


def signals(facts, today):
    issues = []
    if facts.get("fact_version"):
        if facts["fact_source_revision"] != facts["chart_revision"]:
            issues.append("facts")
        if facts["publication"] and facts["publication_fact_version"] != facts["fact_version"]:
            issues.append("safety")
    if facts["stale"]:
        issues.append("stale")
    if not facts["evidence"]:
        issues.append("missing")
    if facts["pending_review"]:
        issues.append("review")
    if facts["expired_cycles"]:
        issues.append("cycle")
    if facts["outcome"] == "tracking" and facts["due"] <= today.isoformat():
        issues.append("due")
    if not facts["publication"]:
        issues.append("publication")
    return issues


class ReviewBrief(Strict):
    digest: str = Field(pattern="^[0-9a-f]{64}$")
    note: Text


class CourseConclusion(Strict):
    request_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{8,96}$")
    episode_id: Identifier
    digest: str = Field(pattern="^[a-f0-9]{64}$")
    outcome: Literal["achieved", "not_achieved", "unknown"]
    conclusion: Text


class TakeTask(Strict):
    digest: str = Field(pattern="^[a-f0-9]{64}$")
    action: Literal["claim", "release"]
    revision: int = Field(ge=0, strict=True)
