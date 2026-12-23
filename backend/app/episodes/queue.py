"""Patient-scoped inbox over durable monitoring snapshots, not another task store."""
from datetime import timedelta
from bson import ObjectId
from app.episodes.context import facts, task_digest
from app.core.exceptions import AppBaseException
from app.core.patient_access import assigned_scope_ids
from app.episodes.domain import SIGNALS, pending_stages
from app.episodes.scope import closed
from app.services.rehab_publication_service import utc_iso, now_utc, error


async def pending(service, actor, after):
    service.publication._clinical_writer(actor)

    async def read(session):
        ids = await assigned_scope_ids(service.db, str(actor.id), actor.role, session=session)
        query = {"patient_id": {"$in": [str(pid) for pid in ids]}, "monitoring": "active",
                 "pending.0": {"$exists": True}, "watch_digest": {"$exists": True},
                 "$expr": {"$ne": ["$watch_digest", {"$ifNull": ["$review_digest", None]}]}}
        if after:
            query["_id"] = {"$gt": ObjectId(after)}
        rows = service.db.episode_plans.find(query, session=session).sort("_id", 1).batch_size(21)
        items = []
        async for row in rows:
            plan_id = str(row["_id"])
            try:
                plan, link, patient = await service.authorized_patient(plan_id, actor, session)
            except AppBaseException as exc:
                if exc.status_code in (403, 404):
                    continue
                raise
            if not link or closed(plan):
                continue
            if len(items) == 20:
                return {"items": items, "after": items[-1]["plan_id"]}
            owner = current_owner(link)
            items.append({"owner": owner and {"mine": owner["id"] == str(actor.id),
                                              "name": owner["name"], "until": utc_iso(owner["until"])},
                          "digest": link["watch_digest"], "revision": link.get("task_revision", 0),
                          "patient_name": patient.get("name"), "plan_id": plan_id, "patient_id": row["patient_id"],
                          "name": plan.get("name") or "未命名方案",
                          "checked_at": utc_iso(row["checked_at"]), "due": row["goal"]["due"],
                          "stages": pending_stages(row["pending"]),
                          "tasks": [SIGNALS[code] for code in row["pending"]]})
        return {"items": items, "after": None}
    return await service.publication._run(read)


def current_owner(link):
    owner = link.get("owner")
    if owner and owner["until"] > now_utc() and owner["digest"] == link.get("watch_digest"):
        return owner
    return None


async def take_task(service, plan_id, actor, payload):
    async def write(session):
        plan, link = await service.authorized(plan_id, actor, session, fence=True)
        if (not link or closed(plan) or link["monitoring"] != "active" or not link.get("pending")
                or link.get("task_revision", 0) != payload.revision
                or link.get("watch_digest") != payload.digest or link.get("review_digest") == payload.digest
                or task_digest(await facts(service.db, plan, link, session)) != payload.digest):
            raise error("TASK_CHANGED", "待办已变化，请刷新")
        owner = current_owner(link)
        if owner and owner["id"] != str(actor.id):
            raise error("TASK_BUSY", "同事已领取")
        if payload.action == "release" and not owner:
            raise error("TASK_CHANGED", "领取已过期")
        stamp = now_utc()
        change = {"owner": None if payload.action == "release" else {
            "id": str(actor.id), "name": getattr(actor, "name", None) or "负责医护",
            "until": stamp + timedelta(minutes=30), "digest": payload.digest}}
        await service.db.episode_plans.update_one({"_id": plan["_id"]},
            {"$set": change, "$inc": {"task_revision": 1}}, session=session)
        await service.db.episode_events.insert_one({"plan_id": plan_id, "episode_id": link["episode_id"],
            "actor_id": str(actor.id), "at": stamp, **payload.model_dump()}, session=session)
        return {"revision": payload.revision + 1}
    return await service.publication._run(write)
