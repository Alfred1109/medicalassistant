"""Clinical publication safety on disposable local MongoDB replica sets."""
import asyncio
import hashlib
import os
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from bson import ObjectId, json_util
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from httpx import ASGITransport, AsyncClient
from motor.motor_asyncio import AsyncIOMotorClient
from pydantic import ValidationError

from app.core.exceptions import AppBaseException
from app.integrations.forms import patient_self
from app.schemas.rehab_publication import (GenerateComprehensiveDraft, GeneratePublicationDraft, PublicationItem,
    PublishDraft, ReviewedDraftRule, SavePublicationDraft, WithdrawPublication)
from app.schemas.rehab_plan_structure import PrescriptionItemCreate
from app.services.rehab_publication_service import RehabPublicationService
from app.services.rehab_plan_structure_service import RehabPlanStructureService
from app.services.rehabilitation_service import RehabilitationService
from app.api.routers.rehab_publication_router import router, get_current_active_user, get_database

URI = os.environ.get("REHAB_TEST_PUBLICATION_MONGO_URI")


class PublicationSchemaTests(unittest.TestCase):
    def test_model_candidates_never_infer_doses(self):
        from app.services.rehab_draft_generation import SuggestedExercises
        for response in ('{}', '{"exercises":[]}', '{"exercises":[{"name":"walk","sets":3}]}',
                         '{"exercises":[{"name":" "}]}'):
            with self.assertRaises(ValidationError):
                SuggestedExercises.model_validate_json(response)

    def test_confirmation_and_dates_require_explicit_valid_values(self):
        with self.assertRaises(ValidationError):
            PublishDraft(request_id="request-one", draft_id=str(ObjectId()), expected_draft_revision=0,
                         confirmed=False, confirmation_note="reviewed")
        with self.assertRaises(ValidationError):
            SavePublicationDraft(request_id="request-one", content={"name": "x", "description": "x", "goal": "x", "start_date": "2026-11-09T00:00:00"})

    def test_cross_category_and_impossible_schedule_are_rejected(self):
        with self.assertRaises(ValidationError):
            PublicationItem(intervention_type="diet", name="x", medication_fields={"frequency": "daily"})
        with self.assertRaises(ValidationError):
            PublicationItem(intervention_type="exercise", name="x", schedule={"days_per_week": 8})
        with self.assertRaises(ValidationError):
            PublicationItem(intervention_type="exercise", name="x", guidance_video_url="javascript:alert(1)")
        self.assertEqual(PublicationItem(intervention_type="exercise", name="x",
            guidance_video_url="/api/rehabilitation/exercises/media/" + "ab" * 16 + ".mp4").guidance_video_url.endswith(".mp4"), True)

    def test_questionnaire_link_and_phase_are_specific_to_questionnaire_items(self):
        task_id = str(ObjectId())
        with self.assertRaises(ValidationError):
            PublicationItem(intervention_type="questionnaire", name="训前评估")
        with self.assertRaises(ValidationError):
            PublicationItem(intervention_type="exercise", name="运动", questionnaire_task_id=task_id)
        item = {"intervention_type": "questionnaire", "name": "训前评估", "questionnaire_task_id": task_id}
        with self.assertRaises(ValidationError):
            SavePublicationDraft.model_validate({"content": {"name": "方案", "description": "说明",
                "goal": "目标", "start_date": "2026-11-23T00:00:00Z"}, "items": [item, item],
                "request_id": "duplicate-task"})


