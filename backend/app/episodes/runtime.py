"""Reconcile persisted clinician subscriptions after restart and on source changes."""
from asyncio import sleep
import logging
from types import SimpleNamespace
from app.core.exceptions import AppBaseException
from app.episodes.context import digest, facts, task_digest
from app.episodes.service import Episodes
from app.services.rehab_publication_service import now_utc

log = logging.getLogger(__name__)


async def reconcile(db, row):
    service = Episodes(db)
    actor = SimpleNamespace(role="doctor", id=row["confirmed_by"])

    async def update(session):
        plan, link = await service.authorized(str(row["_id"]), actor, session)
        if not link or link["monitoring"] != "active" or link["revision"] != row["revision"]:
            return
        current = await facts(db, plan, link, session)
        signature = task_digest(current)
        if link.get("watch_digest") == signature:
            return
        changes = {"owner": None, "watch_digest": signature, "checked_at": now_utc(), "pending": current["signals"]}
        if current["closed"]:
            changes["monitoring"] = "cancelled"
        await db.episode_plans.update_one({"_id": plan["_id"]}, {"$set": changes}, session=session)
        await db.episode_events.insert_one({"plan_id": str(plan["_id"]), "episode_id": link["episode_id"],
            "revision": link["revision"], "snapshot_digest": digest(current), **changes}, session=session)
    try:
        await service.publication._run(update)
    except AppBaseException as exc:
        if exc.status_code not in (403, 404):
            raise
        await db.episode_plans.update_one({"_id": row["_id"], "revision": row["revision"],
                                          "monitoring": "active"},
                                         {"$set": {"monitoring": "paused", "pending": []}})


async def monitor(db):
    indexed = False
    while True:
        try:
            if not indexed:
                await db.episode_plans.create_index("monitoring")
                await db.episode_plans.create_index([("episode_id", 1), ("patient_id", 1)])
                await db.rehab_episodes.create_index([("patient_id", 1), ("_id", -1)])
                await db.episode_reviews.create_index([("plan_id", 1), ("episode_id", 1), ("at", -1)])
                await db.episode_briefs.create_index([("plan_id", 1), ("actor_id", 1), ("digest", 1)])
                await db.clinical_chart_versions.create_index([("patient_id", 1), ("revision", -1)])
                await db.clinical_fact_versions.create_index([("patient_id", 1), ("record.version", -1)])
                await db.care_agent_runs.create_index([("plan_id", 1), ("actor_id", 1), ("decided_at", -1)])
                await db.care_agent_runs.create_index([("plan_id", 1), ("actor_id", 1), ("at", -1), ("_id", -1)])
                indexed = True
            async for row in db.episode_plans.find({"monitoring": "active"},
                    {"revision": 1, "confirmed_by": 1}).batch_size(50):
                try:
                    await reconcile(db, row)
                except Exception:
                    log.exception("疗程跟踪失败，下轮重试")
        except Exception:
            log.exception("疗程跟踪扫描失败")
        await sleep(300)
