"""Build a fresh local rehearsal DB. No production settings or external identity."""
import argparse
import asyncio
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import os
from pathlib import Path
import subprocess
from uuid import uuid4
from zoneinfo import ZoneInfo

ZONE = ZoneInfo("Asia/Shanghai")
MODEL = "qwen3.8:27b-fast"
LOCAL = "http://127.0.0.1:11434/v1"
SIM = "本地合成演练，非临床签认"


def fixtures(folder):
    # Only use the two reviewed public samples documented in isolated-demo-accounts.
    video, meal = folder / "motion.webm", folder / "meal.jpg"
    if (sha256(video.read_bytes()).hexdigest() != "d3f4f3a49f71cf527d63e1f9a1d0de08eec5da5049ca1c22d80478031f3e16ef"
            or sha256(meal.read_bytes()).hexdigest() != "45256806f1a40789d3ca465bf2893e7125d428ffb41e5f88289df736def5f3fc"):
        raise ValueError("Demo media mismatch")
    clips = [subprocess.run([
        "ffmpeg", "-nostdin", "-v", "error", "-ss", str(offset), "-i", str(video), "-t", "2",
        "-an", "-vf", "scale=640:-2,fps=10", "-c:v", "libx264", "-movflags", "frag_keyframe+empty_moov",
        "-f", "mp4", "pipe:1"], check=True, stdout=subprocess.PIPE, timeout=20).stdout
        for offset in (6, 10, 18, 23, 26, 34, 37, 40)]
    return clips, meal.read_bytes()


async def roster(db):
    from app.integrations.forms.form_bindings import bind_form, FormBindingRequest
    from app.integrations.forms.patient_links import bind_reviewed_patient, PatientLinkRequest
    from app.integrations.forms.people_import import import_project_people, set_imported_care
    from app.tools.demo_catalog import DemoCatalog, populate_directory, FORMS, NAMES
    from app.tools.seed_demo import DEMO_USERS
    from app.services.user_service import UserService
    from app.schemas.user import UserCreate, UserUpdate

    users = UserService(db)
    from app.integrations.forms.people_import import assign_imported_role
    name, email, password, role = DEMO_USERS[0]
    admin = await users.create_user(UserCreate(name=name, email=email, password=password, role=role))
    await populate_directory(db)
    source = DemoCatalog(db)
    for i, (purpose, _, _) in enumerate(FORMS, 1):
        await bind_form(db, source, admin, FormBindingRequest(
            project_id=1, form_id=i, version=1, purpose=purpose, evidence_reference=SIM, confirmed=True))
    result = await import_project_people(db, source, admin, 1)
    if result["created"] != len(NAMES)+2 or result["existing"]:
        raise RuntimeError("Expected only newly imported demo users")
    people = {p["name"]: p["id"] for p in result["people"]}
    staff = []
    for name, email, password, role in DEMO_USERS[1:3]:
        await assign_imported_role(db, admin, people[name], role, SIM, project_id=1)
        staff.append(await users.update_user(people[name], UserUpdate(email=email, password=password, permissions=[])))
    doctor, therapist = staff
    patients = []
    for i, name in enumerate(NAMES, 1):
        pid = people[name]
        if i > 1:
            await bind_reviewed_patient(db, source, admin, PatientLinkRequest(
                local_patient_id=pid, project_id=1, center_id=1, subject_id=i,
                evidence_reference=SIM, identity_verified=True))
            for actor in (doctor, therapist):
                await set_imported_care(db, admin, pid, actor.id, assigned=True, evidence_reference=SIM)
        # Native sandbox credentials only. No OIDC subject or delegation.
        email = DEMO_USERS[3][1] if name == DEMO_USERS[3][0] else f"demo{i}@example.com"
        patients.append(await users.update_user(pid, UserUpdate(
            email=email, password=DEMO_USERS[3][2], permissions=[])))
    return doctor, therapist, patients


async def assessment(db, doc, pid, plan_id, value, kind):
    from app.schemas.rehabilitation import AssessmentCreate
    from app.services.rehabilitation_service import RehabilitationService
    from app.services import icf_service
    await RehabilitationService(db).create_assessment(AssessmentCreate(
        patient_id=pid, practitioner_id=doc.id, plan_id=plan_id, assessment_type=kind,
        pain_level={"活动": value}, notes=SIM))
    icf = await icf_service.create_assessment(db, doc, pid, items=[
        {"code": "d450", "qualifier": min(3, value)}], note=SIM)
    await icf_service.review_assessment(db, doc, icf["id"], accepted=True, note=SIM,
                                        expected_version=icf["mutation_version"])


