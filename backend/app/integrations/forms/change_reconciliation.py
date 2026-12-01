"""Compare source answer metadata and resume from a verified source checkpoint."""
from bson import ObjectId
from pymongo.errors import PyMongoError

from app.db.transactions import run_transaction_with_dedup_retry
from app.integrations.forms import models
from app.integrations.forms.change_sync import CURSOR_COLLECTION, CURSOR_ID, _cursor_value
from app.integrations.forms.client import FormPlatformError
from app.integrations.forms.service import FormIntegrationError, _write_task

RUN_ID = "form-changes-v1"
RUNS = "integration_change_reconciliation"
ROWS = "integration_change_reconciliation_rows"
FINDINGS = "integration_change_reconciliation_findings"
AUDIT = "integration_change_reconciliation_audit"
PAGE_SIZE = 50
ACTIVE = {"source_scan", "local_scan", "ready"}
# Polling a page at the same checkpoint refreshes updated_at. Fence the
# checkpoint and prior reconciliation identity, not the polling heartbeat.
CURSOR_FENCE = ("cursor", "last_seq", "source_origin")
REFERENCE_FIELDS = {
    "project_id": "project_id",
    "center_id": "center_id",
    "form_id": "questionnaire_id",
    "subject_id": "subject_id",
}
DIFFERENCE_TYPES = (
    "revision_changed", "status_changed", "unknown_revision",
    "missing_source", "reference_mismatch",
)
COUNT_KEYS = ("source_rows", "local_rows", "matched", "source_only", *DIFFERENCE_TYPES)


def _failure(code, message, status=409):
    return FormIntegrationError(message, error_code=code, status_code=status)


async def _transaction(db, work):
    return await run_transaction_with_dedup_retry(
        db, work, error_code="CHANGE_RECONCILIATION_STORAGE_UNAVAILABLE",
        error_message="历史对账事务未能确认，请重试或检查数据库副本集",
    )


def _public(run):
    if run is None:
        return None
    return {
        "run_id": str(run["run_id"]), "status": run["status"],
        "counts": run["counts"], "differences": run["differences"],
        "has_more": run["status"] in {"source_scan", "local_scan"},
    }


async def status(db):
    return _public(await db[RUNS].find_one({"_id": RUN_ID}))


async def list_differences(db, run_id, *, offset, limit):
    run = await _current_run(db, run_id)
    query = {"run_id": run["run_id"]}
    local_count = sum(run["counts"][key] for key in DIFFERENCE_TYPES)
    total = local_count + run["counts"]["source_only"]
    items = []
    if offset < local_count:
        items = await db[FINDINGS].find(query, {"_id": 0, "run_id": 0}).sort("_id", 1).skip(offset).limit(limit).to_list(limit)
    if len(items) < limit and run["counts"]["source_only"]:
        remaining = limit - len(items)
        source_only = await db[ROWS].find(
            {**query, "compared": False}, {"response_id": 1, "revision": 1, "status": 1},
        ).sort("response_id", 1).skip(max(0, offset - local_count)).limit(remaining).to_list(remaining)
        items.extend({"task_id": None, "response_id": row["response_id"], "reason": "source_only",
                      "local_revision": None, "source_revision": row["revision"],
                      "local_status": None, "source_status": row["status"]} for row in source_only)
    next_offset = offset + len(items)
    return {"items": items, "next_offset": next_offset if items and next_offset < total else None}


def _run_filter(run):
    return {"_id": RUN_ID, "run_id": run["run_id"], "version": run["version"]}


async def _current_run(db, run_id, *, session=None):
    if not ObjectId.is_valid(run_id):
        raise _failure("CHANGE_RECONCILIATION_NOT_FOUND", "未找到历史对账任务", 404)
    run = await db[RUNS].find_one(
        {"_id": RUN_ID, "run_id": ObjectId(run_id)}, session=session,
    )
    if not run:
        raise _failure("CHANGE_RECONCILIATION_NOT_FOUND", "未找到历史对账任务", 404)
    return run


async def _update_run(db, run, fields, *, session=None):
    update = await db[RUNS].update_one(
        _run_filter(run), {"$set": fields, "$inc": {"version": 1}}, session=session,
    )
    if update.matched_count != 1:
        raise _failure("CHANGE_RECONCILIATION_CONFLICT", "对账进度已变化，请刷新状态")
    return {**run, **fields}


