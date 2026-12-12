"""Staff-only six-stage copilot. The model may sequence fixed checks, never change facts."""
import json
from typing import Literal

from bson import ObjectId
from pydantic import BaseModel, ConfigDict, Field

from app.core.agent_runtime import CARE_COORDINATION
from app.core.config import settings
from app.core.llm_transport import complete_text
from app.episodes.context import digest, facts, patient_context
from app.episodes.scope import closed
from app.services.rehab_publication_service import error, now_utc, utc_iso


class Sequence(BaseModel):
    model_config = ConfigDict(extra="forbid")
    order: list[str]
    lookup: Literal["form", "exercise"] | None = None


class Decision(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    run: str = Field(pattern=r"^[a-f0-9]{24}$")
    decision: Literal["use", "dismiss"]
    note: str = Field(min_length=1, max_length=300)


async def snapshot(service, plan_id, actor, session, *, fence=False):
    plan, link = await service.authorized(plan_id, actor, session, fence=fence)
    pid = str(plan["patient_id"])
    db = service.db
    chart = await db.clinical_charts.find_one({"_id": pid}, session=session) or {}
    reviewed = chart.get("confirmed_facts") or {}
    draft = (await service.publication._draft_response(plan, session)).get("draft") or {}
    checks = draft.get("contraindication_findings") or {}
    progress = await facts(db, plan, link, session) if link else {}
    course = await service.course_state(link, session) if link else {}
    context = await patient_context(db, pid, session)
    return {"chart": chart.get("revision", 0), "confirmed": reviewed.get("revision", 0),
            "fact_version": reviewed.get("version", 0), "progress": progress,
            "draft": draft.get("id"), "draft_revision": draft.get("revision"),
            "blocks": len(checks.get("blocks", [])), "warnings": len(checks.get("warnings", [])),
            "checked_facts": checks.get("fact_version", 0),
            "published": plan.get("published_version_id"), "closed": closed(plan),
            "course_digest": course.get("digest"), "concluded": bool(course.get("closure")),
            "ready": bool(course.get("ready")), "visit": context["next_visit_at"]}


def checks(state):
    f = state["progress"]
    items = {}

    def add(code, title, attention, evidence, action):
        items[code] = {"code": code, "title": title, "attention": bool(attention),
                       "evidence": evidence, "action": action}

    chart, confirmed = state["chart"], state["confirmed"]
    add("chart", "病历", not chart or confirmed != chart,
        f"病历第 {chart} 版 · 确认依据第 {confirmed} 版" if chart else "未录入病历",
        "请医生核对本次病历与已确认事实" if chart else "先补录病历，不由模型推断诊断")
    add("assessment", "评估", not f.get("evidence") or f.get("stale"),
        f"有效随访依据 {len(f.get('evidence', []))} 条" if f else "方案未关联疗程",
        "核对已审阅的评估版本" if f else "先确认目标并关联评估")
    stale = state["draft"] and state["fact_version"] != state["checked_facts"]
    recheck = "safety" in f.get("signals", [])
    add("plan", "方案", recheck or stale or state["blocks"] or state["warnings"] or not state["published"],
        (f"草稿预检：阻断 {state['blocks']} 项，提示 {state['warnings']} 项" if state["draft"] else "无当前草稿")
        + (" · 已有发布版本" if state["published"] else " · 无发布版本"),
        "发布后确认事实有变，请复核在用方案" if recheck else
        "确认事实已变化，请重新保存草稿" if stale else "核对处方依据及禁忌，正式发布须人工签认")
    add("execution", "执行", f.get("pending_review") or f.get("expired_cycles"),
        f"自报 {f['reports']} 条 · 已核验 {f['verified']} 条 · 到期未验收 {f['expired_cycles']} 个" if f else "未汇总",
        "核验训练反馈和周期，不用自报数量推断疗效")
    add("followup", "随访", "due" in f.get("signals", []) or not state["visit"] and not state["closed"],
        ("患者下次随访 " + state["visit"] if state["visit"] else "未查到患者后续预约"),
        "核对目标复核日及随访安排，预约不限定本方案")
    add("quality", "质控", recheck or f.get("stale") or state["ready"] or state["blocks"],
        "疗程已结案" if state["concluded"] else "各方案已结束，待签认疗程" if state["ready"] else
        "评估版本失效" if f.get("stale") else "尚无疗程结案记录",
        "核对结局留痕" if state["concluded"] else "核对证据版本、末次复评及结案条件")
    return items


async def coordinate(service, plan_id, actor):
    pub = service.publication
    before = await pub._run(lambda session: snapshot(service, plan_id, actor, session))
    items = checks(before)
    order = sorted(items, key=lambda k: not items[k]["attention"])
    source, lookup = "rules", None
    try:
        response = await CARE_COORDINATION.invoke(complete_text, messages=[
            {"role": "system", "content": "按康复工作顺序排列所有阶段代码，true 为需关注，优先处理。"
             "只输出 JSON：order 为全部代码数组；可选 lookup 为评估 form 或训练 exercise。"},
            {"role": "user", "content": json.dumps({k: v["attention"] for k, v in items.items()})}])
        result = Sequence.model_validate_json(response.choices[0].message.content)
        if sorted(result.order) == sorted(items):
            order = sorted(result.order, key=lambda k: not items[k]["attention"])
            source, lookup = "model", result.lookup
    except Exception:
        pass

    async def record(session):
        if before != await snapshot(service, plan_id, actor, session, fence=True):
            raise error("CARE_CHANGED", "分析期间依据变化，请重新分析")
        refs = []
        if actor.role == "doctor" and lookup and items[{"form": "assessment", "exercise": "execution"}[lookup]]["attention"]:
            from app.clinical.content_registry import followup_references
            refs = await followup_references(service.db, actor, lookup, session)
        summary = {"source": source, "items": [items[k] for k in order], "references": refs}
        row = await service.db.care_agent_runs.insert_one({
            **summary, "plan_id": plan_id, "actor_id": str(actor.id), "at": now_utc(),
            "basis": digest(before), "model": settings.LLM_API_MODEL if source == "model" else None}, session=session)
        return {**summary, "run": str(row.inserted_id)}
    return await pub._run(record)


async def decide(service, plan_id, actor, payload):
    async def write(session):
        current = await snapshot(service, plan_id, actor, session, fence=True)
        query = {"_id": ObjectId(payload.run), "plan_id": plan_id, "actor_id": str(actor.id)}
        row = await service.db.care_agent_runs.find_one(query, session=session)
        if not row:
            raise error("CARE_NOT_FOUND", "未找到本人的协作记录", 404)
        choice = payload.model_dump(exclude={"run"})
        if row.get("choice") == choice:
            return {"recorded": True, "at": utc_iso(row["decided_at"])}
        if row.get("choice") or row["basis"] != digest(current):
            raise error("CARE_CHANGED", "已处理或依据变化，请重新分析")
        stamp = now_utc()
        await service.db.care_agent_runs.update_one(query, {"$set": {
            "choice": choice, "decided_at": stamp}}, session=session)
        return {"recorded": True, "at": utc_iso(stamp)}
    return await service.publication._run(write)
