"""Period comparisons and non-persisting AI suggestions for clinician review."""
from collections import defaultdict
import json
from pydantic import BaseModel, ConfigDict, Field

from app.services.rehab_feedback_snapshot import snapshot_feedback_type
from app.core.agent_runtime import ASSESSMENT_REPORT
from app.core.llm_transport import complete_text
from app.services.assessment_report import evidence
from app.services.rehab_publication_service import error, utc_iso


def paired(before, after, source, time_key, domain=None, title=None):
    if not before or not after or before[time_key] >= after[time_key]:
        return []
    rows = []
    for metric in evidence(after, before):
        if metric["change"] is None:
            continue
        rows.append({**metric, "source": source, "domain": domain or metric["domain"],
                     "title": title or metric["title"], "from": utc_iso(before[time_key]),
                     "to": utc_iso(after[time_key])})
    return rows


def icf_values(record):
    return {"assessed_at": record["assessed_at"], "functional_status": {
        f"{item['name']}（{item['code']}）": item["qualifier"] for item in record["items"]
        if item.get("qualifier_kind") == "numeric" and type(item.get("qualifier")) is int
        and 0 <= item["qualifier"] <= 4}}


async def video_pairs(db, events, session):
    # Compare only within one prescription version/item. One observation per feedback.
    query = {**events, "clinical_review.status": "verified",
             "execution_status": {"$in": ["completed", "partial"]}}
    groups = defaultdict(list)
    cursor = db.rehab_execution_events.aggregate([
        {"$match": query},
        *snapshot_feedback_type(),
        {"$match": {"_feedback_type": "exercise"}},
        {"$project": {"performed_at": 1, "version_id": 1, "prescription_item_id": 1,
                      "attachments": 1, "supplements.attachments": 1, "feedback": {"$toString": "$_id"}}},
        {"$lookup": {"from": "rehab_pose_analyses", "localField": "feedback", "foreignField": "feedback_id",
                     "pipeline": [{"$match": {"plan_id": events["plan_id"], "patient_id": events["patient_id"],
                         "status": "completed", "demo_fixture": {"$ne": True}, "quality.person_detected": True, "quality.warnings": [],
                         "evaluation.assessment": {"$in": ["adequate", "partial", "inadequate"]}}},
                         {"$sort": {"completed_at": -1, "_id": -1}}, {"$limit": 1},
                         {"$project": {"exercise_name": 1, "media_id": 1, "prescription_item_id": 1, "joint_rom": 1}}],
                     "as": "pose"}},
        {"$unwind": "$pose"}, {"$sort": {"performed_at": 1, "_id": 1}},
    ], session=session)
    async for row in cursor:
        pose = row["pose"]
        item = row.get("prescription_item_id")
        if not item or not row.get("version_id") or item != pose.get("prescription_item_id"):
            continue
        media = {attachment["id"] for entry in [row, *(row.get("supplements") or [])]
                 for attachment in entry.get("attachments") or []
                 if attachment.get("id") and attachment.get("content_type", "").startswith("video/")}
        if pose.get("media_id") not in media:
            continue
        angles = {f"{v.get('label') or key}（°）": v.get("range_deg")
                  for key, v in (pose.get("joint_rom") or {}).items() if isinstance(v, dict)
                  and type(v.get("samples")) is int and v["samples"] >= 3}
        groups[row["version_id"], item, pose.get("exercise_name") or "训练动作"].append(
            {"performed_at": row["performed_at"], "range_of_motion": angles})
    return [metric for (_, _, name), records in groups.items() for metric in paired(
        records[0], records[-1], "video", "performed_at", "video", name + " · 视频角度范围")]


async def comparisons(db, events, session):
    scope = {"patient_id": events["patient_id"], "deleted": {"$ne": True}}
    period = events["performed_at"]
    query = {**scope, "plan_id": events["plan_id"], "created_at": period}

    async def endpoint(collection, filters, key, direction):
        return await collection.find_one(filters, sort=[(key, direction), ("_id", direction)], session=session)

    first = await endpoint(db.rehab_assessments, {**query, "assessment_type": "initial"}, "created_at", 1)
    last = await endpoint(db.rehab_assessments, {**query, "assessment_type": {"$in": ["follow_up", "discharge"]}},
                          "created_at", -1)
    result = paired(first, last, "plan", "created_at")
    # ICF is patient-level context, not evidence of causality for this prescription.
    icf = {**scope, "assessed_at": period, "source": {"$in": ["manual", "followup", "plan"]}}
    a = await endpoint(db.icf_assessments, icf, "assessed_at", 1)
    b = await endpoint(db.icf_assessments, icf, "assessed_at", -1)
    if a and b and a.get("source") == b.get("source"):
        result.extend(paired(icf_values(a), icf_values(b), "icf", "assessed_at", "icf", "同期 ICF 限定值"))
    result.extend(await video_pairs(db, events, session))
    return result


class Suggestion(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    conclusion: str = Field(min_length=1, max_length=1400)
    next_steps: str = Field(min_length=1, max_length=1400)


async def compose(snapshot):
    rows = snapshot["comparisons"]
    if not rows:
        raise error("REPORT_EVIDENCE_MISSING", "本期缺少可对照的记录，请补充复评或调整日期。", 422)
    # Never transmit names, free text, dates, identifiers, media or raw measurements.
    directions = defaultdict(list)
    for row in rows:
        directions[row["domain"]].append(row["trend"])
    facts = {key: sorted(set(values))
             for key, values in directions.items()}
    coverage = {"活动反馈": "training_count", "未执行记录": "missed_count", "饮食记录": "diet_count",
                "同期日记": "diary_days", "核验反馈": "verified_feedback_count", "验收周期": "accepted_cycle_count",
                "审阅随访": "followup_count", "核验问卷": "questionnaire_count", "同期体征": "measurements"}
    facts["资料来源"] = [label for label, key in coverage.items() if snapshot.get(key)]
    try:
        reply = await ASSESSMENT_REPORT.invoke(complete_text, messages=[
            {"role": "system", "content": (
                "你为康复医生起草简短中文康复效果报告。仅输出 JSON 对象，conclusion 为观察到的变化和局限，"
                "next_steps 用患者能理解的口语，写下一次复评时可与医护沟通的一个具体问题。不要要求患者核对系统数据、审核记录或推测缺失原因。"
                "输入为各维度记录值出现过的变化方向（up 升高、same 持平、down 降低），不含次数。"
                "资料来源仅表示存在相应记录，不能推断记录内容或完整性。"
                "只描述输入提供的维度与方向，保留相反方向，不写任何数字、疾病、治疗处方或未提供的事实。"
                "icf 是患者同期限定值，video 是视频角度范围而非临床关节活动度。不能据此推断达标、疗效或因果。"
                "每段不超过一百五十字。")},
            {"role": "user", "content": json.dumps(facts, ensure_ascii=False)}])
        draft = Suggestion.model_validate_json(reply.choices[0].message.content)
        if any(c.isdigit() for c in draft.conclusion + draft.next_steps):
            raise ValueError("unexpected quantity")
    except Exception:
        raise error("REPORT_AI_UNAVAILABLE", "AI 未返回可用草稿。可重试或根据对照记录手动撰写。", 503) from None
    return draft.model_dump()