def _check_origin(run, client):
    if run.get("source_origin") != _source_origin(client):
        raise _failure("CURSOR_SOURCE_CHANGED", "对账来源已变化，请核对来源配置")


def _source_origin(client):
    try:
        return client.source_origin
    except FormPlatformError as exc:
        raise _failure("CHANGE_SOURCE_UNAVAILABLE", "问卷来源配置无效", 502) from exc


def _scope_invalid(exc):
    return exc.status_code in {403, 410} or exc.remote_code == "invalid_cursor"


async def _snapshot_page(client, run):
    try:
        body = await client.list_change_snapshot(run.get("source_cursor"), limit=PAGE_SIZE)
    except FormPlatformError as exc:
        if run.get("source_cursor") and _scope_invalid(exc):
            raise _failure("CHANGE_RECONCILIATION_EXPIRED", "历史对账窗口已失效，请重新开始") from exc
        raise _failure("CHANGE_SOURCE_UNAVAILABLE", "读取问卷来源的历史对账页失败", 502) from exc

    def invalid():
        return _failure("INVALID_CHANGE_SNAPSHOT", "问卷来源的历史对账页格式无效", 502)

    data = body.get("data") if isinstance(body, dict) else None
    page = body.get("page") if isinstance(body, dict) else None
    if (not isinstance(data, list) or len(data) > PAGE_SIZE or not isinstance(page, dict)
            or type(page.get("has_more")) is not bool):
        raise invalid()
    checkpoint_seq = page.get("checkpoint_seq")
    if type(checkpoint_seq) is not int or checkpoint_seq < 0:
        raise invalid()
    next_cursor = page.get("next_cursor")
    try:
        checkpoint = _cursor_value(page.get("checkpoint_cursor"))
        if page["has_more"]:
            _cursor_value(next_cursor)
            if not data or next_cursor == run.get("source_cursor"):
                raise invalid()
        elif next_cursor is not None:
            raise invalid()
    except FormIntegrationError as exc:
        raise invalid() from exc
    if (run.get("checkpoint") is not None
            and (checkpoint != run["checkpoint"] or checkpoint_seq != run["checkpoint_seq"])):
        raise invalid()
    previous_id = run.get("last_response_id", 0)
    rows = []
    for item in data:
        if not isinstance(item, dict):
            raise invalid()
        response_id, revision, response_status = (item.get(key) for key in ("response_id", "revision", "status"))
        if (type(response_id) is not int or response_id <= previous_id
                or type(revision) is not int or revision < 1
                or response_status not in {"submitted", "voided", "draft", "returned", "restored"}):
            raise invalid()
        refs = {key: item.get(key) for key in REFERENCE_FIELDS}
        if any(value is not None and (type(value) is not int or value <= 0) for value in refs.values()):
            raise invalid()
        rows.append({"response_id": response_id, "revision": revision, "status": response_status, **refs})
        previous_id = response_id
    return rows, {
        "checkpoint": checkpoint, "checkpoint_seq": checkpoint_seq, "source_cursor": next_cursor,
        "status": "source_scan" if page["has_more"] else "local_scan",
        "last_response_id": previous_id,
    }


async def start(db, client, actor_id):
    async def create(session):
        previous = await db[RUNS].find_one({"_id": RUN_ID}, session=session)
        if previous and previous["status"] in ACTIVE:
            _check_origin(previous, client)
            return previous
        cursor = await db[CURSOR_COLLECTION].find_one({"_id": CURSOR_ID}, session=session)
        origin = _source_origin(client)
        if cursor and cursor.get("source_origin") not in {None, origin}:
            raise _failure("CURSOR_SOURCE_CHANGED", "当前同步游标属于其他问卷来源")
        run = {
            "_id": RUN_ID, "run_id": ObjectId(), "version": 0, "status": "source_scan",
            "source_origin": origin,
            "base_cursor": {key: cursor.get(key) for key in CURSOR_FENCE} if cursor else None,
            "base_reconciliation": (cursor.get("reconciliation") or {}).get("run_id") if cursor else None,
            "counts": dict.fromkeys(COUNT_KEYS, 0), "differences": [],
            "started_by": actor_id, "started_at": models.utcnow(),
        }
        if previous is not None:
            run["previous_run_id"] = previous["run_id"]
        await db[RUNS].replace_one({"_id": RUN_ID}, run, upsert=True, session=session)
        return run

    try:
        await db[ROWS].create_index([("run_id", 1), ("compared", 1), ("response_id", 1)])
        await db[FINDINGS].create_index([("run_id", 1), ("_id", 1)])
        run = await _transaction(db, create)
        if run.get("previous_run_id") is not None:
            for collection in (ROWS, FINDINGS):
                await db[collection].delete_many({"run_id": run["previous_run_id"]})
    except PyMongoError as exc:
        raise _failure("CHANGE_RECONCILIATION_STORAGE_UNAVAILABLE", "无法准备对账存储，请重试", 503) from exc
    return _public(run)