async def prepare(db, doctor, patient, stage, start):
    from app.clinical import intake, chart
    from app.schemas.rehabilitation import RehabPlanCreate
    from app.services.rehabilitation_service import RehabilitationService
    pid = patient.id
    goal = "记录活动变化和感受"
    await intake.submit_intake(db, patient, pid, intake.IntakeSubmission(
        expected_revision=0, kidney_type="non_dialysis", concerns="模拟记录：日常活动时容易疲劳", goal=goal))
    await intake.review_intake(db, doctor, pid, intake.IntakeReview(expected_revision=1, decision="approved", note=SIM))
    await chart.chart(db, doctor, pid, chart.ChartEntry(
        request_id=uuid4().hex, revision=0, visit_date=start.date().isoformat(), source="interview",
        complaint="模拟访谈 · 日常活动后疲劳", illness="希望记录日常步行情况", history="模拟肾脏康复随访",
        family="未提供", allergies="unknown", medication="待核对", findings=SIM,
        diagnosis="模拟病例，非真实诊断", function="可独立记录活动"))
    if stage == 2:
        return None
    content = dict(name="模拟 · 四周活动记录", description="软件演练，素材不是训练指导。",
                   goal=goal, start_date=start, end_date=start + timedelta(days=28))
    plan = await RehabilitationService(db).create_rehab_plan(RehabPlanCreate(
        patient_id=pid, practitioner_id=doctor.id, status="draft", **content))
    await assessment(db, doctor, pid, plan["_id"], 4, "initial")
    return plan["_id"], content


async def prescribe(db, doctor, plan_id, content, *, draft=False, previous=None):
    import json
    from pathlib import Path
    from app.services.rehab_publication_service import RehabPublicationService
    from app.schemas.rehab_publication import SavePublicationDraft, PublishDraft
    manifest_path = Path(__file__).resolve().parents[2] / "data" / "exercise-media" / "demo-manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else {}
    demo_media_map = {
        "步行": "walk",
        "起坐": "heel",
        "伸展": "calf",
        "抬臂": "wall",
        "转身": "twist",
        "踏步": "march",
    }
    svc = RehabPublicationService(db)
    items = []
    for name in ("步行", "起坐", "伸展", "抬臂", "转身", "踏步"):
        entry = manifest.get(demo_media_map[name])
        item = dict(intervention_type="exercise", name=name + "记录", schedule={"sets": 1})
        if entry and entry.get("url"):
            item["guidance_image_urls"] = [entry["url"]]
        items.append(item)
    items.append(dict(intervention_type="diet", name="日常餐食记录"))
    if previous:
        content = {**content, "goal": "复核活动记录和自述变化"}
    saved = await svc.save_draft(plan_id, doctor, SavePublicationDraft(
        request_id=uuid4().hex, content=content, items=items))
    if draft:
        return
    return await svc.publish(plan_id, doctor, PublishDraft(
        request_id=uuid4().hex, draft_id=saved["draft"]["id"], expected_draft_revision=saved["draft"]["revision"],
        confirmed=True, expected_publication_id=previous, declaration_acknowledged=True, confirmation_note=SIM))


async def visit(db, doctor, patient, previous=None, pending=False, scheduled=None):
    from app.services.followup_service import FollowupService
    from app.schemas.followup import (FollowUpRecordCreate, CompleteFollowUpRequest,
                                       ReviewFollowUpRequest, ReEvaluateFollowUpRequest)
    svc = FollowupService(db)
    now = datetime.now(timezone.utc)
    if previous:
        row = await svc.re_evaluate_followup(previous.id, ReEvaluateFollowUpRequest(
            scheduled_date=now, reason=SIM), operator_id=doctor.id)
    else:
        row = await svc.create_followup_record(FollowUpRecordCreate(
            patient_id=patient.id, provider_id=doctor.id, created_by=doctor.id, scheduled_date=scheduled or now,
            follow_up_type="phone", description="模拟 · 周期回访",
            questions=[dict(question_id="log", question_type="text", question_text="本周记录情况？", order=1)]))
    if pending:
        return row
    row = await svc.complete_followup(row.id, CompleteFollowUpRequest(
        expected_version=row.mutation_version, actual_date=now, notes=SIM,
        answers=[dict(question_id="log", answer_value="模拟 · 活动已记录")]), operator_id=doctor.id)
    return await svc.review_followup(row.id, ReviewFollowUpRequest(
        expected_version=row.mutation_version, decision="approved", comment=SIM), reviewer_id=doctor.id)