@unittest.skipUnless(URI, "set REHAB_TEST_PUBLICATION_MONGO_URI to an isolated local replica set")
class PublicationMongoTests(unittest.IsolatedAsyncioTestCase):
    async def test_care_visit_creation_and_review(self):
        from app.episodes import coordination
        from app.episodes.domain import Assignment
        from app.episodes.service import Episodes
        from app.schemas.followup import CompleteFollowUpRequest, ReviewFollowUpRequest
        from app.services.followup_service import FollowupService
        service = Episodes(self.db)
        await service.save(self.plan, self.doctor, Assignment(request_id=uuid4().hex, revision=0,
            monitoring="active", evidence=[], goal={"target": "合成目标", "measure": "复评", "due": "2027-01-01"}))

        async def analyze():
            with patch("app.episodes.coordination.complete_text", side_effect=RuntimeError):
                return await coordination.coordinate(service, self.plan, self.doctor)

        initial = await analyze()
        other = await analyze()
        payload = coordination.ScheduleVisit(run=initial["run"], scheduled_date=datetime.now(timezone.utc)
            + timedelta(days=2), description=initial["visit_draft"])

        async def send(body):
            return await coordination.schedule(service, self.plan, self.doctor, body)

        with self.assertRaises(AppBaseException):
            await coordination.schedule(service, self.plan, self.patient, payload)
        with self.assertRaises(AppBaseException):
            await send(payload.model_copy(update={"scheduled_date":datetime.now(timezone.utc)-timedelta(days=1)}))
        a, b = await asyncio.gather(send(payload), send(payload))
        self.assertEqual(a, b)
        app = FastAPI()
        app.include_router(router, prefix="/api")
        app.dependency_overrides[get_current_active_user] = lambda: self.doctor
        app.dependency_overrides[get_database] = lambda: self.db
        endpoint = "/api/rehabilitation/publications/plans/" + self.plan + "/episode/agent/followup"
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            body = payload.model_dump(mode="json")
            response = await client.post(endpoint, json=body)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json(), a)
            self.assertEqual(response.headers["cache-control"], "no-store")
            for change in ({"patient_id": str(self.other_id)}, {"provider_id": str(self.other_id)},
                           {"scheduled_date": "2099-01-01T15:00:00"}):
                self.assertEqual((await client.post(endpoint, json={**body, **change})).status_code, 422)
        with self.assertRaises(AppBaseException):
            await send(payload.model_copy(update={"description":"不同内容"}))
        with self.assertRaises(AppBaseException):
            await send(payload.model_copy(update={"run":other["run"]}))
        self.assertEqual(await self.db.followup_records.count_documents({}), 1)
        self.assertEqual(a["patient_id"], str(self.patient_id))
        visits = FollowupService(self.db)
        current = await analyze()
        self.assertIsNone(current["visit_draft"])
        self.assertEqual(current["linked_visit"]["status"], "scheduled")
        await visits.complete_followup(a["id"], CompleteFollowUpRequest(expected_version=0, notes="模拟回访",
            summary={"conclusion":"已联系","abnormal_findings":"合成异常项目"}),
                                       operator_id=self.doctor.id)
        pending = await analyze()
        self.assertEqual(pending["linked_visit"]["status"], "in_review")
        self.assertIsNone(pending["visit_draft"])
        await visits.review_followup(a["id"], ReviewFollowUpRequest(expected_version=1, decision="approved"),
                                     reviewer_id=self.doctor.id)
        self.assertEqual((await analyze())["linked_visit"]["status"], "completed")
        final = await analyze()
        self.assertTrue(final["linked_visit"]["abnormal"])
        self.assertNotIn("合成异常项目", str(final))
        self.assertIn("上次随访", final["visit_draft"])
        from app.schemas.followup import FollowUpRecordCreate
        manual = await visits.create_followup_record(FollowUpRecordCreate(
            patient_id=str(self.patient_id), provider_id=self.doctor.id, follow_up_type="phone",
            scheduled_date=payload.scheduled_date, description="普通入口已安排"))
        with self.assertRaises(AppBaseException) as conflict:
            await send(payload.model_copy(update={"run":final["run"]}))
        self.assertEqual(conflict.exception.error_code, "CARE_CHANGED")
        self.assertIsNone((await analyze())["visit_draft"])
        self.assertNotEqual(manual.id, a["id"])
        self.assertEqual(await self.db.followup_records.count_documents({}), 2)
        await self.db.followup_records.update_one({"_id": ObjectId(manual.id)}, {"$set": {"status": "canceled"}})
        ready = await analyze()
        self.assertTrue(ready["reassessment"])
        retry = payload.model_copy(update={"run": ready["run"], "reassess_from": a["id"]})
        with self.assertRaises(AppBaseException):
            await send(retry.model_copy(update={"reassess_from": manual.id}))
        child, again = await asyncio.gather(send(retry), send(retry))
        self.assertEqual(child, again)
        original = await visits.get_followup_record(a["id"])
        linked = await visits.get_followup_record(child["id"])
        self.assertEqual(original.next_visit_id, child["id"])
        self.assertEqual(linked.previous_visit_id, a["id"])
        self.assertEqual(linked.provider_id, self.doctor.id)
        self.assertEqual((await analyze())["linked_visit"]["id"], child["id"])
        self.assertEqual(await self.db.followup_records.count_documents({}), 3)

    async def test_coordinator_counts_only_current_recent_training_gaps(self):
        from app.episodes import coordination
        from app.episodes.service import Episodes
        from app.services.rehab_feedback_service import RehabFeedbackService
        from app.schemas.rehab_feedback import PatientFeedbackCreate
        shown = await self.published()
        service = Episodes(self.db)
        feedback = RehabFeedbackService(self.db)
        for index, status in ((0,"partial"), (1,"not_done")):
            await feedback.submit(self.plan, PatientFeedbackCreate(event_id=uuid4(), version_id=shown["version_id"],
                prescription_item_id=shown["items"][index]["item_id"], execution_status=status,
                feelings="不应送入模型", performed_at=datetime.now(timezone.utc)-timedelta(minutes=1)), self.patient)
        event = await self.db.rehab_execution_events.find_one({"plan_id":self.plan,"intervention_type":"exercise"})
        for change in ({"execution_status":"partial","attachments":[{"content_type":"video/mp4"}]},
                       {"performed_at":datetime.now(timezone.utc)-timedelta(days=15)},
                       {"patient_id":str(self.other_id)}, {"prescription_item_id":str(ObjectId())}):
            await self.db.rehab_execution_events.insert_one({**event, **change, "_id":ObjectId(), "event_id":uuid4().hex,
                                                            "client_event_id":uuid4().hex})
        with patch("app.episodes.coordination.complete_text", side_effect=RuntimeError) as model:
            result = await coordination.coordinate(service, self.plan, self.doctor)
        items = {row["code"]:row for row in result["items"]}
        self.assertIn("未执行 1 条，部分执行 1 条", items["execution"]["evidence"])
        self.assertIn("调整建议", items["plan"]["action"])
        self.assertNotIn("不应送入模型", str(model.await_args))
        self.assertEqual((await self.svc.patient_detail(self.plan,self.patient))["items"], shown["items"])
        draft = await self.draft(content=shown["content"], items=shown["items"])
        await self.svc.publish(self.plan, self.doctor, self.publish_request(draft, shown["version_id"]))
        with patch("app.episodes.coordination.complete_text", side_effect=RuntimeError):
            fresh = await coordination.coordinate(service, self.plan, self.doctor)
        self.assertNotIn("近 14 天训练自报", str(fresh))

    async def asyncSetUp(self):
        self.assertTrue(URI.startswith(("mongodb://127.0.0.1:", "mongodb://localhost:")))
        self.mongo = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=3000)
        self.db = self.mongo["rehab_publication_test_" + uuid4().hex]
        self.patient_id, self.doctor_id, self.other_id, self.plan_id = [ObjectId() for _ in range(4)]
        await self.db.users.insert_many([
            {"_id": self.patient_id, "role": "patient", "is_active": True,
             "name": "private patient", "practitioners": [str(self.doctor_id)], "password_hash": "secret"},
            {"_id": self.doctor_id, "role": "doctor", "is_active": True},
            {"_id": self.other_id, "role": "patient", "is_active": True},
        ])
        await self.db.rehab_plans.insert_one({"_id": self.plan_id, "patient_id": str(self.patient_id),
            "name": "old plan", "status": "active", "content_revision": 3,
            "notes": "internal note", "metadata": {"private": "do not leak"},
            "exercises": [{"exercise_id": str(ObjectId()), "schedule": {"sets": 3, "reps": 10}}]})
        self.svc = RehabPublicationService(self.db)
        self.plan = str(self.plan_id)
        self.doctor = SimpleNamespace(id=str(self.doctor_id), role="doctor")
        self.patient = SimpleNamespace(id=str(self.patient_id), role="patient")

    async def asyncTearDown(self):
        await self.mongo.drop_database(self.db.name)
        self.mongo.close()

    def draft_request(self, **updates):
        data = {"request_id": uuid4().hex, "content": {"name": "Clinician plan", "description": "Reviewed content",
            "goal": "A recorded goal", "start_date": "2026-11-09T08:00:00+08:00"},
            "items": [{"intervention_type": "diet", "name": "Clinician diet", "diet_fields": {"food_restrictions": ["explicit instruction"]}},
                      {"intervention_type": "exercise", "name": "Clinician exercise", "schedule": {"sets": 2}},
                      {"intervention_type": "medication", "name": "Clinician medication", "medication_fields": {"frequency": "explicit schedule"}},
                      {"intervention_type": "psychology", "name": "Clinician psychology", "psychology_fields": {"modality_ref": "manual instruction"}}]}
        data.update(updates)
        return SavePublicationDraft.model_validate(data)

    async def draft(self, **updates):
        return await self.svc.save_draft(self.plan, self.doctor, self.draft_request(**updates))

    def publish_request(self, draft, previous=None, **updates):
        data = {"request_id": uuid4().hex, "draft_id": draft["draft"]["id"],
            "expected_draft_revision": draft["draft"]["revision"], "expected_publication_id": previous,
            "confirmed": True, "confirmation_note": "Clinician checked all entered content"}
        data.update(updates)
        return PublishDraft.model_validate(data)

    async def published(self):
        draft = await self.draft()
        return await self.svc.publish(self.plan, self.doctor, self.publish_request(draft))

    async def test_signed_training_progress_retries_guidance_and_receipt_scope(self):
        from app.schemas.rehab_feedback import ClinicalFeedbackReview, PatientFeedbackCreate
        from app.services.rehab_feedback_service import ensure_feedback_indexes, RehabFeedbackService
        from app.services.rehab_training_tasks import today

        await ensure_feedback_indexes(self.db)
        service = RehabFeedbackService(self.db)
        manager = SimpleNamespace(id=str(ObjectId()), role="health_manager")
        await self.db.users.insert_one({"_id": ObjectId(manager.id), "role": manager.role, "is_active": True})
        await self.db.users.update_one({"_id": self.patient_id}, {"$set": {"health_managers": [manager.id]}})
        day = today()
        times = [day + "T09:00", day + "T15:00"]
        content = {"name": "训练计划", "description": "已确认", "goal": "训练",
                   "start_date": day + "T00:00:00+08:00", "end_date": day + "T23:59:00+08:00"}
        item = {"intervention_type": "exercise", "name": "训练", "description": "执行说明", "training_slots": times}
        with self.assertRaises(ValidationError):
            self.draft_request(items=[{**item, "training_slots": times * 2}])
        with self.assertRaises(AppBaseException):
            await self.svc.save_draft(self.plan, manager, self.draft_request(content=content, items=[item]))
        draft = await self.draft(content=content, items=[item])
        request = self.publish_request(draft)
        with self.assertRaises(AppBaseException):
            await self.svc.publish(self.plan, manager, request)
        with patch("app.services.rehab_training_tasks.unified_authentication", return_value=True):
            with self.assertRaises(AppBaseException) as unlinked:
                await self.svc.publish(self.plan, self.doctor, request)
            self.assertEqual(unlinked.exception.error_code, "REHAB_TRAINING_SCHEDULE_INVALID")
            self.assertEqual(await self.svc.training_todos(self.patient), [])
        published = await self.svc.publish(self.plan, self.doctor, request)
        self.assertEqual(published, await self.svc.publish(self.plan, self.doctor, request))
        self.assertEqual((await self.svc.training_todos(self.patient))[0]["title"], "今日训练 · 0/2")

        async def payload(slot):
            media = uuid4().hex
            await self.db.patient_feedback_media.insert_one({"_id": media, "plan_id": self.plan,
                "patient_id": self.patient.id, "name": "示例.mp4", "content_type": "video/mp4", "bound_event_id": None})
            return PatientFeedbackCreate(event_id=str(uuid4()), version_id=published["version_id"],
                prescription_item_id=published["items"][0]["item_id"], execution_status="completed",
                feelings="已训练", performed_at=datetime.now(timezone.utc), training_slot=slot, media_ids=[media])

        for slot in [None, day + "T12:00"]:
            with self.assertRaises(AppBaseException):
                await service.submit(self.plan, await payload(slot), self.patient)
        first = await payload(times[0])
        saved = await service.submit(self.plan, first, self.patient)
        self.assertFalse((await service.submit(self.plan, first, self.patient)).created)
        with self.assertRaises(AppBaseException):
            await service.submit(self.plan, await payload(times[0]), self.patient)
        with self.assertRaises(AppBaseException):
            await service.submit(self.plan, (await payload(times[1])).model_copy(update={"media_ids": []}), self.patient)
        self.assertEqual((await self.svc.training_todos(self.patient))[0]["title"], "今日训练 · 1/2")
        second = await service.submit(self.plan, await payload(times[1]), self.patient)
        self.assertEqual(await self.svc.training_todos(self.patient), [])
        detail = await self.svc.patient_detail(self.plan, self.patient)
        self.assertEqual(detail["training_today"]["submitted"], 2)
        fid = saved.feedback.id
        review = ClinicalFeedbackReview(expected_revision=0, status="verified", note="示例指导")
        with self.assertRaises(AppBaseException):
            await service.review(self.plan, fid, review.model_copy(update={"note": " "}), manager)
        self.assertEqual(await self.db.notifications.count_documents({}), 0)
        with self.assertRaises(AppBaseException) as denied:
            await service.review(self.plan, fid, review, self.doctor)
        self.assertEqual(denied.exception.status_code, 403)
        with patch("app.services.notification_service.NotificationService.deliver_notification", side_effect=OSError):
            await service.review(self.plan, fid, review, manager)
        with self.assertRaises(AppBaseException):
            await service.review(self.plan, fid, review, self.doctor)
        self.assertEqual(await self.db.notifications.count_documents({}), 1)
        notice = await self.db.notifications.find_one()
        self.assertNotIn("示例指导", str(notice))
        self.assertEqual(notice["related_entity_id"], f"{self.plan}:{fid}:1")
        for actor in [manager, SimpleNamespace(id=str(self.other_id), role="patient")]:
            with self.assertRaises(AppBaseException):
                await service.read_review(self.plan, fid, 1, actor)
        self.assertEqual(await self.db.notifications.count_documents({"read": False}), 1)
        await service.read_review(self.plan, fid, 1, self.patient)
        self.assertEqual(await self.db.notifications.count_documents({"read": True}), 1)
        colleague = SimpleNamespace(id=str(ObjectId()), role="health_manager")
        await self.db.users.insert_one({"_id": ObjectId(colleague.id), "role": colleague.role, "is_active": True})
        await self.db.users.update_one({"_id": self.patient_id}, {"$push": {"health_managers": colleague.id}})
        outcomes = await asyncio.gather(
            service.review(self.plan, second.feedback.id, review, manager),
            service.review(self.plan, second.feedback.id, review.model_copy(update={"note": "另一条指导"}), colleague),
            return_exceptions=True)
        self.assertEqual(sum(isinstance(result, dict) for result in outcomes), 1)
        self.assertEqual([result.error_code for result in outcomes if isinstance(result, AppBaseException)],
                         ["REHAB_FEEDBACK_REVIEW_CONFLICT"])
        event = await self.db.rehab_execution_events.find_one({"_id": ObjectId(second.feedback.id)})
        self.assertEqual(len(event["clinical_review"]["history"]), 1)
        self.assertEqual(await self.db.notifications.count_documents({"read": False}), 1)
        changed = await self.draft(content=content, items=[{**published["items"][0], "description": "新的执行要求"}])
        with self.assertRaises(AppBaseException) as conflict:
            await self.svc.publish(self.plan, self.doctor, self.publish_request(changed, published["version_id"]))
        self.assertEqual(conflict.exception.error_code, "REHAB_TRAINING_REPLACEMENT_REQUIRED")
        with self.assertRaises(AppBaseException) as changed_content:
            await self.svc.publish(self.plan, self.doctor, self.publish_request(
                changed, published["version_id"], training_replacement_confirmed=True))
        self.assertEqual(changed_content.exception.error_code, "REHAB_TRAINING_SLOT_CHANGED")

    async def test_scheduled_release_rejects_missing_time_and_slot_outside_plan_hours(self):
        from app.services.rehab_training_tasks import today
        day = today()
        content = {"name": "训练计划", "description": "已确认", "goal": "训练",
                   "start_date": day + "T12:00:00+08:00", "end_date": day + "T14:00:00+08:00"}
        previous = {}
        for slots in [[], [day + "T09:00"], [day + "T15:00"]]:
            draft = await self.draft(content=content, items=[{"intervention_type": "exercise", "name": "训练",
                                      "description": "执行说明", "training_slots": slots}], **previous)
            with self.assertRaises(AppBaseException) as invalid:
                await self.svc.publish(self.plan, self.doctor, self.publish_request(draft))
            self.assertEqual(invalid.exception.error_code, "REHAB_TRAINING_SCHEDULE_INVALID")
            previous = dict(expected_draft_id=draft["draft"]["id"], expected_draft_revision=draft["draft"]["revision"])
        self.assertEqual(await self.svc.training_todos(self.patient), [])

    async def test_current_plans_precede_newer_history_across_pages(self):
        ids = []
        for index in range(5):
            if index:
                identifier = ObjectId()
                await self.db.rehab_plans.insert_one({"_id": identifier, "patient_id": str(self.patient_id),
                    "name": "plan", "status": "active", "content_revision": 1})
                self.plan = str(identifier)
            ids.append(self.plan)
            published = await self.published()
            if index >= 3:
                await self.db.rehab_plans.update_one({"_id": ObjectId(self.plan)}, {"$set": {
                    "status": "completed", "completion": {"publication_id": published["version_id"],
                    "note": "done", "completed_at": datetime.now(timezone.utc)}}})
        with (patch.object(self.svc.versions, "find", wraps=self.svc.versions.find) as batch,
              patch.object(self.svc.versions, "find_one", wraps=self.svc.versions.find_one) as individual):
            pages = [await self.svc.patient_list(self.patient, skip=skip, limit=2) for skip in (0, 2, 4, 6)]
            self.assertEqual(batch.call_count, 3)  # one per nonempty page, even across the history boundary
            individual.assert_not_called()
        self.assertEqual([p["total"] for p in pages], [5] * 4)
        self.assertEqual(pages[0]["status_counts"], {"active": 3, "completed": 2})
        self.assertEqual([row["id"] for p in pages for row in p["items"]], ids[:3][::-1] + ids[3:][::-1])
        self.assertIn("completion", pages[1]["items"][1])
        self.assertEqual(pages[-1]["items"], [])
        await self.db.rehab_plan_versions.update_one({"plan_id": ids[1], "status": "published"},
            {"$pull": {"items_snapshot": {"intervention_type": "diet"}}})
        diets = [await self.svc.patient_list(self.patient, skip=i, limit=1, intervention="diet") for i in range(3)]
        self.assertEqual([page["total"] for page in diets], [2, 2, 2])
        self.assertEqual([row["id"] for page in diets for row in page["items"]], [ids[2], ids[0]])
        self.assertEqual((await self.svc.patient_list(self.patient, intervention="exercise"))["total"], 3)
        # A substituted link to another plan of the same patient must not be accepted.
        await self.db.rehab_plans.update_one({"_id": ObjectId(ids[0])}, {
            "$set": {"published_version_id": published["version_id"]}})
        with self.assertRaises(AppBaseException) as failure:
            await self.svc.patient_list(self.patient)
        self.assertEqual(failure.exception.error_code, "REHAB_PUBLICATION_NOT_FOUND")

    async def test_midnight_alone_does_not_reopen_reviewed_work(self):
        from datetime import date
        from app.episodes.assistant import brief, review_brief
        from app.episodes.domain import ReviewBrief
        from app.episodes.queue import pending
        from app.episodes.runtime import reconcile
        from app.episodes.service import Episodes

        service = Episodes(self.db)
        course = str(ObjectId())
        row = {"_id": self.plan_id, "patient_id": str(self.patient_id), "episode_id": course,
               "revision": 1, "confirmed_by": self.doctor.id, "monitoring": "active",
               "goal": {"due": "2026-12-13"}, "evidence": [], "outcome": "tracking"}
        await self.db.rehab_plans.update_one({"_id": self.plan_id}, {"$set": {"episode_id": course}})
        await self.db.episode_plans.insert_one(row)
        with patch("app.episodes.context.today") as today, patch(
                "app.episodes.assistant.complete_text", side_effect=RuntimeError("offline")):
            today.return_value = date(2026, 12, 11)
            await reconcile(self.db, row)
            first = await brief(service, self.plan, self.doctor)
            await review_brief(service, self.plan, self.doctor, ReviewBrief(digest=first["digest"], note="已核对"))
            today.return_value = date(2026, 12, 12)
            await reconcile(self.db, row)
            second = await brief(service, self.plan, self.doctor)
            self.assertNotEqual(first["digest"], second["digest"])
            self.assertTrue(second["reviewed"])
            self.assertEqual((await pending(service, self.doctor, None))["items"], [])
            self.assertEqual(await self.db.episode_events.count_documents({}), 1)
            today.return_value = date(2026, 12, 13)
            await reconcile(self.db, row)
            self.assertEqual(len((await pending(service, self.doctor, None))["items"]), 1)
            self.assertEqual(await self.db.episode_events.count_documents({}), 2)

    async def test_provider_and_publication_require_same_scope(self):
        from app.api.routers.doctor_router import load_provider_health_record, load_provider_monitoring

        await self.db.users.update_one({"_id": self.patient_id},
            {"$set": {"source_project_id": 1, "source_center_id": 10}})
        async def denied(code):
            for operation in (self.draft, *[
                    lambda fn=fn: fn(self.db, str(self.patient_id), str(self.doctor_id), "doctor")
                    for fn in (load_provider_health_record, load_provider_monitoring)]):
                with self.assertRaises(AppBaseException) as caught:
                    await operation()
                self.assertEqual(caught.exception.error_code, code)
                self.assertEqual(caught.exception.status_code, 403)

        await self.db.users.update_one({"_id": self.doctor_id},
            {"$set": {"source_project_id": 2, "source_center_id": 20}})
        await denied("DIFFERENT_PROJECT")
        await self.db.users.update_one({"_id": self.doctor_id}, {"$set": {"source_project_id": 1}})
        await denied("CENTER_GRANT_REQUIRED")
        grant = {"patient_id": str(self.patient_id), "source_center_id": 10, "target_center_id": 20,
                 "status": "active", "expires_at": datetime.utcnow() + timedelta(hours=1)}
        await self.db.center_grants.insert_one(dict(grant))
        await self.draft()
        await self.db.center_grants.insert_one(dict(grant))
        await denied("CENTER_GRANT_REQUIRED")
        await self.db.center_grants.update_many({}, {"$set": {"status": "revoked"}})
        await denied("CENTER_GRANT_REQUIRED")

    async def test_typed_medication_times_are_reconciled_and_bound_to_signature_without_changing_legacy_hash(self):
        previous = await self.published()
        previous_version = await self.db.rehab_plan_versions.find_one({"_id": ObjectId(previous["version_id"])})
        legacy_signed = {"snapshot": previous_version["snapshot"], "items": previous_version["items_snapshot"]}
        expected_legacy = hashlib.sha256(json_util.dumps(legacy_signed, sort_keys=True).encode()).hexdigest()
        self.assertEqual(previous_version["signature"]["snapshot_hash"], expected_legacy)
        self.assertNotIn("medication_reconciled", previous_version["signature"])

        typed = await self.draft(items=[{"intervention_type": "medication", "name": "用药安排",
                                        "medication_fields": {"daily_dose_times": ["17:30", "08:00"]}}])
        payload = self.publish_request(typed, previous["version_id"])
        with self.assertRaises(AppBaseException) as failure:
            await self.svc.publish(self.plan, self.doctor, payload)
        self.assertEqual(failure.exception.error_code, "REHAB_MEDICATION_RECONCILIATION_REQUIRED")
        published = await self.svc.publish(self.plan, self.doctor, payload.model_copy(update={"medication_reconciled": True}))
        version = await self.db.rehab_plan_versions.find_one({"_id": ObjectId(published["version_id"])})
        self.assertEqual(published["items"][0]["medication_fields"]["daily_dose_times"], ["08:00", "17:30"])
        signed = {"snapshot": version["snapshot"], "items": version["items_snapshot"], "medication_reconciled": True}
        expected_hash = hashlib.sha256(json_util.dumps(signed, sort_keys=True).encode()).hexdigest()
        clinician = await self.svc.draft(self.plan, self.doctor)
        self.assertTrue(clinician["signature"]["medication_reconciled"])
        self.assertEqual(clinician["signature"]["snapshot_hash"], expected_hash)

    async def approved_followup(self):
        identifier = ObjectId()
        marker = {"source": "manual_entry", "submission_id": str(ObjectId()), "submitted_version": 2}
        await self.db.followup_records.insert_one({
            "_id": identifier, "patient_id": str(self.patient_id), "status": "completed", "mutation_version": 3,
            "completion_data": {"source": "manual_entry"},
            "current_evidence": marker, "review": {"decision": "approved", "reviewed_at": datetime.utcnow(),
                "history": [{"decision": "approved", "review_id": str(ObjectId()), "current_evidence": marker}]},
        })
        return identifier

    async def generation_request(self, basis=None):
        if basis is None:
            basis = (await self.svc.generation_basis(self.plan, self.doctor))["basis"]
        return GeneratePublicationDraft(request_id=uuid4().hex, content=self.draft_request().content,
                                        basis=basis, reviewed_summary="synthetic reviewed summary")

    async def comprehensive_fixture(self, categories=("diet", "exercise", "medication", "psychology")):
        followup = await self.approved_followup()
        row = await self.db.followup_records.find_one({"_id": followup})
        marker = row["current_evidence"]
        await self.db.followup_records.update_one({"_id": followup}, {"$set": {
            "template_id": str(ObjectId()), "questions": [{"question_id": "protocol-gate", "question_type": "choice"}],
            "submission_history": [{**marker, "snapshot": {"answers": [
                {"question_id": "protocol-gate", "answer_value": "verified"},
                {"question_id": "ambiguous", "answer_value": "verified"},
                {"question_id": "ambiguous", "answer_value": "verified"},
            ]}}],
            "answers": [{"question_id": "protocol-gate", "answer_value": "mutable-record-does-not-drive-rules"}],
        }})
        preview = await self.svc.generation_basis(self.plan, self.doctor)
        self.assertEqual(preview["matching_definition"]["questions"], ["protocol-gate"])
        definition = preview["matching_definition"]["sha256"]
        refs = {}
        for category in (*categories, "unmatched"):
            kind = "medication" if category == "unmatched" else category
            rule = ReviewedDraftRule(source="manual_entry", definition_sha256=definition,
                question_id="ambiguous" if category == "unmatched" else "protocol-gate",
                equals="verified", clinical_reference=f"Test protocol {category} v1",
                item=PublicationItem(intervention_type=kind, name=category, description="Previously verified",
                    schedule={"duration_minutes": 5} if kind == "exercise" else None), confirmed=True)
            saved = await self.svc.sign_generation_rule(self.doctor, rule)
            self.assertEqual(saved, await self.svc.sign_generation_rule(self.doctor, rule))
            refs[category] = saved
        return GenerateComprehensiveDraft(request_id=uuid4().hex, content=self.draft_request().content,
                                          basis=preview["basis"]), refs

    async def test_comprehensive_draft_uses_signed_rules_and_approved_snapshot(self):
        request, refs = await self.comprehensive_fixture()
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_current_active_user] = lambda: self.doctor
        app.dependency_overrides[get_database] = lambda: self.db
        generated = AsyncMock(side_effect=AssertionError("model must never receive patient data"))
        with patch("app.services.rehab_publication_service.suggest_exercises", generated):
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
                path = f"/rehabilitation/publications/plans/{self.plan}/draft/generate-comprehensive"
                response = await client.post(path, json=request.model_dump(mode="json"))
                self.assertEqual(response.status_code, 200, response.text)
                draft = response.json()
                replay = await client.post(path, json=request.model_dump(mode="json"))
                self.assertEqual(replay.json(), draft)
        generated.assert_not_awaited()
        self.assertEqual({item["intervention_type"] for item in draft["draft"]["items"]},
                         {"diet", "exercise", "medication", "psychology"})
        self.assertEqual({rule["id"] for rule in draft["draft"]["comprehensive_generation"]["rules"]},
                         {value["id"] for key, value in refs.items() if key != "unmatched"})
        self.assertEqual(draft["draft"]["comprehensive_generation"]["missing_categories"], [])
        saved_items = [{**item, "description": "Reviewer edited this draft"} for item in draft["draft"]["items"]]
        edited = await self.draft(expected_draft_id=draft["draft"]["id"],
                                 expected_draft_revision=draft["draft"]["revision"], items=saved_items)
        with self.assertRaises(AppBaseException) as unsigned:
            await self.svc.publish(self.plan, self.doctor, self.publish_request(edited))
        self.assertEqual(unsigned.exception.error_code, "REHAB_GENERATION_SIGNATURE_REQUIRED")
        with self.assertRaises(AppBaseException) as medication:
            await self.svc.publish(self.plan, self.doctor,
                                   self.publish_request(edited, declaration_acknowledged=True))
        self.assertEqual(medication.exception.error_code, "REHAB_MEDICATION_RECONCILIATION_REQUIRED")
        await self.svc.publish(self.plan, self.doctor,
                               self.publish_request(edited, declaration_acknowledged=True, medication_reconciled=True))
        shown = await self.svc.patient_detail(self.plan, self.patient)
        self.assertNotIn("comprehensive_generation", shown)
        self.assertTrue(all(item["description"] == "Reviewer edited this draft" for item in shown["items"]))
        state = await self.svc.draft(self.plan, self.doctor)
        self.assertFalse(state["published_source_review_required"])
        self.assertTrue(state["signature"]["medication_reconciled"])
        self.assertEqual(state["published_generation"], draft["draft"]["comprehensive_generation"])
        await self.db.followup_records.update_one({"_id": ObjectId(request.basis.followup_id)},
                                                  {"$inc": {"mutation_version": 1}})
        self.assertTrue((await self.svc.draft(self.plan, self.doctor))["published_source_review_required"])
        self.assertEqual(await self.svc.patient_detail(self.plan, self.patient), shown)
        copied = await self.draft(items=shown["items"])
        self.assertEqual(copied["draft"]["generation_basis"], draft["draft"]["generation_basis"])
        with self.assertRaises(AppBaseException) as stale:
            await self.svc.publish(self.plan, self.doctor,
                                   self.publish_request(copied, previous=shown["version_id"],
                                                        declaration_acknowledged=True))
        self.assertEqual(stale.exception.error_code, "REHAB_GENERATION_BASIS_CHANGED")

    async def test_partial_comprehensive_draft_lists_missing_and_stale_rule_blocks_signing(self):
        request, refs = await self.comprehensive_fixture(("diet",))
        draft = await self.svc.generate_draft(self.plan, self.doctor, request)
        self.assertEqual(draft["draft"]["comprehensive_generation"]["missing_categories"],
                         ["exercise", "medication", "psychology"])
        with self.assertRaises(AppBaseException) as forbidden:
            await self.svc.sign_generation_rule(self.patient, {})
        self.assertEqual(forbidden.exception.status_code, 403)
        await self.svc.retire_generation_rule(self.doctor, refs["diet"]["id"])
        with self.assertRaises(AppBaseException) as retired:
            await self.svc.publish(self.plan, self.doctor,
                                   self.publish_request(draft, declaration_acknowledged=True))
        self.assertEqual(retired.exception.error_code, "REHAB_GENERATION_RULE_CHANGED")

    async def test_comprehensive_rules_do_not_cross_form_definitions(self):
        request, _ = await self.comprehensive_fixture()
        # A fresh clinical template with the same question code and value needs its own sign-off.
        await self.db.followup_records.update_one(
            {"_id": ObjectId(request.basis.followup_id)}, {"$set": {"template_id": str(ObjectId())}})
        with self.assertRaises(AppBaseException) as unmapped:
            await self.svc.generate_draft(self.plan, self.doctor, request)
        self.assertEqual(unmapped.exception.error_code, "REHAB_GENERATION_RULES_UNAVAILABLE")
        self.assertIsNone((await self.svc.draft(self.plan, self.doctor))["draft"])

    async def test_ai_generation_joins_signed_patient_publication(self):
        followup_id = await self.approved_followup()
        request = await self.generation_request()
        later_followup = await self.approved_followup()
        self.assertNotEqual(followup_id, later_followup)
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_current_active_user] = lambda: self.doctor
        app.dependency_overrides[get_database] = lambda: self.db
        message = SimpleNamespace(content='{"exercises":[{"name":"患者动作候选"}]}')
        model = AsyncMock(return_value=SimpleNamespace(choices=[SimpleNamespace(message=message)]))
        with patch("app.services.rehab_draft_generation.complete_text", model):
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
                path = f"/rehabilitation/publications/plans/{self.plan}/draft/generate"
                response = await client.post(path, json=request.model_dump(mode="json"))
                self.assertEqual(response.status_code, 200, response.text)
                draft = response.json()
                replay = await client.post(path, json=request.model_dump(mode="json"))
                self.assertEqual(replay.json(), draft)
        model.assert_awaited_once()
        sent = model.await_args.kwargs["messages"][1]["content"]
        self.assertIn("synthetic reviewed summary", sent)
        self.assertIn("manual_entry", sent)
        self.assertNotIn(str(self.patient_id), sent)
        self.assertNotIn(str(followup_id), sent)
        self.assertEqual(draft["draft"]["generation_basis"]["followup_id"], str(followup_id))
        item = draft["draft"]["items"][0]
        self.assertNotIn("schedule", item)
        self.assertEqual((await self.svc.patient_list(self.patient))["total"], 0)
        with self.assertRaises(AppBaseException) as caught:
            await self.svc.publish(self.plan, self.doctor, self.publish_request(draft, declaration_acknowledged=True))
        self.assertEqual(caught.exception.error_code, "REHAB_GENERATION_DOSE_REQUIRED")
        updated = await self.draft(expected_draft_id=draft["draft"]["id"], expected_draft_revision=0,
                                   items=[{**item, "schedule": {"duration_minutes": 12}}])
        shown = await self.svc.publish(self.plan, self.doctor, self.publish_request(updated, declaration_acknowledged=True))
        self.assertEqual((await self.svc.patient_detail(self.plan, self.patient))["version_id"], shown["version_id"])
        self.assertNotIn("generation_basis", shown)
        published = await self.db.rehab_plan_versions.find_one({"_id": ObjectId(shown["version_id"])})
        self.assertEqual(published["generation_basis"], draft["draft"]["generation_basis"])
        self.assertNotIn("reviewed_summary", published)

    async def test_generation_requires_evidence_and_rechecks_drift(self):
        generated = AsyncMock(return_value=[PublicationItem(intervention_type="exercise", name="动作候选")])
        with patch("app.services.rehab_publication_service.suggest_exercises", generated):
            unknown_basis = {"followup_id": str(ObjectId()), "review_id": str(ObjectId()),
                             "submission_id": str(ObjectId()), "version": 0, "source": "manual_entry"}
            with self.assertRaises(AppBaseException) as caught:
                await self.svc.generate_draft(self.plan, self.doctor, await self.generation_request(unknown_basis))
            self.assertEqual(caught.exception.error_code, "REHAB_GENERATION_BASIS_CHANGED")
            generated.assert_not_awaited()
            followup_id = await self.approved_followup()
            draft = await self.svc.generate_draft(self.plan, self.doctor, await self.generation_request())
        await self.db.followup_records.update_one({"_id": followup_id}, {"$inc": {"mutation_version": 1}})
        with self.assertRaises(AppBaseException) as caught:
            await self.svc.publish(self.plan, self.doctor, self.publish_request(draft, declaration_acknowledged=True))
        self.assertEqual(caught.exception.error_code, "REHAB_GENERATION_BASIS_CHANGED")
        self.assertEqual((await self.svc.patient_list(self.patient))["total"], 0)

    async def test_model_result_is_not_saved_when_evidence_changes_during_generation(self):
        followup_id = await self.approved_followup()

        async def generate(summary, source):
            await self.db.followup_records.update_one({"_id": followup_id}, {"$inc": {"mutation_version": 1}})
            return [PublicationItem(intervention_type="exercise", name="待审动作")]

        with patch("app.services.rehab_publication_service.suggest_exercises", side_effect=generate):
            with self.assertRaises(AppBaseException) as caught:
                await self.svc.generate_draft(self.plan, self.doctor, await self.generation_request())
        self.assertEqual(caught.exception.error_code, "REHAB_GENERATION_BASIS_CHANGED")
        self.assertEqual(await self.db.rehab_plan_versions.count_documents({}), 0)
        self.assertEqual(await self.db.rehab_prescription_items.count_documents({}), 0)

    async def test_active_legacy_and_draft_never_appear_until_explicit_publication(self):
        self.assertEqual((await self.svc.patient_list(self.patient))["total"], 0)
        with self.assertRaises(AppBaseException) as caught:
            await self.svc.patient_detail(self.plan, self.patient)
        self.assertEqual(caught.exception.status_code, 404)
        draft = await self.draft()
        self.assertEqual((await self.svc.patient_list(self.patient))["total"], 0)
        shown = await self.svc.publish(self.plan, self.doctor, self.publish_request(draft))
        self.assertEqual(len(shown["items"]), 4)
        self.assertNotIn("metadata", shown)
        self.assertNotIn("notes", shown["content"])
        self.assertNotIn("exercises", shown["content"])
        self.assertEqual(datetime.fromisoformat(shown["content"]["start_date"]), datetime(2026, 11, 9, tzinfo=timezone.utc))
        self.assertEqual((await self.svc.patient_detail(self.plan, self.patient))["version_id"], shown["version_id"])

    async def test_revising_draft_preserves_old_publication_until_republish(self):
        old = await self.published()
        draft = await self.draft(content={"name": "New draft", "description": "new", "goal": "new", "start_date": "2026-11-10T00:00:00Z"})
        self.assertEqual((await self.svc.patient_detail(self.plan, self.patient))["version_id"], old["version_id"])
        new = await self.svc.publish(self.plan, self.doctor, self.publish_request(draft, old["version_id"]))
        self.assertNotEqual(new["version_id"], old["version_id"])
        archived = await self.db.rehab_plan_versions.find_one({"_id": ObjectId(old["version_id"])})
        self.assertEqual(archived["snapshot"]["name"], "Clinician plan")
        self.assertEqual((await self.svc.patient_detail(self.plan, self.patient))["content"]["name"], "New draft")

    async def test_plan_questionnaire_becomes_patient_visible_only_on_publication(self):
        task_id = ObjectId()
        tasks = self.db[patient_self.models.COLLECTION_NAME]
        await tasks.insert_one({
            "_id": task_id, "task_type": patient_self.TASK_TYPE, "patient_id": str(self.patient_id),
            "operator": {"user_id": str(self.doctor_id)}, "rehab_plan_id": self.plan,
            "patient_self": {"status": patient_self.PLAN_DRAFT_TASK_STATE},
        })
        self.assertEqual((await patient_self.list_tasks(self.db, self.patient))["total"], 0)
        self.assertEqual((await patient_self.list_tasks(self.db, self.patient, actionable_only=True))["total"], 0)
        with self.assertRaises(patient_self.FormIntegrationError):
            await patient_self._resolve_self_task(self.db, self.patient, await tasks.find_one({"_id": task_id}))
        candidates = await patient_self.list_tasks(
            self.db, self.doctor, patient_id=str(self.patient_id), rehab_plan_id=self.plan)
        self.assertEqual(candidates["items"][0]["status"], patient_self.PLAN_DRAFT_TASK_STATE)

        draft = await self.draft(items=[{"intervention_type": "questionnaire",
            "name": "训前评估", "questionnaire_task_id": str(task_id)}])
        self.assertEqual((await patient_self.list_tasks(self.db, self.patient))["total"], 0)
        await self.svc.publish(self.plan, self.doctor, self.publish_request(draft))
        [task] = (await patient_self.list_tasks(self.db, self.patient, actionable_only=True))["items"]
        self.assertEqual((task["id"], task["status"]), (str(task_id), "assigned"))

    async def test_training_questionnaire_links_only_assignable_tasks_and_projects_live_status(self):
        from app.schemas.rehab_feedback import PatientFeedbackCreate
        from app.services.rehab_feedback_service import RehabFeedbackService

        owned, other_patient, other_operator = [ObjectId() for _ in range(3)]
        tasks = self.db[patient_self.models.COLLECTION_NAME]
        for task_id, patient_id, operator_id in (
                (owned, self.patient_id, self.doctor_id),
                (other_patient, self.other_id, self.doctor_id),
                (other_operator, self.patient_id, ObjectId())):
            await tasks.insert_one({"_id": task_id, "task_type": patient_self.TASK_TYPE,
                "patient_id": str(patient_id), "operator": {"user_id": str(operator_id)},
                "status": "session_created", "patient_self": {"status": "assigned"}, "mutation_version": 0})
        template = {"intervention_type": "questionnaire", "name": "训前评估", "questionnaire_phase": "before_training"}
        for foreign in (other_patient, other_operator):
            with self.assertRaises(AppBaseException) as failure:
                await self.draft(items=[{**template, "questionnaire_task_id": str(foreign)}])
            self.assertEqual(failure.exception.error_code, "REHAB_QUESTIONNAIRE_TASK_MISMATCH")
        candidates = await patient_self.list_tasks(self.db, self.doctor, patient_id=str(self.patient_id))
        self.assertEqual([task["id"] for task in candidates["items"]], [str(owned)])
        outside = await patient_self.list_tasks(self.db, self.doctor, patient_id=str(self.other_id))
        self.assertEqual(outside["total"], 0)

        draft = await self.draft(items=[{**template, "questionnaire_task_id": str(owned)}])
        await tasks.update_one({"_id": owned}, {"$set": {"patient_self.status": "expired"}})
        with self.assertRaises(AppBaseException) as failure:
            await self.svc.publish(self.plan, self.doctor, self.publish_request(draft))
        self.assertEqual(failure.exception.error_code, "REHAB_QUESTIONNAIRE_TASK_UNAVAILABLE")
        await tasks.update_one({"_id": owned}, {"$set": {"patient_self.status": "assigned"}})
        shown = await self.svc.publish(self.plan, self.doctor, self.publish_request(draft))
        initial = (await self.svc.patient_detail(self.plan, self.patient))["items"][0]
        self.assertEqual(initial["questionnaire_status"], "assigned")
        self.assertEqual(initial["questionnaire_phase"], "before_training")
        await tasks.update_one({"_id": owned}, {"$set": {"status": "confirmed", "patient_self.status": "submitted"}})
        updated = (await self.svc.patient_detail(self.plan, self.patient))["items"][0]
        self.assertEqual(updated["questionnaire_status"], "confirmed")
        self.assertNotIn("operator", updated)
        self.assertNotIn("questionnaire_status", shown["items"][0])
        feedback = PatientFeedbackCreate(event_id=uuid4(), version_id=shown["version_id"],
            prescription_item_id=updated["item_id"], execution_status="completed",
            feelings="test", performed_at=datetime.now(timezone.utc))
        with self.assertRaises(AppBaseException) as failure:
            await RehabFeedbackService(self.db).submit(self.plan, feedback, self.patient)
        self.assertEqual(failure.exception.error_code, "REHAB_QUESTIONNAIRE_FOLLOW_TASK")
        self.assertEqual(await self.db.rehab_execution_events.count_documents({}), 0)

    async def test_current_publication_can_seed_new_draft_with_stable_item_ids(self):
        first = await self.published()
        state = await self.svc.draft(self.plan, self.doctor)
        self.assertEqual(state["published"], first)
        items = [{**item, "description": "explicit revised instruction"} for item in first["items"]]
        draft = await self.draft(content=first["content"], items=items)
        self.assertEqual([x["item_id"] for x in draft["draft"]["items"]], [x["item_id"] for x in first["items"]])
        self.assertEqual((await self.svc.patient_detail(self.plan, self.patient))["items"], first["items"])
        second = await self.svc.publish(self.plan, self.doctor, self.publish_request(draft, first["version_id"]))
        self.assertNotEqual(first["version_id"], second["version_id"])
        self.assertEqual(first["items"][0]["item_id"], second["items"][0]["item_id"])
        self.assertEqual(second["items"][0]["description"], "explicit revised instruction")
        await self.db.rehab_prescription_items.update_many({"version_id": second["version_id"]}, {"$set": {"description": "direct source mutation"}})
        self.assertEqual((await self.svc.patient_detail(self.plan, self.patient))["items"][0]["description"], "explicit revised instruction")

    async def test_self_report_day_is_patient_scoped_and_uses_shanghai_midnight(self):
        from app.services.rehab_feedback_service import RehabFeedbackService
        from app.schemas.rehab_feedback import PatientFeedbackCreate
        published = await self.published()
        feedback = RehabFeedbackService(self.db)
        midnight = datetime(2024, 7, 1, 16, tzinfo=timezone.utc)
        for seconds, status in [(-1, "partial"), (0, "completed"), (1, "not_done")]:
            client_event = uuid4()
            await feedback.submit(self.plan, PatientFeedbackCreate(
                event_id=client_event, version_id=published["version_id"],
                prescription_item_id=published["items"][1]["item_id"], execution_status="not_done",
                feelings="sample", performed_at=midnight + timedelta(seconds=seconds)), self.patient)
            # Seed historical statuses independently of the upload workflow.
            await feedback.events.update_one({"client_event_id": str(client_event)}, {"$set": {"execution_status": status}})
        day = midnight.date() + timedelta(days=1)
        self.assertEqual((await feedback.training_day(self.patient, day))["counts"],
                         {"completed": 1, "partial": 0, "not_done": 1})
        other = SimpleNamespace(id=str(self.other_id), role="patient")
        self.assertEqual(sum((await feedback.training_day(other, day))["counts"].values()), 0)
        with self.assertRaises(AppBaseException):
            await feedback.training_day(self.doctor, day)

    async def test_complete_publication_feedback_adjustment_archive_flow(self):
        from app.services.rehab_feedback_service import RehabFeedbackService
        from app.schemas.rehab_feedback import PatientFeedbackCreate
        draft = await self.draft()
        first = await self.svc.publish(self.plan, self.doctor, self.publish_request(draft))
        viewed = await self.svc.patient_detail(self.plan, self.patient)
        feedback = RehabFeedbackService(self.db)
        request = PatientFeedbackCreate(event_id=uuid4(), version_id=viewed["version_id"],
            prescription_item_id=viewed["items"][0]["item_id"], execution_status="partial",
            feelings="Patient recorded a real subjective observation",
            performed_at=datetime.now(timezone.utc) - timedelta(minutes=1))
        submitted = await feedback.submit(self.plan, request, self.patient)
        self.assertTrue(submitted.created)
        seen = await feedback.list(self.plan, self.doctor)
        self.assertEqual(seen.total, 1)
        self.assertEqual(seen.items[0].version_id, first["version_id"])
        draft = await self.draft(content={**first["content"], "description": "Clinician adjusted instruction"}, items=first["items"])
        second = await self.svc.publish(self.plan, self.doctor, self.publish_request(draft, first["version_id"]))
        self.assertEqual((await self.svc.patient_detail(self.plan, self.patient))["version_id"], second["version_id"])
        self.assertEqual((await feedback.list(self.plan, self.patient)).items[0].version_id, first["version_id"])
        self.assertEqual((await feedback.list(self.plan, self.doctor, version_id=second["version_id"])).total, 0)
        await self.svc.withdraw(self.plan, self.doctor, WithdrawPublication(request_id=uuid4().hex,
            expected_publication_id=second["version_id"], action="archive", reason="Clinician archived this plan"))
        self.assertEqual((await self.svc.patient_list(self.patient))["total"], 0)
        self.assertEqual((await feedback.list(self.plan, self.patient)).items[0].version_id, first["version_id"])
        with self.assertRaises(AppBaseException):
            await feedback.submit(self.plan, request.model_copy(update={"event_id": uuid4(), "version_id": second["version_id"]}), self.patient)

    async def test_concurrent_different_publications_from_same_revision_have_one_winner(self):
        draft = await self.draft()
        results = await asyncio.gather(*(self.svc.publish(self.plan, self.doctor, self.publish_request(draft)) for _ in range(2)), return_exceptions=True)
        self.assertEqual(sum(isinstance(result, dict) for result in results), 1)
        self.assertEqual(sum(isinstance(result, AppBaseException) and result.status_code == 409 for result in results), 1)
        self.assertEqual(await self.db.rehab_plan_versions.count_documents({"status": "published"}), 1)

    async def test_cas_and_idempotency_reject_conflicting_replays(self):
        request = self.draft_request()
        first = await self.svc.save_draft(self.plan, self.doctor, request)
        second = await self.svc.save_draft(self.plan, self.doctor, request)
        self.assertEqual(first["draft"]["id"], second["draft"]["id"])
        with self.assertRaises(AppBaseException):
            await self.svc.save_draft(self.plan, self.doctor, self.draft_request())
        publish = self.publish_request(first)
        results = await asyncio.gather(*(self.svc.publish(self.plan, self.doctor, publish) for _ in range(3)))
        self.assertEqual(len({result["version_id"] for result in results}), 1)
        self.assertEqual(await self.db.rehab_plan_versions.count_documents({"status": "published"}), 1)
        with self.assertRaises(AppBaseException) as caught:
            await self.svc.publish(self.plan, self.doctor, publish.model_copy(update={"confirmation_note": "different"}))
        self.assertEqual(caught.exception.error_code, "REHAB_IDEMPOTENCY_CONFLICT")

    async def test_other_patient_and_revoked_doctor_cannot_read_or_publish(self):
        shown = await self.published()
        other = SimpleNamespace(id=str(self.other_id), role="patient")
        with self.assertRaises(AppBaseException) as caught:
            await self.svc.patient_detail(self.plan, other)
        self.assertEqual(caught.exception.status_code, 403)
        with self.assertRaises(AppBaseException):
            await self.svc.draft(self.plan, self.patient)
        await self.db.users.update_one({"_id": self.patient_id}, {"$set": {"practitioners": []}})
        with self.assertRaises(AppBaseException):
            await self.svc.draft(self.plan, self.doctor)
        self.assertEqual((await self.svc.patient_detail(self.plan, self.patient))["version_id"], shown["version_id"])

    async def test_system_admin_is_not_a_clinical_publisher_and_manager_uses_own_assignment(self):
        draft = await self.draft()
        admin_id, manager_id = ObjectId(), ObjectId()
        await self.db.users.insert_many([
            {"_id": admin_id, "role": "admin", "is_active": True},
            {"_id": manager_id, "role": "health_manager", "is_active": True}])
        for actor in (SimpleNamespace(id=str(admin_id), role="admin"), SimpleNamespace(id=str(manager_id), role="health_manager")):
            with self.assertRaises(AppBaseException) as caught:
                await self.svc.publish(self.plan, actor, self.publish_request(draft))
            self.assertEqual(caught.exception.status_code, 403)
        await self.db.users.update_one({"_id": self.patient_id}, {"$set": {"health_managers": [manager_id]}})
        result = await self.svc.publish(self.plan, SimpleNamespace(id=str(manager_id), role="health_manager"), self.publish_request(draft))
        self.assertEqual(result["version_id"], draft["draft"]["id"])

    async def test_stopped_patient_account_cannot_read_published_plan(self):
        await self.published()
        await self.db.users.update_one({"_id": self.patient_id}, {"$set": {"is_active": False}})
        with self.assertRaises(AppBaseException) as caught:
            await self.svc.patient_detail(self.plan, self.patient)
        self.assertEqual(caught.exception.status_code, 403)

    async def test_ambiguous_patient_identity_fails_authorization_with_503(self):
        # 患者读取适配器的歧义防护：ObjectId 与其字符串字面各自成文档时，
        # 授权不得静默取单条，必须 503 阻断（患者不存在场景仍保持 404）。
        await self.published()
        await self.db.users.insert_one({"_id": str(self.patient_id), "role": "patient",
            "is_active": True, "practitioners": [str(self.doctor_id)]})
        with self.assertRaises(AppBaseException) as caught:
            await self.svc.patient_detail(self.plan, self.doctor)
        self.assertEqual(caught.exception.status_code, 503)
        self.assertEqual(caught.exception.error_code, "PATIENT_IDENTITY_AMBIGUOUS")
        self.assertEqual(await self.db.rehab_plan_versions.count_documents({"status": "published"}), 1)
        # 账号层（认证主体自身）的歧义保持既有语义：同字面双文档视为账号不可用。
        with self.assertRaises(AppBaseException) as account_denied:
            await self.svc.patient_detail(self.plan, self.patient)
        self.assertEqual(account_denied.exception.status_code, 403)
        self.assertEqual(account_denied.exception.error_code, "REHAB_ACCOUNT_UNAVAILABLE")

    async def test_plan_pointing_to_missing_patient_stays_unavailable_with_404(self):
        await self.published()
        await self.db.rehab_plans.update_one({"_id": self.plan_id}, {"$set": {"patient_id": str(ObjectId())}})
        with self.assertRaises(AppBaseException) as caught:
            await self.svc.patient_detail(self.plan, self.doctor)
        self.assertEqual(caught.exception.status_code, 404)
        self.assertEqual(caught.exception.error_code, "REHAB_PATIENT_UNAVAILABLE")

    async def test_withdraw_cancel_archive_preserve_history_and_never_resurrect(self):
        for action in ("withdraw", "cancel", "archive"):
            await self.db.rehab_plans.update_one({"_id": self.plan_id}, {"$set": {"status": "active"}})
            draft = await self.draft()
            shown = await self.svc.publish(self.plan, self.doctor, self.publish_request(draft))
            request = WithdrawPublication(request_id=uuid4().hex, expected_publication_id=shown["version_id"], reason="clinical reason", action=action)
            await self.svc.withdraw(self.plan, self.doctor, request)
            await self.svc.withdraw(self.plan, self.doctor, request)
            await self.db.rehab_plans.update_one({"_id": self.plan_id}, {"$set": {"status": "active"}})
            self.assertEqual((await self.svc.patient_list(self.patient))["total"], 0)
            record = await self.db.rehab_plan_versions.find_one({"_id": ObjectId(shown["version_id"])})
            self.assertEqual(record["status"], "withdrawn")
            self.assertIn("items_snapshot", record)
            self.assertTrue((await self.db.rehab_plans.find_one({"_id": self.plan_id}))["has_publication_history"])

    async def test_transaction_failure_rolls_back_version_pointer_and_access_fences(self):
        draft = await self.draft()
        before = await self.db.users.find_one({"_id": self.patient_id})
        with patch.object(self.svc, "_record_operation", side_effect=RuntimeError("injected failure")):
            with self.assertRaises(RuntimeError):
                await self.svc.publish(self.plan, self.doctor, self.publish_request(draft))
        plan = await self.db.rehab_plans.find_one({"_id": self.plan_id})
        self.assertIsNone(plan.get("published_version_id"))
        self.assertEqual((await self.db.rehab_plan_versions.find_one({"_id": ObjectId(draft["draft"]["id"])}))["status"], "draft")
        self.assertEqual((await self.db.users.find_one({"_id": self.patient_id}))["_access_fence"], before["_access_fence"])

    async def _race_publish(self, change):
        draft = await self.draft()
        original = self.svc._authorize
        observed = asyncio.Event()
        resume = asyncio.Event()
        paused = False
        async def pause(plan, actor, session, **kwargs):
            nonlocal paused
            if not paused:
                paused = True
                await original(plan, actor, session, write=False, fence=False)
                observed.set()
                await resume.wait()
            return await original(plan, actor, session, **kwargs)
        with patch.object(self.svc, "_authorize", new=pause):
            task = asyncio.create_task(self.svc.publish(self.plan, self.doctor, self.publish_request(draft)))
            await asyncio.wait_for(observed.wait(), 3)
            await change()
            resume.set()
            with self.assertRaises(AppBaseException):
                await task
        self.assertIsNone((await self.db.rehab_plans.find_one({"_id": self.plan_id})).get("published_version_id"))

    async def test_concurrent_account_disable_rechecks_authority(self):
        await self._race_publish(lambda: self.db.users.update_one({"_id": self.doctor_id}, {"$set": {"is_active": False}}))

    async def test_concurrent_patient_assignment_revocation_rechecks_authority(self):
        await self._race_publish(lambda: self.db.users.update_one({"_id": self.patient_id}, {"$set": {"practitioners": []}}))

    async def test_old_item_write_cannot_modify_publication_workflow(self):
        draft = await self.draft()
        structure = RehabPlanStructureService(self.db)
        with self.assertRaises(AppBaseException) as caught:
            await structure.add_prescription_item(self.plan, draft["draft"]["id"], PrescriptionItemCreate(name="bypass"),
                operator_id=self.doctor.id, operator_role="doctor")
        self.assertEqual(caught.exception.error_code, "REHAB_VERSION_IMMUTABLE")

    async def test_publish_wins_then_legacy_delete_cannot_remove_history(self):
        await self.published()
        with self.assertRaises(AppBaseException) as caught:
            await RehabilitationService(self.db).delete_rehab_plan(self.plan)
        self.assertEqual(caught.exception.status_code, 409)

    async def test_delete_wins_then_publish_cannot_leave_orphan_publication(self):
        draft = await self.draft()
        original = self.svc._touch_plan
        paused = False
        async def remove_first(plan, session, **kwargs):
            nonlocal paused
            if not paused:
                paused = True
                await self.db.rehab_plans.delete_one({"_id": self.plan_id})
            return await original(plan, session, **kwargs)
        with patch.object(self.svc, "_touch_plan", new=remove_first):
            with self.assertRaises(AppBaseException):
                await self.svc.publish(self.plan, self.doctor, self.publish_request(draft))
        self.assertEqual(await self.db.rehab_plan_versions.count_documents({"status": "published"}), 0)

    async def test_patient_route_projects_only_published_content_and_denies_drafts(self):
        await self.published()
        app = FastAPI()
        app.include_router(router, prefix="/api")
        app.dependency_overrides[get_current_active_user] = lambda: self.patient
        app.dependency_overrides[get_database] = lambda: self.db
        @app.exception_handler(AppBaseException)
        async def fail(request, exc):
            return JSONResponse(status_code=exc.status_code, content={"code": exc.error_code})
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get("/api/rehabilitation/publications/my-plans/" + self.plan)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers["cache-control"], "no-store")
            self.assertNotIn("private", response.text)
            denied = await client.get("/api/rehabilitation/publications/plans/" + self.plan + "/draft")
            self.assertEqual(denied.status_code, 403)

    async def test_empty_items_cannot_publish_and_canonical_list_requires_verified_link(self):
        draft = await self.draft(items=[])
        with self.assertRaises(AppBaseException) as caught:
            await self.svc.publish(self.plan, self.doctor, self.publish_request(draft))
        self.assertEqual(caught.exception.error_code, "REHAB_ITEMS_REQUIRED")
        # 波次 2 门闩移除后 canonical 不再 503 拒绝：患者列表改经 resolve_self
        # 的 verified 链接解析。本库无 clinical_patients / 链接，患者本人访问
        # 被拒绝且绝不回退同 ID 假设。
        await self.db.patient_domain_state.insert_one(
            {"_id": "clinical-patients-v1", "mode": "canonical", "schema_version": 1})
        with self.assertRaises(AppBaseException) as caught:
            await self.svc.patient_list(self.patient)
        self.assertEqual(caught.exception.status_code, 403)
        self.assertEqual(caught.exception.error_code, "REHAB_PATIENT_FORBIDDEN")

    async def test_parallel_episode_scope_http_and_stale_review(self):
        from app.episodes.runtime import reconcile
        await self.published()
        visit = await self.approved_followup()
        parent = ObjectId()
        await self.db.followup_records.insert_one({"_id": parent, "patient_id": str(self.patient_id),
            "next_visit_id": str(visit), "re_evaluate_operation": "test"})
        await self.db.followup_records.update_one({"_id": visit}, {"$set": {"previous_visit_id": str(parent)}})
        first = await self.db.rehab_plans.find_one({"_id": self.plan_id})
        second = str(ObjectId())
        version = await self.db.rehab_plan_versions.find_one({"_id": ObjectId(first["published_version_id"])})
        version.update(_id=ObjectId(), plan_id=second)
        await self.db.rehab_plan_versions.insert_one(version)
        await self.db.rehab_plans.insert_one({**first, "_id": ObjectId(second),
                                              "published_version_id": str(version["_id"])})
        for plan_id in (self.plan, second):
            self.assertFalse((await self.svc.completion_reassessments(plan_id, self.doctor))["items"])
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_current_active_user] = lambda: self.doctor
        app.dependency_overrides[get_database] = lambda: self.db

        @app.exception_handler(AppBaseException)
        async def handle(_, exc):
            return JSONResponse(status_code=exc.status_code, content={"error": exc.error_code})

        path = f"/rehabilitation/publications/plans/{self.plan}/episode"
        payload = {"revision": 0, "request_id": uuid4().hex, "monitoring": "active",
                   "goal": {"target": "测试活动能力", "measure": "经审核评价", "due": "2020-01-01"},
                   "evidence": [{"id": str(visit), "version": 3}]}
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            self.assertTrue((await client.get(path)).json()["requires_binding"])
            results = await asyncio.gather(*(client.put(path, json=payload) for _ in range(2)))
            self.assertEqual([r.status_code for r in results], [200, 200], [r.text for r in results])
            self.assertEqual(results[0].json(), results[1].json())
            self.assertEqual(await self.db.rehab_episodes.count_documents({}), 1)
            self.assertEqual((await client.put(path, json={**payload, "request_id": uuid4().hex})).status_code, 409)
            state = (await client.get(path)).json()
            self.assertEqual(state["facts"]["signals"], ["due"])
            self.assertEqual((await self.svc.generation_basis(self.plan, self.doctor))["basis"]["followup_id"], str(visit))
            self.assertEqual(len((await self.svc.completion_reassessments(self.plan, self.doctor))["items"]), 1)
            self.assertFalse((await self.svc.completion_reassessments(second, self.doctor))["items"])
            with self.assertRaises(AppBaseException):
                await self.svc.generation_basis(second, self.doctor)
            link = await self.db.episode_plans.find_one({"_id": self.plan_id})
            await asyncio.gather(reconcile(self.db, link), reconcile(self.db, link))
            self.assertEqual(await self.db.episode_events.count_documents({}), 1)
            inbox = "/rehabilitation/publications/episode-inbox"
            self.assertEqual([r["plan_id"] for r in (await client.get(inbox)).json()["items"]], [self.plan])
            checklist = (await client.post(path + "/brief")).json()
            receipt = {"digest": checklist["digest"], "note": "随访时复核"}
            for _ in range(2):
                self.assertEqual((await client.post(path + "/brief/review", json=receipt)).status_code, 200)
            self.assertEqual(await self.db.episode_reviews.count_documents({}), 1)
            self.assertEqual((await client.get(inbox)).json()["items"], [])
            self.assertTrue((await client.get(path)).json()["reviews"][0]["current"])
            self.assertEqual((await self.svc.draft(self.plan, self.doctor))["tracking"]["pending"], 0)
            await self.db.followup_records.update_one({"_id": visit}, {"$inc": {"mutation_version": 1}})
            self.assertEqual((await client.post(path + "/brief/review", json=receipt)).status_code, 409)
            self.assertFalse((await self.svc.completion_reassessments(self.plan, self.doctor))["items"])
            with patch("app.episodes.assistant.complete_text", side_effect=RuntimeError) as provider:
                brief = (await client.post(path + "/brief")).json()
                self.assertEqual(brief["source"], "fallback")
                self.assertNotIn(str(self.patient_id), str(provider.call_args))
                self.assertTrue(brief["facts"]["stale"])
            await reconcile(self.db, link)
            self.assertEqual(await self.db.episode_events.count_documents({}), 2)
            app.dependency_overrides[get_current_active_user] = lambda: self.patient
            self.assertEqual((await client.get(path)).status_code, 403)
            self.assertEqual((await client.post(path + "/brief")).status_code, 403)
            await self.db.users.update_one({"_id": self.patient_id}, {"$set": {"practitioners": []}})
            await reconcile(self.db, link)
            self.assertEqual((await self.db.episode_plans.find_one({"_id": self.plan_id}))["monitoring"], "paused")

    async def test_episode_worker_restarts_without_duplicate_events(self):
        from app.episodes.domain import Assignment
        from app.episodes.service import Episodes
        from app.episodes.runtime import monitor
        service = Episodes(self.db)
        await service.save(self.plan, self.doctor, Assignment(
            request_id=uuid4().hex, revision=0, monitoring="active", evidence=[],
            goal={"target": "阶段目标", "measure": "已约定指标", "due": "2020-01-01"}))

        async def tick():
            slept = asyncio.Event()

            async def after_scan(delay):
                self.assertEqual(delay, 300)
                slept.set()
                await asyncio.Event().wait()
            with patch("app.episodes.runtime.sleep", after_scan):
                worker = asyncio.create_task(monitor(self.db))
                try:
                    await asyncio.wait_for(slept.wait(), timeout=5)
                finally:
                    worker.cancel()
                    with self.assertRaises(asyncio.CancelledError):
                        await worker
        await tick()
        await tick()
        self.assertEqual(await self.db.episode_events.count_documents({}), 1)
        self.assertEqual((await self.svc.draft(self.plan, self.doctor))["tracking"]["pending"], 3)
        await self.published()
        await tick()
        self.assertEqual(await self.db.episode_events.count_documents({}), 2)
        self.assertEqual((await self.svc.draft(self.plan, self.doctor))["tracking"]["pending"], 2)

    async def test_encounters_doctor_facts_and_prescription_gate(self):
        from app.clinical.chart import ChartEntry, FactReview, chart
        pid = str(self.patient_id)
        async def visit(revision, new=False):
            payload = ChartEntry(revision=revision, request_id=uuid4().hex, new_encounter=new,
                visit_date="2026-01-02" if new or revision > 1 else "2026-01-01", source="document",
                complaint="Clinician diet", allergies="reported", allergy_detail="Clinician exercise")
            return await chart(self.db, self.doctor, pid, payload)
        await visit(0)
        await visit(1, True)
        await visit(2)
        timeline = (await chart(self.db, self.doctor, pid))["timeline"]
        self.assertEqual([item["revisions"] for item in timeline], [[3, 2], [1]])
        before = await self.draft()
        self.assertFalse(before["draft"]["contraindication_findings"]["blocks"])
        facts = FactReview(revision=3, fact_version=0, request_id=uuid4().hex, confirmed=True,
                           diagnoses=["合成诊断"], allergens=["合成过敏原"], prohibited=["Clinician diet"], reason="合成核对")
        with self.assertRaises(HTTPException):
            await chart(self.db, SimpleNamespace(id=self.doctor.id, role="health_manager"), pid, facts)
        for _ in range(2):
            self.assertEqual(await chart(self.db, self.doctor, pid, facts), {"version": 1})
        with self.assertRaises(HTTPException) as stale:
            await chart(self.db, self.doctor, pid, facts.model_copy(update={"prohibited": []}))
        self.assertEqual(stale.exception.status_code, 409)
        with self.assertRaises(AppBaseException) as changed:
            await self.svc.publish(self.plan, self.doctor, self.publish_request(before))
        self.assertEqual(changed.exception.error_code, "REHAB_FACTS_CHANGED")
        await visit(3, True)
        state = await chart(self.db, self.doctor, pid)
        self.assertEqual(state["confirmed_facts"]["version"], 1)
        summary = await chart(self.db, self.doctor, pid, summary=True)
        self.assertEqual(set(summary), {"patient_id", "revision", "confirmed_facts", "timeline"})
        self.assertNotIn("reason", summary["confirmed_facts"])
        self.assertEqual(summary["confirmed_facts"]["revision"], 3)
        self.assertEqual(summary["revision"], 4)
        self.assertEqual([r["revision"] for r in state["fact_history"]], [3])
        rule = {"rule_id": "combined", "level": "warn", "when_patient": {
            "allergies_include_any": ["合成过敏原"], "diagnoses_include_any": ["合成诊断"]}}
        with patch("app.services.rehab_publication_service.load_contraindication_rules",
                   new=AsyncMock(return_value=[rule])):
            findings = await self.svc._contraindication_findings({}, [{"name": "测试"}], pid, None)
            self.assertEqual([r["rule_id"] for r in findings["warnings"]], ["combined"])
        updated = await self.draft(expected_draft_revision=before["draft"]["revision"], expected_draft_id=before["draft"]["id"])
        self.assertEqual(updated["draft"]["contraindication_findings"]["blocks"][0]["item_name"], "Clinician diet")
        with self.assertRaises(AppBaseException) as blocked:
            await self.svc.publish(self.plan, self.doctor, self.publish_request(updated))
        self.assertEqual(blocked.exception.error_code, "REHAB_CONTRAINDICATION_BLOCK")

    async def test_coordination_scoped_review_and_exclusive_task(self):
        from app.episodes import coordination
        from app.episodes.domain import Assignment, TakeTask
        from app.episodes.service import Episodes
        from app.episodes.queue import pending, take_task
        from app.episodes.runtime import reconcile
        from app.clinical.chart import chart, ChartEntry

        service = Episodes(self.db)
        await service.save(self.plan, self.doctor, Assignment(request_id=uuid4().hex, revision=0,
            monitoring="active", evidence=[], goal={"target": "合成目标", "measure": "复评", "due": "2020-01-01"}))
        link = await self.db.episode_plans.find_one({"_id": self.plan_id})
        await reconcile(self.db, link)
        task = (await pending(service, self.doctor, None))["items"][0]
        self.assertIn("followup", task["stages"])
        self.assertIn("basis", task["stages"])
        self.assertEqual(len(task["stages"]), len(set(task["stages"])))
        payload = TakeTask(action="claim", revision=task["revision"], digest=task["digest"])
        results = await asyncio.gather(*(take_task(service, self.plan, self.doctor, payload) for _ in range(2)),
                                       return_exceptions=True)
        self.assertEqual(sum(isinstance(x, dict) for x in results), 1)
        self.assertTrue((await pending(service, self.doctor, None))["items"][0]["owner"]["mine"])
        await take_task(service, self.plan, self.doctor, payload.model_copy(update={"revision":1, "action":"release"}))
        model = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(
            content='{"order":["quality","followup","execution","plan","assessment","chart"]}'))])
        with patch("app.episodes.coordination.complete_text", new=AsyncMock(return_value=model)) as call:
            result = await coordination.coordinate(service, self.plan, self.doctor)
        self.assertEqual(result["source"], "model")
        self.assertEqual(len(result["items"]), 6)
        self.assertNotIn(str(self.patient_id), str(call.await_args))
        self.assertNotIn("合成目标", str(call.await_args))
        decision = coordination.Decision(run=result["run"], decision="dismiss", note="待复核")
        episode = await service.read(self.plan, self.doctor)
        self.assertEqual(result["periods"], episode["overview"]["periods"])
        self.assertIn("basis", [step["stage"] for step in episode["overview"]["steps"]])
        self.assertEqual([p["count"] for p in episode["overview"]["periods"]], episode["facts"]["report_windows"])
        pending_run = episode["pending_analysis"]
        self.assertEqual(pending_run["run"], result["run"])
        app = FastAPI()
        app.include_router(router, prefix="/api")
        app.dependency_overrides[get_current_active_user] = lambda: self.doctor
        app.dependency_overrides[get_database] = lambda: self.db
        path = f"/api/rehabilitation/publications/plans/{self.plan}/episode/agent/{result['run']}"
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            reply = await client.get(path)
            self.assertEqual(reply.json()["advice"], result)
            self.assertEqual(reply.headers["cache-control"], "no-store")
        with self.assertRaises(AppBaseException):
            await coordination.resume(service, self.plan, self.patient, result["run"])
        with patch("app.episodes.coordination.complete_text") as unused:
            resumed = await coordination.resume(service, self.plan, self.doctor, result["run"])
            self.assertEqual(resumed["advice"], result)
            unused.assert_not_called()
        self.assertEqual(await coordination.resume(service, self.plan, self.doctor, str(ObjectId())),
                         {"status": "unavailable"})
        query = {"_id": ObjectId(result["run"])}
        await self.db.care_agent_runs.update_one(query, {"$set": {
            "references": [{"title": "已撤回", "version": "1"}], "lookup": "form"}})
        with patch("app.clinical.content_registry.followup_references", return_value=[]):
            self.assertEqual(await coordination.resume(service, self.plan, self.doctor, result["run"]),
                             {"status": "changed", "stages": ["已审资料"]})
            with self.assertRaises(AppBaseException):
                await coordination.decide(service, self.plan, self.doctor, decision)
        await self.db.care_agent_runs.update_one(query, {"$set": {"references": [], "lookup": None}})
        await chart(self.db, self.doctor, str(self.patient_id), ChartEntry(revision=0, request_id=uuid4().hex,
            visit_date="2026-01-01", source="document", complaint="私密病历", allergies="unknown"))
        with self.assertRaises(AppBaseException) as stale:
            await coordination.decide(service, self.plan, self.doctor, decision)
        self.assertEqual(stale.exception.error_code, "CARE_CHANGED")
        changed = await coordination.resume(service, self.plan, self.doctor, result["run"])
        self.assertEqual(changed["status"], "changed")
        self.assertIn("病历", changed["stages"])
        self.assertNotIn("advice", changed)
        with patch("app.episodes.coordination.complete_text", side_effect=RuntimeError):
            fallback = await coordination.coordinate(service, self.plan, self.doctor)
        self.assertEqual(fallback["source"], "rules")
        self.assertNotIn("私密病历", repr(fallback))
        for _ in range(2):
            await coordination.decide(service, self.plan, self.doctor, decision.model_copy(update={"run":fallback["run"]}))
        self.assertEqual(await self.db.care_agent_runs.count_documents({"choice.decision":"dismiss"}), 1)
        self.assertNotIn("pending_analysis", await service.read(self.plan, self.doctor))
        for run in (result["run"], fallback["run"]):
            self.assertEqual(await coordination.resume(service, self.plan, self.doctor, run),
                             {"status": "unavailable"})
        self.assertEqual(await self.db.episode_reviews.count_documents({}), 0)

    async def test_panorama_read_projections_on_mongo(self):
        from app.api.routers.icf_router import router as icf
        from app.clinical.router import router as clinical
        app = FastAPI()
        app.include_router(icf)
        app.include_router(clinical)
        actor = self.doctor
        app.dependency_overrides[get_current_active_user] = lambda: actor
        app.dependency_overrides[get_database] = lambda: self.db
        for pid, status, value in ((self.patient_id, "reviewed", 0), (self.patient_id, "pending", 4),
                                   (self.other_id, "reviewed", 3)):
            await self.db.icf_assessments.insert_one({
                "patient_id": str(pid), "source": "manual", "review_status": status,
                "assessed_at": datetime(2026, 1, 1), "note": "private note",
                "items": [{"code": "d450", "name": "步行", "qualifier_kind": "numeric",
                           "qualifier": value, "note": "private note"}]})
        path = f"/icf/patients/{self.patient_id}/qualifier-history"
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get(path)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.headers["cache-control"], "no-store")
            self.assertEqual(response.json()["series"][0]["points"],
                             [{"at": "2026-01-01T00:00:00+00:00", "value": 0}])
            self.assertNotIn("private", response.text)
            self.assertIn((await client.get(path.replace(str(self.patient_id), str(self.other_id)))).status_code,
                          (403, 404))
            actor = self.patient
            self.assertEqual((await client.get(path)).status_code, 403)
            self.assertEqual((await client.get(f"/clinical/patients/{self.patient_id}/chart?summary=true")).status_code, 403)

    async def test_patient_chart_versions_and_access(self):
        from app.clinical.router import router as clinical
        app = FastAPI()
        app.include_router(clinical)
        app.dependency_overrides[get_current_active_user] = lambda: self.doctor
        app.dependency_overrides[get_database] = lambda: self.db
        path = f"/clinical/patients/{self.patient_id}/chart"
        data = dict(revision=0, request_id=uuid4().hex, complaint="合成主诉", allergies="unknown",
                    source="interview", visit_date="2026-01-01")
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            self.assertEqual((await client.get(path)).json()["record"], None)
            self.assertEqual((await client.get(path + "?summary=true")).json()["timeline"], [])
            self.assertEqual((await client.get(path + "?summary=true&revision=1")).status_code, 422)
            for invalid in ({"allergies": "reported"}, {"visit_date": "2999-01-01"},
                            {"complaint": "  "}, {"author": "bad"}):
                self.assertEqual((await client.put(path, json={**data, **invalid})).status_code, 422)
            replies = await asyncio.gather(*(client.put(path, json=data) for _ in range(2)))
            self.assertEqual([r.status_code for r in replies], [200, 200])
            self.assertEqual((await client.put(path, json={**data, "complaint": "changed"})).status_code, 409)
            results = await asyncio.gather(*(client.put(path, json={**data, "revision": 1,
                "request_id": uuid4().hex, "complaint": name}) for name in ("甲", "乙")))
            self.assertEqual(sorted(r.status_code for r in results), [200, 409])
            self.assertEqual(await self.db.clinical_chart_versions.count_documents({}), 2)
            first = await client.get(path + "?revision=1")
            self.assertEqual(first.headers["cache-control"], "no-store")
            self.assertEqual(first.json()["record"]["content"]["complaint"], "合成主诉")
            self.assertEqual(first.json()["revision"], 2)
            manager_id = ObjectId()
            await self.db.users.insert_one({"_id": manager_id, "role": "health_manager", "is_active": True})
            manager = SimpleNamespace(id=str(manager_id), role="health_manager")
            app.dependency_overrides[get_current_active_user] = lambda: manager
            self.assertEqual((await client.get(path)).status_code, 403)
            await self.db.users.update_one({"_id": self.patient_id}, {"$set": {"health_managers": [str(manager_id)]}})
            updated = {**data, "revision": 2, "request_id": uuid4().hex}
            self.assertEqual((await client.put(path, json={**updated,"source":"consultation"})).status_code, 403)
            self.assertEqual((await client.put(path, json=updated)).status_code, 200)
            app.dependency_overrides[get_current_active_user] = lambda: self.doctor
            self.assertEqual((await client.get(path.replace(str(self.patient_id), str(self.other_id)))).status_code, 403)
            await self.db.users.update_one({"_id": self.patient_id}, {"$set": {"source_project_id": 33}})
            await self.db.users.update_one({"_id": self.doctor_id}, {"$set": {"source_project_id": 22}})
            self.assertEqual((await client.get(path)).status_code, 403)
            self.assertEqual((await client.put(path, json=data)).status_code, 403)
            app.dependency_overrides[get_current_active_user] = lambda: self.patient
            self.assertEqual((await client.get(path)).status_code, 403)

    async def test_inbox_pages_only_live_authorized_patients_and_invalidates_chart_review(self):
        from app.episodes.assistant import brief, review_brief
        from app.episodes.domain import Assignment, ReviewBrief
        from app.episodes.service import Episodes
        from app.episodes.queue import pending
        from app.episodes.runtime import reconcile
        from app.clinical.chart import chart, ChartEntry
        service = Episodes(self.db)
        await service.save(self.plan, self.doctor, Assignment(request_id=uuid4().hex, revision=0, evidence=[], monitoring="active",
            goal={"target": "功能目标", "measure": "复评", "due": "2020-01-01"}))
        link = await self.db.episode_plans.find_one({"_id": self.plan_id})
        await reconcile(self.db, link)
        with patch("app.episodes.assistant.complete_text", side_effect=RuntimeError):
            result = await brief(service, self.plan, self.doctor)
        await chart(self.db, self.doctor, str(self.patient_id), ChartEntry(request_id=uuid4().hex,
            revision=0, complaint="合成病历", allergies="unknown", visit_date="2026-01-01", source="document"))
        with self.assertRaises(AppBaseException) as caught:
            await review_brief(service, self.plan, self.doctor, ReviewBrief(digest=result["digest"], note="旧清单"))
        self.assertEqual(caught.exception.error_code, "EPISODE_CHANGED")
        await self.db.users.update_one({"_id": self.doctor_id}, {"$set": {"source_project_id": 1}})
        snapshot = await self.db.episode_plans.find_one({"_id": self.plan_id})
        original = await self.db.rehab_plans.find_one({"_id": self.plan_id})
        patients = [ObjectId() for _ in range(22)]
        for index, pid in enumerate(patients):
            await self.db.users.insert_one({"_id": pid, "role": "patient", "is_active": True,
                "name": f"患者{index}", "practitioners": [str(self.doctor_id)], "source_project_id": 1 if index < 20 else 2})
            identity = {"_id": ObjectId(), "patient_id": str(pid), "episode_id": str(ObjectId())}
            await self.db.rehab_plans.insert_one({**original, **identity})
            await self.db.episode_plans.insert_one({**snapshot, **identity})
        first = await pending(service, self.doctor, None)
        self.assertEqual(len(first["items"]), 20)
        second = await pending(service, self.doctor, first["after"])
        self.assertIsNone(second["after"])
        self.assertEqual({row["patient_id"] for row in first["items"] + second["items"]},
                         {str(pid) for pid in [self.patient_id, *patients[:20]]})
        await self.db.users.update_one({"_id": self.patient_id}, {"$set": {"is_active": False}})
        with self.assertRaises(HTTPException) as revoked:
            await chart(self.db, self.doctor, str(self.patient_id))
        self.assertEqual(revoked.exception.status_code, 404)
        self.assertNotIn(self.plan, [r["plan_id"] for r in (await pending(service, self.doctor, None))["items"]])
