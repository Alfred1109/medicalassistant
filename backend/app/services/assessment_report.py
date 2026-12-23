"""Read-only staff draft. The model selects evidence and review topics, never values or diagnoses."""
from datetime import datetime
from decimal import Decimal
import json
import math

from app.core.agent_runtime import ASSESSMENT_REPORT
from app.core.llm_transport import complete_text
from app.services.rehab_publication_service import utc_iso

DOMAINS = {
    "range_of_motion": ("关节活动度", "两次测量的侧别、体位及主动或被动测量方式是否一致？"),
    "muscle_strength": ("肌肉力量", "是否使用相同的肌力分级标准、测试姿势和阻力条件？"),
    "pain_level": ("疼痛指数", "疼痛记录对应静息还是活动状态？量表和评估时段是否一致？"),
    "functional_status": ("功能状态", "完成同一活动时，是否使用辅助器具或需要他人协助？"),
}


def baseline_blocker(record):
    if not record.get("plan_id"):
        return "no_plan"
    if not isinstance(record.get("created_at"), datetime):
        return "no_date"
    return None


async def baseline(collection, record):
    if baseline_blocker(record):
        return None
    return await collection.find_one({
        "patient_id": record["patient_id"], "plan_id": record["plan_id"],
        "created_at": {"$type": "date", "$lt": record["created_at"]}, "deleted": {"$ne": True},
    }, sort=[("created_at", -1), ("_id", -1)])


def metrics(record, key):
    values = (record or {}).get(key)
    if not isinstance(values, dict):
        return {}
    return {k: v for k, v in values.items() if k.strip() and type(v) in (int, float) and math.isfinite(v)}


def evidence(current, previous):
    rows = []
    for key, (title, _) in DOMAINS.items():
        now, before = metrics(current, key), metrics(previous, key)
        for label in dict.fromkeys([*now, *before]):
            value, prior = now.get(label), before.get(label)
            change = None
            trend = "missing" if value is None else "single"
            if value is not None and prior is not None:
                diff = Decimal(str(value)) - Decimal(str(prior))
                trend = "up" if diff > 0 else "down" if diff < 0 else "same"
                change = format(diff, "+f") if diff else "0"
            rows.append(dict(domain=key, title=title, label=label, value=value, prior=prior,
                             change=change, trend=trend))
    return rows


async def organize(rows):
    # Neither user-entered labels, dates, measurements nor notes cross the model boundary.
    facts = {str(i): [r["domain"], r["trend"]] for i, r in enumerate(rows) if r["value"] is not None}
    if not facts:
        return "empty", [], []
    domains = list(dict.fromkeys(v[0] for v in facts.values()))
    count = min(3, len(facts))
    if len(facts) <= 80:
        try:
            reply = await ASSESSMENT_REPORT.invoke(complete_text, messages=[
                {"role": "system", "content": "为康复评估草稿编排摘要。输入为编号:[维度,数值方向]，single表示无对照。"
                 f"选{count}个不同编号，优先体现不同维度及方向不一致的变化。"
                 "只输出JSON对象：highlights是按叙述顺序排列的字符串编号数组，"
                 "review是按复核优先级排列的全部已有维度英文键数组，不能重复。"},
                {"role": "user", "content": json.dumps(facts)}])
            plan = json.loads(reply.choices[0].message.content)
            ids, review = plan["highlights"], plan["review"]
            if (isinstance(ids, list) and len(ids) == len(set(ids)) == count and set(ids) <= facts.keys()
                    and isinstance(review, list) and sorted(review) == sorted(domains)):
                return "model", [int(i) for i in ids], review
        except Exception:
            pass
    order = sorted(facts, key=lambda i: facts[i][1] not in ("up", "down"))
    return "rules", [int(i) for i in order[:count]], domains


def synthesis(rows, review):
    if not review:
        return ""
    findings = []
    for key in review:
        paired = [r["trend"] for r in rows if r["domain"] == key and r["change"] is not None]
        if paired:
            title = DOMAINS[key][0]
            directions = {"up": "升高", "down": "降低", "same": "持平"}
            if len(set(paired)) == 1:
                prefix = f"{len(paired)} 项" if len(paired) > 1 else ""
                qualifier = "均" if prefix else ""
                findings.append(f"{prefix}{title}记录值{qualifier}{directions[paired[0]]}")
            else:
                counts = [f"{paired.count(t)} 项{word}" for t, word in directions.items() if t in paired]
                findings.append(f"{title}记录中，" + "、".join(counts))
    if not findings:
        return "本次可作为后续复评的参照，暂无同名数值可判断变化。"
    text = "与上次相比，" + "；".join(findings) + "。"
    if not any(r["domain"] == "functional_status" and r["change"] is not None for r in rows):
        text += "缺少功能状态对照，尚不能判断日常活动能力是否变化。"
    return text


async def draft(current, previous):
    rows = evidence(current, previous)
    source, selection, review = await organize(rows)
    highlights = []
    for i in selection:
        row = rows[i]
        value = row["value"]
        if row["prior"] is None:
            text = f"本次记录为 {value}，无同名对照"
        elif row["trend"] == "same":
            text = f"两次均为 {value}"
        else:
            text = f"由 {row['prior']} 变为 {value}（{row['change']}）"
        highlights.append(f"{row['title']} · {row['label']}：{text}。")
    return {
        "id": str(current["_id"]), "patient_id": str(current["patient_id"]),
        "date": utc_iso(current["created_at"]) if isinstance(current.get("created_at"), datetime) else None,
        "previous_date": utc_iso(previous["created_at"]) if previous else None,
        "baseline_status": "matched" if previous else baseline_blocker(current) or "no_prior",
        "source": source, "rows": rows, "highlights": highlights, "synthesis": synthesis(rows, review),
        "missing": [title for key, (title, _) in DOMAINS.items() if not metrics(current, key)],
        "questions": [DOMAINS[key][1] for key in review], "notes": current.get("notes"),
    }
