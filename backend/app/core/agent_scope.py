"""Platform-level allowlist controlling which patient data domains the assistant may read.

Governance:
- Only `admin` may modify the platform allowlist (persisted with updated_by / updated_at).
- `doctor` and `health_manager` may read the active scope.
- Individual patient records enter the assistant automatically only after doctor review/confirmation
  for reviewed domains (intake, follow-ups, chart).
"""

from datetime import datetime, timezone
from typing import Any

AGENT_SCOPE_COLLECTION = "agent_data_scope_config"
AGENT_SCOPE_DOC_ID = "platform_default"

DEFAULT_AGENT_SCOPE: dict[str, bool] = {
    "published_plans": True,
    "approved_intake": True,
    "approved_followups": True,
    "daily_records": True,
    "pose_analyses": True,
    "confirmed_chart": False,
}

AGENT_SCOPE_KEYS = tuple(DEFAULT_AGENT_SCOPE.keys())


def normalize_agent_scope(raw: dict[str, Any] | None) -> dict[str, bool]:
    scope = dict(DEFAULT_AGENT_SCOPE)
    if isinstance(raw, dict):
        for key in AGENT_SCOPE_KEYS:
            if isinstance(raw.get(key), bool):
                scope[key] = raw[key]
    return scope


async def load_agent_scope(db) -> dict[str, Any]:
    doc = None
    try:
        doc = await db[AGENT_SCOPE_COLLECTION].find_one({"_id": AGENT_SCOPE_DOC_ID})
    except Exception:
        pass
    return {
        "scope": normalize_agent_scope(doc.get("scope") if isinstance(doc, dict) else None),
        "updated_by": doc.get("updated_by") if isinstance(doc, dict) else None,
        "updated_at": doc["updated_at"].isoformat() if isinstance(doc, dict) and isinstance(doc.get("updated_at"), datetime) else None,
    }


async def save_agent_scope(db, values: dict[str, Any], actor_id: str) -> dict[str, Any]:
    scope = normalize_agent_scope(values)
    now = datetime.now(timezone.utc)
    await db[AGENT_SCOPE_COLLECTION].update_one(
        {"_id": AGENT_SCOPE_DOC_ID},
        {"$set": {"scope": scope, "updated_by": str(actor_id), "updated_at": now}},
        upsert=True,
    )
    return {"scope": scope, "updated_by": str(actor_id), "updated_at": now.isoformat()}