async def training(db, patient, doctor, plan_id, version, day, clips, *, exception=False):
    from app.services.rehab_feedback_service import RehabFeedbackService
    from app.schemas.rehab_feedback import PatientFeedbackCreate, ClinicalFeedbackReview
    from app.services.pose_analysis_service import wait_for_pose_task
    svc = RehabFeedbackService(db)
    for n in range(2):
        index = day * 2 + n
        missed = index % 13 == 4
        ids = []
        if not missed:
            sample = index % len(clips)
            media = await svc.save_media(plan_id, patient, clips[sample], "video/mp4", f"公共测试片段-{sample+1}.mp4")
            await wait_for_pose_task(media["id"], timeout=90)
            tagged = await db.rehab_pose_analyses.update_one(
                {"media_id": media["id"], "status": "completed"}, {"$set": {"demo_fixture": True}})
            if tagged.matched_count != 1:
                raise RuntimeError("Expected a completed demo-only video analysis")
            ids.append(media["id"])
        result = await svc.submit(plan_id, PatientFeedbackCreate(
            event_id=uuid4(), version_id=version["version_id"], prescription_item_id=version["items"][index % 6]["item_id"],
            execution_status="not_done" if missed else "partial" if index % 7 == 1 else "completed",
            feelings="模拟 · 今日未执行" if missed else "模拟反馈 · 公开素材复用测试，非本人训练",
            performed_at=datetime.now(timezone.utc), media_ids=ids), patient)
        if not missed and (not exception or n == 0):
            await svc.review(plan_id, result.feedback.id, ClinicalFeedbackReview(
                expected_revision=0, status="return_for_supplement" if exception else "verified",
                note="模拟退回 · 请补充视频" if exception else SIM + "，视频仅测试处理链路"), doctor)


async def diary(db, patient, plan_id, version, day, photo=None):
    from app.api.routers.patient_router import create_daily_record, DailyRecordSubmission
    from app.services.health_record_service import HealthRecordService
    from app.services.meal_recognition import recognize_meal
    from app.services.rehab_feedback_service import RehabFeedbackService
    from app.schemas.rehab_feedback import PatientFeedbackCreate
    now = datetime.now(ZONE)
    await create_daily_record(DailyRecordSubmission(
        date=now.date().isoformat(), pain_level=4-day//10, mood="平静", sleep="一般" if day % 3 else "好",
        exercise_completed=day*2 % 13 not in (3, 4), note=SIM), patient, db)
    for kind, value, unit in (("heart_rate", 70+day%7, "bpm"), ("weight", 62+day%4/10, "kg"),
                              ("temperature", 36.5+day%3/10, "°C")):
        await HealthRecordService(db).create_vital_sign(patient.id, kind, value, unit,
            measured_at=now, measured_by=patient.id, notes=SIM)
    svc = RehabFeedbackService(db)
    item = version["items"][-1]["item_id"]
    ids = []
    diet = dict(meal_type="breakfast", food_and_portions=("米粥一碗" if day % 2 else "面包一片，牛奶一杯"))
    if photo:
        output = await recognize_meal(db, patient, plan_id, version["version_id"], item, photo)
        media = await svc.save_media(plan_id, patient, photo, "image/jpeg", "公开样例早餐.jpg")
        ids.append(media["id"])
        diet.update(food_and_portions=output["food_and_portions"], estimate=output["estimate"], estimate_confirmed=True)
    await svc.submit(plan_id, PatientFeedbackCreate(
        event_id=uuid4(), version_id=version["version_id"], prescription_item_id=item,
        execution_status="completed", performed_at=now, media_ids=ids, diet_log=diet, feelings=SIM), patient)


