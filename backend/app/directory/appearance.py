"""Account overrides and independent, revisioned defaults for signed-in workspaces."""
from datetime import datetime, timezone
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from pymongo.errors import DuplicateKeyError

Palette = Literal["peach", "candy", "professional"]
ReadingMode = Literal["system", "standard", "comfortable", "large"]
AppearanceKey = Literal["reading", "palette", "theme", "language", "compactMode", "enableAnimations"]


class PlatformAppearance(BaseModel):
    model_config = ConfigDict(extra="forbid")
    palette: Palette | Literal["role"]
    theme: Literal["light", "dark", "auto"]
    language: Literal["zh-CN", "en-US"]
    reading: ReadingMode = "system"
    compactMode: StrictBool
    enableAnimations: StrictBool


class PlatformWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(strict=True, ge=0, le=9007199254740991)
    ui: PlatformAppearance


FACTORY = PlatformAppearance(palette="role", theme="light", language="zh-CN",
                             compactMode=False, enableAnimations=True)


async def write_revision(collection, identifier, expected, update):
    # Existing accounts without a revision and the first writer both start at zero.
    query = {"_id": identifier}
    if expected is not None:
        query["ui_revision"] = expected or {"$in": [None, 0]}
    try:
        result = await collection.update_one(
            query, {**update, "$inc": {"ui_revision": 1}}, upsert=not expected)
    except DuplicateKeyError:
        # Racing first inserts must not overwrite an already saved revision.
        raise HTTPException(409, detail={"code": "APPEARANCE_CHANGED"}) from None
    if not result.matched_count and result.upserted_id is None:
        raise HTTPException(409, detail={"code": "APPEARANCE_CHANGED"})


async def platform_appearance(db, role):
    row = await db.system_settings.find_one({"_id": "appearance"}) or {}
    ui = PlatformAppearance.model_validate(row["ui"]) if row else FACTORY
    return {"revision": row.get("ui_revision", 0), "ui": ui.model_dump(),
            "role_palette": "peach" if role == "patient" else "professional"}


async def save_platform_appearance(db, actor, payload):
    # Pre-reading clients submit only fields they know. Preserve newer defaults atomically.
    changes = {f"ui.{key}": value for key, value in payload.ui.model_dump(exclude_unset=True).items()}
    await write_revision(db.system_settings, "appearance", payload.revision, {"$set": {
        **changes, "updated_by": str(actor.id), "updated_at": datetime.now(timezone.utc)
    }})
    return await platform_appearance(db, actor.role)
