"""A patient match is necessary but not sufficient to reuse an assessment."""
from bson import ObjectId
from app.core.exceptions import AppBaseException
from app.core.patient_identity import identity_candidates

STOPPED = ("cancelled", "canceled", "archived")


def closed(plan):
    return bool(plan.get("completion")) or plan.get("status") in (*STOPPED, "completed")


async def evidence_filter(db, plan, session):
    """None: unambiguous legacy workflow. Empty: no eligible evidence."""
    if plan.get("episode_id"):
        link = await db.episode_plans.find_one({
            "_id": plan["_id"], "patient_id": str(plan["patient_id"]),
            "episode_id": plan["episode_id"]}, session=session)
        if not link:
            raise AppBaseException("疗程关联异常，请核对档案", status_code=409,
                                   error_code="EPISODE_LINK_INVALID")
        return [{"_id": ObjectId(ref["id"]), "mutation_version": ref["version"]}
                for ref in link["evidence"]]
    other = await db.rehab_plans.find_one({
        "patient_id": {"$in": identity_candidates([plan["patient_id"]])},
        "_id": {"$ne": plan["_id"]}, "deleted": {"$ne": True},
        "$or": [{"published_version_id": {"$type": "string"}, "status": {"$nin": STOPPED}},
                {"episode_id": {"$type": "string"}}]}, {"_id": 1}, session=session)
    return [] if other else None


async def constrain(db, plan, query, session):
    scope = await evidence_filter(db, plan, session)
    if scope is not None:
        query["$or"] = scope or [{"_id": {"$exists": False}}]


async def tracking_summary(db, plan, session=None):
    """Small clinical projection only. Never expose internal notes via patient reads."""
    if not plan.get("episode_id"):
        return None
    row = await db.episode_plans.find_one({"_id": plan["_id"], "episode_id": plan["episode_id"],
                                          "patient_id": str(plan["patient_id"])}, session=session)
    if not row:
        return None
    active = row["monitoring"] == "active" and not closed(plan)
    reviewed = row.get("review_digest") == row.get("watch_digest")
    return {"goal": row["goal"]["target"], "due": row["goal"]["due"],
            "pending": len(row.get("pending", [])) if active and not reviewed else 0,
            "checked_at": row.get("checked_at") if active else None}
