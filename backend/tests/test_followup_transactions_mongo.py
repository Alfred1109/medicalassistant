"""Real replica-set atomicity tests, enabled only for an explicitly provided local test URI."""
import asyncio
import os
import unittest
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import uuid4
from unittest.mock import AsyncMock, patch

from bson import ObjectId
from motor.motor_asyncio import AsyncIOMotorClient

from app.core.exceptions import AppBaseException
from app.models.health_record import FollowUpRecord, MedicalTimeline
from app.schemas.followup import (
    CancelFollowUpRequest, CompleteFollowUpRequest, FollowUpRecordCreate, FollowUpRecordUpdate,
    ReEvaluateFollowUpRequest, RescheduleFollowUpRequest, FollowUpHandoffRequest,
    ReviewDecision, ReviewFollowUpRequest,
)
from app.services.followup_service import FollowupService


URI = os.environ.get("REHAB_TEST_REPLICA_URI")
STANDALONE_URI = os.environ.get("REHAB_TEST_STANDALONE_URI")


@unittest.skipUnless(URI, "set REHAB_TEST_REPLICA_URI to an isolated local replica set")
class FollowupMongoTransactionTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        if not URI.startswith(("mongodb://127.0.0.1:", "mongodb://localhost:")):
            self.fail("test URI must use a local explicit port")
        self.client = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=3000)
        self.db = self.client["rehab_txn_" + uuid4().hex]
        self.service = FollowupService(self.db)
        record = FollowUpRecord(
            patient_id=str(ObjectId()), created_by=str(ObjectId()),
            scheduled_date=datetime.utcnow() + timedelta(days=1), follow_up_type="phone",
            questions=[{"question_id": "q1", "question_text": "test", "question_type": "text", "order": 1}],
            reminder_settings={"enabled": True, "minutes_before": 60},
            answers=[{"question_id": "q1", "answer_value": "old"}])
        self.doc = record.to_mongo()
        self.doc.update(provider_id=str(ObjectId()), template_id="template", reminder_before=60,
                        form_binding={"questionnaire_id": 1}, fill_task_ids=[ObjectId()],
                        effective_response={"response_id": "old"}, review={"old": True})
        await self.db.followup_records.insert_one(deepcopy(self.doc))
        await self.db.medical_timelines.insert_one(MedicalTimeline.from_follow_up(record).to_mongo())
        self.followup_id = str(record._id)
        self.request = CancelFollowUpRequest(cancel_reason="reschedule", canceled_by=record.created_by,
                                            reschedule_date=datetime.utcnow() + timedelta(days=2))

    async def asyncTearDown(self):
        await self.client.drop_database(self.db.name)
        self.client.close()

    async def test_create_request_retries_keep_one_record_and_reject_changed_payload(self):
        patient_id, creator_id = str(ObjectId()), str(ObjectId())
        request = FollowUpRecordCreate(patient_id=patient_id, provider_id=creator_id, created_by=creator_id,
            follow_up_type="phone", scheduled_date=datetime.utcnow() + timedelta(days=1),
            description="复诊随访", request_id="visit_retry_001")
        results = await asyncio.gather(*(self.service.create_followup_record(request) for _ in range(8)))
        self.assertEqual(len({item.id for item in results}), 1)
        self.assertEqual(await self.db.followup_records.count_documents({"patient_id": patient_id}), 1)
        # A new service instance models a process restart after the receipt was lost.
        replay = await FollowupService(self.db).create_followup_record(request.model_copy())
        self.assertEqual(replay.id, results[0].id)
        offset = timezone(timedelta(hours=8))
        equivalent = request.model_copy(update={"scheduled_date": request.scheduled_date.replace(tzinfo=timezone.utc).astimezone(offset)})
        self.assertEqual((await self.service.create_followup_record(equivalent)).id, replay.id)
        self.assertLess(abs((datetime.now(timezone.utc) - ObjectId(replay.id).generation_time).total_seconds()), 30)
        with self.assertRaises(AppBaseException) as conflict:
            await self.service.create_followup_record(request.model_copy(update={"description": "更改内容"}))
        self.assertEqual((conflict.exception.status_code, conflict.exception.error_code),
                         (409, "FOLLOWUP_CREATE_REQUEST_CONFLICT"))
        other = await self.service.create_followup_record(request.model_copy(update={"request_id": "visit_retry_002"}))
        self.assertNotEqual(other.id, replay.id)
        self.assertEqual(await self.db.followup_records.count_documents({"patient_id": patient_id}), 2)
        ledger = await self.db.followup_create_requests.find_one({"request_id": request.request_id})
        await self.db.followup_create_requests.update_one({"_id": ledger["_id"]},
            {"$set": {"followup_id": ObjectId(other.id)}})
        with self.assertRaises(AppBaseException) as mismatched:
            await self.service.create_followup_record(request)
        self.assertEqual(mismatched.exception.error_code, "FOLLOWUP_CREATE_RECORD_CONFLICT")
        await self.db.followup_create_requests.update_one({"_id": ledger["_id"]},
            {"$set": {"followup_id": ObjectId(replay.id)}})
        await self.db.followup_records.delete_one({"_id": ObjectId(replay.id)})
        with self.assertRaises(AppBaseException) as removed:
            await self.service.create_followup_record(request)
        self.assertEqual(removed.exception.error_code, "FOLLOWUP_CREATE_RECORD_UNAVAILABLE")
        self.assertEqual(await self.db.followup_records.count_documents({"patient_id": patient_id}), 1)

    async def test_create_failure_after_reservation_rolls_back_ledger_and_allows_retry(self):
        patient_id, creator_id = str(ObjectId()), str(ObjectId())
        request = FollowUpRecordCreate(patient_id=patient_id, provider_id=creator_id, created_by=creator_id,
            follow_up_type="phone", scheduled_date=datetime.utcnow() + timedelta(days=1),
            description="失败后重试", request_id="rollback_retry_001")
        with patch.object(self.service.followup_records, "insert_one", new=AsyncMock(side_effect=RuntimeError("injected"))):
            with self.assertRaisesRegex(RuntimeError, "injected"):
                await self.service.create_followup_record(request)
        self.assertEqual(await self.db.followup_create_requests.count_documents({}), 0)
        self.assertEqual(await self.db.followup_records.count_documents({"patient_id": patient_id}), 0)
        created = await self.service.create_followup_record(request)
        self.assertIsNotNone(created.id)
        self.assertEqual(await self.db.followup_create_requests.count_documents({}), 1)

    async def test_create_direct_assignment_replays_once_and_rechecks_target_access(self):
        patient, creator, target = (ObjectId() for _ in range(3))
        await self.db.users.insert_many([
            {"_id": patient, "role": "patient", "is_active": True, "practitioners": [str(creator)],
             "health_managers": [str(target)]},
            {"_id": creator, "role": "doctor", "is_active": True},
            {"_id": target, "role": "health_manager", "is_active": True},
        ])
        request = FollowUpRecordCreate(patient_id=str(patient), provider_id=str(target), created_by=str(creator),
            follow_up_type="phone", scheduled_date=datetime.utcnow() + timedelta(days=1),
            description="共同随访", request_id="assigned_retry_001")
        results = await asyncio.gather(*(self.service.create_followup_record(request) for _ in range(4)))
        self.assertEqual(len({item.id for item in results}), 1)
        self.assertEqual(await self.db.followup_records.count_documents({"patient_id": str(patient)}), 1)
        self.assertEqual(await self.db.audit_logs.count_documents({"resource_id": results[0].id,
            "action": "followup_provider_assigned"}), 1)
        await self.db.users.update_one({"_id": target}, {"$set": {"is_active": False}})
        with self.assertRaises(AppBaseException) as denied:
            await self.service.create_followup_record(request)
        self.assertEqual(denied.exception.status_code, 403)

    async def test_create_http_retry_rechecks_access_across_aliases(self):
        from tests.test_followup_route_convergence import FollowupRouteConvergenceTests, _make_user
        patient, doctor = ObjectId(), ObjectId()
        await self.db.users.insert_many([
            {"_id": patient, "role": "patient", "is_active": True, "practitioners": [str(doctor)]},
            {"_id": doctor, "role": "doctor", "is_active": True},
        ])
        route = FollowupRouteConvergenceTests()
        await route.asyncSetUp()
        try:
            route.db = self.db
            route.user = _make_user("doctor", str(doctor))
            payload = {"patient_id": str(patient), "provider_id": str(doctor), "follow_up_type": "phone",
                "scheduled_date": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat(),
                "description": "接口重试", "request_id": "http_retry_001"}
            first = await route.client.post("/api/health-records/followups", json=payload)
            self.assertEqual(first.status_code, 200, first.text)
            replay = await route.client.post("/api/doctors/follow-ups", json=payload)
            self.assertEqual(replay.status_code, 201, replay.text)
            self.assertEqual(replay.json()["id"], first.json()["id"])
            conflict = await route.client.post("/api/health-records/followups", json={**payload, "description": "修改"})
            self.assertEqual(conflict.status_code, 409, conflict.text)
            self.assertEqual(await self.db.followup_records.count_documents({"patient_id": str(patient)}), 1)
            await self.db.users.update_one({"_id": patient}, {"$set": {"practitioners": []}})
            denied = await route.client.post("/api/health-records/followups", json=payload)
            self.assertEqual(denied.status_code, 403, denied.text)
        finally:
            await route.asyncTearDown()

    async def test_same_request_concurrent_and_sequential_retry_has_one_successor(self):
        responses = await asyncio.gather(*[
            self.service.cancel_followup(self.followup_id, self.request) for _ in range(8)])
        await self.service.cancel_followup(self.followup_id, self.request.model_copy())
        self.assertEqual(len({response.next_follow_up_id for response in responses}), 1)
        self.assertEqual(await self.db.followup_records.count_documents({}), 2)
        self.assertEqual(await self.db.medical_timelines.count_documents({}), 1)
        child = await self.db.followup_records.find_one({"previous_visit_id": self.followup_id})
        for key in ("provider_id", "template_id", "reminder_before", "reminder_settings", "form_binding", "questions"):
            self.assertEqual(child[key], self.doc[key])
        self.assertEqual(child["answers"], [])
        for key in ("effective_response", "review", "fill_task_ids", "completion_data"):
            self.assertNotIn(key, child)

    async def test_different_cancel_requests_compete_one_conflicts(self):
        other = self.request.model_copy(update={"cancel_reason": "other"})
        results = await asyncio.gather(
            self.service.cancel_followup(self.followup_id, self.request),
            self.service.cancel_followup(self.followup_id, other), return_exceptions=True)
        self.assertEqual(sum(isinstance(value, AppBaseException) and value.status_code == 409 for value in results), 1)
        self.assertEqual(await self.db.followup_records.count_documents({}), 2)

    async def test_failure_after_successor_insert_rolls_back_all_documents(self):
        before = await self.db.followup_records.find_one({"_id": self.doc["_id"]})
        original = self.service._create_successor
        async def fail_after_insert(*args, **kwargs):
            await original(*args, **kwargs)
            raise RuntimeError("injected before parent link")
        with patch.object(self.service, "_create_successor", side_effect=fail_after_insert):
            with self.assertRaises(RuntimeError):
                await self.service.cancel_followup(self.followup_id, self.request)
        self.assertEqual(await self.db.followup_records.find_one({"_id": self.doc["_id"]}), before)
        self.assertEqual(await self.db.followup_records.count_documents({}), 1)
        self.assertEqual(await self.db.medical_timelines.count_documents({}), 1)
        await self.service.cancel_followup(self.followup_id, self.request)
        self.assertEqual(await self.db.followup_records.count_documents({}), 2)

    async def test_complete_cancel_race_cannot_reopen_terminal_node(self):
        results = await asyncio.gather(
            self.service.cancel_followup(self.followup_id, self.request),
            self.service.complete_followup(self.followup_id, CompleteFollowUpRequest(expected_version=0)), return_exceptions=True)
        self.assertEqual(sum(isinstance(value, AppBaseException) and value.status_code == 409 for value in results), 1)
        terminal = await self.db.followup_records.find_one({"_id": self.doc["_id"]})
        # FU01 S5：手工录入只到 in_review（completed 只能由审阅通过置达）
        self.assertIn(terminal["status"], {"in_review", "canceled"})
        for operation in (
            self.service.update_followup_record(self.followup_id, FollowUpRecordUpdate(status="scheduled")),
            self.service.reschedule_followup(self.followup_id, RescheduleFollowUpRequest(new_date=datetime.utcnow(), reason="retry")),
        ):
            with self.assertRaises(AppBaseException):
                await operation

    async def test_reschedule_and_cancel_cannot_both_write_from_one_read_version(self):
        new_date = datetime.utcnow() + timedelta(days=3)
        results = await asyncio.gather(
            self.service.reschedule_followup(
                self.followup_id, RescheduleFollowUpRequest(new_date=new_date, reason="改期", expected_version=0)),
            self.service.cancel_followup(
                self.followup_id, CancelFollowUpRequest(cancel_reason="取消", expected_version=0)),
            return_exceptions=True,
        )
        self.assertEqual(sum(isinstance(value, AppBaseException) and value.status_code == 409 for value in results), 1)
        current = await self.db.followup_records.find_one({"_id": self.doc["_id"]})
        self.assertEqual(current["mutation_version"], 1)
        self.assertIn(current["status"], {"rescheduled", "canceled"})

    async def test_default_completion_time_does_not_break_request_retry(self):
        first = await self.service.complete_followup(self.followup_id, CompleteFollowUpRequest(expected_version=0))
        second = await self.service.complete_followup(self.followup_id, CompleteFollowUpRequest(expected_version=0))
        self.assertEqual(first.actual_date.replace(microsecond=first.actual_date.microsecond // 1000 * 1000), second.actual_date)
        self.assertEqual(await self.db.followup_records.count_documents({}), 1)

    async def test_missing_timeline_replica_is_not_recreated(self):
        await self.db.medical_timelines.delete_many({})
        await self.service.cancel_followup(self.followup_id, self.request)
        self.assertEqual(await self.db.medical_timelines.count_documents({}), 0)
        self.assertEqual(await self.db.followup_records.count_documents({}), 2)
        original = await self.db.followup_records.find_one({"_id": self.doc["_id"]})
        self.assertEqual(original["status"], "canceled")

    async def test_each_late_failure_rolls_back_parent_child_and_timelines(self):
        before = await self.db.followup_records.find_one({"_id": self.doc["_id"]})
        for method in ("_write_node", "_create_successor"):
            original = getattr(self.service, method)
            async def fail_after_write(*args, **kwargs):
                await original(*args, **kwargs)
                raise RuntimeError("injected after " + method)
            with self.subTest(method=method):
                with patch.object(self.service, method, side_effect=fail_after_write):
                    with self.assertRaises(RuntimeError):
                        await self.service.cancel_followup(self.followup_id, self.request)
                self.assertEqual(await self.db.followup_records.find_one({"_id": self.doc["_id"]}), before)
                self.assertEqual(await self.db.followup_records.count_documents({}), 1)
                self.assertEqual(await self.db.medical_timelines.count_documents({}), 1)

    # -------- FU01 S5/S6 事务：审阅、手工录入审计、复评（副本集真实并发/回滚） --------

    async def _seed_in_review(self):
        """把节点置为 in_review（模拟填报 confirm 后的待审阅状态）。"""
        task_id = ObjectId()
        link_id, binding_id = ObjectId(), ObjectId()
        reference = {"project_id": 1, "center_id": 2, "subject_id": 3,
                     "source": {"system": "form-platform-11344", "environment": "pilot"}}
        version = {"form_id": 4, "family_id": 4, "version": 1,
                   "version_state": "current", "definition_sha256": "a" * 64}
        review = {"verified_by": "test-reviewer", "verified_at": datetime.utcnow(),
                  "evidence_reference": "synthetic-reviewed-context", "source_origin": "https://source.example"}
        await self.db.external_patient_links.insert_one({"_id": link_id,
            "local_patient_id": self.doc["patient_id"], "status": "verified", "reference": reference,
            "references": [reference], **review})
        await self.db.external_form_bindings.insert_one({"_id": binding_id, "status": "active", "project_id": 1,
            "form_id": 4, "version": 1, "version_ref": version, "purpose": "followup", "source": reference["source"], **review})
        await self.db.integration_fill_tasks.insert_one({
            "_id": task_id, "status": "confirmed", "patient_id": self.doc["patient_id"],
            "followup_visit_id": self.followup_id,
            "remote_refs": {"project_id": 1, "center_id": 2, "subject_id": 3, "questionnaire_id": 4},
            "reviewed_context": {"patient_link_id": str(link_id), "form_binding_id": str(binding_id),
                                 "reference": reference, "version_ref": version, "purpose": "followup"},
            "confirmation": {"response_id": "resp-1", "remote_status": "submitted", "answers": []}})
        await self.db.followup_records.update_one(
            {"_id": self.doc["_id"]},
            {"$set": {"status": "in_review",
                      "effective_response": {"task_id": str(task_id), "response_id": "resp-1"}}})
        self.doc = await self.db.followup_records.find_one({"_id": self.doc["_id"]})

    async def test_handoff_preserves_alert_and_form_provenance_and_enables_only_new_owner_review(self):
        patient_id, sender_id = ObjectId(self.doc["patient_id"]), ObjectId(self.doc["created_by"])
        target_id, unassigned_id, retired_id, alert_id = (ObjectId() for _ in range(4))
        await self.db.users.insert_many([
            {"_id": patient_id, "role": "patient", "is_active": True,
             "practitioners": [str(sender_id)], "health_managers": [target_id, retired_id]},
            {"_id": sender_id, "role": "doctor", "is_active": True},
            {"_id": target_id, "role": "health_manager", "is_active": True, "name": "同患者医护"},
            {"_id": unassigned_id, "role": "health_manager", "is_active": True},
            {"_id": retired_id, "role": "health_manager", "is_active": False},
        ])
        await self.db.followup_records.update_one({"_id": self.doc["_id"]}, {"$set": {
            "provider_id": str(sender_id), "source_alert_id": str(alert_id),
        }})
        await self._seed_in_review()
        await self.db.integration_fill_tasks.update_one({"followup_visit_id": self.followup_id}, {"$set": {
            "confirmation.answers": [{"question_id": 1, "answer_text": "已保存回答"}],
        }})
        sender = SimpleNamespace(id=str(sender_id), role="doctor")
        recipient = SimpleNamespace(id=str(target_id), role="health_manager")
        choices = await self.service.handoff_candidates(self.followup_id, sender)
        self.assertEqual([row.id for row in choices], [recipient.id])
        with self.assertRaises(AppBaseException) as not_owner:
            await self.service.handoff_candidates(self.followup_id, recipient)
        self.assertEqual(not_owner.exception.status_code, 403)
        for invalid in (retired_id, unassigned_id):
            with self.assertRaises(AppBaseException) as invalid_target:
                await self.service.handoff_followup(self.followup_id, FollowUpHandoffRequest(
                    provider_id=str(invalid), reason="演练", expected_version=0), sender)
            self.assertEqual(invalid_target.exception.status_code, 403)

        request = FollowUpHandoffRequest(provider_id=recipient.id, reason="团队轮班", expected_version=0)
        pending_id, patient_self_id = ObjectId(), ObjectId()
        await self.db.integration_fill_tasks.insert_many([
            {"_id": pending_id, "followup_visit_id": self.followup_id, "patient_id": str(patient_id), "status": "waiting_fill"},
            {"_id": patient_self_id, "followup_visit_id": self.followup_id, "patient_id": str(patient_id),
             "status": "waiting_fill", "task_type": "patient_self"},
        ])
        with self.assertRaises(AppBaseException) as blocked:
            await self.service.handoff_followup(self.followup_id, request, sender)
        self.assertEqual(blocked.exception.error_code, "FOLLOWUP_HANDOFF_FILL_IN_PROGRESS")
        self.assertEqual(blocked.exception.details["task_id"], str(pending_id))
        await self.db.integration_fill_tasks.update_one({"_id": pending_id}, {"$set": {"status": "cancelled"}})
        results = await asyncio.gather(*(self.service.handoff_followup(self.followup_id, request, sender) for _ in range(3)))
        for result in results:
            self.assertEqual((result.provider_id, result.created_by, result.source_alert_id, result.mutation_version),
                             (recipient.id, sender.id, str(alert_id), 1))
            self.assertTrue(result.provider_handed_off)
            self.assertEqual(result.effective_response["response_id"], "resp-1")
        events = await self.db.audit_logs.find({"action": "followup_handoff"}).to_list(length=2)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["details"]["reason"], "团队轮班")
        self.assertEqual(events[0]["details"]["related_alert_id"], str(alert_id))
        self.assertEqual(await self.service.list_followups_for_provider(sender.id), [])
        self.assertEqual([item.id for item in await self.service.list_followups_for_provider(recipient.id)], [self.followup_id])

        with self.assertRaises(AppBaseException) as denied_evidence:
            await self.service.handoff_review_evidence(self.followup_id, sender)
        self.assertEqual(denied_evidence.exception.status_code, 403)
        evidence = await self.service.handoff_review_evidence(self.followup_id, recipient)
        self.assertEqual(evidence["confirmation"]["answers"], [{"question_id": 1, "answer_text": "已保存回答"}])
        review = ReviewFollowUpRequest(expected_version=1, decision=ReviewDecision.APPROVED)
        with self.assertRaises(AppBaseException) as denied_review:
            await self.service.review_followup(self.followup_id, review, reviewer_id=sender.id)
        self.assertEqual(denied_review.exception.error_code, "FOLLOWUP_REVIEW_FORBIDDEN")
        approved = await self.service.review_followup(self.followup_id, review,
            reviewer_id=recipient.id, reviewer_role=recipient.role)
        self.assertEqual(approved.status.value, "completed")
        self.assertEqual(approved.review["reviewer_id"], recipient.id)
        self.assertEqual(approved.source_alert_id, str(alert_id))

    async def test_create_and_re_evaluate_allow_only_verified_direct_assignment(self):
        patient_id, creator_id, target_id, unrelated_id, inactive_id = (ObjectId() for _ in range(5))
        await self.db.users.insert_many([
            {"_id": patient_id, "role": "patient", "is_active": True, "practitioners": [str(creator_id)],
             "health_managers": [str(target_id), str(inactive_id)]},
            {"_id": creator_id, "role": "doctor", "is_active": True},
            {"_id": target_id, "role": "health_manager", "is_active": True},
            {"_id": unrelated_id, "role": "health_manager", "is_active": True},
            {"_id": inactive_id, "role": "health_manager", "is_active": False},
        ])
        create = FollowUpRecordCreate(patient_id=str(patient_id), provider_id=str(target_id), created_by=str(creator_id),
            follow_up_type="phone", scheduled_date=datetime.utcnow(), description="跨角色协作")
        for invalid in (unrelated_id, inactive_id):
            with self.assertRaises(AppBaseException) as failure:
                await self.service.create_followup_record(create.model_copy(update={"provider_id": str(invalid)}))
            self.assertEqual(failure.exception.status_code, 403)
        assigned = await self.service.create_followup_record(create)
        self.assertTrue(assigned.provider_handed_off)
        self.assertEqual((assigned.provider_id, assigned.created_by), (str(target_id), str(creator_id)))
        self_created = await self.service.create_followup_record(create.model_copy(update={"provider_id": str(creator_id)}))
        await self.db.followup_records.update_one({"_id": ObjectId(self_created.id)}, {"$set": {"status": "completed"}})
        re_evaluate = ReEvaluateFollowUpRequest(scheduled_date=datetime.utcnow() + timedelta(days=1), provider_id=str(target_id))
        with self.assertRaises(AppBaseException) as failure:
            await self.service.re_evaluate_followup(self_created.id, re_evaluate.model_copy(update={"provider_id": str(unrelated_id)}),
                                                     operator_id=str(creator_id))
        self.assertEqual(failure.exception.status_code, 403)
        successor = await self.service.re_evaluate_followup(self_created.id, re_evaluate, operator_id=str(creator_id))
        self.assertEqual((successor.provider_id, successor.created_by), (str(target_id), str(creator_id)))
        self.assertTrue(successor.provider_handed_off)

    async def test_review_approval_and_cancel_race_one_conflicts(self):
        """in_review 节点上审阅通过与取消并发：一个 409，节点停在唯一终态。"""
        await self._seed_in_review()
        results = await asyncio.gather(
            self.service.review_followup(
                self.followup_id, ReviewFollowUpRequest(expected_version=0, decision=ReviewDecision.APPROVED),
                reviewer_id=self.doc["provider_id"], reviewer_role="doctor"),
            self.service.cancel_followup(self.followup_id, CancelFollowUpRequest(cancel_reason="x")),
            return_exceptions=True)
        self.assertEqual(sum(isinstance(v, AppBaseException) and v.status_code == 409 for v in results), 1)
        terminal = await self.db.followup_records.find_one({"_id": self.doc["_id"]})
        self.assertIn(terminal["status"], {"completed", "canceled"})
        # 审计与节点写入同事务：胜出方只留一条审计
        self.assertEqual(await self.db.audit_logs.count_documents({}), 1)

    async def test_review_failure_rolls_back_node_history_and_audit(self):
        """审阅写节点后注入失败：状态、review.history 与审计整体回滚。"""
        await self._seed_in_review()
        before = await self.db.followup_records.find_one({"_id": self.doc["_id"]})
        original = self.service._write_node
        async def fail_after_write(*args, **kwargs):
            await original(*args, **kwargs)
            raise RuntimeError("injected after review write")
        with patch.object(self.service, "_write_node", side_effect=fail_after_write):
            with self.assertRaises(RuntimeError):
                await self.service.review_followup(
                    self.followup_id, ReviewFollowUpRequest(expected_version=0, decision=ReviewDecision.APPROVED),
                    reviewer_id=self.doc["provider_id"], reviewer_role="doctor")
        self.assertEqual(
            await self.db.followup_records.find_one({"_id": self.doc["_id"]}), before)
        self.assertEqual(await self.db.audit_logs.count_documents({}), 0)
        # 失败后重试成功
        response = await self.service.review_followup(
            self.followup_id, ReviewFollowUpRequest(expected_version=0, decision=ReviewDecision.APPROVED),
            reviewer_id=self.doc["provider_id"], reviewer_role="doctor")
        self.assertEqual(response.status.value, "completed")
        self.assertEqual(await self.db.audit_logs.count_documents({}), 1)

    async def test_review_returned_clears_effective_response_atomically(self):
        await self._seed_in_review()
        response = await self.service.review_followup(
            self.followup_id, ReviewFollowUpRequest(expected_version=0, decision=ReviewDecision.RETURNED),
            reviewer_id=self.doc["provider_id"], reviewer_role="doctor")
        self.assertEqual(response.status.value, "awaiting_fill")
        node = await self.db.followup_records.find_one({"_id": self.doc["_id"]})
        self.assertIsNone(node.get("effective_response"))
        self.assertEqual(node["review"]["history"][0]["decision"], "returned")
        self.assertEqual(await self.db.audit_logs.count_documents({}), 1)

    async def test_re_evaluate_concurrent_and_retry_has_one_successor(self):
        """复评并发与重试：同一后继节点、原节点链接唯一、审计不重复。"""
        await self.db.followup_records.update_one(
            {"_id": self.doc["_id"]}, {"$set": {"status": "completed",
                "current_evidence": {"source": "manual_entry", "submission_id": "original"},
                "submission_history": [{"source": "manual_entry", "submission_id": "original",
                                        "snapshot": {"notes": "original evidence"}}]}})
        self.doc = await self.db.followup_records.find_one({"_id": self.doc["_id"]})
        request = ReEvaluateFollowUpRequest(
            scheduled_date=datetime.utcnow() + timedelta(days=14), reason="按计划复评")
        responses = await asyncio.gather(*[
            self.service.re_evaluate_followup(self.followup_id, request, operator_id="op")
            for _ in range(6)])
        retry = await self.service.re_evaluate_followup(self.followup_id, request.model_copy(), operator_id="op")
        self.assertEqual(len({response.id for response in responses}), 1)
        self.assertEqual(retry.id, responses[0].id)
        self.assertEqual(await self.db.followup_records.count_documents({}), 2)
        child = await self.db.followup_records.find_one({"previous_visit_id": self.followup_id})
        # 复评继承处方配置；答案/结果/审阅/任务引用从空状态开始；visit_code 不继承
        for key in ("provider_id", "template_id", "reminder_before", "form_binding", "questions"):
            self.assertEqual(child[key], self.doc[key])
        self.assertNotIn("visit_code", child)
        self.assertNotIn("effective_response", child)
        self.assertNotIn("review", child)
        self.assertNotIn("fill_task_ids", child)
        self.assertNotIn("current_evidence", child)
        self.assertNotIn("submission_history", child)
        parent = await self.db.followup_records.find_one({"_id": self.doc["_id"]})
        self.assertEqual(parent["next_visit_id"], str(child["_id"]))
        mutable_fields = {"updated_at", "mutation_version", "re_evaluate_operation",
                          "next_visit_id", "next_follow_up_id"}
        self.assertEqual({key: value for key, value in parent.items() if key not in mutable_fields},
                         {key: value for key, value in self.doc.items() if key not in mutable_fields})
        self.assertEqual(await self.db.audit_logs.count_documents({}), 1)

    async def test_re_evaluate_audit_failure_rolls_back_parent_child_and_evidence(self):
        await self.db.followup_records.update_one(
            {"_id": self.doc["_id"]}, {"$set": {"status": "completed",
                "current_evidence": {"source": "manual_entry", "submission_id": "original"},
                "submission_history": [{"snapshot": {"notes": "original evidence"}}]}})
        before = await self.db.followup_records.find_one({"_id": self.doc["_id"]})
        timeline_count = await self.db.medical_timelines.count_documents({})
        request = ReEvaluateFollowUpRequest(scheduled_date=datetime.utcnow() + timedelta(days=14))
        with patch.object(self.service, "_write_audit", side_effect=RuntimeError("synthetic audit failure")):
            with self.assertRaises(RuntimeError):
                await self.service.re_evaluate_followup(self.followup_id, request, operator_id="op")
        self.assertEqual(await self.db.followup_records.find_one({"_id": self.doc["_id"]}), before)
        self.assertEqual(await self.db.followup_records.count_documents({}), 1)
        self.assertEqual(await self.db.medical_timelines.count_documents({}), timeline_count)
        self.assertEqual(await self.db.audit_logs.count_documents({}), 0)
        child = await self.service.re_evaluate_followup(self.followup_id, request, operator_id="op")
        self.assertEqual(child.previous_visit_id, self.followup_id)
        self.assertIsNone(child.current_evidence)
        self.assertEqual(child.submission_history, [])

    async def test_re_evaluate_conflicting_requests_one_wins(self):
        """不同复评请求并发：一个 409，库里只有一个后继节点。"""
        await self.db.followup_records.update_one(
            {"_id": self.doc["_id"]}, {"$set": {"status": "completed"}})
        results = await asyncio.gather(
            self.service.re_evaluate_followup(
                self.followup_id,
                ReEvaluateFollowUpRequest(scheduled_date=datetime.utcnow() + timedelta(days=7)),
                operator_id="op"),
            self.service.re_evaluate_followup(
                self.followup_id,
                ReEvaluateFollowUpRequest(scheduled_date=datetime.utcnow() + timedelta(days=10),
                                          reason="other"),
                operator_id="op"),
            return_exceptions=True)
        self.assertEqual(sum(isinstance(v, AppBaseException) and v.status_code == 409 for v in results), 1)
        self.assertEqual(await self.db.followup_records.count_documents({}), 2)

    async def test_manual_entry_writes_audit_in_same_transaction(self):
        """手工录入（D-2）：节点转 in_review 与审计同事务落库。"""
        response = await self.service.complete_followup(
            self.followup_id, CompleteFollowUpRequest(expected_version=0, notes="电话录入"), operator_id="op")
        self.assertEqual(response.status.value, "in_review")
        node = await self.db.followup_records.find_one({"_id": self.doc["_id"]})
        self.assertEqual(node["completion_data"]["source"], "manual_entry")
        # 旧表单来源归档，当前证据只能是新手工录入。
        self.assertIsNone(node["effective_response"])
        self.assertEqual(node["current_evidence"]["source"], "manual_entry")
        self.assertEqual(node["submission_history"][0]["snapshot"]["effective_response"], {"response_id": "old"})
        audit = await self.db.audit_logs.find_one({})
        self.assertEqual(audit["action"], "followup_manual_entry")
        self.assertEqual(audit["resource_id"], self.followup_id)

    async def test_same_content_concurrent_retries_are_scoped_to_each_review_round(self):
        for version in (0, 2):
            entry = CompleteFollowUpRequest(expected_version=version, notes="same")
            submitted = await asyncio.gather(*[
                self.service.complete_followup(self.followup_id, entry, operator_id="op")
                for _ in range(6)])
            self.assertEqual({response.mutation_version for response in submitted}, {version + 1})
            review = ReviewFollowUpRequest(expected_version=version + 1,
                decision=ReviewDecision.RETURNED, comment="same")
            returned = await asyncio.gather(*[
                self.service.review_followup(self.followup_id, review,
                    reviewer_id=self.doc["provider_id"])
                for _ in range(6)])
            self.assertEqual({response.mutation_version for response in returned}, {version + 2})
            self.assertEqual({response.status.value for response in returned}, {"awaiting_fill"})
            with self.assertRaises(AppBaseException) as stale:
                await self.service.complete_followup(self.followup_id, entry)
            self.assertEqual(stale.exception.status_code, 409)
        node = await self.db.followup_records.find_one({"_id": self.doc["_id"]})
        self.assertEqual(len(node["review"]["history"]), 2)
        self.assertEqual(await self.db.audit_logs.count_documents({}), 4)

    async def test_concurrent_different_review_decisions_require_the_read_version(self):
        await self._seed_in_review()
        results = await asyncio.gather(*[
            self.service.review_followup(self.followup_id,
                ReviewFollowUpRequest(expected_version=0, decision=decision),
                reviewer_id=self.doc["provider_id"])
            for decision in (ReviewDecision.APPROVED, ReviewDecision.RETURNED)
        ], return_exceptions=True)
        self.assertEqual(sum(isinstance(item, AppBaseException) and item.status_code == 409
                             for item in results), 1)
        node = await self.db.followup_records.find_one({"_id": self.doc["_id"]})
        self.assertEqual(node["mutation_version"], 1)
        self.assertEqual(len(node["review"]["history"]), 1)
        self.assertEqual(await self.db.audit_logs.count_documents({}), 1)

    async def test_edit_and_review_race_never_approves_unseen_content(self):
        await self._seed_in_review()
        results = await asyncio.gather(
            self.service.update_followup_record(self.followup_id,
                FollowUpRecordUpdate(description="new contents")),
            self.service.review_followup(self.followup_id,
                ReviewFollowUpRequest(expected_version=0, decision=ReviewDecision.APPROVED),
                reviewer_id=self.doc["provider_id"]), return_exceptions=True)
        node = await self.db.followup_records.find_one({"_id": self.doc["_id"]})
        if node["status"] == "completed":
            self.assertNotEqual(node.get("notes"), "new contents")
            self.assertIsInstance(results[0], AppBaseException)
        else:
            self.assertEqual(node["notes"], "new contents")
            self.assertIsInstance(results[1], AppBaseException)
        self.assertEqual(node["mutation_version"], 1)


@unittest.skipUnless(STANDALONE_URI, "set REHAB_TEST_STANDALONE_URI to an isolated local standalone")
class FollowupStandaloneRejectionTests(unittest.IsolatedAsyncioTestCase):
    async def test_transaction_required_without_any_partial_write(self):
        if not STANDALONE_URI.startswith(("mongodb://127.0.0.1:", "mongodb://localhost:")):
            self.fail("test URI must use a local explicit port")
        client = AsyncIOMotorClient(STANDALONE_URI, serverSelectionTimeoutMS=3000)
        db = client["rehab_txn_" + uuid4().hex]
        try:
            record = FollowUpRecord(patient_id=str(ObjectId()), created_by=str(ObjectId()),
                                    scheduled_date=datetime.utcnow())
            await db.followup_records.insert_one(record.to_mongo())
            before = await db.followup_records.find_one({})
            service = FollowupService(db)
            with self.assertRaises(AppBaseException) as error:
                await service.cancel_followup(record._id, CancelFollowUpRequest(
                    cancel_reason="test", reschedule_date=datetime.utcnow() + timedelta(days=1)))
            self.assertEqual(error.exception.status_code, 503)
            self.assertEqual(error.exception.error_code, "FOLLOWUP_TRANSACTION_UNAVAILABLE")
            self.assertEqual(await db.followup_records.find_one({}), before)
            self.assertEqual(await db.followup_records.count_documents({}), 1)
            self.assertEqual(await db.medical_timelines.count_documents({}), 0)
        finally:
            await client.drop_database(db.name)
            client.close()