def _row_key(run, response_id):
    return f'{run["run_id"]}:{response_id}'


async def _store_source_page(db, run, rows, fields, session):
    for row in rows:
        await db[ROWS].insert_one({
            "_id": _row_key(run, row["response_id"]), "run_id": run["run_id"],
            "compared": False, **row,
        }, session=session)
    counts = {**run["counts"], "source_rows": run["counts"]["source_rows"] + len(rows)}
    return await _update_run(db, run, {**fields, "counts": counts}, session=session)


def _difference(task, source):
    if source is None:
        return "missing_source"
    refs = task.get("remote_refs") or {}
    if any(source[key] is None or source[key] != refs.get(ref) for key, ref in REFERENCE_FIELDS.items()):
        return "reference_mismatch"
    confirmation = task["confirmation"]
    if source["status"] != confirmation.get("remote_status"):
        return "status_changed"
    revision = confirmation.get("revision")
    if type(revision) is not int or revision < 1:
        return "unknown_revision"
    return "revision_changed" if source["revision"] != revision else "matched"


async def _compare_local_page(db, run, session):
    query = {"status": models.TASK_STATUS_CONFIRMED, "confirmation.response_id": {"$type": ["int", "long"]}}
    if run.get("last_task_id") is not None:
        query["_id"] = {"$gt": run["last_task_id"]}
    tasks = await db[models.COLLECTION_NAME].find(query, session=session).sort("_id", 1).limit(PAGE_SIZE + 1).to_list(PAGE_SIZE + 1)
    counts, differences = run["counts"].copy(), run["differences"].copy()
    for task in tasks[:PAGE_SIZE]:
        link_id = (task.get("reviewed_context") or {}).get("patient_link_id")
        if not ObjectId.is_valid(link_id):
            continue
        link = await db.external_patient_links.find_one({
            "_id": ObjectId(link_id), "local_patient_id": task.get("patient_id"),
            "source_origin": run["source_origin"],
        }, projection={"_id": 1}, session=session)
        if not link:
            continue
        confirmation = task["confirmation"]
        response_id = confirmation["response_id"]
        source = await db[ROWS].find_one({"_id": _row_key(run, response_id)}, session=session)
        reason = _difference(task, source)
        counts["local_rows"] += 1
        counts[reason] += 1
        if source and reason != "reference_mismatch":
            await db[ROWS].update_one({"_id": source["_id"]}, {"$set": {"compared": True}}, session=session)
        if reason == "matched":
            attention = task.get("source_reconciliation_attention")
            if attention and attention.get("source_origin") == run["source_origin"]:
                await _write_task(db, task, {"source_reconciliation_attention": None}, session=session)
            continue
        local_revision = confirmation.get("revision")
        local_status = confirmation.get("remote_status")
        difference = {
            "task_id": str(task["_id"]), "response_id": response_id, "reason": reason,
            "local_revision": local_revision if type(local_revision) is int else None,
            "source_revision": source["revision"] if source else None,
            "local_status": local_status if isinstance(local_status, str) else None,
            "source_status": source["status"] if source else None,
        }
        if len(differences) < PAGE_SIZE:
            differences.append(difference)
        await db[FINDINGS].insert_one({"run_id": run["run_id"], **difference}, session=session)
        await _write_task(db, task, {"source_reconciliation_attention": {
            **difference, "source_origin": run["source_origin"], "run_id": run["run_id"],
        }}, session=session)

    more = len(tasks) > PAGE_SIZE
    if not more:
        counts["source_only"] = await db[ROWS].count_documents(
            {"run_id": run["run_id"], "compared": False}, session=session)
    return await _update_run(db, run, {
        "last_task_id": tasks[min(len(tasks), PAGE_SIZE) - 1]["_id"] if tasks else run.get("last_task_id"),
        "counts": counts, "differences": differences, "status": "local_scan" if more else "ready",
    }, session=session)