async def seed(db, clips, photo):
    import time_machine
    from app.services.rehab_training_cycle_service import RehabTrainingCycleService
    from app.schemas.rehab_training_cycle import TrainingCycleCreate, TrainingCycleAcceptance
    from app.services.communication_service import CommunicationService as Chat
    from app.services.rehab_report_service import RehabReportService
    from app.schemas.rehab_report import ReportPeriod, ReportReview
    from app.services.rehab_publication_service import RehabPublicationService
    from app.schemas.rehab_publication import CompletePublication
    from app.api.rehab_report_pdf import render_report
    from app.episodes.domain import Assignment, CourseConclusion
    from app.episodes.service import Episodes
    from app.tools.demo_catalog import FORMS

    today = datetime.now(ZONE)
    start = (today - timedelta(days=28)).replace(hour=9, minute=0, second=0, microsecond=0)
    cycles = RehabTrainingCycleService(db)
    reports = RehabReportService(db)
    with time_machine.travel(start - timedelta(days=2)):
        doctor, therapist, patients = await roster(db)
    for stage, patient in enumerate(patients[1:], 2):
        print("Stage", stage, flush=True)
        first = start if stage == 6 else start + timedelta(days=20 if stage == 5 else 26)
        with time_machine.travel(first) as clock:
            setup = await prepare(db, doctor, patient, stage, first)
            if not setup:
                continue
            plan_id, content = setup
            version = await prescribe(db, doctor, plan_id, content, draft=stage == 3)
            if stage == 3:
                continue
            chat = await Chat.create_authorized_conversation(db, patient.id, patient.role, therapist.id)
            previous = None
            episodes = Episodes(db)
            if stage == 4:
                await episodes.save(plan_id, doctor, Assignment(request_id=uuid4().hex, revision=0,
                    monitoring="active", evidence=[], goal=dict(target=content["goal"], measure="随访核对",
                    due=content["end_date"].date())))
            for week in range(4 if stage == 6 else 1):
                anchor = first + timedelta(days=week*7)
                if week == 2:
                    version = await prescribe(db, doctor, plan_id, content, previous=version["version_id"])
                    await assessment(db, doctor, patient.id, plan_id, 3, "follow_up")
                cycle = (await cycles.create(plan_id, doctor, TrainingCycleCreate(
                    request_id=uuid4().hex, title=f"第 {week+1} 周", start_date=anchor.date(),
                    end_date=anchor.date()+timedelta(days=6))))["cycle"]
                for offset in range(2 if stage == 4 else 7):
                    now = anchor + timedelta(days=offset, minutes=10)
                    clock.move_to(now)
                    day = week*7 + offset
                    await training(db, patient, doctor, plan_id, version, day, clips, exception=stage == 4 and day == 1)
                    await diary(db, patient, plan_id, version, day, photo if stage == 6 and day == 0 else None)
                    if offset in (0, 3, 6):
                        for actor, text in ((patient, f"第 {day+1} 天的活动已记录，能看到吗？"),
                                            (therapist, "已看到记录，随访时一起核对。")):
                            await Chat.send_message(db, chat["id"], actor.id, "模拟 · " + text)
                    if offset in (0, 6):
                        form = 0 if day == 0 else 2 if day == 27 else 1
                        _, title, question = FORMS[form]
                        await db.demo_questionnaires.insert_one(dict(
                            patient_id=patient.id, title=title, question=question, form_id=form+1,
                            issued_at=now, answer=None if stage==4 else ("步行和起坐" if form!=2 else "核对漏记的日期"),
                            submitted_at=None if stage==4 else datetime.now(ZONE)))
                if stage == 4:
                    await visit(db, doctor, patient, pending=True)
                    await visit(db, doctor, patient, pending=True, scheduled=first + timedelta(days=4))
                    break
                previous = await visit(db, doctor, patient, previous)
                if stage == 6 and week == 3:
                    clock.move_to(first + timedelta(days=27, hours=10))
                    await assessment(db, doctor, patient.id, plan_id, 2, "follow_up")
                if stage == 5:
                    await visit(db, doctor, patient, previous, pending=True)
                end = anchor.date() + timedelta(days=6)
                clock.move_to(datetime.combine(end + timedelta(days=1), datetime.min.time(), ZONE))
                await cycles.accept(plan_id, cycle["id"], doctor, TrainingCycleAcceptance(
                    request_id=uuid4().hex, expected_revision=cycle["revision"], note=SIM))
                progress = await reports.generate(patient.id, doctor, ReportPeriod(
                    plan_id=plan_id, start_date=anchor.date(), end_date=end))
                await reports.review(progress["id"], doctor, ReportReview(
                    expected_revision=progress["revision"], conclusion=f"模拟 · 第 {week+1} 周活动日志已汇总。",
                    next_steps="随访核对活动记录"), publish=True)
                print("Week", week + 1, flush=True)
    evidence = [dict(id=str(row["_id"]), version=row["mutation_version"]) async for row in
                db.followup_records.find({"patient_id": patient.id, "review.decision": "approved"})]
    link = await episodes.save(plan_id, doctor, Assignment(request_id=uuid4().hex, revision=0,
        monitoring="paused", evidence=evidence, outcome="unknown", conclusion=SIM,
        goal=dict(target=content["goal"], measure="随访核对", due=content["end_date"].date())))
    outcome = await reports.generate(patient.id, doctor, ReportPeriod(
        plan_id=plan_id, kind="outcome", start_date=first.date(), end_date=end))
    ai = await reports.compose(outcome["id"], doctor, outcome["revision"])
    await reports.review(outcome["id"], doctor, ReportReview(
        expected_revision=outcome["revision"], conclusion="模拟病例 · 本地 AI 起草，非临床结论。"+ai["conclusion"],
        next_steps=ai["next_steps"]), publish=True)
    pdf = render_report(await reports.detail(outcome["id"], patient))
    if not pdf.startswith(b"%PDF"):
        raise RuntimeError("Failed to render PDF")
    await RehabPublicationService(db).complete(plan_id, doctor, CompletePublication(
        request_id=uuid4().hex, expected_publication_id=version["version_id"], reassessment_id=previous.id,
        expected_reassessment_version=previous.mutation_version, confirmed=True, note=SIM))
    state = await episodes.read(plan_id, doctor)
    await episodes.conclude(plan_id, doctor, CourseConclusion(
        request_id=uuid4().hex, episode_id=link["episode_id"], digest=state["course"]["digest"],
        outcome="unknown", conclusion=SIM + "，不判断疗效"))
    return {"patient_id": patient.id, "plan_id": plan_id, "report_id": outcome["id"],
            "model": MODEL, "pdf_bytes": len(pdf)}


