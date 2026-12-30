"""Training review, supplement and plan-level cycle acceptance integration tests."""
import os
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4

from bson import ObjectId
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from httpx import ASGITransport, AsyncClient
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import monitoring

from app.core.exceptions import AppBaseException
from app.schemas.rehab_feedback import ClinicalFeedbackReview, PatientFeedbackCreate, PatientFeedbackSupplement
from app.schemas.rehab_training_cycle import TrainingCycleAcceptance, TrainingCycleCreate
from app.services.rehab_feedback_service import RehabFeedbackService, ensure_feedback_indexes
from app.services.rehab_training_cycle_service import RehabTrainingCycleService
from app.api.routers.rehab_feedback_router import router, get_current_active_user, get_database

URI = os.environ.get("REHAB_TEST_PATIENT_FEEDBACK_URI")


@unittest.skipUnless(URI, "set an isolated local replica-set REHAB_TEST_PATIENT_FEEDBACK_URI")
class TrainingCycleReplicaTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.assertTrue(URI.startswith(("mongodb://127.0.0.1:", "mongodb://localhost:")))
        self.mongo = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=3000)
        self.db = self.mongo["rehab_training_cycle_test_" + uuid4().hex]
        self.patient, self.doctor = ObjectId(), ObjectId()
        self.plan, self.version, self.item = ObjectId(), ObjectId(), ObjectId()
        await self.db.users.insert_many([
            {"_id": self.patient, "role": "patient", "is_active": True,
             "practitioners": [str(self.doctor)]},
            {"_id": self.doctor, "role": "doctor", "is_active": True},
        ])
        await self.db.rehab_plans.insert_one({"_id": self.plan,
            "patient_id": str(self.patient), "status": "active",
            "published_version_id": str(self.version), "content_revision": 1})
        await self.db.rehab_plan_versions.insert_one({"_id": self.version,
            "plan_id": str(self.plan), "patient_id": str(self.patient),
            "workflow": "patient_publication", "status": "published", "version_no": 1,
            "items_snapshot": [{"item_id": str(self.item), "name": "训练动作",
                                "intervention_type": "exercise"}]})
        self.patient_actor = SimpleNamespace(id=str(self.patient), role="patient", is_active=True)
        self.doctor_actor = SimpleNamespace(id=str(self.doctor), role="doctor", is_active=True)
        self.feedback = RehabFeedbackService(self.db)
        self.cycles = RehabTrainingCycleService(self.db)
        await ensure_feedback_indexes(self.db)
        self.route_actor = self.patient_actor
        app = FastAPI()
        app.include_router(router, prefix="/api")
        app.dependency_overrides[get_current_active_user] = lambda: self.route_actor
        app.dependency_overrides[get_database] = lambda: self.db

        @app.exception_handler(AppBaseException)
        async def domain_error(request, error):
            return JSONResponse(status_code=error.status_code, content={"code": error.error_code})
        self.client = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")

    async def asyncTearDown(self):
        await self.client.aclose()
        await self.mongo.drop_database(self.db.name)
        self.mongo.close()

    async def _video(self):
        media_id = uuid4().hex
        await self.db.patient_feedback_media.insert_one({"_id": media_id,
            "plan_id": str(self.plan), "patient_id": str(self.patient),
            "content_type": "video/mp4", "name": "训练.mp4", "suffix": ".mp4",
            "bound_event_id": None, "created_at": datetime.now(timezone.utc)})
        return media_id

    async def test_batch_cycle_counts_match_single_cycle_and_validate_only_in_range(self):
        cycles = []
        for number, start, end in [(1, "2025-01-01", "2025-01-15"),
                                   (2, "2025-01-16", "2025-01-31"),
                                   (3, "2025-03-01", "2025-03-31")]:
            cycle = {"_id": ObjectId(), "plan_id": str(self.plan), "title": str(number),
                     "start_date": start, "end_date": end, "status": "open", "revision": 0}
            cycles.append(cycle)
        await self.db.rehab_training_cycles.insert_many(cycles)
        base = {"plan_id": str(self.plan), "patient_id": str(self.patient),
                "event_type": "patient_report", "schema_version": 1,
                "version_id": str(self.version), "prescription_item_id": str(self.item),
                "execution_status": "completed"}
        await self.db.rehab_execution_events.insert_many([
            {**base, "event_id": uuid4().hex, "performed_at": datetime(2025, 1, 15, 15, 59, 59, tzinfo=timezone.utc),
             "clinical_review": {"status": "verified"}},
            {**base, "event_id": uuid4().hex, "performed_at": datetime(2025, 1, 15, 16, 0, tzinfo=timezone.utc),
             "intervention_type": "diet"},
            {**base, "event_id": uuid4().hex, "performed_at": datetime(2025, 2, 5, tzinfo=timezone.utc), "version_id": "bad"},
        ])
        page = await self.cycles.list(str(self.plan), self.patient_actor)
        self.assertEqual([(row["feedback_count"], row["verified_count"]) for row in page["items"]],
                         [(1, 1), (1, 0), (0, 0)])
        for cycle, row in zip(cycles, page["items"]):
            separate = await self.cycles._count_cycle_feedback(str(self.plan), cycle)
            self.assertEqual(row["feedback_count"], separate["feedback_count"])
            self.assertEqual(row["pending_reviews_count"], separate["pending_reviews_count"])

        class CommandCapture(monitoring.CommandListener):
            def __init__(self):
                self.commands = []

            def started(self, event):
                if event.command_name in {"find", "distinct"}:
                    self.commands.append((event.command_name, event.command.get(event.command_name)))

            def succeeded(self, event):
                pass

            def failed(self, event):
                pass

        capture = CommandCapture()
        monitored = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=3000, event_listeners=[capture])
        try:
            monitored_service = RehabTrainingCycleService(monitored[self.db.name])
            await monitored_service.list(str(self.plan), self.patient_actor)
            self.assertEqual(capture.commands.count(("distinct", "rehab_execution_events")), 0)
            self.assertEqual(capture.commands.count(("find", "rehab_execution_events")), 1)
            self.assertEqual(capture.commands.count(("find", "rehab_plan_versions")), 1)
        finally:
            monitored.close()
        # Force a cursor batch boundary; do not drop the last day of the second batch.
        await self.db.rehab_execution_events.insert_many([
            {**base, "event_id": uuid4().hex, "performed_at": datetime(2025, 3, 1, tzinfo=timezone.utc)}
            for _ in range(513)])
        page = await self.cycles.list(str(self.plan), self.patient_actor)
        self.assertEqual(page["items"][2]["pending_reviews_count"], 513)
        await self.db.rehab_execution_events.insert_one({
            **base, "event_id": uuid4().hex, "performed_at": datetime(2025, 3, 2, tzinfo=timezone.utc), "version_id": "bad"})
        with self.assertRaises(AppBaseException) as error:
            await self.cycles.list(str(self.plan), self.patient_actor)
        self.assertEqual(error.exception.error_code, "REHAB_TRAINING_CYCLE_HISTORY_INVALID")
        with self.assertRaises(AppBaseException):
            await self.cycles.list(str(self.plan), SimpleNamespace(id=str(ObjectId()), role="patient", is_active=True))

    async def test_cycle_pagination_exposes_hidden_unaccepted_cycle(self):
        # Reproduce the previously unreachable 201st cycle without touching another database.
        start = datetime(2025, 1, 1, tzinfo=timezone.utc)
        rows = []
        for number in range(201):
            date = (start + timedelta(days=number)).date().isoformat()
            rows.append({"_id": str(ObjectId()), "plan_id": str(self.plan), "patient_id": str(self.patient),
                         "title": f"周期 {number + 1}", "start_date": date, "end_date": date,
                         "status": "open" if number == 200 else "accepted", "revision": 0,
                         **({"acceptance": {"note": "已核验", "accepted_at": start}} if number < 200 else {})})
        await self.db.rehab_training_cycles.insert_many(rows)
        base = f"/api/rehabilitation/plans/{self.plan}/training-cycles"
        first = await self.client.get(base)
        last = await self.client.get(base, params={"skip": 200, "limit": 200})
        self.assertEqual(first.status_code, 200)
        self.assertEqual(last.status_code, 200)
        self.assertEqual(first.json()["total"], 201)
        self.assertEqual(len(first.json()["items"]), 200)
        self.assertEqual(last.json()["total"], 201)
        self.assertEqual([item["id"] for item in last.json()["items"]], [rows[-1]["_id"]])
        self.assertEqual((await self.client.get(base, params={"skip": 201})).json()["total"], 201)
        self.assertEqual((await self.client.get(base, params={"limit": 201})).status_code, 422)
        self.route_actor = self.doctor_actor
        accepted = await self.client.post(f"{base}/{rows[-1]['_id']}/acceptance", json={
            "request_id": "accept-last-201-cycle", "expected_revision": 0, "note": "已核对训练"})
        self.assertEqual(accepted.status_code, 200, accepted.text)
        self.assertEqual(accepted.json()["cycle"]["status"], "accepted")
        self.assertEqual((await self.client.get(base, params={"skip": 200})).json()["items"][0]["status"], "accepted")

    async def test_create_receipt_counts_existing_feedback_before_retry(self):
        await self.db.rehab_execution_events.insert_one({
            "plan_id": str(self.plan), "patient_id": str(self.patient), "event_type": "patient_report",
            "schema_version": 1, "version_id": str(self.version), "prescription_item_id": str(self.item),
            "event_id": uuid4().hex, "performed_at": datetime(2025, 1, 15, tzinfo=timezone.utc),
            "execution_status": "completed", "clinical_review": {"status": "pending"},
        })
        self.route_actor = self.doctor_actor
        base = f"/api/rehabilitation/plans/{self.plan}/training-cycles"
        body = {"request_id": "existing-feedback-test", "title": "合成周期", "start_date": "2025-01-01", "end_date": "2025-01-31"}
        created = await self.client.post(base, json=body)
        replay = await self.client.post(base, json=body)
        self.assertEqual((created.status_code, replay.status_code), (201, 200))
        for response in (created, replay):
            cycle = response.json()["cycle"]
            self.assertEqual((cycle["feedback_count"], cycle["verified_count"], cycle["pending_reviews_count"]), (1, 0, 1))

    async def test_review_return_requires_patient_supplement_before_verification_and_acceptance(self):
        await self.cycles.create(str(self.plan), self.doctor_actor,
            TrainingCycleCreate(request_id="create-cycle-0001", title="第一周期",
                start_date="2025-01-01", end_date="2025-01-31"))
        payload = PatientFeedbackCreate(event_id=uuid4(), version_id=str(self.version),
            prescription_item_id=str(self.item), execution_status="completed", feelings="完成训练",
            performed_at="2025-01-16T04:00:00Z", media_ids=[await self._video()])
        report = await self.feedback.submit(str(self.plan), payload, self.patient_actor)
        report_id = report.feedback.id
        self.assertIsNotNone(report.feedback.cycle_id)
        returned = await self.feedback.review(str(self.plan), report_id,
            ClinicalFeedbackReview(expected_revision=0, status="return_for_supplement", note="请补充完整训练视频"),
            self.doctor_actor)
        self.assertEqual(returned["feedback"].clinical_review["status"], "return_for_supplement")
        listed_cycle = (await self.cycles.list(str(self.plan), self.doctor_actor))["items"][0]
        with self.assertRaises(AppBaseException):
            await self.cycles.accept(str(self.plan), listed_cycle["id"], self.doctor_actor,
                TrainingCycleAcceptance(request_id="accept-cycle-pending", expected_revision=0, note="暂不验收"))
        with self.assertRaises(AppBaseException):
            await self.feedback.review(str(self.plan), report_id,
                ClinicalFeedbackReview(expected_revision=1, status="verified", note="复核"), self.doctor_actor)
        media_id = await self._video()
        supplemented = await self.feedback.supplement(str(self.plan), report_id,
            PatientFeedbackSupplement(event_id=uuid4(), note="补充完整视频", media_ids=[media_id]),
            self.patient_actor)
        self.assertEqual(supplemented["feedback"].clinical_review["status"], "pending")
        self.assertEqual(len(supplemented["feedback"].supplements), 1)
        await self.feedback.review(str(self.plan), report_id,
            ClinicalFeedbackReview(expected_revision=2, status="verified", note="视频已核验"), self.doctor_actor)
        page = await self.feedback.list(str(self.plan), self.patient_actor, feedback_id=report_id)
        self.assertEqual([row["revision"] for row in page.items[0].review_history], [1, 3])
        await self.feedback.read_review(str(self.plan), report_id, 1, self.patient_actor)
        notices = await self.db.notifications.find({"sender_id": "system:training-review"}).to_list(None)
        self.assertEqual({row["related_entity_id"]: row["read"] for row in notices}, {
            f"{self.plan}:{report_id}:1": True, f"{self.plan}:{report_id}:3": False})
        cycle = (await self.cycles.list(str(self.plan), self.doctor_actor))["items"][0]
        self.assertEqual(cycle["feedback_count"], 1)
        self.assertEqual(cycle["verified_count"], 1)
        accepted = await self.cycles.accept(str(self.plan), cycle["id"], self.doctor_actor,
            TrainingCycleAcceptance(request_id="accept-cycle-0001", expected_revision=0, note="周期复核完成"))
        self.assertEqual(accepted["cycle"]["status"], "accepted")
        self.assertEqual(accepted["cycle"]["acceptance"]["note"], "周期复核完成")
        with self.assertRaises(AppBaseException):
            await self.feedback.review(str(self.plan), report_id,
                ClinicalFeedbackReview(expected_revision=3, status="verified", note="重复核验"), self.doctor_actor)

    async def test_acceptance_blocked_until_cycle_end(self):
        created = await self.cycles.create(str(self.plan), self.doctor_actor,
            TrainingCycleCreate(request_id="create-cycle-0002", title="第二周期",
                start_date="2099-02-01", end_date="2099-02-28"))
        cycle = created["cycle"]
        with self.assertRaises(AppBaseException):
            await self.cycles.accept(str(self.plan), cycle["id"], self.doctor_actor,
                TrainingCycleAcceptance(request_id="accept-cycle-0002", expected_revision=0, note="验收"))

    async def test_legacy_feedback_without_review_fields_cannot_pass_without_video(self):
        report_id = ObjectId()
        await self.db.rehab_execution_events.insert_one({
            "_id": report_id, "plan_id": str(self.plan), "patient_id": str(self.patient),
            "recorded_by": str(self.patient), "event_type": "patient_report", "schema_version": 1,
            "event_id": "legacy:training-report", "client_event_id": str(uuid4()),
            "version_id": str(self.version), "version_no": 1,
            "prescription_item_id": str(self.item), "execution_status": "completed",
            "feelings": "旧版反馈", "performed_at": datetime.now(timezone.utc),
            "created_at": datetime.now(timezone.utc), "attachments": [],
            "source": "patient_self_report"})
        with self.assertRaises(AppBaseException) as missing_video:
            await self.feedback.review(str(self.plan), str(report_id),
                ClinicalFeedbackReview(expected_revision=0, status="verified", note="核验通过"),
                self.doctor_actor)
        self.assertEqual(missing_video.exception.error_code, "REHAB_FEEDBACK_VIDEO_REQUIRED")
        returned = await self.feedback.review(str(self.plan), str(report_id),
            ClinicalFeedbackReview(expected_revision=0, status="return_for_supplement", note="请补视频"),
            self.doctor_actor)
        self.assertEqual(returned["feedback"].clinical_review["status"], "return_for_supplement")

    async def test_one_cycle_spans_publication_versions_and_locks_after_acceptance(self):
        created = await self.cycles.create(str(self.plan), self.doctor_actor,
            TrainingCycleCreate(request_id="create-cross-version-01", title="跨版本周期",
                start_date="2025-03-01", end_date="2025-03-31"))
        cycle = created["cycle"]
        first = await self.feedback.submit(str(self.plan), PatientFeedbackCreate(
            event_id=uuid4(), version_id=str(self.version), prescription_item_id=str(self.item),
            execution_status="completed", feelings="版本一训练",
            performed_at="2025-03-05T04:00:00Z", media_ids=[await self._video()]), self.patient_actor)

        version2, item2 = ObjectId(), ObjectId()
        await self.db.rehab_plan_versions.update_one({"_id": self.version}, {"$set": {"status": "withdrawn"}})
        await self.db.rehab_plan_versions.insert_one({"_id": version2, "plan_id": str(self.plan),
            "patient_id": str(self.patient), "workflow": "patient_publication", "status": "published",
            "version_no": 2, "items_snapshot": [{"item_id": str(item2), "name": "新版本训练",
                "intervention_type": "exercise"}]})
        await self.db.rehab_plans.update_one({"_id": self.plan}, {"$set": {
            "published_version_id": str(version2)}})
        second = await self.feedback.submit(str(self.plan), PatientFeedbackCreate(
            event_id=uuid4(), version_id=str(version2), prescription_item_id=str(item2),
            execution_status="partial", feelings="版本二训练",
            performed_at="2025-03-20T04:00:00Z", media_ids=[await self._video()]), self.patient_actor)
        self.assertEqual(first.feedback.cycle_id, cycle["id"])
        self.assertEqual(second.feedback.cycle_id, cycle["id"])
        await self.feedback.review(str(self.plan), first.feedback.id,
            ClinicalFeedbackReview(expected_revision=0, status="verified", note="版本一视频通过"),
            self.doctor_actor)
        counts = (await self.cycles.list(str(self.plan), self.doctor_actor))["items"][0]
        self.assertEqual((counts["feedback_count"], counts["verified_count"], counts["pending_reviews_count"]), (2, 1, 1))
        with self.assertRaises(AppBaseException):
            await self.cycles.accept(str(self.plan), cycle["id"], self.doctor_actor,
                TrainingCycleAcceptance(request_id="accept-cross-version-blocked", expected_revision=0,
                                        note="等待剩余反馈核验"))
        await self.feedback.review(str(self.plan), second.feedback.id,
            ClinicalFeedbackReview(expected_revision=0, status="verified", note="版本二视频通过"),
            self.doctor_actor)
        accepted = await self.cycles.accept(str(self.plan), cycle["id"], self.doctor_actor,
            TrainingCycleAcceptance(request_id="accept-cross-version-done", expected_revision=0,
                                    note="跨版本周期已统一审阅"))
        self.assertEqual(accepted["cycle"]["status"], "accepted")
        evidence = await self.db.rehab_training_cycles.find_one({"_id": cycle["id"]})
        self.assertEqual({entry["version_id"] for entry in evidence["acceptance"]["reviewed_feedback"]},
                         {str(self.version), str(version2)})
        with self.assertRaises(AppBaseException) as locked:
            await self.feedback.submit(str(self.plan), PatientFeedbackCreate(
                event_id=uuid4(), version_id=str(version2), prescription_item_id=str(item2),
                execution_status="completed", feelings="验收后不应补录",
                performed_at="2025-03-25T04:00:00Z", media_ids=[await self._video()]), self.patient_actor)
        self.assertEqual(locked.exception.error_code, "REHAB_TRAINING_CYCLE_ACCEPTED")

    async def test_http_routes_enforce_patient_and_clinician_roles(self):
        cycle = await self.cycles.create(str(self.plan), self.doctor_actor,
            TrainingCycleCreate(request_id="create-http-cycle-01", title="接口周期",
                start_date="2025-04-01", end_date="2025-04-30"))
        feedback_id = str(ObjectId())
        base = f"/api/rehabilitation/plans/{self.plan}"
        self.route_actor = self.patient_actor
        review = await self.client.post(f"{base}/patient-feedback/{feedback_id}/review", json={
            "expected_revision": 0, "status": "verified", "note": "不允许患者核验"})
        acceptance = await self.client.post(f"{base}/training-cycles/{cycle['cycle']['id']}/acceptance", json={
            "request_id": "patient-accept-cycle", "expected_revision": 0, "note": "不允许患者验收"})
        self.assertEqual(review.status_code, 403, review.text)
        self.assertEqual(acceptance.status_code, 403, acceptance.text)
        self.route_actor = self.doctor_actor
        supplement = await self.client.post(f"{base}/patient-feedback/{feedback_id}/supplements", json={
            "event_id": str(uuid4()), "note": "不允许医护代患者补充", "media_ids": []})
        self.assertEqual(supplement.status_code, 403, supplement.text)
