"""Institution-authorized research dashboard and signed node exchange."""
import json
import re
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from app.core.auth import get_current_active_user
from app.core.config import settings
from app.db.mongodb import get_database


def private(response: Response):
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/research", tags=["research"], dependencies=[Depends(private)])


def coordinator():
    if not settings.FEDERATED_AUTHORITY_PUBLIC:
        raise HTTPException(503, "尚未配置研究授权公钥")
    try:
        from app.federated import exchange
    except ImportError:
        raise HTTPException(503, "研究协调服务缺少联邦依赖") from None
    return exchange


def can_access_research(user):
    allowed = {x.strip() for x in settings.FEDERATED_RESEARCH_USERS.split(",") if x.strip()}
    return user.role in {"admin", "doctor", "health_manager"} and str(user.id) in allowed


@router.get("/access")
async def access(user=Depends(get_current_active_user)):
    return {"allowed": can_access_research(user)}


async def operator(user=Depends(get_current_active_user)):
    if not can_access_research(user):
        raise HTTPException(403, "本账号未获研究工作台授权")
    return str(user.id)


async def artifact(request, limit):
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > limit:
            raise HTTPException(413, "研究文件超过大小限制")
        raw.extend(chunk)
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError()
        return result
    try:
        obj = json.loads(raw, object_pairs_hook=unique)
        if not isinstance(obj, dict):
            raise ValueError()
        return obj
    except (UnicodeError, ValueError, RecursionError):
        raise HTTPException(422, "研究文件须为有效 JSON 对象") from None


@router.post("/tasks")
async def register(request: Request, actor=Depends(operator), service=Depends(coordinator), db=Depends(get_database)):
    try:
        return await service.register(db, await artifact(request, 128 * 1024), settings.FEDERATED_AUTHORITY_PUBLIC, actor)
    except ValueError:
        raise HTTPException(422, "任务签名、来源、有效期或协议格式不正确") from None


@router.get("/tasks")
async def listing(offset: int = 0, status: Literal["running", "review", "published", "rejected", "cancelled"] | None = None,
                  actor=Depends(operator), service=Depends(coordinator), db=Depends(get_database)):
    if not 0 <= offset <= 100000:
        raise HTTPException(422, "分页无效")
    scope = {"authority": settings.FEDERATED_AUTHORITY_PUBLIC}
    if status:
        scope["status"] = status
    rows = db.research_tasks.find(scope,
                                  {"name": 1, "status": 1, "round": 1, "created_at": 1}).sort(
                                      [("created_at", -1), ("_id", 1)]).skip(offset).limit(51)
    items = [dict(id=r["_id"], name=r["name"], status=r["status"], round=r["round"]) async for r in rows]
    return {"items": items[:50], "more": len(items) > 50, "actor": actor}


@router.get("/tasks/{key}")
async def detail(key: str, actor=Depends(operator), service=Depends(coordinator), db=Depends(get_database)):
    task = await service.get_task(db, key, settings.FEDERATED_AUTHORITY_PUBLIC)
    view = service.overview(task)
    spec = task["manifest"]["body"]
    view.update(features=spec["features"], label=spec["label"], allow_evaluation=spec["allow_evaluation"],
                receipts=[r["body"] for r in task["receipts"]])
    return view


class Decision(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    version: int = Field(ge=0)
    action: Literal["approve", "reject", "cancel"]
    outputs: list[Literal["metrics", "model", "sites"]] = Field(max_length=3)
    note: str = Field(min_length=1, max_length=600)


@router.post("/tasks/{key}/review")
async def review(key: str, data: Decision, actor=Depends(operator), service=Depends(coordinator), db=Depends(get_database)):
    task = await service.get_task(db, key, settings.FEDERATED_AUTHORITY_PUBLIC)
    return await service.review(db, task, actor, data.version, data.action, data.outputs, data.note)


@router.post("/exchange/{key}/{op}")
async def node_exchange(key: str, op: str, request: Request, service=Depends(coordinator), db=Depends(get_database)):
    if op not in {"state", "update", "bundle", "receipt", "site"} or not re.fullmatch("[0-9a-f]{64}", key):
        raise HTTPException(404)
    packet = await artifact(request, 300 * 1024)
    if set(packet) != {"proof", "payload"} or not all(isinstance(v, dict) for v in packet.values()):
        raise HTTPException(422, "节点消息格式无效")
    task = await service.get_task(db, key, settings.FEDERATED_AUTHORITY_PUBLIC)
    try:
        return await service.exchange(db, task, op, packet["proof"], packet["payload"])
    except (ValueError, OverflowError):
        raise HTTPException(422, "节点签名、密文或轮次数据校验失败") from None
