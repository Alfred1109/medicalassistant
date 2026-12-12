"""Account-bound session inventory. Never expose bearer credentials or OIDC subject."""
from datetime import datetime, timezone

from bson import ObjectId
from fastapi import HTTPException
from app.core.patient_access import PatientAccessError, resolve_self_patient_entity
from app.core.user_record import revoke_account_sessions
from app.integrations.identity.service import digest


def timestamp(value):
    return value.replace(tzinfo=timezone.utc).isoformat() if value else None


async def account_center(db, actor, *, native=None, browser=None, target=None):
    now = datetime.utcnow()
    uid = str(actor.id)
    user = await db.users.find_one({"_id": ObjectId(uid), "is_active": True, "role": actor.role})
    if not user:
        raise HTTPException(403, "账号状态已变化")
    if target == "all":
        changed = await db.users.update_one(
            {"_id": user["_id"], "session_generation": user.get("session_generation")},
            {"$set": revoke_account_sessions()})
        if not changed.matched_count:
            raise HTTPException(409, "会话状态已变化")
        return {"signed_out": True}

    rows = []
    def add(kind, key, record, current=False, parent=None):
        rows.append({"id": digest(uid + ":" + kind + ":" + key), "kind": kind,
                     "current": current, "expires": timestamp(record["expires_at"]),
                     "created": timestamp(record.get("created_at")), "parent": parent, "_key": key})

    for entry in user.get("refresh_tokens", []):
        if entry.get("sid") and entry["expires_at"] > now:
            add("web" if entry.get("token_hash") else "native", entry["sid"], entry, entry["sid"] == native)
    bindings = []
    async for binding in db.oidc_principal_bindings.find({"actor_id": uid}):
        active = bool(binding.get("enabled") is True and binding.get("approved_role") == actor.role
                      and binding.get("authorization_revision"))
        bindings.append({"active": active, "verified": timestamp(binding.get("verified_at")),
                         "role": binding.get("approved_role")})
        if not active:
            continue
        scope = {"issuer": binding["issuer"], "subject": binding["subject"],
                 "binding_revision": binding["authorization_revision"],
                 "session_generation": user.get("session_generation"), "expires_at": {"$gt": now}}
        async for source in db.oidc_application_sessions.find(scope):
            key = source["_id"]
            add("oneid", key, source, key == browser)
            parent = rows[-1]["id"]
            async for mini in db.oidc_mini_sessions.find({
                    "actor_id": uid, "source_session_id": key, "expires_at": {"$gt": now}}):
                add("mini", mini["_id"], mini, parent=parent)
    if target:
        row = next((r for r in rows if r["id"] == target), None)
        if not row:
            raise HTTPException(404, "会话不存在或已结束")
        if row["current"]:
            raise HTTPException(409, "请从当前账号菜单退出")
        key = row["_key"]
        if row["kind"] == "oneid":
            await db.oidc_application_sessions.delete_one({"_id": key})
            await db.oidc_mini_sessions.delete_many({"source_session_id": key, "actor_id": uid})
        elif row["kind"] == "mini":
            await db.oidc_mini_sessions.delete_one({"_id": key, "actor_id": uid})
        else:
            await db.users.update_one({"_id": user["_id"]}, {"$pull": {"refresh_tokens": {"sid": key}}})
        return {"revoked": True}
    patient = None
    if actor.role == "patient":
        try:
            patient = await resolve_self_patient_entity(db, actor)
        except PatientAccessError as exc:
            if exc.status_code not in (403, 404):
                raise
    for item in rows:
        del item["_key"]
    return {"bindings": bindings, "patient_id": patient, "sessions": rows}
