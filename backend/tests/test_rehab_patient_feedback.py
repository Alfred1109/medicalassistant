"""Patient self-report isolation, immutable references and transactional writes."""
import asyncio
import os
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

from bson import ObjectId
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from httpx import ASGITransport, AsyncClient
from motor.motor_asyncio import AsyncIOMotorClient
from pydantic import ValidationError
from pymongo.errors import AutoReconnect

from app.core.exceptions import AppBaseException
from app.schemas.rehab_feedback import ClinicalFeedbackReview, PatientFeedbackCreate
from app.schemas.rehab_plan_structure import MedicationInterventionFields
from app.services.rehab_feedback_service import RehabFeedbackService, _request_data, ensure_feedback_indexes
from app.api.routers.rehab_feedback_router import router, get_current_active_user, get_database

URI = os.environ.get("REHAB_TEST_PATIENT_FEEDBACK_URI")


class FeedbackSchemaTests(unittest.TestCase):
    def test_strict_input_rejects_forged_identity_unknown_status_and_ambiguous_time(self):
        base = {"event_id": str(uuid4()), "version_id": str(ObjectId()),
                "prescription_item_id": str(ObjectId()), "execution_status": "partial",
                "feelings": "需要休息后再继续", "performed_at": "2026-11-09T08:00:00Z"}
        for change in ({"patient_id": "someone"}, {"event_type": "patient_report"},
                       {"execution_status": "diagnosed"}, {"feelings": "   "},
                       {"performed_at": "2026-11-09T08:00:00"}, {"version_id": "bad"},
                       {"media_ids": ["not-a-file"]}, {"media_ids": ["a" * 32, "a" * 32]}):
            with self.assertRaises(ValidationError):
                PatientFeedbackCreate.model_validate({**base, **change})

    def test_diet_diary_is_typed_and_legacy_request_fingerprint_data_remains_unchanged(self):
        base = {"event_id": str(uuid4()), "version_id": str(ObjectId()),
                "prescription_item_id": str(ObjectId()), "execution_status": "partial",
                "feelings": "个人记录", "performed_at": "2026-11-09T08:00:00Z"}
        legacy = PatientFeedbackCreate.model_validate(base)
        self.assertEqual(_request_data(legacy), {
            "version_id": base["version_id"], "prescription_item_id": base["prescription_item_id"],
            "execution_status": "partial", "feelings": "个人记录", "performed_at": "2026-11-09T08:00:00+00:00",
        })
        meal = {"meal_type": "lunch", "food_and_portions": "  患者记录的食物及份量  "}
        entered = PatientFeedbackCreate.model_validate({**base, "feelings": "", "diet_log": meal})
        self.assertEqual(_request_data(entered)["diet_log"], {**meal, "food_and_portions": meal["food_and_portions"].strip()})
        for change in ({"meal_type": "unknown"}, {"food_and_portions": "   "}, {"dietitian_verified": True}):
            with self.assertRaises(ValidationError):
                PatientFeedbackCreate.model_validate({**base, "diet_log": {**meal, **change}})

    def test_medication_times_are_explicit_ordered_and_keep_legacy_serialization(self):
        old = MedicationInterventionFields(frequency="医护已记录")
        self.assertNotIn("daily_dose_times", old.model_dump(mode="json"))
        entered = MedicationInterventionFields(daily_dose_times=["16:00", "08:00"])
        self.assertEqual(entered.model_dump(exclude_none=True), {"daily_dose_times": ["08:00", "16:00"]})
        for invalid in (["8:00"], ["24:00"], ["08:00", "08:00"], []):
            with self.assertRaises(ValidationError):
                MedicationInterventionFields(daily_dose_times=invalid)


