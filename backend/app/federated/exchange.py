"""Online coordinator. Persist one task and its current encrypted round atomically."""
import time
from datetime import datetime, timezone

from fastapi import HTTPException
from pymongo.errors import DuplicateKeyError

from . import artifacts as a, he, protocol as p


def refuse(message, status=409):
    raise HTTPException(status, detail=message)


def now():
    return datetime.now(timezone.utc)


def overview(task):
    view = {k: task[k] for k in ("id", "name", "status", "version", "created_by", "created_at",
                                 "centers", "rounds", "received", "round", "publication", "decisions")}
    view["sites"] = [{k: row[k] for k in ("center", "n", "correct", "limitations")} for row in task["sites"]]
    return view


async def register(db, manifest, authority, actor):
    spec, _, _ = p.checked_round(manifest, authority, None)
    key = a.digest(manifest)
    task = dict(_id=key, id=key, name=spec["task_id"], authority=authority, manifest=manifest,
                centers=sorted(spec["centers"]), rounds=spec["rounds"] + int(spec["allow_evaluation"]),
                round=1, created_by=actor, created_at=now(), status="running", version=0,
                receipts=[], updates=[], received=[], sites=[], publication=None, decisions=[], commitments=[], training_sets=[])
    try:
        await db.research_tasks.insert_one(task)
    except DuplicateKeyError:
        task = await get_task(db, key, authority)
    return overview(task)


async def get_task(db, key, authority):
    row = await db.research_tasks.find_one({"_id": key, "authority": authority})
    if not row:
        refuse("研究任务不存在或来源不可用", 404)
    return row


async def change(db, task, **fields):
    result = await db.research_tasks.update_one({"_id": task["_id"], "version": task["version"]},
                                               {"$set": fields, "$inc": {"version": 1}})
    if result.matched_count != 1:
        refuse("任务已更新，请刷新后重试")
    task.update(fields, version=task["version"] + 1)
    return overview(task)


def authenticate(task, op, proof, payload):
    spec = task["manifest"]["body"]
    body = proof.get("body", {})
    if not isinstance(body, dict):
        refuse("节点签名无效", 403)
    role, at = body.get("role"), body.get("at")
    if type(at) is not int or abs(time.time() - at) > 60 or not isinstance(role, str):
        refuse("节点凭据过期或无效", 403)
    public = spec["custodian"]["signing"] if role == "custodian" else (
        spec["centers"].get(role[5:]) if role.startswith("node:") else None)
    if not public:
        refuse("节点不在授权范围", 403)
    try:
        body = a.verify(public, proof)
    except ValueError:
        refuse("节点签名无效", 403)
    if body != p.exchange_proof_body(task["id"], role, op, payload, at):
        refuse("节点签名与操作不一致", 403)
    return role


async def exchange(db, task, op, proof, payload):
    role = authenticate(task, op, proof, payload)
    manifest, receipts = task["manifest"], task["receipts"]
    spec, authority = manifest["body"], task["authority"]
    if task["status"] == "cancelled" or time.time() >= spec["expires_at"]:
        refuse("任务已停止或过期")
    previous = receipts[-1] if receipts else None
    if op == "state":
        return {"status": task["status"], "round": task["round"], "previous": previous,
                "received": role[5:] in task["received"] if role.startswith("node:") else len(task["received"]),
                "sites": [row["center"] for row in task["sites"]],
                "model": next((r for r in reversed(receipts) if r["body"]["kind"] == p.RESULT), None)}
    if op == "site" and role.startswith("node:"):
        return await site_report(db, task, role[5:], payload)
    if task["status"] != "running":
        refuse("该任务已结束训练")
    _, context, _ = p.checked_round(manifest, authority, previous)
    evaluation = context["round"] > spec["rounds"]
    if op == "update" and role.startswith("node:"):
        center = role[5:]
        body = a.verify(spec["centers"][center], payload)
        if (set(body) != {"kind", "center", "context", "vector", "dataset"} or body["center"] != center
                or a.digest(body["context"]) != a.digest(context)
                or body["kind"] != (p.EVALUATION_UPDATE if evaluation else p.UPDATE)
                or not isinstance(body["vector"], list)
                or len(body["vector"]) != (2 if evaluation else len(spec["features"]) + 3)
                or not isinstance(body["dataset"], str) or len(body["dataset"]) != 64
                or any(c not in "0123456789abcdef" for c in body["dataset"])):
            refuse("提交与当前轮次不一致")
        if context["round"] > 1:
            original = next(row["dataset"] for row in task["training_sets"] if row["center"] == center)
            if (original == body["dataset"]) == evaluation:
                refuse("留出集完整复用训练样本" if evaluation else "中心训练数据发生变化", 422)
        he.validate_ciphertexts(spec["custodian"]["encryption"], body["vector"])
        for saved in task["updates"]:
            if saved["body"]["center"] == center:
                if saved != payload:
                    refuse("中心本轮已提交不同内容")
                return {"accepted": True}
        await change(db, task, updates=[*task["updates"], payload], received=[*task["received"], center])
        return {"accepted": True}
    if op == "bundle" and role == "custodian":
        if len(task["received"]) < len(task["centers"]):
            return {"waiting": True}
        return {"bundle": p.combine(manifest, authority, previous, task["updates"])}
    if op == "receipt" and role == "custodian":
        if len(task["received"]) != len(task["centers"]):
            refuse("仍有中心未提交")
        chain = [*receipts, payload]
        verified = p.verify_results(manifest, authority, chain)
        fields = dict(receipts=chain, received=[], updates=[], round=len(chain) + 1)
        if len(chain) == 1:
            fields["training_sets"] = [{"center": u["body"]["center"], "dataset": u["body"]["dataset"]}
                                       for u in task["updates"]]
        if verified["complete"]:
            fields.update(status="review", round=len(chain), commitments=[
                {"center": u["body"]["center"], "dataset": u["body"]["dataset"]} for u in task["updates"]])
        await change(db, task, **fields)
        return {"accepted": True}
    refuse("节点无权执行此操作", 403)