async def verify_case(db, case):
    """Do not open a partially populated database as a completed rehearsal."""
    from bson import ObjectId
    pid, plan = case["patient_id"], case["plan_id"]
    for collection, query, expected in [
        ("rehab_plan_versions", {"plan_id": plan}, 2),
        ("rehab_training_cycles", {"plan_id": plan, "status": "accepted"}, 4),
        ("rehab_pose_analyses", {"plan_id": plan, "demo_fixture": True, "status": "completed"}, 52),
        ("demo_questionnaires", {"patient_id": pid, "answer": {"$type": "string"}}, 8),
        ("patientmanager.daily_records", {"user_id": pid}, 28),
        ("health_data", {"patient_id": pid}, 84),
        ("rehab_progress_reports", {"plan_id": plan, "status": "published"}, 5),
        ("rehab_plans", {"_id": ObjectId(plan), "status": "completed"}, 1),
    ]:
        if await db[collection].count_documents(query) != expected:
            raise RuntimeError(f"Unexpected demo coverage in {collection}")
    report = await db.rehab_progress_reports.find_one({"_id": case["report_id"], "kind": "outcome"})
    snapshot = report["snapshot"]
    if (snapshot["training_count"], snapshot["diet_count"], snapshot["missed_count"],
            snapshot["questionnaire_count"], snapshot["followup_count"]) != (52, 28, 4, 0, 4):
        raise RuntimeError("Unexpected outcome period coverage")
    if {row["source"] for row in snapshot["comparisons"]} != {"plan", "icf"}:
        raise RuntimeError("Unexpected outcome data sources")


async def initialize(args):
    from motor.motor_asyncio import AsyncIOMotorClient
    from app.tools.seed_demo import validate_target
    validate_target(args.mongo_url, args.database)
    client = AsyncIOMotorClient(args.mongo_url, directConnection=True, serverSelectionTimeoutMS=4000)
    try:
        db = client[args.database]
        hello = await db.command("hello")
        if not hello.get("setName") or not hello.get("isWritablePrimary") or await db.list_collection_names():
            raise ValueError("Requires an empty loopback replica set database")
        media = fixtures(args.fixtures)
        manifest = await db.create_collection("demo_seed_manifest")
        await manifest.insert_one(dict(_id="synthetic-demo-v1", synthetic_only=True, state="initializing",
                                       journey=True, created_at=datetime.now(timezone.utc)))
        case = await seed(db, *media)
        await verify_case(db, case)
        await manifest.update_one({"_id": "synthetic-demo-v1"}, {"$set": {"case": case, "state": "ready"}})
    finally:
        client.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mongo-url", required=True)
    parser.add_argument("--database", required=True)
    parser.add_argument("--fixtures", type=Path, required=True)
    args = parser.parse_args()
    env = {k: os.environ[k] for k in ("HOME", "PATH", "LANG", "TZ") if k in os.environ}
    env.update(REHAB_LOCAL_DEMO="1", DEBUG="false", AGENT_DISABLE_REASONING="true",
               LLM_API_KEY="local-only", LLM_API_BASE_URL=LOCAL, DEFAULT_LLM_MODEL=MODEL, LLM_API_MODEL=MODEL,
               VISION_API_KEY="local-only", VISION_API_BASE_URL=LOCAL, VISION_API_MODEL=MODEL)
    os.environ.clear()
    os.environ.update(env)
    asyncio.run(initialize(args))
