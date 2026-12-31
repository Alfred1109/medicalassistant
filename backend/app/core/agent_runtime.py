"""Bounded model steps. Callers own the authorized tools, evidence and commit gate.

Capabilities are server-defined; prompt text and stored agent metadata cannot grant
new tools. Do not log prompts, identifiers, replies or provider exception bodies.
"""
import asyncio
from dataclasses import dataclass
import logging
from time import monotonic

from app.core.config import settings

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class ModelStep:
    name: str
    timeout: int
    tokens: int | None
    temperature: float

    async def invoke(self, provider, messages, **parameters):
        start = monotonic()
        status = "failed"
        try:
            if settings.AGENT_DISABLE_REASONING and self.name in {
                "agent_query", "patient_reply", "assessment_report", "care_coordination",
            }:
                parameters["reasoning_effort"] = "none"
            elif settings.LLM_REASONING_EFFORT and "reasoning_effort" not in parameters:
                parameters["reasoning_effort"] = settings.LLM_REASONING_EFFORT
            if self.tokens is not None:
                parameters["max_tokens"] = self.tokens
            result = await asyncio.wait_for(provider(
                messages=messages, model=settings.LLM_API_MODEL,
                temperature=self.temperature, **parameters), timeout=self.timeout)
            status = "received"
            return result
        finally:
            log.info("model_step=%s status=%s duration_ms=%d", self.name, status,
                     int((monotonic() - start) * 1000))


PATIENT_REPLY = ModelStep("patient_reply", 30, 2000, 0.2)
EXERCISE_CANDIDATES = ModelStep("exercise_candidates", 25, 2000, 0.2)
FOLLOWUP_PREPARATION = ModelStep("followup_preparation", 20, 1024, 0)
AGENT_QUERY = ModelStep("agent_query", 60, 2000, 0.7)
PLAN_ANALYSIS = ModelStep("plan_analysis", 60, 2000, 0.7)
TRAINING_SUGGESTIONS = ModelStep("training_suggestions", 60, None, 0.2)
CARE_COORDINATION = ModelStep("care_coordination", 20, 1024, 0)
ASSESSMENT_REPORT = ModelStep("assessment_report", 35, 2000, 0.1)
