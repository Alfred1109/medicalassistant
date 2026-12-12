"""Read-only task runtime. A provider can rank existing work, never invent or execute it."""
import json
from typing import Literal
from app.clinical.content_registry import followup_references
from pydantic import BaseModel, ConfigDict
from app.core.agent_runtime import FOLLOWUP_PREPARATION
from app.core.config import settings
from app.core.llm_transport import complete_text
from app.episodes.context import digest, facts, task_digest
from app.episodes.queue import current_owner
from app.episodes.domain import SIGNALS
from app.services.rehab_publication_service import error, now_utc


class Ranking(BaseModel):
    model_config = ConfigDict(extra="forbid")
    order: list[str]
    lookup: Literal["form", "exercise"] | None = None


async def prepare(options):
    if len(options) < 2:
        return options, "rules", None
    try:
        response = await FOLLOWUP_PREPARATION.invoke(complete_text,
            messages=[{"role": "system", "content": "按随访准备工作的先后顺序排列全部待办代码。"
                       "只返回 JSON 对象，order 为字符串数组，不增删代码。可选 lookup 为检索资料类型：缺评估用 form，训练核验用 exercise，其他不检索。"},
                      {"role": "user", "content": json.dumps({k: SIGNALS[k] for k in options},
                                                             ensure_ascii=False)}])
        ranked = Ranking.model_validate_json(response.choices[0].message.content)
        if sorted(ranked.order) == sorted(options):
            return ranked.order, "model", ranked.lookup
    except Exception:
        # The deterministic worklist is always available, even without a provider.
        pass
    return options, "fallback", None


async def brief(service, plan_id, actor):
    async def snapshot(session, fence=False):
        plan, link = await service.authorized(plan_id, actor, session, fence=fence)
        if not link:
            raise error("EPISODE_REQUIRED", "请先确认疗程")
        return await facts(service.db, plan, link, session)

    before = await service.publication._run(snapshot)
    order, source, lookup = await prepare(before["signals"])

    async def record(session):
        current = await snapshot(session, fence=True)
        if current != before:
            raise error("EPISODE_CHANGED", "分析期间依据已变化，请刷新")
        if current["closed"]:
            raise error("EPISODE_STOPPED", "已结束的方案仅供查阅")
        prior = await service.db.episode_reviews.find_one({
            "plan_id": plan_id, "actor_id": str(actor.id), "task_digest": task_digest(current)}, session=session)
        result = {"reviewed": bool(prior), "source": source, "digest": digest(current), "facts": current,
                  "items": [{"code": k, "text": SIGNALS[k]} for k in order]}
        # Registry rights stay with the assigned reviewer. Never return document bodies to the model.
        allowed = {"form": {"missing", "stale"}, "exercise": {"review", "cycle"}}
        if actor.role == "doctor" and allowed.get(lookup, set()).intersection(order):
            result["references"] = await followup_references(service.db, actor, lookup, session)
        await service.db.episode_briefs.insert_one({
            **result, "actor_id": str(actor.id), "plan_id": plan_id, "at": now_utc(),
            "model": settings.LLM_API_MODEL if source == "model" else None}, session=session)
        return result
    return await service.publication._run(record)


async def review_brief(service, plan_id, actor, payload):
    """Record a team handoff, never settle clinical feedback or close the plan."""
    async def write(session):
        plan, link = await service.authorized(plan_id, actor, session, fence=True)
        if not link:
            raise error("EPISODE_REQUIRED", "请先确认疗程")
        identity = {"plan_id": plan_id, "actor_id": str(actor.id), "digest": payload.digest}
        generated = await service.db.episode_briefs.find_one(identity, session=session)
        if not generated:
            raise error("EPISODE_BRIEF_REQUIRED", "请先准备随访清单")
        current = await facts(service.db, plan, link, session)
        if current["closed"] or digest(current) != payload.digest:
            raise error("EPISODE_CHANGED", "清单依据已变化，请重新准备")
        receipt = digest(identity)
        prior = await service.db.episode_reviews.find_one({"_id": receipt}, session=session)
        if prior:
            if prior["note"] != payload.note:
                raise error("EPISODE_REVIEW_EXISTS", "本次清单已有核对记录")
            return {"reviewed": True}
        owner = current_owner(link)
        if owner and owner["digest"] == task_digest(current) and owner["id"] != str(actor.id):
            raise error("TASK_BUSY", "同事正在处理该待办，请待其释放或领取过期")
        stamp = now_utc()
        await service.db.episode_reviews.insert_one(
            {"_id": receipt, **identity, "task_digest": task_digest(current), "note": payload.note, "at": stamp,
             "episode_id": link["episode_id"], "revision": link["revision"]}, session=session)
        await service.db.episode_plans.update_one({"_id": plan["_id"]}, {"$set": {
            "owner": None, "review_digest": task_digest(current), "reviewed_at": stamp}}, session=session)
        return {"reviewed": True}
    return await service.publication._run(write)
