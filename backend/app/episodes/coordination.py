"""Staff-only six-stage copilot. The model may sequence fixed checks, never change facts."""
import json
from datetime import timezone
from typing import Literal

from bson import ObjectId
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from app.core.agent_runtime import CARE_COORDINATION
from app.core.config import settings
from app.core.llm_transport import complete_text
from app.episodes.context import digest, facts, patient_context
from app.episodes.domain import report_periods
from app.episodes.scope import closed
from app.services.rehab_feedback_service import RehabFeedbackService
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
    gaps = {}
    if plan.get("published_version_id") and not closed(plan):
        gaps = await RehabFeedbackService(db).training_gaps(plan_id, plan["patient_id"], plan["published_version_id"], session)
    return {"patient_id": pid, "linked_visit": await linked_visit(db, plan_id, pid, session),
            "training_gaps": gaps,
            "chart": chart.get("revision", 0), "confirmed": reviewed.get("revision", 0),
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
    gaps = state.get("training_gaps") or {}
    prior = state.get("linked_visit") or {}
    adjustments = []
    if gaps:
        adjustments.append("先核实未完成原因，再评估训练时段、动作说明或支持方式是否需要调整")
    if prior.get("abnormal") or prior.get("next_plan"):
        adjustments.append("对照上次随访小结，复核现有目标和后续安排")
    add("plan", "方案", adjustments or recheck or stale or state["blocks"] or state["warnings"] or not state["published"],
        (f"草稿预检：阻断 {state['blocks']} 项，提示 {state['warnings']} 项" if state["draft"] else "无当前草稿")
        + (" · 已有发布版本" if state["published"] else " · 无发布版本"),
        "发布后确认事实有变，请复核在用方案" if recheck else
        "确认事实已变化，请重新保存草稿" if stale else "核对处方依据及禁忌，正式发布须人工签认")
    if adjustments and not state["closed"] and not state["concluded"]:
        items["plan"]["action"] += "。调整建议：" + "；".join(adjustments) + "。未修改处方。"
    execution = (f"全方案自报 {f['reports']} 条 · 已核验 {f['verified']} 条 · 到期未验收 {f['expired_cycles']} 个"
                 if f else "尚未关联疗程")
    if gaps:
        execution += (f"。当前版本近 14 天训练自报：未执行 {gaps.get('not_done', 0)} 条，"
                      f"部分执行 {gaps.get('partial', 0)} 条")
    add("execution", "执行", gaps or f.get("pending_review") or f.get("expired_cycles"), execution,
        "核对原始反馈和执行障碍，自报条数不等于漏训次数" if gaps else "核验训练反馈和周期，不用自报数量推断疗效")
    action = "核对目标复核日及随访安排，预约不限定本方案"
    if prior.get("status") == "in_review":
        action = "上次随访待审阅，先核对录入内容"
    elif prior.get("abnormal"):
        action = "上次已完成随访的小结含异常记录，请核对原文及后续处置"
    elif prior.get("next_plan"):
        action = "上次随访小结含下次计划建议，请核对原文"
    add("followup", "随访", prior.get("abnormal") or prior.get("status") == "in_review"
        or "due" in f.get("signals", []) or not state["visit"] and not state["closed"],
        ("患者下次随访 " + state["visit"] if state["visit"] else "未查到患者后续预约"), action)
    add("quality", "质控", recheck or f.get("stale") or state["ready"] or state["blocks"],
        "疗程已结案" if state["concluded"] else "各方案已结束，待签认疗程" if state["ready"] else
        "评估版本失效" if f.get("stale") else "尚无疗程结案记录",
        "核对结局留痕" if state["concluded"] else "核对证据版本、末次复评及结案条件")
    return items


async def latest_run(db, plan_id, actor, session):
    # Never fall back to an older pending run after handling a newer one.
    return await db.care_agent_runs.find_one(
        {"plan_id": plan_id, "actor_id": str(actor.id)},
        sort=[("at", -1), ("_id", -1)], session=session)


def _result(summary, run, state, actor):
    draft = visit_draft(state) if actor.role == "doctor" else None
    return {**summary, "run": str(run), "linked_visit": state["linked_visit"],
            "periods": report_periods(state["progress"]) if state["progress"] else None,
            "visit_draft": draft, "reassessment": bool(draft and can_reassess(state))}


async def _changes(db, row, state, actor, session):
    """None means current; an empty list means a change outside the visible checks."""
    items = checks(state)
    previous = row["items"]
    changed = [item["title"] for item in items.values() if item not in previous]
    if (row["basis"] != digest(state) or changed or len(previous) != len(items)
            or row.get("role", actor.role) != actor.role):
        return changed
    if row.get("references"):
        if actor.role != "doctor" or row.get("lookup") not in ("form", "exercise"):
            return ["已审资料"]
        from app.clinical.content_registry import followup_references
        refs = await followup_references(db, actor, row["lookup"], session)
        if refs != row["references"]:
            return ["已审资料"]
    return None


async def resume(service, plan_id, actor, run):
    """Read-only: recheck access, current evidence and the approved reference scope."""
    async def read(session):
        state = await snapshot(service, plan_id, actor, session)
        row = await latest_run(service.db, plan_id, actor, session)
        if not row or str(row["_id"]) != run or row.get("choice") or row.get("role") != actor.role:
            return {"status": "unavailable"}
        changes = await _changes(service.db, row, state, actor, session)
        if changes is not None:
            return {"status": "changed", "stages": changes}
        summary = {key: row[key] for key in ("source", "items", "references")}
        return {"status": "current", "patient_id": state["patient_id"], "plan_id": plan_id,
                "advice": _result(summary, run, state, actor)}
    return await service.publication._run(read)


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
            "role": actor.role, "lookup": lookup,
            "basis": digest(before), "model": settings.LLM_API_MODEL if source == "model" else None}, session=session)
        return _result(summary, row.inserted_id, before, actor)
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
        if row.get("choice") or await _changes(service.db, row, current, actor, session) is not None:
            raise error("CARE_CHANGED", "已处理或依据变化，请重新分析")
        stamp = now_utc()
        await service.db.care_agent_runs.update_one(query, {"$set": {
            "choice": choice, "decided_at": stamp}}, session=session)
        return {"recorded": True, "at": utc_iso(stamp)}
    return await service.publication._run(write)