@unittest.skipUnless(URI, "set an isolated local replica-set REHAB_TEST_PATIENT_FEEDBACK_URI")
class FeedbackReplicaTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.assertTrue(URI.startswith(("mongodb://127.0.0.1:", "mongodb://localhost:")))
        self.mongo = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=3000)
        self.db = self.mongo["rehab_patient_feedback_test_" + uuid4().hex]
        self.patient, self.other, self.doctor, self.manager = [ObjectId() for _ in range(4)]
        self.plan, self.version, self.item = [ObjectId() for _ in range(3)]
        await self.db.users.insert_many([
            {"_id": self.patient, "role": "patient", "is_active": True,
             "practitioners": [str(self.doctor)], "health_managers": [str(self.manager)]},
            {"_id": self.other, "role": "patient", "is_active": True},
            {"_id": self.doctor, "role": "doctor", "is_active": True},
            {"_id": self.manager, "role": "health_manager", "is_active": True},
        ])
        await self.db.rehab_plans.insert_one({"_id": self.plan, "patient_id": str(self.patient),
            "status": "active", "published_version_id": str(self.version), "content_revision": 8,
            "updated_at": datetime(2026, 1, 1)})
        await self.db.rehab_plan_versions.insert_one({"_id": self.version,
            "plan_id": str(self.plan), "patient_id": str(self.patient),
            "workflow": "patient_publication", "status": "published", "version_no": 1,
            "snapshot": {"name": "已发布方案"},
            "items_snapshot": [{"item_id": str(self.item), "name": "医护确认项目", "intervention_type": "exercise"}]})
        self.actor = SimpleNamespace(id=str(self.patient), role="patient", is_active=True)
        self.service = RehabFeedbackService(self.db)
        await ensure_feedback_indexes(self.db)
        app = FastAPI()
        app.include_router(router, prefix="/api")
        app.dependency_overrides[get_current_active_user] = lambda: self.actor
        app.dependency_overrides[get_database] = lambda: self.db

        @app.exception_handler(AppBaseException)
        async def domain_error(request, error):
            return JSONResponse(status_code=error.status_code, content={"code": error.error_code})
        self.client = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")

    async def asyncTearDown(self):
        await self.client.aclose()
        await self.mongo.drop_database(self.db.name)
        self.mongo.close()

    def payload(self, **changes):
        status = changes.get("execution_status", "partial")
        media_ids = changes.pop("media_ids", None)
        if media_ids is None and status in {"completed", "partial"}:
            media_ids = [uuid4().hex]
        return PatientFeedbackCreate.model_validate({"event_id": str(uuid4()),
            "version_id": str(self.version), "prescription_item_id": str(self.item),
            "execution_status": "partial", "feelings": "需要休息后再继续",
            "performed_at": datetime.now(timezone.utc) - timedelta(minutes=10),
            **({"media_ids": media_ids} if media_ids is not None else {}), **changes})

    async def submit(self, payload=None, actor=None):
        payload = payload or self.payload()
        for media_id in payload.media_ids:
            await self.db.patient_feedback_media.update_one({"_id": media_id}, {"$setOnInsert": {
                "_id": media_id, "plan_id": str(self.plan), "patient_id": str(self.patient),
                "content_type": "video/mp4", "name": "训练.mp4", "suffix": ".mp4",
                "bound_event_id": None, "created_at": datetime.now(timezone.utc)}}, upsert=True)
        return await self.service.submit(str(self.plan), payload, actor or self.actor)

    async def test_execution_journal_filters_before_paging_and_counts_distinct_training_days(self):
        now = datetime.now(ZoneInfo("Asia/Shanghai"))
        for status in ("partial", "completed", "not_done"):
            await self.submit(self.payload(execution_status=status, performed_at=now))
        path = f"/api/rehabilitation/plans/{self.plan}/patient-feedback"
        params = {"journal": "true", "day": now.date().isoformat(), "category": "exercise", "limit": 1}
        page = (await self.client.get(path, params=params)).json()
        self.assertEqual((page["total"], len(page["items"])), (3, 1))
        self.assertEqual(page["week"], {"completed": 1, "records": 3, "training_days": 1})
        for change in ({"category": "diet"}, {"day": (now.date() - timedelta(days=1)).isoformat()}):
            other = (await self.client.get(path, params={**params, **change})).json()
            self.assertEqual(other["total"], 0)
            self.assertEqual(other["week"], page["week"])

    async def test_overview_is_filtered_complete_and_stable_across_pages_and_roles(self):
        source_id = (await self.submit()).feedback.id
        source = await self.db.rehab_execution_events.find_one({"_id": ObjectId(source_id)})
        await self.db.rehab_execution_events.delete_one({"_id": source["_id"]})
        diet = str(ObjectId())
        await self.db.rehab_plan_versions.update_one({"_id": self.version}, {"$push": {"items_snapshot": {
            "item_id": diet, "name": "饮食", "intervention_type": "diet"}}})
        rows = [
            (datetime(2026, 12, 2, 15, 59, tzinfo=timezone.utc), "partial", "pending", str(self.item)),
            (datetime(2026, 12, 2, 16, 0, tzinfo=timezone.utc), "completed", "verified", str(self.item)),
            (datetime(2026, 12, 2, 16, 1, tzinfo=timezone.utc), "partial", "return_for_supplement", str(self.item)),
            (datetime(2026, 12, 2, 16, 2, tzinfo=timezone.utc), "not_done", "pending", str(self.item)),
            (datetime(2026, 12, 2, 16, 3, tzinfo=timezone.utc), "completed", "pending", diet),
            (datetime(2026, 11, 20, 16, 0, tzinfo=timezone.utc), "partial", "pending", str(self.item)),
        ]
        await self.db.rehab_execution_events.insert_many([{**source, "_id": ObjectId(), "event_id": uuid4().hex,
            "performed_at": at, "execution_status": status, "prescription_item_id": item,
            "clinical_review": {"status": review, "revision": 1}} for at, status, review, item in rows])
        path = f"/api/rehabilitation/plans/{self.plan}/patient-feedback"
        first = await self.client.get(path, params={"limit": 2})
        second = await self.client.get(path, params={"limit": 2, "skip": 2})
        self.assertEqual(first.status_code, 200, first.text)
        overview = first.json()["overview"]
        self.assertEqual(first.json()["total"], 6)
        self.assertEqual(overview, second.json()["overview"])
        self.assertEqual(overview["days"], [{"date": f"2026-11-{day:02}", "count": 0} for day in (27, 28, 29, 30)] + [
            {"date": "2026-12-01", "count": 0}, {"date": "2026-12-02", "count": 1},
            {"date": "2026-12-03", "count": 4}])
        self.assertEqual(overview["review_counts"], {"pending": 2, "verified": 1, "return_for_supplement": 1})
        diet_page = await self.client.get(path, params={"category": "diet", "limit": 1})
        self.assertEqual(diet_page.json()["overview"]["days"][-1]["count"], 1)
        self.assertEqual(diet_page.json()["overview"]["review_counts"],
                         {"pending": 0, "verified": 0, "return_for_supplement": 0})
        self.actor = SimpleNamespace(id=str(self.doctor), role="doctor", is_active=True)
        clinician = await self.client.get(path, params={"skip": 4, "limit": 1})
        self.assertEqual(clinician.json()["overview"], overview)
        self.actor = SimpleNamespace(id=str(self.other), role="patient", is_active=True)
        self.assertEqual((await self.client.get(path)).status_code, 403)

    async def test_journal_uses_published_snapshot_for_legacy_and_mistyped_events(self):
        now = datetime.now(ZoneInfo("Asia/Shanghai"))
        original = (await self.submit(self.payload(execution_status="completed", performed_at=now))).feedback
        source = await self.db.rehab_execution_events.find_one({"_id": ObjectId(original.id)})
        diet_id = str(ObjectId())
        await self.db.rehab_plan_versions.update_one({"_id": self.version}, {"$push": {"items_snapshot": {
            "item_id": diet_id, "name": "饮食", "intervention_type": "diet"}}})
        await self.db.rehab_execution_events.update_one({"_id": source["_id"]},
            {"$unset": {"intervention_type": ""}})
        await self.db.rehab_execution_events.insert_one({**source, "_id": ObjectId(),
            "event_id": "snapshot-diet", "prescription_item_id": diet_id,
            "intervention_type": "exercise", "execution_status": "not_done"})
        path = f"/api/rehabilitation/plans/{self.plan}/patient-feedback"
        params = {"journal": "true", "day": now.date().isoformat()}
        exercise = (await self.client.get(path, params={**params, "category": "exercise"})).json()
        diet = (await self.client.get(path, params={**params, "category": "diet"})).json()
        self.assertEqual(exercise["total"], 1)
        self.assertEqual(exercise["items"][0]["intervention_type"], "exercise")
        self.assertEqual(exercise["week"], {"records": 2, "completed": 1, "training_days": 1})
        self.assertEqual(diet["total"], 1)
        self.assertEqual(diet["items"][0]["intervention_type"], "diet")
        counts = await self.service.training_day(self.actor, now.date())
        self.assertEqual(counts["counts"], {"completed": 1, "partial": 0, "not_done": 0})

    async def _video_with_pose(self, media_id):
        await self.db.patient_feedback_media.insert_one({"_id": media_id, "plan_id": str(self.plan),
            "patient_id": str(self.patient), "name": "示例.mp4", "content_type": "video/mp4",
            "bound_event_id": None})
        await self.db.rehab_pose_analyses.insert_one({"media_id": media_id, "plan_id": str(self.plan),
            "patient_id": str(self.patient), "status": "pending", "feedback_id": None})

    async def test_report_returns_saved_receipt_and_retry_repairs_only_missing_pose(self):
        payload = self.payload()
        media_id = payload.media_ids[0]
        await self._video_with_pose(media_id)
        url = f"/api/rehabilitation/plans/{self.plan}/patient-feedback"
        body = payload.model_dump(mode="json")
        with patch("app.services.pose_analysis_service.PoseAnalysisService.bind_feedback_context",
                   side_effect=AutoReconnect("test write failed")):
            first = await self.client.post(url, json=body)
            self.assertEqual(first.status_code, 201, first.text)
            self.assertTrue(first.json()["pose_binding_pending"])
            self.assertEqual(await self.db.rehab_execution_events.count_documents({}), 1)
        replay = await self.client.post(url, json=body)
        self.assertEqual(replay.status_code, 200)
        self.assertFalse(replay.json().get("pose_binding_pending"))
        self.assertEqual(first.json()["feedback"], replay.json()["feedback"])
        bound = await self.db.rehab_pose_analyses.find_one({"media_id": media_id})
        self.assertEqual(bound["feedback_id"], first.json()["feedback"]["id"])
        self.assertEqual(bound["exercise_name"], "医护确认项目")
        self.assertEqual(bound["prescription_item_id"], str(self.item))
        await self.client.post(url, json=body)
        self.assertEqual(await self.db.rehab_pose_analyses.find_one({"media_id": media_id}), bound)
        self.assertEqual(await self.db.rehab_execution_events.count_documents({}), 1)

    async def test_authorized_read_recreates_only_missing_job_for_bound_file_once(self):
        payload = self.payload()
        media_id = payload.media_ids[0]
        receipt = await self.submit(payload)
        self.assertTrue(receipt.pose_binding_pending)
        url = f"/api/rehabilitation/plans/{self.plan}/patient-feedback/{receipt.feedback.id}/pose-analyses"
        media = self.db.patient_feedback_media
        original = await media.find_one({"_id": media_id})
        with TemporaryDirectory() as root, patch("app.services.rehab_feedback_service.MEDIA_DIR", Path(root)), \
                patch("app.services.pose_analysis_service.PoseAnalysisService._schedule_task") as schedule:
            pending = (await self.client.get(url)).json()
            self.assertTrue(pending["pose_binding_pending"])
            self.assertEqual(pending["items"], [])
            (Path(root) / (media_id + ".mp4")).write_bytes(b"fixture")
            await media.update_one({"_id": media_id}, {"$set": {"bound_event_id": "other-report"}})
            self.assertTrue((await self.client.get(url)).json()["pose_binding_pending"])
            await media.replace_one({"_id": media_id}, original)
            patient = self.actor
            self.actor = SimpleNamespace(role="patient", id=str(self.other))
            self.assertIn((await self.client.get(url)).status_code, (403, 404))
            schedule.assert_not_called()
            self.actor = patient
            await asyncio.gather(*(self.client.get(url) for _ in range(4)))
            recovered = (await self.client.get(url)).json()
            schedule.assert_called_once_with(media_id)
            self.assertFalse(recovered.get("pose_binding_pending"))
            self.assertEqual([row["feedback_id"] for row in recovered["items"]], [receipt.feedback.id])
            self.assertEqual(await self.db.rehab_pose_analyses.count_documents({}), 1)
            self.assertEqual(await self.db.rehab_execution_events.count_documents({}), 1)

    async def test_supplement_retry_and_authorized_pose_read_recover_after_interruption(self):
        payload = self.payload()
        await self._video_with_pose(payload.media_ids[0])
        result = await self.submit(payload)
        fid = result.feedback.id
        url = f"/api/rehabilitation/plans/{self.plan}/patient-feedback/{fid}"
        videos = [uuid4().hex, uuid4().hex]
        first_body = None
        with patch("app.services.pose_analysis_service.PoseAnalysisService.bind_feedback_context",
                   side_effect=AutoReconnect("test disconnect")):
            for video in videos:
                await self._video_with_pose(video)
                await self.db.rehab_execution_events.update_one({"_id": ObjectId(fid)},
                    {"$set": {"clinical_review.status": "return_for_supplement"}})
                body = {"event_id": str(uuid4()), "note": "补交", "media_ids": [video]}
                first_body = first_body or body
                saved = await self.client.post(url + "/supplements", json=body)
                self.assertEqual(saved.status_code, 201, saved.text)
                self.assertTrue(saved.json()["pose_binding_pending"])
            pending = (await self.client.get(url + "/pose-analyses")).json()
            self.assertTrue(pending["pose_binding_pending"])
            self.assertEqual(len(pending["items"]), 1)
        replay = await self.client.post(url + "/supplements", json=first_body)
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(len(replay.json()["feedback"]["supplements"]), 2)
        poses = self.db.rehab_pose_analyses
        self.assertEqual((await poses.find_one({"media_id": videos[0]}))["feedback_id"], fid)
        self.assertIsNone((await poses.find_one({"media_id": videos[1]}))["feedback_id"])
        owner = self.actor
        self.actor = SimpleNamespace(role="patient", id=str(self.other))
        self.assertIn((await self.client.get(url + "/pose-analyses")).status_code, (403, 404))
        self.assertIsNone((await poses.find_one({"media_id": videos[1]}))["feedback_id"])
        self.actor = owner
        repaired = (await self.client.get(url + "/pose-analyses")).json()
        self.assertFalse(repaired.get("pose_binding_pending"))
        self.assertEqual([r["feedback_id"] for r in repaired["items"]], [fid] * 3)
        await poses.update_one({"media_id": videos[0]}, {"$set": {"feedback_id": "another"}})
        guarded = (await self.client.get(url + "/pose-analyses")).json()
        self.assertTrue(guarded["pose_binding_pending"])
        self.assertEqual(len(guarded["items"]), 2)
        self.assertEqual((await poses.find_one({"media_id": videos[0]}))["feedback_id"], "another")

    async def test_missing_supplement_job_requires_its_own_event_and_patient(self):
        payload = self.payload()
        await self._video_with_pose(payload.media_ids[0])
        fid = (await self.submit(payload)).feedback.id
        url = f"/api/rehabilitation/plans/{self.plan}/patient-feedback/{fid}"
        events = self.db.rehab_execution_events
        await events.update_one({"_id": ObjectId(fid)},
            {"$set": {"clinical_review.status": "return_for_supplement"}})
        media_id = uuid4().hex
        media = self.db.patient_feedback_media
        await media.insert_one({"_id": media_id, "plan_id": str(self.plan),
            "patient_id": str(self.patient), "content_type": "video/mp4", "suffix": ".mp4"})
        saved = await self.client.post(url + "/supplements", json={
            "event_id": str(uuid4()), "note": "补交视频", "media_ids": [media_id]})
        self.assertEqual(saved.status_code, 201, saved.text)
        self.assertTrue(saved.json()["pose_binding_pending"])
        event = await events.find_one({"_id": ObjectId(fid)})
        with TemporaryDirectory() as root, patch("app.services.rehab_feedback_service.MEDIA_DIR", Path(root)), \
                patch("app.services.pose_analysis_service.PoseAnalysisService._schedule_task") as schedule:
            (Path(root) / (media_id + ".mp4")).write_bytes(b"fixture")
            await media.update_one({"_id": media_id}, {"$set": {"bound_event_id": event["event_id"]}})
            self.assertTrue((await self.client.get(url + "/pose-analyses")).json()["pose_binding_pending"])
            schedule.assert_not_called()
            await media.update_one({"_id": media_id}, {"$set": {
                "bound_event_id": event["supplements"][0]["event_id"]}})
            recovered = (await self.client.get(url + "/pose-analyses")).json()
            schedule.assert_called_once_with(media_id)
            self.assertEqual([r["media_id"] for r in recovered["items"]], [payload.media_ids[0], media_id])
            await self.db.rehab_pose_analyses.update_one({"media_id": media_id},
                {"$set": {"patient_id": str(self.other)}})
            guarded = (await self.client.get(url + "/pose-analyses")).json()
            self.assertTrue(guarded["pose_binding_pending"])
            self.assertEqual([r["media_id"] for r in guarded["items"]], [payload.media_ids[0]])

    async def test_concurrent_identical_submit_is_one_immutable_report_and_no_derived_progress(self):
        payload = self.payload()
        results = await asyncio.gather(*(self.submit(payload) for _ in range(5)))
        self.assertEqual(sum(result.created for result in results), 1)
        self.assertEqual(len({result.feedback.id for result in results}), 1)
        stored = await self.db.rehab_execution_events.find_one({})
        self.assertEqual(stored["event_type"], "patient_report")
        self.assertEqual(stored["version_id"], str(self.version))
        self.assertEqual(stored["prescription_item_id"], str(self.item))
        self.assertEqual(stored["recorded_by"], str(self.patient))
        self.assertEqual(await self.db.rehab_execution_events.count_documents({}), 1)
        plan = await self.db.rehab_plans.find_one({"_id": self.plan})
        self.assertEqual(plan["content_revision"], 8)
        self.assertEqual(plan["updated_at"], datetime(2026, 1, 1))
        self.assertNotIn("execution_status", plan)
        self.assertNotIn("completed_exercises", plan)

    async def test_photo_draft_is_private_correctable_and_never_submits_by_itself(self):
        from io import BytesIO
        from PIL import Image
        from app.schemas.rehab_feedback import MealDraft
        diet = str(ObjectId())
        await self.db.rehab_plan_versions.update_one({"_id": self.version}, {
            "$set": {"snapshot.description": "演示方案", "snapshot.goal": "记录饮食",
                     "snapshot.start_date": datetime.now(timezone.utc),
                     "publication_revision": 1, "published_at": datetime.now(timezone.utc)},
            "$push": {"items_snapshot": {"item_id": diet, "name": "午餐", "intervention_type": "diet",
                "diet_fields": {"energy_target": {"value": 500, "unit": "kcal", "period": "meal"},
                    "nutrient_targets": {"protein_g": {"value": 70, "unit": "g", "period": "day"}}}}}})
        stream = BytesIO()
        Image.new("RGB", (20, 20)).save(stream, "PNG")
        url = f"/api/rehabilitation/plans/{self.plan}/patient-feedback"
        data = {"item_id": diet, "version_id": str(self.version)}
        files = {"file": ("meal.png", stream.getvalue(), "image/png")}
        raw = '{"food_and_portions":"示例餐一份","estimate":{"kcal":400,"protein_g":20,"fat_g":12,"carbs_g":53}}'
        with patch("app.services.meal_recognition.vision_configuration", return_value=("fake", "", "")), \
             patch("app.services.meal_recognition.complete_vision") as model:
            model.return_value = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=raw))])
            denied = await self.client.post(url + "/meal-draft", data={**data, "item_id": str(self.item)}, files=files)
            self.assertEqual(denied.status_code, 409, denied.text)
            owner = self.actor
            self.actor = SimpleNamespace(role="patient", id=str(self.other))
            self.assertIn((await self.client.post(url + "/meal-draft", data=data, files=files)).status_code, (403, 404))
            self.assertIn((await self.client.get(url + "/" + str(ObjectId()) + "/pose-analyses")).status_code, (403, 404))
            self.actor = owner
            self.assertEqual((await self.client.post(url + "/meal-draft", data=data,
                files={"file": ("fake.jpg", b"not an image", "image/jpeg")})).status_code, 422)
            model.assert_not_called()
            result = await self.client.post(url + "/meal-draft", data=data, files=files)
            self.assertEqual(result.status_code, 200, result.text)
            self.assertEqual(result.headers["cache-control"], "no-store")
            self.assertEqual(result.json()["comparison"], ["能量目标 500 kcal · 估算差值 -100.0 kcal"])
            self.assertEqual(await self.db.rehab_execution_events.count_documents({}), 0)
            self.assertEqual(await self.db.patient_feedback_media.count_documents({}), 0)
            model.return_value.choices[0].message.content = "{}"
            self.assertEqual((await self.client.post(url + "/meal-draft", data=data, files=files)).status_code, 422)
        meal = {"meal_type": "lunch", **MealDraft.model_validate_json(raw).model_dump()}
        with self.assertRaises(ValidationError):
            self.payload(diet_log=meal)
        meal["estimate_confirmed"] = True
        picture = uuid4().hex
        await self.db.patient_feedback_media.insert_one({"_id": picture, "plan_id": str(self.plan),
            "patient_id": str(self.patient), "content_type": "image/png", "bound_event_id": None})
        body = self.payload(diet_log=meal, media_ids=[picture], prescription_item_id=diet).model_dump(mode="json")
        response = await self.client.post(url, json=body)
        self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual(response.json()["feedback"]["diet_log"], meal)
        self.assertEqual((await self.client.post(url, json=body)).status_code, 200)
        body["diet_log"]["estimate"]["kcal"] = 405
        self.assertEqual((await self.client.post(url, json=body)).status_code, 409)

    async def test_patient_meal_receipt_is_visible_to_assigned_clinician_and_scoped_to_a_diet_item(self):
        path = f"/api/rehabilitation/plans/{self.plan}/patient-feedback"
        meal = {"meal_type": "lunch", "food_and_portions": "患者记录的食物及份量"}
        invalid = self.payload(diet_log=meal, media_ids=[])
        result = await self.client.post(path, json=invalid.model_dump(mode="json"))
        self.assertEqual(result.status_code, 422)
        self.assertEqual(result.json()["code"], "REHAB_DIET_ITEM_REQUIRED")

        diet_item = str(ObjectId())
        await self.db.rehab_plan_versions.update_one({"_id": self.version}, {"$push": {"items_snapshot": {
            "item_id": diet_item, "name": "饮食干预", "intervention_type": "diet"}}})
        picture_id, video_id = (uuid4().hex for _ in range(2))
        await self.db.patient_feedback_media.insert_many([
            {"_id": identifier, "plan_id": str(self.plan), "patient_id": str(self.patient),
             "content_type": content_type, "name": name, "bound_event_id": None}
            for identifier, content_type, name in [(picture_id, "image/png", "用餐.png"), (video_id, "video/mp4", "运动.mp4")]
        ])
        wrong_media = self.payload(prescription_item_id=diet_item, feelings="", diet_log=meal, media_ids=[video_id])
        result = await self.client.post(path, json=wrong_media.model_dump(mode="json"))
        self.assertEqual(result.status_code, 422)
        self.assertEqual(result.json()["code"], "REHAB_DIET_PHOTO_INVALID")
        self.assertIsNone((await self.db.patient_feedback_media.find_one({"_id": video_id}))["bound_event_id"])

        logged = self.payload(prescription_item_id=diet_item, feelings="", diet_log=meal, media_ids=[picture_id])
        body = logged.model_dump(mode="json")
        created = await self.client.post(path, json=body)
        self.assertEqual(created.status_code, 201, created.text)
        receipt = created.json()["feedback"]
        self.assertEqual(receipt["diet_log"], meal)
        self.assertEqual(receipt["attachments"][0]["id"], picture_id)
        replay = await self.client.post(path, json=body)
        self.assertEqual(replay.json(), {"created": False, "feedback": receipt})
        changed = await self.client.post(path, json={**body, "diet_log": {**meal, "meal_type": "dinner"}})
        self.assertEqual(changed.status_code, 409)

        self.actor = SimpleNamespace(id=str(self.doctor), role="doctor", is_active=True)
        clinician_page = await self.client.get(path)
        self.assertEqual(clinician_page.json()["items"][0]["diet_log"], meal)
        self.actor = SimpleNamespace(id=str(self.other), role="patient", is_active=True)
        self.assertEqual((await self.client.get(path)).status_code, 403)

    async def test_one_receipt_per_explicit_dose_slot_and_only_the_correct_patient_can_record(self):
        now = datetime.now(timezone.utc)
        dose_day = (now.astimezone(ZoneInfo("Asia/Shanghai")) - timedelta(days=1)).date()
        slot = datetime.fromisoformat(dose_day.isoformat() + "T08:00:00+08:00")
        await self.db.rehab_plan_versions.update_one({"_id": self.version}, {"$set": {
            "items_snapshot": [{"item_id": str(self.item), "name": "医生明确的用药时点", "intervention_type": "medication",
                                "medication_fields": {"daily_dose_times": ["08:00", "16:00"]}}],
            "snapshot.start_date": now - timedelta(days=3), "snapshot.end_date": now + timedelta(days=3),
            "published_at": now - timedelta(days=2),
            "signature": {"signed_by_role": "doctor", "medication_reconciled": True},
        }})
        path = f"/api/rehabilitation/plans/{self.plan}/patient-feedback"
        log = {"scheduled_date": dose_day.isoformat(), "scheduled_time": "08:00", "status": "taken"}
        payload = self.payload(execution_status="completed", performed_at=slot, feelings="", media_ids=[], medication_log=log)
        body = payload.model_dump(mode="json")
        wrong = await self.client.post(path, json={**body, "medication_log": {**log, "scheduled_time": "10:00"}})
        self.assertEqual(wrong.json()["code"], "REHAB_MEDICATION_SLOT_REQUIRED")
        early = await self.client.post(path, json={**body, "medication_log": {**log,
            "scheduled_date": (dose_day - timedelta(days=5)).isoformat()}})
        self.assertEqual(early.json()["code"], "REHAB_MEDICATION_SLOT_OUTSIDE_WINDOW")
        patient = self.actor
        self.actor = SimpleNamespace(id=str(self.other), role="patient", is_active=True)
        self.assertEqual((await self.client.post(path, json=body)).status_code, 403)
        self.actor = patient
        collision = {**body, "event_id": str(uuid4()), "execution_status": "not_done", "medication_log": {**log, "status": "skipped"}}
        submitted, retried, competing = await asyncio.gather(
            self.client.post(path, json=body), self.client.post(path, json=body), self.client.post(path, json=collision))
        self.assertEqual(sum(response.status_code == 201 for response in (submitted, retried, competing)), 1)
        self.assertEqual(await self.db.rehab_execution_events.count_documents({}), 1)
        saved = next(response.json()["feedback"] for response in (submitted, retried, competing) if response.status_code == 201)
        winning_body = body if saved["medication_log"]["status"] == "taken" else collision
        replay = await self.client.post(path, json=winning_body)
        self.assertEqual(replay.json(), {"created": False, "feedback": saved})
        duplicate = await self.client.post(path, json={**winning_body, "event_id": str(uuid4())})
        self.assertEqual(duplicate.json()["code"], "REHAB_MEDICATION_SLOT_RECORDED")
        self.actor = SimpleNamespace(id=str(self.doctor), role="doctor", is_active=True)
        self.assertEqual((await self.client.get(path)).json()["items"][0]["medication_log"], saved["medication_log"])

    async def test_pending_supplement_finds_old_feedback_and_exact_lookup_keeps_patient_scope(self):
        old = (await self.submit()).feedback
        await self.db.rehab_execution_events.update_one({"_id": ObjectId(old.id)}, {"$set": {
            "clinical_review.status": "return_for_supplement", "clinical_review.note": "请补交",
            "created_at": datetime.now(timezone.utc) - timedelta(days=50),
        }})
        for _ in range(6):
            await self.submit()
        latest = await self.service.list(str(self.plan), self.actor, limit=5)
        self.assertNotIn(old.id, [item.id for item in latest.items])
        pending = await self.service.pending_supplements(self.actor)
        self.assertEqual([str(item["_id"]) for item in pending], [old.id])
        path = f"/api/rehabilitation/plans/{self.plan}/patient-feedback"
        exact = await self.client.get(path, params={"feedback_id": old.id, "limit": 1})
        self.assertEqual(exact.status_code, 200)
        self.assertEqual([item["id"] for item in exact.json()["items"]], [old.id])
        pending_page = await self.client.get(path, params={"review_status": "return_for_supplement"})
        self.assertEqual([item["id"] for item in pending_page.json()["items"]], [old.id])
        other = SimpleNamespace(id=str(self.other), role="patient", is_active=True)
        self.assertEqual(await self.service.pending_supplements(other), [])
        self.actor = other
        self.assertEqual((await self.client.get(path, params={"feedback_id": old.id})).status_code, 403)

    async def test_review_queue_filters_before_pagination_and_resolves_historical_exercise(self):
        old = (await self.submit(self.payload(performed_at=datetime.now(timezone.utc) - timedelta(days=60)))).feedback
        latest = (await self.submit()).feedback
        await self.db.rehab_execution_events.update_one({"_id": ObjectId(old.id)},
            {"$unset": {"clinical_review": "", "intervention_type": ""}})

        fixture = await self.db.rehab_execution_events.find_one({"_id": ObjectId(old.id)})
        test_rows = [
            {"patient_id": str(self.other)},
            {"recorded_by": str(self.other)},
            {"prescription_item_id": str(ObjectId())},
            {"execution_status": "not_done"},
            {"clinical_review": {"status": "return_for_supplement"}},
            {"clinical_review": {"status": "verified"}},
            {"version_id": str(ObjectId())},
        ]
        for change in test_rows:
            identifier = ObjectId()
            await self.db.rehab_execution_events.insert_one({**fixture, **change, "_id": identifier,
                "event_id": f"synthetic-test:{identifier}"})

        self.actor = SimpleNamespace(id=str(self.doctor), role="doctor")
        path = "/api/rehabilitation/plans/training-review-queue"
        first = await self.client.get(path, params={"limit": 1})
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.headers["cache-control"], "no-store")
        self.assertEqual(first.json()["total"], 2)
        self.assertEqual(first.json()["items"][0]["id"], old.id)
        self.assertEqual(first.json()["items"][0]["item_name"], "医护确认项目")
        second = await self.client.get(path, params={"skip": 1, "limit": 1})
        self.assertEqual(second.json()["items"][0]["id"], latest.id)

        self.actor = SimpleNamespace(id=str(self.manager), role="health_manager")
        self.assertEqual((await self.client.get(path)).json()["total"], 2)
        await self.db.users.update_one({"_id": self.patient}, {"$set": {"health_managers": []}})
        self.assertEqual((await self.client.get(path)).json(), {"items": [], "total": 0})
        self.actor = SimpleNamespace(id=str(self.patient), role="patient")
        self.assertEqual((await self.client.get(path)).status_code, 403)

    async def test_training_queue_filters_by_reviewer_before_counting_and_paging(self):
        doctor = SimpleNamespace(id=str(self.doctor), role="doctor")
        manager = SimpleNamespace(id=str(self.manager), role="health_manager")
        earlier = datetime.now(timezone.utc) - timedelta(minutes=30)
        scheduled = (await self.submit(self.payload(performed_at=earlier))).feedback
        await self.db.rehab_execution_events.update_one(
            {"_id": ObjectId(scheduled.id)}, {"$set": {"training_slot": "2026-12-29T09:00"}})
        regular = (await self.submit()).feedback
        for actor, total, first in [(doctor, 1, regular), (manager, 2, scheduled)]:
            page = await self.service.training_review_queue(actor, limit=1)
            self.assertEqual(page["total"], total)
            self.assertEqual([row["id"] for row in page["items"]], [first.id])
        self.assertEqual((await self.service.training_review_queue(doctor, skip=1))["items"], [])
        history = await self.service.list(str(self.plan), doctor, review_status="pending")
        self.assertEqual({row.id for row in history.items}, {regular.id, scheduled.id})

    async def test_review_queue_canonical_binding_must_pass_self_resolution(self):
        feedback = (await self.submit()).feedback
        clinical_key = str(ObjectId())
        await self.db.patient_domain_state.insert_one(
            {"_id": "clinical-patients-v1", "mode": "canonical", "schema_version": 1})
        await self.db.clinical_patients.insert_one({"patient_id": clinical_key, "status": "active",
            "name": "合成患者", "practitioners": [str(self.doctor)]})
        await self.db.rehab_plans.update_one({"_id": self.plan}, {"$set": {"patient_id": clinical_key}})
        await self.db.rehab_plan_versions.update_one({"_id": self.version}, {"$set": {"patient_id": clinical_key}})
        await self.db.rehab_execution_events.update_one({"_id": ObjectId(feedback.id)}, {"$set": {"patient_id": clinical_key}})
        link = {"account_id": str(self.patient), "patient_id": clinical_key, "source": "explicit_binding",
            "schema_version": 1, "status": "verified", "account_document_id": self.patient,
            "audit": [{"operation": "explicit_binding", "reviewer": "test", "evidence_reference": "test",
                "at": datetime.now(timezone.utc)}]}
        doctor = SimpleNamespace(id=str(self.doctor), role="doctor")
        self.assertEqual((await self.service.training_review_queue(doctor))["total"], 0)
        await self.db.patient_account_links.insert_one(link)
        queue = await self.service.training_review_queue(doctor)
        self.assertEqual(queue["total"], 1)
        self.assertEqual(queue["items"][0]["patient_id"], clinical_key)
        self.assertEqual(queue["items"][0]["patient_name"], "合成患者")
        await self.db.patient_account_links.update_one({"_id": link["_id"]}, {"$set": {"audit": []}})
        self.assertEqual((await self.service.training_review_queue(doctor))["total"], 0)

    async def test_same_event_different_content_is_conflict_and_old_success_replays_after_new_publication(self):
        payload = self.payload()
        first = await self.submit(payload)
        with self.assertRaises(AppBaseException) as failure:
            await self.submit(payload.model_copy(update={"feelings": "其他内容"}))
        self.assertEqual(failure.exception.status_code, 409)
        await self.db.rehab_plans.update_one({"_id": self.plan}, {"$set": {"published_version_id": str(ObjectId())}})
        replay = await self.submit(payload)
        self.assertFalse(replay.created)
        self.assertEqual(replay.feedback.id, first.feedback.id)
        with self.assertRaises(AppBaseException) as stale:
            await self.submit()
        self.assertEqual(stale.exception.error_code, "REHAB_FEEDBACK_VERSION_CHANGED")

    async def test_cross_patient_clinical_submission_and_invalid_item_are_rejected(self):
        for actor in (SimpleNamespace(id=str(self.other), role="patient", is_active=True),
                      SimpleNamespace(id=str(self.doctor), role="doctor", is_active=True)):
            with self.assertRaises(AppBaseException) as denied:
                await self.submit(actor=actor)
            self.assertEqual(denied.exception.status_code, 403)
        with self.assertRaises(AppBaseException) as mismatch:
            await self.submit(self.payload(prescription_item_id=str(ObjectId())))
        self.assertEqual(mismatch.exception.error_code, "REHAB_FEEDBACK_ITEM_MISMATCH")
        self.assertEqual(await self.db.rehab_execution_events.count_documents({}), 0)

    async def test_completed_exercise_requires_video_and_image_alone_is_insufficient(self):
        no_media = self.payload(execution_status="completed", media_ids=[])
        with self.assertRaises(AppBaseException) as no_video:
            await self.submit(no_media)
        self.assertEqual(no_video.exception.error_code, "REHAB_FEEDBACK_VIDEO_REQUIRED")
        image_id = uuid4().hex
        await self.db.patient_feedback_media.insert_one({"_id": image_id,
            "plan_id": str(self.plan), "patient_id": str(self.patient),
            "content_type": "image/jpeg", "name": "image.jpg", "suffix": ".jpg",
            "bound_event_id": None, "created_at": datetime.now(timezone.utc)})
        image_only = self.payload(execution_status="partial", media_ids=[image_id])
        with self.assertRaises(AppBaseException) as no_training_video:
            await self.submit(image_only)
        self.assertEqual(no_training_video.exception.error_code, "REHAB_FEEDBACK_VIDEO_REQUIRED")
        self.assertEqual(await self.db.rehab_execution_events.count_documents({}), 0)

    async def test_video_requirement_does_not_apply_to_non_exercise_interventions(self):
        diet_item = str(ObjectId())
        await self.db.rehab_plan_versions.update_one({"_id": self.version}, {"$push": {
            "items_snapshot": {"item_id": diet_item, "name": "饮食记录", "intervention_type": "diet"}}})
        payload = self.payload(execution_status="completed", prescription_item_id=diet_item, media_ids=[])
        result = await self.submit(payload)
        self.assertEqual(result.feedback.execution_status, "completed")

    async def test_history_is_role_scoped_typed_and_paginated_and_revocation_is_immediate(self):
        for status in ("completed", "partial", "not_done"):
            await self.submit(self.payload(execution_status=status))
        await self.db.rehab_execution_events.insert_many([
            {"plan_id": str(self.plan), "event_id": "legacy", "notes": "not a patient report"},
            {"plan_id": str(self.plan), "event_id": "forged", "event_type": "patient_report",
             "schema_version": 1, "patient_id": str(self.patient), "recorded_by": str(self.doctor)},
        ])
        doctor = SimpleNamespace(id=str(self.doctor), role="doctor", is_active=True)
        first = await self.service.list(str(self.plan), doctor, limit=2)
        second = await self.service.list(str(self.plan), self.actor, skip=2, limit=2)
        self.assertEqual(first.total, 3)
        self.assertEqual(len(first.items), 2)
        self.assertEqual(len(second.items), 1)
        self.assertEqual(len({item.id for item in first.items + second.items}), 3)
        await self.db.users.update_one({"_id": self.patient}, {"$set": {"practitioners": []}})
        with self.assertRaises(AppBaseException) as denied:
            await self.service.list(str(self.plan), doctor)
        self.assertEqual(denied.exception.status_code, 403)

    async def test_rest_contract_is_private_and_replay_uses_200(self):
        url = f"/api/rehabilitation/plans/{self.plan}/patient-feedback"
        body = self.payload().model_dump(mode="json")
        for media_id in body["media_ids"]:
            await self.db.patient_feedback_media.insert_one({"_id": media_id,
                "plan_id": str(self.plan), "patient_id": str(self.patient),
                "content_type": "video/mp4", "name": "训练.mp4", "suffix": ".mp4",
                "bound_event_id": None, "created_at": datetime.now(timezone.utc)})
        first = await self.client.post(url, json=body)
        self.assertEqual(first.status_code, 201, first.text)
        replay = await self.client.post(url, json=body)
        self.assertEqual(replay.status_code, 200)
        history = await self.client.get(url)
        self.assertEqual(history.status_code, 200)
        self.assertEqual(history.json()["total"], 1)
        self.assertEqual(history.headers["cache-control"], "no-store")
        self.assertTrue(history.json()["items"][0]["performed_at"].endswith("Z"))
        self.assertNotIn("request_fingerprint", str(history.json()))

    async def test_clinical_review_filters_apply_before_pagination_and_preserve_history(self):
        report = (await self.submit()).feedback
        template = await self.db.rehab_execution_events.find_one({"_id": ObjectId(report.id)})
        diet_item = str(ObjectId())
        await self.db.rehab_plan_versions.update_one({"_id": self.version}, {"$push": {
            "items_snapshot": {"item_id": diet_item, "name": "饮食", "intervention_type": "diet"}}})

        async def insert(**changes):
            identifier = ObjectId()
            await self.db.rehab_execution_events.insert_one({**template, **changes,
                "_id": identifier, "event_id": f"synthetic-filter:{identifier}"})
            return str(identifier)

        legacy = await insert(clinical_review=None, intervention_type=None)
        returned = await insert(clinical_review={"status": "return_for_supplement", "revision": 1})
        verified = await insert(clinical_review={"status": "verified", "revision": 1},
            performed_at=datetime(2026, 1, 2, 9, tzinfo=timezone.utc))
        await self.db.rehab_training_cycles.insert_one({"plan_id": str(self.plan),
            "start_date": "2026-01-01", "end_date": "2026-01-03", "status": "accepted"})
        await insert(performed_at=datetime(2026, 1, 2, 9, tzinfo=timezone.utc))
        await insert(execution_status="not_done")
        await insert(prescription_item_id=diet_item, intervention_type="exercise")
        await insert(recorded_by=str(self.other))

        url = f"/api/rehabilitation/plans/{self.plan}/patient-feedback"
        patient_return = await self.client.get(url, params={"review_status": "return_for_supplement"})
        self.assertEqual([row["id"] for row in patient_return.json()["items"]], [returned])
        self.assertEqual((await self.client.get(url, params={"review_status": "pending"})).status_code, 403)

        self.actor = SimpleNamespace(id=str(self.doctor), role="doctor")
        first = await self.client.get(url, params={"review_status": "pending", "limit": 1})
        self.assertEqual(first.status_code, 200, first.text)
        second = await self.client.get(url, params={"review_status": "pending", "skip": 1, "limit": 1})
        self.assertEqual(first.json()["total"], 2)
        self.assertEqual(second.json()["total"], 2)
        self.assertEqual({row["id"] for row in first.json()["items"] + second.json()["items"]}, {legacy, report.id})
        checked = await self.client.get(url, params={"review_status": "verified"})
        self.assertEqual([row["id"] for row in checked.json()["items"]], [verified])

        await self.service.review(str(self.plan), legacy, ClinicalFeedbackReview(
            status="return_for_supplement", expected_revision=0, note="请补充材料"), self.actor)
        updated = await self.client.get(url, params={"review_status": "return_for_supplement"})
        self.assertEqual({row["id"] for row in updated.json()["items"]}, {legacy, returned})
        self.actor = SimpleNamespace(id=str(self.manager), role="health_manager")
        self.assertEqual((await self.client.get(url, params={"review_status": "pending"})).json()["total"], 1)
        await self.db.users.update_one({"_id": self.patient}, {"$set": {"health_managers": []}})
        self.assertEqual((await self.client.get(url, params={"review_status": "verified"})).status_code, 403)

    async def test_publication_change_during_submit_conflicts_and_rolls_back(self):
        entered, resume = asyncio.Event(), asyncio.Event()
        original = self.service.publication._authorize
        first = True
        async def paused(*args, **kwargs):
            nonlocal first
            result = await original(*args, **kwargs)
            if first:
                first = False
                entered.set()
                await resume.wait()
            return result
        with patch.object(self.service.publication, "_authorize", new=paused):
            task = asyncio.create_task(self.submit())
            await asyncio.wait_for(entered.wait(), 3)
            await self.db.rehab_plans.update_one({"_id": self.plan}, {"$set": {"published_version_id": str(ObjectId())}})
            resume.set()
            with self.assertRaises(AppBaseException) as changed:
                await asyncio.wait_for(task, 10)
        self.assertEqual(changed.exception.error_code, "REHAB_FEEDBACK_VERSION_CHANGED")
        self.assertEqual(await self.db.rehab_execution_events.count_documents({}), 0)

    async def test_failure_after_insert_rolls_back_report_and_fences(self):
        original = self.service.events.insert_one
        async def fail_after_insert(*args, **kwargs):
            await original(*args, **kwargs)
            raise RuntimeError("synthetic post-insert failure")
        with patch.object(self.service.events, "insert_one", new=fail_after_insert):
            with self.assertRaises(RuntimeError):
                await self.submit()
        self.assertEqual(await self.db.rehab_execution_events.count_documents({}), 0)
        self.assertNotIn("_publication_fence", await self.db.rehab_plans.find_one({"_id": self.plan}))
        self.assertNotIn("_access_fence", await self.db.users.find_one({"_id": self.patient}))

    async def test_deactivation_between_authorization_read_and_fence_rechecks_identity(self):
        entered, resume = asyncio.Event(), asyncio.Event()
        original = self.service.publication._access_fence
        first = True
        async def paused(*args, **kwargs):
            nonlocal first
            if first:
                first = False
                entered.set()
                await resume.wait()
            return await original(*args, **kwargs)
        with patch.object(self.service.publication, "_access_fence", new=paused):
            task = asyncio.create_task(self.submit())
            await asyncio.wait_for(entered.wait(), 3)
            await self.db.users.update_one({"_id": self.patient}, {"$set": {"is_active": False}})
            resume.set()
            with self.assertRaises(AppBaseException) as denied:
                await asyncio.wait_for(task, 10)
        self.assertEqual(denied.exception.status_code, 403)
        self.assertEqual(await self.db.rehab_execution_events.count_documents({}), 0)

    async def test_canonical_domain_never_falls_back_to_same_id_account(self):
        # 对齐 T38（followup/publications/quality 夹具修法）：状态文档必须带
        # schema_version=1；缺版本时 domain_mode fail-closed 503
        # PATIENT_DOMAIN_STATE_UNAVAILABLE，本用例将得到错误信号而非门闩 503。
        # 波次 2 门闩移除后 canonical 不再 503 拒绝，改为分阶段验证 canonical
        # 目标形态：临床记录缺失 → 404；临床记录存在但无 verified 链接 →
        # 403（同 ID 账号绝不自动获得本人访问权）；医护历史查询的身份锚点
        # 无法解析 → 503 REHAB_PATIENT_ACCOUNT_UNAVAILABLE。
        await self.db.patient_domain_state.insert_one(
            {"_id": "clinical-patients-v1", "mode": "canonical", "schema_version": 1})
        with self.assertRaises(AppBaseException) as unavailable:
            await self.submit()
        self.assertEqual(unavailable.exception.status_code, 404)
        self.assertEqual(unavailable.exception.error_code, "REHAB_PATIENT_UNAVAILABLE")
        await self.db.clinical_patients.insert_one({
            "patient_id": str(self.patient), "schema_version": 1, "status": "active",
            "practitioners": [str(self.doctor)], "health_managers": [str(self.manager)]})
        with self.assertRaises(AppBaseException) as denied:
            await self.submit()
        self.assertEqual(denied.exception.status_code, 403)
        self.assertEqual(denied.exception.error_code, "REHAB_PATIENT_FORBIDDEN")
        doctor = SimpleNamespace(id=str(self.doctor), role="doctor", is_active=True)
        with self.assertRaises(AppBaseException) as anchor:
            await self.service.list(str(self.plan), doctor)
        self.assertEqual(anchor.exception.status_code, 503)
        self.assertEqual(anchor.exception.error_code, "REHAB_PATIENT_ACCOUNT_UNAVAILABLE")
        self.assertEqual(await self.db.rehab_execution_events.count_documents({}), 0)

    async def test_old_event_namespace_collision_cannot_return_or_overwrite_old_content(self):
        payload = self.payload()
        await self.db.rehab_execution_events.insert_one({"plan_id": str(self.plan),
            "event_id": f"patient-report:{self.patient}:{payload.event_id}", "notes": "old raw content"})
        with self.assertRaises(AppBaseException) as collision:
            await self.submit(payload)
        self.assertEqual(collision.exception.error_code, "REHAB_FEEDBACK_EVENT_CONFLICT")
        self.assertEqual((await self.service.list(str(self.plan), self.actor)).total, 0)

    async def test_historical_snapshot_reference_is_validated_and_cancel_does_not_erase_history(self):
        report = await self.submit()
        await self.db.rehab_plans.update_one({"_id": self.plan}, {"$set": {
            "status": "cancelled", "published_version_id": None}})
        await self.db.rehab_plan_versions.update_one({"_id": self.version}, {"$set": {"status": "withdrawn"}})
        history = await self.service.list(str(self.plan), self.actor)
        self.assertEqual(history.items[0].id, report.feedback.id)
        await self.db.rehab_plan_versions.update_one({"_id": self.version}, {"$set": {"items_snapshot": []}})
        with self.assertRaises(AppBaseException) as corrupt:
            await self.service.list(str(self.plan), self.actor)
        self.assertEqual(corrupt.exception.error_code, "REHAB_FEEDBACK_INVALID_HISTORY")

    async def test_missing_unique_index_fails_closed_and_never_uses_old_collision(self):
        await self.db.rehab_execution_events.drop_index("uniq_plan_event_id")
        await self.db.rehab_execution_events.insert_many([
            {"plan_id": str(self.plan), "event_id": "duplicate"},
            {"plan_id": str(self.plan), "event_id": "duplicate"}])
        with self.assertRaises(AppBaseException) as failure:
            await self.submit()
        self.assertEqual(failure.exception.error_code, "REHAB_FEEDBACK_INDEX_UNAVAILABLE")
        self.assertEqual(await self.db.rehab_execution_events.count_documents({"event_type": "patient_report"}), 0)

    async def test_completion_blocks_new_reports_without_invalidating_a_saved_receipt(self):
        payload = self.payload(execution_status="not_done")
        saved = await self.submit(payload)
        await self.db.rehab_plans.update_one({"_id": self.plan}, {"$set": {
            "status": "completed", "completion": {"reassessment_id": str(ObjectId())}}})
        old = await self.submit(payload)
        self.assertFalse(old.created)
        self.assertEqual(old.feedback.id, saved.feedback.id)
        with self.assertRaises(AppBaseException) as denied:
            await self.submit(self.payload(execution_status="not_done"))
        self.assertEqual(denied.exception.error_code, "REHAB_PLAN_ALREADY_COMPLETED")
        self.assertEqual(await self.db.rehab_execution_events.count_documents({}), 1)

    async def test_completed_plan_allows_self_report_but_cancelled_and_archived_do_not(self):
        await self.db.rehab_plans.update_one({"_id": self.plan}, {"$set": {"status": "completed"}})
        self.assertTrue((await self.submit()).created)
        for state in ("cancelled", "archived"):
            await self.db.rehab_plans.update_one({"_id": self.plan}, {"$set": {"status": state}})
            with self.assertRaises(AppBaseException) as denied:
                await self.submit()
            self.assertEqual(denied.exception.error_code, "REHAB_FEEDBACK_PLAN_INACTIVE")
