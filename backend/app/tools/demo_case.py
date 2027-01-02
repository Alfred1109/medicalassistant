"""Synthetic history for the new, isolated database claimed by seed_demo."""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess
from uuid import uuid4
from zoneinfo import ZoneInfo

_DEMO_MANIFEST = Path(__file__).resolve().parents[2] / "data" / "exercise-media" / "demo-manifest.json"


def _demo_image(key: str) -> list[str] | None:
    if not _DEMO_MANIFEST.is_file():
        return None
    entry = json.loads(_DEMO_MANIFEST.read_text(encoding="utf-8")).get(key)
    return [entry["url"]] if entry and entry.get("url") else None

from app.episodes.domain import Assignment
from app.episodes.service import Episodes
from app.schemas.followup import FollowUpRecordCreate
from app.schemas.health_record import HealthRecordCreate
from app.schemas.rehab_feedback import ClinicalFeedbackReview, PatientFeedbackCreate
from app.schemas.rehab_publication import PublishDraft, SavePublicationDraft
from app.schemas.rehab_report import ReportPeriod, ReportReview
from app.schemas.rehabilitation import AssessmentCreate, RehabPlanCreate
from app.services.followup_service import FollowupService
from app.services.health_record_service import HealthRecordService
from app.services.pose_analysis_service import wait_for_pose_task
from app.services.rehab_feedback_service import RehabFeedbackService
from app.services.rehab_publication_service import RehabPublicationService
from app.services.rehab_report_service import RehabReportService
from app.services.rehabilitation_service import RehabilitationService
from app.services.user_service import UserService


async def create_case(db, doctor, therapist, patient):
    """Use normal assignment, publication, review and patient visibility rules."""
    users = UserService(db)
    pid = patient.id
    for clinician in (doctor, therapist):
        if not await users.assign_practitioner(pid, clinician.id):
            raise RuntimeError("Synthetic care team assignment failed")

    record = await HealthRecordService(db).create_health_record(HealthRecordCreate(
        patient_id=pid, created_by=doctor.id, record_type="other",
        title="模拟病例 · 日常活动访谈", content="合成数据，仅作软件演示。本人希望记录室内步行情况。"))
    now = datetime.now(timezone.utc)
    content = dict(name="模拟病例 · 日常步行记录", description="仅用于演示记录流程，不是训练建议。",
                   goal="记录日常活动和主观感受", start_date=now, end_date=now + timedelta(days=14))
    rehab = RehabilitationService(db)
    plan = await rehab.create_rehab_plan(RehabPlanCreate(
        patient_id=pid, practitioner_id=doctor.id, status="draft", **content))
    plan_id = plan["_id"]
    await rehab.create_assessment(AssessmentCreate(
        patient_id=pid, plan_id=plan_id, practitioner_id=doctor.id, assessment_type="initial",
        pain_level={"活动": 3}, notes="模拟初评，非真实测量。"))
    publications = RehabPublicationService(db)
    saved = await publications.save_draft(plan_id, doctor, SavePublicationDraft(
        request_id=uuid4().hex, content=content, items=[
            {"intervention_type": "exercise", "name": "室内步行记录", "schedule": {"sets": 1},
             "guidance_image_urls": _demo_image("walk")},
            {"intervention_type": "exercise", "name": "起坐活动记录", "schedule": {"sets": 1},
             "guidance_image_urls": _demo_image("heel")},
        ]))
    draft = saved["draft"]
    version = await publications.publish(plan_id, doctor, PublishDraft(
        request_id=uuid4().hex, draft_id=draft["id"], expected_draft_revision=draft["revision"],
        confirmed=True, confirmation_note="仅供本地模拟病例演练"))
    feedback = RehabFeedbackService(db)
    # A playable, silent test pattern, not a patient recording or proof of movement.
    clip = subprocess.run([
        "ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i",
        "smptebars=size=320x240:rate=10", "-t", "2", "-an", "-c:v", "libx264",
        "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1",
    ], check=True, stdout=subprocess.PIPE, timeout=15).stdout
    media = await feedback.save_media(plan_id, patient, clip, "video/mp4", "模拟色条-非真人训练.mp4")
    await wait_for_pose_task(media["id"])
    submission = await feedback.submit(plan_id, PatientFeedbackCreate(
        event_id=str(uuid4()), version_id=version["version_id"],
        prescription_item_id=version["items"][0]["item_id"], execution_status="completed",
        feelings="模拟反馈：已完成室内步行，想在随访时讨论记录方法。",
        media_ids=[media["id"]], performed_at=datetime.now(timezone.utc)), patient)
    await feedback.review(plan_id, submission.feedback.id, ClinicalFeedbackReview(
        expected_revision=0, status="verified", note="仅演示核对流程，附件为色条，无真人动作证据"), doctor)
    visit = await FollowupService(db).create_followup_record(FollowUpRecordCreate(
        patient_id=pid, provider_id=therapist.id, created_by=doctor.id, follow_up_type="phone",
        scheduled_date=now + timedelta(days=1), description="模拟随访 · 了解活动记录情况"))
    await rehab.create_assessment(AssessmentCreate(
        patient_id=pid, plan_id=plan_id, practitioner_id=doctor.id, assessment_type="follow_up",
        pain_level={"活动": 3}, notes="模拟复评，不代表实际疗效。"))
    zone = ZoneInfo("Asia/Shanghai")
    episodes = Episodes(db)
    episode = await episodes.save(plan_id, doctor, Assignment(
        request_id=uuid4().hex, revision=0, monitoring="active",
        goal={"target": content["goal"], "measure": "随访核对活动记录",
              "due": content["end_date"].astimezone(zone).date()},
        evidence=[]))
    reports = RehabReportService(db)
    report_ids = []
    for kind in ("progress", "outcome"):
        report = await reports.generate(pid, doctor, ReportPeriod(
            plan_id=plan_id, kind=kind, start_date=now.astimezone(zone).date(),
            end_date=datetime.now(zone).date()))
        await reports.review(report["id"], doctor, ReportReview(
            expected_revision=report["revision"],
            conclusion="模拟病例：已记录一次步行活动。单次记录不足以判断康复效果。",
            next_steps="在模拟随访时核对记录。"), publish=True)
        report_ids.append(report["id"])
    await publications.patient_detail(plan_id, patient)
    return {"patient_id": pid, "record_id": record.id, "plan_id": plan_id,
            "version_id": version["version_id"], "feedback_id": submission.feedback.id, "media_id": media["id"],
            "episode_id": episode["episode_id"], "followup_id": visit.id, "report_ids": report_ids}
