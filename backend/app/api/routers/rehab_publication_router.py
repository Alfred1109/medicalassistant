"""Explicit clinical publication and strictly projected patient reads."""
from datetime import date
from typing import Literal
from fastapi import APIRouter, Depends, Query, Response
from app.episodes.domain import Assignment, ReviewBrief, CourseConclusion, TakeTask
from app.episodes.service import Episodes
from app.episodes import coordination
from app.episodes.assistant import brief, review_brief
from app.episodes.queue import pending, take_task
from app.core.auth import get_current_active_user
from app.db.mongodb import get_database
from app.schemas.rehab_publication import (
    CompletePublication, GenerateComprehensiveDraft, GeneratePublicationDraft, PublishDraft, ReviewedDraftRule, SavePublicationDraft,
    WithdrawPublication,
)
from app.services.rehab_feedback_service import RehabFeedbackService
from app.services.rehab_publication_service import RehabPublicationService


def private(response: Response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"


router = APIRouter(prefix="/rehabilitation/publications", tags=["康复方案发布"],
                   dependencies=[Depends(private)])


def service(db=Depends(get_database)):
    return RehabPublicationService(db)


@router.get("/my-training-day")
async def my_training_day(day: date, actor=Depends(get_current_active_user), db=Depends(get_database)):
    return await RehabFeedbackService(db).training_day(actor, day)


@router.get("/my-plans")
async def my_plans(intervention: Literal["diet", "exercise"] | None = None,
                   skip: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=100),
                   actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.patient_list(actor, skip=skip, limit=limit, intervention=intervention)


@router.get("/my-plans/{plan_id}")
async def patient_plan(plan_id: str, actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.patient_detail(plan_id, actor)


@router.get("/plans/{plan_id}/draft")
async def draft(plan_id: str, actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.draft(plan_id, actor)


@router.put("/plans/{plan_id}/draft")
async def save_draft(plan_id: str, payload: SavePublicationDraft,
                     actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.save_draft(plan_id, actor, payload)


@router.get("/plans/{plan_id}/draft/generation-basis")
async def generation_basis(plan_id: str, actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.generation_basis(plan_id, actor)


@router.post("/plans/{plan_id}/draft/generate")
async def generate_draft(plan_id: str, payload: GeneratePublicationDraft,
                         actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.generate_draft(plan_id, actor, payload)


@router.post("/plans/{plan_id}/draft/generate-comprehensive")
async def generate_comprehensive(plan_id: str, payload: GenerateComprehensiveDraft,
                                 actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.generate_draft(plan_id, actor, payload)


@router.get("/generation-rules")
async def generation_rules(skip: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=100),
                           actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.generation_rules(actor, skip=skip, limit=limit)


@router.post("/generation-rules")
async def sign_generation_rule(payload: ReviewedDraftRule,
                               actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.sign_generation_rule(actor, payload)


@router.delete("/generation-rules/{rule_id}")
async def retire_generation_rule(rule_id: str, actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.retire_generation_rule(actor, rule_id)


@router.post("/plans/{plan_id}/publish")
async def publish(plan_id: str, payload: PublishDraft,
                  actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.publish(plan_id, actor, payload)


@router.post("/plans/{plan_id}/withdraw")
async def withdraw(plan_id: str, payload: WithdrawPublication,
                   actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.withdraw(plan_id, actor, payload)


@router.get("/plans/{plan_id}/completion-reassessments")
async def completion_reassessments(plan_id: str, actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.completion_reassessments(plan_id, actor)


@router.post("/plans/{plan_id}/complete")
async def complete(plan_id: str, payload: CompletePublication,
                   actor=Depends(get_current_active_user), svc=Depends(service)):
    return await svc.complete(plan_id, actor, payload)


@router.get("/signature-declaration")
async def signature_declaration(actor=Depends(get_current_active_user), svc=Depends(service)):
    """发布签署声明文案（医护只读；默认文案待临床确认，可配置覆盖）。"""
    return await svc.signature_declaration(actor)


@router.get("/contraindication-rules")
async def contraindication_rules(actor=Depends(get_current_active_user), svc=Depends(service)):
    """生效中的禁忌规则元数据（医护只读；内置示例规则待临床确认）。"""
    return {"rules": await svc.contraindication_rules(actor)}


@router.get("/plans/{plan_id}/episode")
async def episode(plan_id: str, skip: int = Query(0, ge=0), actor=Depends(get_current_active_user),
                  db=Depends(get_database)):
    return await Episodes(db).read(plan_id, actor, skip)


@router.put("/plans/{plan_id}/episode")
async def assign_episode(plan_id: str, payload: Assignment, actor=Depends(get_current_active_user),
                         db=Depends(get_database)):
    return await Episodes(db).save(plan_id, actor, payload)


@router.post("/plans/{plan_id}/episode/brief")
async def prepare_visit(plan_id: str, actor=Depends(get_current_active_user), db=Depends(get_database)):
    return await brief(Episodes(db), plan_id, actor)


@router.post("/plans/{plan_id}/episode/brief/review")
async def record_preparation(plan_id: str, payload: ReviewBrief, actor=Depends(get_current_active_user),
                             db=Depends(get_database)):
    return await review_brief(Episodes(db), plan_id, actor, payload)


@router.get("/episode-inbox")
async def episode_inbox(after: str | None = Query(None, pattern="^[0-9a-f]{24}$"),
                        actor=Depends(get_current_active_user), db=Depends(get_database)):
    return await pending(Episodes(db), actor, after)


@router.post("/plans/{plan_id}/episode/conclude")
async def conclude_course(plan_id: str, payload: CourseConclusion, actor=Depends(get_current_active_user),
                          db=Depends(get_database)):
    return await Episodes(db).conclude(plan_id, actor, payload)


@router.post("/plans/{plan_id}/episode/task")
async def claim_task(plan_id: str, payload: TakeTask, actor=Depends(get_current_active_user),
                     db=Depends(get_database)):
    return await take_task(Episodes(db), plan_id, actor, payload)


@router.post("/plans/{plan_id}/episode/agent")
async def coordinate_care(plan_id: str, actor=Depends(get_current_active_user), db=Depends(get_database)):
    return await coordination.coordinate(Episodes(db), plan_id, actor)


@router.get("/plans/{plan_id}/episode/agent/{run}")
async def resume_care(plan_id: str, run: str, actor=Depends(get_current_active_user), db=Depends(get_database)):
    return await coordination.resume(Episodes(db), plan_id, actor, run)


@router.post("/plans/{plan_id}/episode/agent/decision")
async def decide_care(plan_id: str, payload: coordination.Decision, actor=Depends(get_current_active_user),
                      db=Depends(get_database)):
    return await coordination.decide(Episodes(db), plan_id, actor, payload)


@router.post("/plans/{plan_id}/episode/agent/followup")
async def schedule_care_visit(plan_id: str, payload: coordination.ScheduleVisit,
                              actor=Depends(get_current_active_user), db=Depends(get_database)):
    return await coordination.schedule(Episodes(db), plan_id, actor, payload)
