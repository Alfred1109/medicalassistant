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
from fastapi import FastAPI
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