class ScheduleVisit(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    run: str = Field(pattern=r"^[a-f0-9]{24}$")
    scheduled_date: AwareDatetime
    description: str = Field(min_length=1, max_length=300)
    reassess_from: str | None = Field(default=None, pattern=r"^[a-f0-9]{24}$")


async def linked_visit(db, plan_id, pid, session):
    row = await db.care_agent_runs.find_one(
        {"plan_id": plan_id, "visit_patient": pid, "visit_id": {"$exists": True}}, {"visit_id": 1},
        sort=[("decided_at", -1), ("_id", -1)], session=session)
    if not row:
        return None
    key = row["visit_id"]
    # A reschedule cancels its predecessor. Only follow a verified same-patient chain.
    previous = None
    for _ in range(32):
        query = {"_id": ObjectId(key), "patient_id": pid, "deleted": {"$ne": True}}
        if previous:
            query["previous_visit_id"] = previous
        visit = await db.followup_records.find_one(query, {
            "status": 1, "scheduled_date": 1, "next_visit_id": 1, "mutation_version": 1, "follow_up_type": 1,
            "followup_summary.abnormal_findings": 1, "followup_summary.next_plan_suggestion": 1}, session=session)
        if not visit:
            break
        if visit.get("next_visit_id") and ObjectId.is_valid(visit["next_visit_id"]):
            previous, key = key, str(visit["next_visit_id"])
            continue
        summary = (visit.get("followup_summary") or {}) if visit["status"] == "completed" else {}
        return {"id": key, "status": visit["status"], "version": visit.get("mutation_version", 0),
                "phone": visit.get("follow_up_type") == "phone",
                "abnormal": bool(summary.get("abnormal_findings")), "next_plan": bool(summary.get("next_plan_suggestion")),
                "date": utc_iso(visit["scheduled_date"]) if visit.get("scheduled_date") else None}
    return {"status": "unconfirmed"}


def can_reassess(state):
    prior = state["linked_visit"] or {}
    return prior.get("status") == "completed" and prior.get("phone")


def visit_draft(state):
    prior = state["linked_visit"]
    if (state["closed"] or state["concluded"] or not state["progress"] or state["visit"]
            or (prior and prior["status"] not in {"completed", "canceled"})):
        return None
    if state.get("training_gaps"):
        return "电话核对近 14 天训练未完成的原因与所需帮助，记录反馈并复核后续安排。"
    if prior and (prior.get("abnormal") or prior.get("next_plan")):
        return "电话核对上次随访后的变化与后续安排，记录反馈并交医护复核。"
    return ("电话核对训练执行情况，了解未完成原因，记录反馈并确认复核安排。"
            if checks(state)["execution"]["attention"] else "电话了解近期康复情况，核对阶段目标和复核安排。")


async def schedule(service, plan_id, actor, payload):
    from app.core.followup_access import ensure_followup_patient_access
    from app.schemas.followup import FollowUpRecordCreate, ReEvaluateFollowUpRequest
    from app.services.followup_service import FollowupService

    if actor.role != "doctor":
        raise error("CARE_DOCTOR_REQUIRED", "仅医生可从协作助手创建随访", 403)
    owner = str(actor.id)
    when = payload.scheduled_date.astimezone(timezone.utc).replace(tzinfo=None)
    request = {"scheduled_date": when.isoformat(), "description": payload.description}
    if payload.reassess_from:
        request["reassess_from"] = payload.reassess_from

    async def write(session):
        state = await snapshot(service, plan_id, actor, session, fence=True)
        pid = state["patient_id"]
        await ensure_followup_patient_access(service.db, pid, actor, write=True, session=session)
        query = {"_id": ObjectId(payload.run), "plan_id": plan_id, "actor_id": owner}
        runs = service.db.care_agent_runs
        row = await runs.find_one(query, session=session)
        if not row:
            raise error("CARE_NOT_FOUND", "未找到本人的协作记录", 404)
        if row.get("visit_id") and row.get("visit_request") == request and row.get("visit_patient") == pid:
            return {"id": row["visit_id"], "patient_id": pid, "run": payload.run}
        if row.get("choice") or not visit_draft(state) or await _changes(service.db, row, state, actor, session) is not None:
            raise error("CARE_CHANGED", "已处理或依据变化，请重新分析")
        if when <= now_utc():
            raise error("CARE_DATE", "请选择未来的随访时间", 422)
        visits = FollowupService(service.db)
        if payload.reassess_from:
            if not can_reassess(state) or state["linked_visit"]["id"] != payload.reassess_from:
                raise error("CARE_CHANGED", "复评来源已变化，请重新分析")
            visit = await visits.re_evaluate_followup(payload.reassess_from, ReEvaluateFollowUpRequest(
                scheduled_date=when, reason=payload.description, provider_id=owner), operator_id=owner, session=session)
        else:
            visit = await visits.create_followup_record(FollowUpRecordCreate(
                patient_id=pid, provider_id=owner, created_by=owner, follow_up_type="phone",
                scheduled_date=when, description=payload.description), session=session)
        if not visit or visit.patient_id != pid:
            raise error("CARE_CHANGED", "随访对象不一致，请重新分析")
        note = "已安排电话复评" if payload.reassess_from else "已安排电话随访"
        await runs.update_one(query, {"$set": {
            "choice": {"decision": "use", "note": note}, "decided_at": now_utc(),
            "visit_id": visit.id, "visit_patient": pid, "visit_request": request}}, session=session)
        return {"id": visit.id, "patient_id": pid, "run": payload.run}

    return await service.publication._run(write)
