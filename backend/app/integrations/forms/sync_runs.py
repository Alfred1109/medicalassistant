"""Record the outcome of real catalog and project sync runs."""
from datetime import datetime, timezone

from bson import ObjectId
from fastapi import HTTPException


def public_run(doc):
    return {"id": str(doc["_id"]), "kind": doc["kind"], "project_id": doc["project_id"],
            "status": doc["status"], "started_at": doc["started_at"], "finished_at": doc["finished_at"],
            "created": doc.get("created"), "existing": doc.get("existing"),
            "error_code": doc.get("error_code"), "message": doc.get("message") or ""}


async def record_run(db, *, kind, project_id, actor_id, status, started_at, created=None,
                     existing=None, error_code=None, message=""):
    document = {"_id": ObjectId(), "kind": kind, "project_id": project_id, "actor_id": actor_id,
                "status": status, "started_at": started_at, "finished_at": datetime.now(timezone.utc),
                "created": created, "existing": existing, "error_code": error_code, "message": message}
    await db.integration_runs.insert_one(document)
    return public_run(document)


def _accumulate_summary(summary, run):
    slot = summary.setdefault(run["project_id"], {"project_id": run["project_id"], "attempts": 0,
                                                  "last_success": None, "last_failure": None})
    slot["attempts"] += 1
    if run["status"] == "succeeded" and slot["last_success"] is None:
        slot["last_success"] = run
    if run["status"] == "failed" and slot["last_failure"] is None:
        slot["last_failure"] = run


async def summarize_runs(db):
    """Aggregate newest success/failure and attempt count per project."""
    collection = db.integration_runs
    if hasattr(collection, "aggregate"):
        pipeline = [
            {"$sort": {"finished_at": -1, "_id": -1}},
            {"$group": {
                "_id": "$project_id",
                "attempts": {"$sum": 1},
                "last_success": {"$first": {"$cond": [{"$eq": ["$status", "succeeded"]}, "$$ROOT", None]}},
                "last_failure": {"$first": {"$cond": [{"$eq": ["$status", "failed"]}, "$$ROOT", None]}},
                "success_docs": {"$push": {"$cond": [{"$eq": ["$status", "succeeded"]}, "$$ROOT", "$$REMOVE"]}},
                "failure_docs": {"$push": {"$cond": [{"$eq": ["$status", "failed"]}, "$$ROOT", "$$REMOVE"]}},
            }},
            {"$project": {
                "_id": 0,
                "project_id": "$_id",
                "attempts": 1,
                "last_success": {"$arrayElemAt": ["$success_docs", 0]},
                "last_failure": {"$arrayElemAt": ["$failure_docs", 0]},
            }},
            {"$sort": {"project_id": 1}},
        ]
        rows = []
        async for item in collection.aggregate(pipeline):
            rows.append({
                "project_id": item["project_id"],
                "attempts": item["attempts"],
                "last_success": public_run(item["last_success"]) if item.get("last_success") else None,
                "last_failure": public_run(item["last_failure"]) if item.get("last_failure") else None,
            })
        return rows

    summary = {}
    for run in await list_runs(db, limit=None):
        _accumulate_summary(summary, run)
    return list(summary.values())


async def list_runs(db, limit=50, *, skip=0, project_id=None, kind=None):
    query = {}
    if project_id is not None:
        query["project_id"] = project_id
    if kind is not None:
        query["kind"] = kind
    cursor = db.integration_runs.find(query).sort("finished_at", -1)
    if skip and hasattr(cursor, "skip"):
        cursor = cursor.skip(skip)
        skipped = 0
    else:
        skipped = skip
    rows = []
    seen = 0
    async for row in cursor:
        if seen < skipped:
            seen += 1
            continue
        rows.append(public_run(row))
        if limit is not None and len(rows) >= limit:
            break
    return rows


async def count_runs(db, *, project_id=None, kind=None):
    query = {}
    if project_id is not None:
        query["project_id"] = project_id
    if kind is not None:
        query["kind"] = kind
    collection = db.integration_runs
    if hasattr(collection, "count_documents"):
        return await collection.count_documents(query)
    count = 0
    async for _ in collection.find(query):
        count += 1
    return count


async def load_failed_import(db, run_id):
    if not ObjectId.is_valid(run_id):
        raise HTTPException(422, detail={"code": "INVALID_RUN_ID"})
    row = await db.integration_runs.find_one({"_id": ObjectId(run_id)})
    if not row:
        raise HTTPException(404, detail={"code": "RUN_NOT_FOUND"})
    if row.get("kind") not in {"people_import", "forms_sync"} or row.get("status") != "failed":
        raise HTTPException(409, detail={"code": "RUN_NOT_RETRYABLE"})
    return row