async def site_report(db, task, center, envelope):
    if task["status"] != "review":
        refuse("当前未开放中心评价")
    spec = task["manifest"]["body"]
    body = a.verify(spec["centers"][center], envelope)
    required = {"kind", "task", "center", "result", "dataset", "n", "correct", "limitations"}
    n, correct = body.get("n"), body.get("correct")
    commitment = next(row["dataset"] for row in task["commitments"] if row["center"] == center)
    if (set(body) != required or body["kind"] != "research-site-report-v1" or body["task"] != task["id"]
            or body["center"] != center or body["result"] != a.digest(task["receipts"][-1])
            or body["dataset"] != commitment or not spec["allow_evaluation"]
            or type(n) is not int or not spec["min_rows"] <= n <= 100000 or type(correct) is not int
            or not 0 <= correct <= n or not isinstance(body["limitations"], str)
            or not 1 <= len(body["limitations"].strip()) <= 600):
        refuse("中心评价与授权、评估回执或数据不匹配")
    row = dict(center=center, n=n, correct=correct, limitations=body["limitations"], attestation=envelope)
    if any(s["center"] == center for s in task["sites"]):
        if any(s["attestation"] == envelope for s in task["sites"]):
            return {"accepted": True}
        refuse("本中心已签发另一份评价，请重新授权修订任务")
    sites = [*task["sites"], row]
    await change(db, task, sites=sites)
    return {"accepted": True}


async def review(db, task, actor, version, action, outputs, note):
    if task["version"] != version or len(task["decisions"]) >= 100:
        refuse("任务版本已变更或已达到审阅上限")
    event = dict(actor=actor, at=now(), action=action, note=note, outputs=outputs, version=version)
    if action == "cancel" and task["status"] in ("running", "review"):
        return await change(db, task, status="cancelled", decisions=[*task["decisions"], event])
    if task["status"] != "review" or actor == task["created_by"]:
        refuse("结果须由另一位获授权研究人员核对", 403)
    if action == "reject":
        return await change(db, task, status="rejected", decisions=[*task["decisions"], event])
    if action != "approve" or not outputs or len(set(outputs)) != len(outputs):
        refuse("请选择允许发布的结果字段", 422)
    chain = task["receipts"]
    summary = p.verify_results(task["manifest"], task["authority"], chain)
    if not summary["complete"]:
        refuse("签名链尚未完成")
    out = {"task": task["id"], "name": task["name"], "receipt_hash": a.digest(chain[-1]),
           "reviewer": actor, "approved_at": event["at"]}
    if task["manifest"]["body"]["allow_evaluation"]:
        sites = task["sites"]
        if (set(row["center"] for row in sites) != set(task["centers"])
                or sum(row["n"] for row in sites) != summary["n"]
                or sum(row["correct"] for row in sites) != summary["correct"]):
            refuse("各中心评价未收齐或汇总与联合留出集回执不一致")
    elif "sites" in outputs:
        refuse("任务未授权留出集评价")
    if "metrics" in outputs:
        out["metrics"] = {k: summary[k] for k in ("kind", "n", "correct")}
    if "model" in outputs:
        model = next(r for r in reversed(chain) if r["body"]["kind"] == p.RESULT)
        out["model"] = {"features": task["manifest"]["body"]["features"], "weights": model["body"]["weights"],
                        "receipt_hash": a.digest(model)}
    if "sites" in outputs:
        out["sites"] = [{k: row[k] for k in ("center", "n", "correct", "limitations")} for row in task["sites"]]
    return await change(db, task, status="published", publication=out, decisions=[*task["decisions"], event])
