"""Read-only, scoped clinical facts. Only typed aggregates reach the assistant."""
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
from zoneinfo import ZoneInfo

from bson import ObjectId
from app.core.patient_identity import identity_candidates
from app.services.device_health_data import SOURCE_AUTOMATED_SIMULATED
from app.services.rehab_feedback_service import PATIENT_REPORT, REPORT_SCHEMA, RehabFeedbackService
from app.services.rehab_publication_service import RehabPublicationService, utc_iso
from app.episodes.domain import signals
from app.episodes.scope import STOPPED, closed


def today():
    return datetime.now(ZoneInfo("Asia/Shanghai")).date()


def digest(data):
    return sha256(json.dumps(data, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def task_digest(snapshot):
    """The calendar label is audit metadata. Changed counts and due signals still matter."""
    return digest({key: value for key, value in snapshot.items() if key != "window_end_exclusive"})


def approved(patient_id):
    return {"patient_id": str(patient_id), "deleted": {"$ne": True}, "status": "completed",
            "review.decision": "approved"}


async def references(db, patient_id, refs, session):
    if not refs:
        return []
    query = {**approved(patient_id), "$or": [
        {"_id": ObjectId(ref["id"]), "mutation_version": ref["version"]} for ref in refs]}
    return await db.followup_records.find(query, {"_id": 1, "mutation_version": 1},
                                          session=session).sort("_id", 1).to_list(len(refs))


async def facts(db, plan, link, session):
    pid = str(plan["patient_id"])
    plan_id = str(plan["_id"])
    valid = await references(db, pid, link["evidence"], session)
    version = None
    if plan.get("published_version_id") and plan.get("status") not in STOPPED:
        version = await RehabPublicationService(db)._published(plan, session)
    events = {"patient_id": {"$in": identity_candidates([pid])}, "plan_id": plan_id,
              "event_type": PATIENT_REPORT, "schema_version": REPORT_SCHEMA}
    assessments = await db.rehab_assessments.count_documents(
        {"plan_id": plan_id, "patient_id": pid, "deleted": {"$ne": True}}, session=session)
    # Two complete 14-day windows; do not treat report volume as adherence.
    day = today()
    end = datetime.combine(day, datetime.min.time(), ZoneInfo("Asia/Shanghai"))
    middle = end - timedelta(days=14)
    start = middle - timedelta(days=14)
    reports = await db.rehab_execution_events.count_documents(events, session=session)
    counts = []
    for low, high in ((start, middle), (middle, end)):
        counts.append(await db.rehab_execution_events.count_documents(
            {**events, "performed_at": {"$gte": low, "$lt": high}}, session=session))
    verified = await db.rehab_execution_events.count_documents(
        {**events, "clinical_review.status": "verified"}, session=session)
    pending = await RehabFeedbackService(db).has_unverified_training(plan_id, session)
    expired = await db.rehab_training_cycles.count_documents(
        {"plan_id": plan_id, "status": "open", "end_date": {"$lt": day.isoformat()}}, session=session)
    result = {"report_windows": counts, "window_end_exclusive": end.date().isoformat(),
              "episode_id": link["episode_id"], "revision": link["revision"], "publication": str(version["_id"]) if version else None,
              "evidence": [str(row["_id"]) for row in valid], "stale": len(valid) != len(link["evidence"]),
              "assessments": assessments, "reports": reports, "verified": verified, "pending_review": pending,
              "expired_cycles": expired, "due": link["goal"]["due"], "outcome": link["outcome"],
              "closed": closed(plan)}
    chart = await db.clinical_charts.find_one({"_id": pid}, session=session)
    if chart:
        result["chart_revision"] = chart["revision"]
        if chart.get("confirmed_facts"):
            result["fact_version"] = chart["fact_version"]
            result["fact_source_revision"] = chart["confirmed_facts"]["revision"]
            if version:
                result["publication_fact_version"] = (version.get("contraindication_findings") or {}).get("fact_version", 0)
    result["signals"] = [] if result["closed"] else signals(result, day)
    return result


async def patient_context(db, patient_id, session):
    scope = {"patient_id": {"$in": identity_candidates([patient_id])}, "deleted": {"$ne": True}}
    latest = await db.health_data.find_one({
        **scope, "data_type": "vital_sign", "recorded_at": {"$type": "date"},
        "metadata.measurement_source": {"$ne": SOURCE_AUTOMATED_SIMULATED},
        "metadata.simulated": {"$ne": True}}, {"recorded_at": 1}, sort=[("recorded_at", -1)], session=session)
    upcoming = await db.followup_records.find_one({
        **scope, "scheduled_date": {"$gte": datetime.now(timezone.utc)},
        "status": {"$in": ["scheduled", "rescheduled", "awaiting_fill"]}}, {"scheduled_date": 1},
        sort=[("scheduled_date", 1)], session=session)
    return {"patient_id": str(patient_id), "latest_vital_at": utc_iso(latest["recorded_at"]) if latest else None,
            "next_visit_at": utc_iso(upcoming["scheduled_date"]) if upcoming else None}