async def advance(db, client, run_id):
    run = await _current_run(db, run_id)
    _check_origin(run, client)
    if run["status"] not in {"source_scan", "local_scan"}:
        return _public(run)
    rows, fields = None, None
    if run["status"] == "source_scan":
        try:
            rows, fields = await _snapshot_page(client, run)
        except FormIntegrationError as exc:
            if exc.error_code == "CHANGE_RECONCILIATION_EXPIRED":
                await _update_run(db, run, {"status": "stale"})
            raise

    async def save(session):
        current = await _current_run(db, run_id, session=session)
        if current["version"] != run["version"]:
            return current
        if rows is not None:
            return await _store_source_page(db, current, rows, fields, session)
        return await _compare_local_page(db, current, session)

    return _public(await _transaction(db, save))


async def apply(db, client, run_id, *, actor_id, acknowledge_differences):
    run = await _current_run(db, run_id)
    _check_origin(run, client)
    if run["status"] == "applied":
        return _public(run)
    if run["status"] != "ready":
        raise _failure("CHANGE_RECONCILIATION_NOT_READY", "对账尚未完成，不能启用检查点")
    if any(run["counts"][key] for key in (*DIFFERENCE_TYPES, "source_only")) and not acknowledge_differences:
        raise _failure("CHANGE_RECONCILIATION_REVIEW_REQUIRED", "请核对差异后再启用检查点")
    try:
        probe = await client.list_changes(run["checkpoint"], limit=1)
    except FormPlatformError as exc:
        if _scope_invalid(exc):
            await _update_run(db, run, {"status": "stale"})
            raise _failure("CHANGE_RECONCILIATION_EXPIRED", "新检查点已失效，请重新对账") from exc
        raise _failure("CHANGE_SOURCE_UNAVAILABLE", "无法验证新检查点", 502) from exc
    page = probe.get("page") if isinstance(probe, dict) else None
    if not isinstance(page, dict) or page.get("sequence_scope") != "global_filtered":
        raise _failure("INVALID_CHANGE_PAGE", "来源未确认新的增量检查点", 502)

    async def activate(session):
        current = await _current_run(db, run_id, session=session)
        if current["status"] == "applied":
            return current
        previous = await db[CURSOR_COLLECTION].find_one({"_id": CURSOR_ID}, session=session)
        base = run["base_cursor"]
        compare_reconciliation = "base_reconciliation" in run
        prior_reconciliation = ((previous or {}).get("reconciliation") or {}).get("run_id")
        if ((previous is None) != (base is None)
                or (previous and any(previous.get(key) != value for key, value in base.items()))
                or (compare_reconciliation and prior_reconciliation != run["base_reconciliation"])
                or (previous and type(previous.get("last_seq")) is int and previous["last_seq"] > run["checkpoint_seq"])):
            return await _update_run(db, run, {"status": "stale"}, session=session)
        now = models.utcnow()
        receipt = {
            "run_id": run["run_id"], "applied_at": now, "applied_by": actor_id,
            "counts": run["counts"], "differences_acknowledged": acknowledge_differences,
        }
        cursor_fields = {
            "cursor": run["checkpoint"], "last_seq": run["checkpoint_seq"],
            "source_origin": run["source_origin"], "updated_at": now, "last_page": None,
            "reconciliation": receipt,
        }
        if previous:
            fence = {"_id": CURSOR_ID, **base}
            if compare_reconciliation:
                fence["reconciliation.run_id"] = run["base_reconciliation"]
            result = await db[CURSOR_COLLECTION].update_one(
                fence, {"$set": cursor_fields}, session=session,
            )
            if not result.matched_count:
                raise _failure("CHANGE_RECONCILIATION_CONFLICT", "同步游标已推进，请重新对账")
        else:
            await db[CURSOR_COLLECTION].insert_one({
                "_id": CURSOR_ID, "initialized_at": now, "initialized_by": actor_id, **cursor_fields,
            }, session=session)
        await db[AUDIT].insert_one({
            "_id": run["run_id"], **receipt,
            "started_by": run["started_by"], "started_at": run["started_at"],
            "source_origin": run["source_origin"], "checkpoint_seq": run["checkpoint_seq"],
            "previous_last_seq": base["last_seq"] if base else None,
        }, session=session)
        return await _update_run(
            db, run, {"status": "applied", "applied_at": now}, session=session,
        )

    return _public(await _transaction(db, activate))
