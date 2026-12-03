"""Personal layout drafts for administrators. Clinical plans are a separate workflow."""
from typing import Annotated, Literal
from uuid import UUID
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator
from pymongo.errors import DuplicateKeyError

from app.core.auth import get_current_active_user
from app.db.mongodb import get_database


async def layout_admin(user=Depends(get_current_active_user)):
    if user.role != "admin":
        raise HTTPException(403, "需要管理员权限")
    return str(user.id)


def private_response(response: Response):
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/admin/health-plan-drafts", tags=["admin"], dependencies=[Depends(private_response)])
NodeKind = Literal["start", "measurement", "assessment", "education", "exercise", "nutrition", "followup", "end"]


class PlanNode(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    id: UUID
    kind: NodeKind
    name: str = Field(min_length=1, max_length=100)
    timing: str = Field(default="", max_length=120)
    description: str = Field(default="", max_length=1000)


class LayoutDraft(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    revision: int = Field(ge=0, strict=True)
    name: str = Field(min_length=1, max_length=100)
    nodes: list[PlanNode] = Field(max_length=100)

    @model_validator(mode="after")
    def distinct_nodes(self):
        if len(set(node.id for node in self.nodes)) != len(self.nodes):
            raise ValueError("节点编号重复")
        return self


@router.get("")
async def list_drafts(skip: Annotated[int, Query(ge=0)] = 0,
                      owner=Depends(layout_admin), db=Depends(get_database)):
    cursor = db.health_plan_layout_drafts.find(
        {"owner": owner}, {"_id": 0, "id": 1, "name": 1, "revision": 1}
    ).sort([("updated_at", -1), ("_id", 1)]).skip(skip).limit(51)
    entries = await cursor.to_list(length=51)
    return {"items": entries[:50], "has_more": len(entries) > 50}


@router.get("/{draft_id}")
async def read_draft(draft_id: UUID, owner=Depends(layout_admin), db=Depends(get_database)):
    item = await db.health_plan_layout_drafts.find_one(
        {"_id": f"{owner}/{draft_id}"}, {"_id": 0, "owner": 0, "updated_at": 0}
    )
    if item is None:
        raise HTTPException(404, "方案草稿不存在")
    return item


@router.put("/{draft_id}")
async def save_draft(draft_id: UUID, payload: LayoutDraft, owner=Depends(layout_admin), db=Depends(get_database)):
    collection = db.health_plan_layout_drafts
    key = f"{owner}/{draft_id}"
    content = payload.model_dump(mode="json", exclude={"revision"})
    revision = payload.revision + 1
    updated = {"revision": revision, "updated_at": datetime.now(timezone.utc), **content}
    if payload.revision == 0:
        try:
            await collection.insert_one({"_id": key, "owner": owner, "id": str(draft_id), **updated})
            return {"revision": revision}
        except DuplicateKeyError:
            pass
    else:
        result = await collection.update_one({"_id": key, "revision": payload.revision}, {"$set": updated})
        if result.matched_count:
            return {"revision": revision}
    # A write can succeed even if its response is lost. Accept an identical retry.
    existing = await collection.find_one({"_id": key}, {"nodes": 1, "name": 1, "revision": 1})
    if existing and existing["revision"] == revision and all(existing[k] == v for k, v in content.items()):
        return {"revision": revision}
    raise HTTPException(409, "草稿版本已变化，请重新打开或另存为新草稿")
