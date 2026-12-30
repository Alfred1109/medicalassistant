"""Portrait, education, reports and voice use stored records and do not invent results."""
import asyncio
import unittest
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from bson import ObjectId
from fastapi import HTTPException
from pymongo import ReturnDocument

from unittest.mock import AsyncMock, patch

from app.clinical.workspace import (
    acknowledge_material, add_course_media, add_finding, add_report, add_voice, assign_course, assign_material,
    complete_course_lesson, course_media_content, create_center_grant, create_course, create_indicator, create_material,
    evaluate_indicators, extract_measurements, guide_material, list_courses, list_materials, list_shares, plan_generation, portrait,
    recorded_plan_sources, request_share, retire_indicator, review_report, revoke_center_grant, scope_status, withdraw_share, write_transcript,
)
from app.core.patient_access import PatientAccessError
from app.integrations.forms.sync_runs import list_runs, load_failed_import, record_run, summarize_runs
from app.patients.legacy import LegacyPatientIdentityError


def _value_matches(actual, expected):
    if isinstance(expected, dict) and "$in" in expected:
        return actual in expected["$in"]
    if isinstance(expected, dict) and "$ne" in expected:
        return actual != expected["$ne"]
    return actual == expected


class Collection:
    def __init__(self):
        self.docs = []

    async def insert_one(self, document, **kwargs):
        self.docs.append(document)

    async def find_one(self, query, **kwargs):
        for doc in self.docs:
            if all(_value_matches(doc.get(key), value) for key, value in query.items()):
                return doc
        return None

    async def update_one(self, query, update, **kwargs):
        for doc in self.docs:
            if all(_value_matches(doc.get(key), value) for key, value in query.items()):
                doc.update(update.get("$set") or {})
                return SimpleNamespace(matched_count=1)
        return SimpleNamespace(matched_count=0)

    async def find_one_and_update(self, query, update, *, return_document):
        assert return_document == ReturnDocument.AFTER
        initial, addition = update[0]["$set"]["completed_lessons"]["$setUnion"]
        field_ref, default = initial["$ifNull"]
        for doc in self.docs:
            if all(_value_matches(doc.get(key), value) for key, value in query.items()):
                current = doc.get(field_ref[1:])
                completed = current if current is not None else default
                doc["completed_lessons"] = list(dict.fromkeys(completed + addition["$literal"]))
                return deepcopy(doc)
        return None

    def find(self, query, projection=None, **kwargs):
        rows = [doc for doc in self.docs if all(_value_matches(doc.get(key), value) for key, value in query.items())]
        return _Cursor(rows)


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, key, direction=1):
        fields = key if isinstance(key, list) else [(key, direction)]
        for field, order in reversed(fields):
            self.rows.sort(key=lambda doc: (doc.get(field) is not None, doc.get(field) or ""), reverse=order < 0)
        return self

    async def to_list(self, length=None):
        return list(self.rows if length is None else self.rows[:length])

    def __aiter__(self):
        self._index = 0
        return self

    async def __anext__(self):
        if self._index >= len(self.rows):
            raise StopAsyncIteration
        row = self.rows[self._index]
        self._index += 1
        return row


class TestSession:
    async def __aenter__(self):
        return self
    async def __aexit__(self, *args):
        return False
    async def with_transaction(self, callback, **kwargs):
        return await callback(self)


class TestClient:
    async def start_session(self):
        return TestSession()


class Database:
    def __init__(self):
        self.client = TestClient()
        self.users = Collection()
        self.followup_records = Collection()
        self.rehab_plans = Collection()
        self.education_materials = Collection()
        self.education_assignments = Collection()
        self.education_courses = Collection()
        self.education_course_assignments = Collection()
        self.education_media = Collection()
        self.clinical_reports = Collection()
        self.voice_notes = Collection()
        self.voice_events = Collection()
        self.share_requests = Collection()
        self.center_grants = Collection()
        self.health_data = Collection()
        self.integration_runs = Collection()
        self.clinical_indicator_rules = Collection()

    def __getitem__(self, name):
        collection = getattr(self, name, None)
        if collection is None:
            collection = Collection()
            setattr(self, name, collection)
        return collection


class ClinicalWorkspaceTests(unittest.IsolatedAsyncioTestCase):
    async def test_handoff_switches_review_action_without_hiding_patient_task(self):
        db = Database()
        patient, doctor = ObjectId(), ObjectId()
        actor = SimpleNamespace(id=doctor, role="doctor")
        db.users.docs.extend([{"_id": patient, "role": "patient", "name": "甲", "source_project_id": 7,
                              "practitioners": [str(doctor)]},
                             {"_id": doctor, "role": "doctor", "source_project_id": 7}])
        visit = {"_id": ObjectId(), "patient_id": str(patient), "status": "in_review",
                 "created_by": str(doctor), "provider_id": str(ObjectId())}
        db.followup_records.docs.append(visit)
        for handed_off, kind in [(False, "review"), (True, "review_details")]:
            visit["provider_assignment_verified"] = handed_off
            result = await portrait(db, actor, str(patient))
            self.assertEqual(result["patient_tasks"], {"review_count": 1, "next": {
                "kind": kind, "id": str(visit["_id"])}})

    async def test_staff_overview_uses_actual_creation_dates_and_no_demographic_defaults(self):
        db = Database()
        patient, doctor = ObjectId(), ObjectId()
        db.users.docs.extend([{"_id": patient, "role": "patient", "age": 58, "gender": "female",
                               "name": "甲", "practitioners": [str(doctor)]},
                              {"_id": doctor, "role": "doctor"}])
        created = datetime(2026, 11, 5, tzinfo=timezone.utc)
        db.followup_records.docs.append({"_id": ObjectId(), "patient_id": str(patient),
                                          "scheduled_date": datetime(2027, 1, 1), "created_at": created})
        db.rehab_plans.docs.append({"_id": ObjectId(), "patient_id": str(patient), "created_at": "unknown"})
        actor = SimpleNamespace(id=doctor, role="doctor")
        result = await portrait(db, actor, str(patient))
        self.assertEqual(result["patient"]["age"], 58)
        self.assertEqual(result["patient"]["gender"], "female")
        self.assertEqual(result["timeline"][0]["created_at"], created)
        self.assertNotIn("created_at", result["timeline"][1])
        db.users.docs[0].update(age=0, gender=None)
        result = await portrait(db, actor, str(patient))
        self.assertNotIn("age", result["patient"])
        self.assertNotIn("gender", result["patient"])
        own = await portrait(db, SimpleNamespace(id=patient, role="patient"), str(patient))
        self.assertNotIn("created_at", own["timeline"][0])

    async def test_portrait_keeps_missing_time_and_void_plans_visible(self):
        db = Database()
        patient_id = ObjectId()
        doctor_id = ObjectId()
        db.users.docs.append({"_id": patient_id, "role": "patient", "name": "甲", "source_project_id": 7,
                              "practitioners": [str(doctor_id)]})
        db.users.docs.append({"_id": doctor_id, "role": "doctor", "source_project_id": 7})
        db.followup_records.docs.append({"_id": ObjectId(), "patient_id": str(patient_id), "status": "completed",
                                         "scheduled_date": None, "actual_date": None})
        db.followup_records.docs.append({"_id": ObjectId(), "patient_id": str(patient_id), "status": "scheduled",
                                         "scheduled_date": datetime(2020, 1, 1, tzinfo=timezone.utc), "actual_date": None})
        db.followup_records.docs.append({"_id": ObjectId(), "patient_id": str(patient_id), "status": "canceled",
                                         "scheduled_date": datetime.now(timezone.utc), "actual_date": None})
        db.rehab_plans.docs.append({"_id": ObjectId(), "patient_id": str(patient_id), "status": "archived",
                                    "published_version_id": "old"})
        db.rehab_plans.docs.append({"_id": ObjectId(), "patient_id": str(patient_id), "status": "draft",
                                    "name": "新方案"})
        db.rehab_plans.docs.append({"_id": ObjectId(), "patient_id": str(patient_id), "status": "active",
                                    "name": "已删除", "deleted": True})
        result = await portrait(db, SimpleNamespace(id=doctor_id, role="doctor"), str(patient_id))
        self.assertEqual(result["plans"][1]["name"], "新方案")
        self.assertTrue(result["plans"][2]["void"])
        self.assertNotIn("name", result["plans"][2])
        self.assertEqual(result["followups"][0]["actual_time"], "missing")
        self.assertEqual(result["missing_followup_time"], 1)
        self.assertEqual(result["followups"][1]["display_state"], "overdue")
        self.assertEqual(result["patient_tasks"], {"review_count": 0, "next": {
            "kind": "attention", "id": result["followups"][1]["id"]}})
        self.assertEqual(result["overdue_followups"], 1)
        self.assertTrue(result["followups"][2]["void"])
        self.assertTrue(result["plans"][0]["void"])
        self.assertFalse(result["plans"][0]["published"])

    async def test_patient_reads_own_portrait_through_shared_self_resolution(self):
        """患者本人画像走共享 self 解析助手：显式请求本人 ID 可读取。"""
        db = Database()
        patient_id = ObjectId()
        db.users.docs.append({"_id": patient_id, "role": "patient", "name": "本人",
                              "practitioners": []})
        db.rehab_plans.docs.append({"_id": ObjectId(), "patient_id": str(patient_id), "name": "内部草稿",
                                    "status": "draft"})
        result = await portrait(db, SimpleNamespace(id=patient_id, role="patient"), str(patient_id))
        self.assertNotIn("name", result["plans"][0])
        self.assertEqual(result["patient"]["id"], str(patient_id))
        self.assertEqual(result["patient"]["name"], "本人")

    async def test_canonical_patient_self_reads_portrait_and_education_by_entity_id(self):
        from app.patients.repository import ACCOUNT_LINKS, PATIENTS, STATE, STATE_ID

        db = Database()
        account_id, document_id, material_id, assignment_id = (ObjectId() for _ in range(4))
        entity_id = str(ObjectId())
        db[STATE].docs.append({"_id": STATE_ID, "mode": "canonical", "schema_version": 1})
        db.users.docs.append({"_id": account_id, "role": "patient"})
        db[PATIENTS].docs.append({"_id": document_id, "patient_id": entity_id,
                                 "name": "独立患者实体", "status": "active"})
        db[ACCOUNT_LINKS].docs.append({
            "account_id": str(account_id), "account_document_id": account_id,
            "patient_id": entity_id, "status": "verified", "source": "explicit_binding", "schema_version": 1,
            "audit": [{"reviewer": "tester", "evidence_reference": "fixture", "operation": "explicit_binding",
                       "at": datetime.now(timezone.utc)}],
        })
        db.followup_records.docs.append({"_id": ObjectId(), "patient_id": entity_id, "status": "scheduled"})
        db.education_materials.docs.append({"_id": material_id, "title": "材料", "body": "内容", "author_id": "author"})
        db.education_assignments.docs.append({"_id": assignment_id, "patient_id": entity_id,
                                              "material_id": str(material_id), "status": "assigned"})
        actor = SimpleNamespace(id=account_id, role="patient")
        result = await portrait(db, actor, entity_id)
        self.assertEqual(result["patient"]["id"], entity_id)
        self.assertEqual(len(result["followups"]), 1)
        self.assertTrue((await scope_status(db, actor, entity_id))["clinical_access"])
        self.assertEqual((await list_materials(db, actor))[0]["assignment_id"], str(assignment_id))
        self.assertEqual((await acknowledge_material(db, actor, str(assignment_id), "已读"))["status"], "read")
        with self.assertRaises(PatientAccessError):
            await portrait(db, actor, str(account_id))

    async def test_patient_requesting_other_patient_is_rejected(self):
        """患者显式请求他人 ID：共享解析助手拒绝（403/PATIENT_NOT_ASSIGNED）。"""
        db = Database()
        db.users.docs.append({"_id": ObjectId(), "role": "patient", "name": "别人"})
        with self.assertRaises(PatientAccessError) as caught:
            await portrait(db, SimpleNamespace(id=ObjectId(), role="patient"),
                           str(db.users.docs[0]["_id"]))
        self.assertEqual(caught.exception.status_code, 403)
        self.assertEqual(caught.exception.error_code, "PATIENT_NOT_ASSIGNED")

    async def test_patient_self_identity_ambiguity_stays_503(self):
        """患者本人标识存在 ObjectId/字符串双文档：适配器歧义防护 503 透传，不降级。"""
        db = Database()
        patient_id = ObjectId()
        db.users.docs.append({"_id": patient_id, "role": "patient", "name": "甲"})
        db.users.docs.append({"_id": str(patient_id), "role": "patient", "name": "乙"})
        with self.assertRaises(LegacyPatientIdentityError) as caught:
            await portrait(db, SimpleNamespace(id=patient_id, role="patient"), str(patient_id))
        self.assertEqual(caught.exception.error_code, "PATIENT_IDENTITY_AMBIGUOUS")

    async def test_different_source_project_is_rejected(self):
        db = Database()
        patient_id = ObjectId()
        doctor_id = ObjectId()
        db.users.docs.extend([
            {"_id": patient_id, "role": "patient", "source_project_id": 1, "practitioners": [str(doctor_id)]},
            {"_id": doctor_id, "role": "doctor", "source_project_id": 2},
        ])
        with self.assertRaises(HTTPException) as caught:
            await portrait(db, SimpleNamespace(id=doctor_id, role="doctor"), str(patient_id))
        self.assertEqual(caught.exception.detail["code"], "DIFFERENT_PROJECT")

    async def test_mini_therapist_reads_only_own_catalog_without_patient_context(self):
        from fastapi import Response
        from app.clinical.router import education, download_course_media

        db = Database()
        request = SimpleNamespace(state=SimpleNamespace(identity_transport="mini_bearer"))
        therapist = SimpleNamespace(id=ObjectId(), role="health_manager")
        colleague = SimpleNamespace(id=ObjectId(), role="health_manager")
        for author in (therapist, colleague):
            await create_material(db, author, "材料", "正文")
            await create_course(db, author, "课程", "", [{"title": "课时"}])
        response = Response()
        catalog = await education(request, response, actor=therapist, db=db)
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        for key in ("materials", "courses"):
            self.assertEqual([row["author_id"] for row in catalog[key]], [str(therapist.id)])
        for actor, patient_id in ((therapist, str(ObjectId())), (therapist, ""),
                                  (SimpleNamespace(role="admin"), None), (SimpleNamespace(role="doctor"), None)):
            with self.assertRaises(HTTPException) as error:
                await education(request, Response(), patient_id, actor, db)
            self.assertEqual(error.exception.status_code, 403)
        with self.assertRaises(HTTPException) as error:
            await download_course_media(str(ObjectId()), request, therapist, db)
        self.assertEqual(error.exception.status_code, 403)

    async def test_education_feedback_and_unparsed_report_and_voice(self):
        db = Database()
        patient_id = ObjectId()
        doctor_id = ObjectId()
        db.users.docs.extend([
            {"_id": patient_id, "role": "patient", "practitioners": [str(doctor_id)]},
            {"_id": doctor_id, "role": "doctor"},
        ])
        doctor = SimpleNamespace(id=doctor_id, role="doctor")
        patient = SimpleNamespace(id=patient_id, role="patient")
        material = await create_material(db, doctor, "今日步行说明", "按已发布方案中的步行时间执行。")
        assignment = await assign_material(db, doctor, material["id"], str(patient_id))
        read = await acknowledge_material(db, patient, assignment["id"], "已阅读")
        guidance = await guide_material(db, doctor, assignment["id"], "按原文执行，不要自行加量。")
        self.assertEqual(read["status"], "read")
        course = await create_course(db, doctor, "步行课程", "分两节完成", [
            {"title": "热身", "body": "先活动踝关节。"},
            {"title": "步行", "body": ""},
        ])
        image = await add_course_media(db, doctor, course["id"], course["lessons"][0]["id"],
                                       filename="ankle.jpg", content_type="image/jpeg", content=b"jpeg-bytes")
        video = await add_course_media(db, doctor, course["id"], course["lessons"][1]["id"],
                                       filename="walk.mp4", content_type="", content=b"mp4-bytes")
        assigned = await assign_course(db, doctor, course["id"], str(patient_id))
        started = await complete_course_lesson(db, patient, assigned["id"], course["lessons"][0]["id"])
        self.assertEqual(started["status"], "in_progress")
        self.assertEqual(started["completed_count"], 1)
        finished = await complete_course_lesson(db, patient, assigned["id"], course["lessons"][1]["id"])
        self.assertEqual(finished["status"], "completed")
        visible = await list_courses(db, patient)
        self.assertEqual(visible[0]["lessons"][0]["media"][0]["id"], image["id"])
        self.assertEqual(visible[0]["lessons"][1]["media"][0]["kind"], "video")
        owned = await course_media_content(db, patient, video["id"])
        self.assertEqual(owned["content"], b"mp4-bytes")
        with self.assertRaises(HTTPException) as hidden:
            await course_media_content(db, SimpleNamespace(id=ObjectId(), role="patient"), image["id"])
        self.assertEqual(hidden.exception.detail["code"], "MEDIA_NOT_FOUND")
        self.assertEqual(guidance["guidance"], "按原文执行，不要自行加量。")
        with self.assertRaises(HTTPException):
            await add_report(db, doctor, str(patient_id), filename="a.pdf", content_type="application/pdf",
                             content=b"%PDF", report_date="2026-11-10", stated_patient_id="other")
        report = await add_report(db, doctor, str(patient_id), filename="a.pdf", content_type="application/pdf",
                                  content=b"%PDF", report_date="2026-11-10", stated_patient_id=str(patient_id))
        self.assertEqual(report["parse_status"], "not_parsed")
        self.assertEqual(report["extracted_values"], [])
        reviewed = await review_report(db, doctor, report["id"], accepted=True, note="人工核对原件，未自动提取指标。", expected_version=0)

        async def report_state():
            result = await portrait(db, doctor, str(patient_id))
            return next(item["state"] for item in result["timeline"] if item["kind"] == "report")

        self.assertEqual(await report_state(), "reviewed")
        row = db.clinical_reports.docs[0]
        row["report_date"] = "2026-11-11"
        self.assertEqual(await report_state(), "needs_review")
        row["report_date"] = "2026-11-10"
        finding = await add_finding(db, doctor, report["id"], "收缩压", "120", "mmHg", expected_version=1)
        self.assertEqual(reviewed["review_status"], "reviewed")
        self.assertEqual(finding["parse_status"], "not_parsed")
        self.assertEqual(finding["findings"][0]["source"], "人工阅读原件")
        voice = await add_voice(db, patient, str(patient_id), content_type="audio/webm;codecs=opus", content=b"abc", consent=True)
        self.assertIsNone(voice["transcript"])
        self.assertEqual(voice["transcription_status"], "not_transcribed")

    async def test_parallel_lesson_completions_preserve_progress_and_retries(self):
        db = Database()
        doctor = SimpleNamespace(id=ObjectId(), role="doctor")
        patient = SimpleNamespace(id=ObjectId(), role="patient")
        db.users.docs.extend([
            {"_id": patient.id, "role": "patient", "practitioners": [str(doctor.id)]},
            {"_id": doctor.id, "role": "doctor"},
        ])
        course = await create_course(db, doctor, "康复课程", "", [{"title": "甲"}, {"title": "乙"}])
        assignment = await assign_course(db, doctor, course["id"], str(patient.id))
        lesson_ids = [lesson["id"] for lesson in course["lessons"]]
        assignments = db.education_course_assignments
        assignments.docs[0]["completed_lessons"] = None
        find_assignment = assignments.find_one
        ready = asyncio.Event()
        read_count = 0

        async def read_snapshot(query):
            nonlocal read_count
            snapshot = deepcopy(await find_assignment(query))
            read_count += 1
            if read_count == 2:
                ready.set()
            await asyncio.wait_for(ready.wait(), timeout=2)
            return snapshot

        with patch.object(assignments, "find_one", side_effect=read_snapshot):
            results = await asyncio.gather(*[
                complete_course_lesson(db, patient, assignment["id"], lesson_id)
                for lesson_id in lesson_ids
            ])
        self.assertEqual(sorted(result["completed_count"] for result in results), [1, 2])
        self.assertTrue(results[0]["lessons"][0]["done"])
        self.assertTrue(results[1]["lessons"][1]["done"])
        retry = await complete_course_lesson(db, patient, assignment["id"], lesson_ids[0])
        self.assertEqual(retry["status"], "completed")
        self.assertEqual(retry["completed_count"], 2)
        self.assertCountEqual(assignments.docs[0]["completed_lessons"], lesson_ids)
        assignments.docs[0].pop("completed_lessons")
        from_missing = await complete_course_lesson(db, patient, assignment["id"], lesson_ids[1])
        self.assertEqual(from_missing["completed_count"], 1)

    async def test_education_assignment_requires_a_clinical_role(self):
        db = Database()
        doctor = SimpleNamespace(id=ObjectId(), role="doctor")
        patient = SimpleNamespace(id=ObjectId(), role="patient")
        db.users.docs.extend([
            {"_id": patient.id, "role": "patient", "practitioners": [str(doctor.id)]},
            {"_id": doctor.id, "role": "doctor"},
        ])
        material = await create_material(db, doctor, "康复指导", "医护内容")
        course = await create_course(db, doctor, "康复课程", "", [{"title": "第一课"}])
        for assign, content in ((assign_material, material), (assign_course, course)):
            with self.assertRaises(HTTPException) as denied:
                await assign(db, patient, content["id"], str(patient.id))
            self.assertEqual(denied.exception.status_code, 403)
            self.assertEqual(denied.exception.detail["code"], "ROLE_NOT_ALLOWED")
            self.assertEqual((await assign(db, doctor, content["id"], str(patient.id)))["status"], "assigned")

    async def test_failed_import_can_be_selected_for_retry(self):
        db = Database()
        started = datetime.now(timezone.utc)
        failed = await record_run(db, kind="people_import", project_id=3, actor_id="admin", status="failed",
                                  started_at=started, error_code="SOURCE_ROSTER_TOO_LARGE")
        done = await record_run(db, kind="people_import", project_id=3, actor_id="admin", status="succeeded",
                                started_at=started, created=1, existing=0)
        self.assertEqual(len(await list_runs(db)), 2)
        summary = await summarize_runs(db)
        self.assertEqual(summary[0]["attempts"], 2)
        self.assertIsNotNone(summary[0]["last_failure"])
        self.assertEqual((await load_failed_import(db, failed["id"]))["project_id"], 3)
        with self.assertRaises(HTTPException):
            await load_failed_import(db, done["id"])

    async def test_cross_center_access_follows_an_explicit_grant(self):
        db = Database()
        patient_id = ObjectId()
        doctor_id = ObjectId()
        admin_id = ObjectId()
        db.users.docs.extend([
            {"_id": patient_id, "role": "patient", "source_project_id": 4, "source_center_id": 2,
             "practitioners": [str(doctor_id)]},
            {"_id": doctor_id, "role": "doctor", "source_project_id": 4, "source_center_id": 2},
            {"_id": admin_id, "role": "admin"},
        ])
        doctor = SimpleNamespace(id=doctor_id, role="doctor")
        admin = SimpleNamespace(id=admin_id, role="admin")
        await portrait(db, doctor, str(patient_id))
        db.users.docs[1]["source_center_id"] = 9
        with self.assertRaises(HTTPException) as denied:
            await portrait(db, doctor, str(patient_id))
        self.assertEqual(denied.exception.detail["code"], "CENTER_GRANT_REQUIRED")
        denied_scope = await scope_status(db, doctor, str(patient_id))
        self.assertFalse(denied_scope["clinical_access"])
        self.assertEqual(denied_scope["reason_code"], "CENTER_GRANT_REQUIRED")
        share_id = ObjectId()
        db.share_requests.docs.append({"_id": share_id, "patient_id": str(patient_id),
                                       "status": "source_approved", "target_project_id": 8, "reason": "会诊"})
        with self.assertRaises(HTTPException):
            await portrait(db, doctor, str(patient_id))
        grant = await create_center_grant(db, admin, str(share_id), 9, "会诊查看随访",
                                          datetime.now(timezone.utc) + timedelta(hours=1))
        db.center_grants.docs[0]["expires_at"] = datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(hours=1)
        self.assertTrue((await scope_status(db, doctor, str(patient_id)))["share_granted"])
        seen = await portrait(db, doctor, str(patient_id))
        self.assertEqual(seen["patient"]["source_center_id"], 2)
        db.center_grants.docs[0]["expires_at"] = datetime.now(timezone.utc) - timedelta(hours=1)
        self.assertFalse((await scope_status(db, doctor, str(patient_id)))["clinical_access"])
        self.assertEqual((await revoke_center_grant(db, admin, grant["id"]))["status"], "revoked")
        with self.assertRaises(HTTPException) as revoked:
            await portrait(db, doctor, str(patient_id))
        self.assertEqual(revoked.exception.detail["code"], "CENTER_GRANT_REQUIRED")
        self.assertFalse((await scope_status(db, doctor, str(patient_id)))["clinical_access"])

    async def test_plan_generation_writes_no_prescription(self):
        db = Database()
        patient_id = ObjectId()
        doctor_id = ObjectId()
        db.users.docs.extend([
            {"_id": patient_id, "role": "patient", "practitioners": [str(doctor_id)]},
            {"_id": doctor_id, "role": "doctor"},
        ])
        fact_id = ObjectId()
        db.health_data.docs.append({"_id": fact_id, "patient_id": str(patient_id),
                                    "data_type": "vital_sign", "deleted": False})
        result = await plan_generation(db, SimpleNamespace(id=doctor_id, role="doctor"), str(patient_id))
        self.assertFalse(result["publishable"])
        self.assertEqual(result["items"], [])
        self.assertEqual(result["code"], "CLINICAL_RULES_UNCONFIRMED")
        self.assertEqual(result["vital_fact_ids"], [str(fact_id)])
        self.assertEqual(db.rehab_plans.docs, [])

    async def test_share_request_does_not_grant_access(self):
        db = Database()
        patient_id = ObjectId()
        doctor_id = ObjectId()
        db.users.docs.extend([
            {"_id": patient_id, "role": "patient", "source_project_id": 4, "practitioners": [str(doctor_id)]},
            {"_id": doctor_id, "role": "doctor", "source_project_id": 4},
        ])
        doctor = SimpleNamespace(id=doctor_id, role="doctor")
        created = await request_share(db, doctor, str(patient_id), 9, "会诊需要看随访")
        self.assertFalse(created["access_granted"])
        self.assertEqual(created["status"], "pending_source_authorization")
        withdrawn = await withdraw_share(db, doctor, created["id"])
        self.assertEqual(withdrawn["status"], "withdrawn")
        self.assertFalse(withdrawn["access_granted"])

    async def test_share_access_follows_the_source_decision(self):
        db = Database()
        patient_id = ObjectId()
        doctor_id = ObjectId()
        db.users.docs.extend([
            {"_id": patient_id, "role": "patient", "source_project_id": 4, "source_center_id": 2,
             "source_subject_id": 8, "practitioners": [str(doctor_id)]},
            {"_id": doctor_id, "role": "doctor", "source_project_id": 4},
        ])
        doctor = SimpleNamespace(id=doctor_id, role="doctor")
        state = {"status": "pending"}

        async def contact(action, payload):
            if action == "create":
                self.assertEqual(payload["subject_id"], 8)
                self.assertNotIn("access_granted", payload)
                return {"id": 15, "status": "pending", "access_granted": False}
            if action == "read":
                return {"id": 15, "status": state["status"], "access_granted": state["status"] == "approved"}
            state["status"] = "withdrawn"
            return {"id": 15, "status": "withdrawn", "access_granted": False}

        with patch("app.clinical.workspace._form_platform_ready", return_value=True), \
                patch("app.clinical.workspace._contact_source", new=contact):
            created = await request_share(db, doctor, str(patient_id), 9, "会诊需要看随访")
            self.assertFalse(created["access_granted"])
            self.assertEqual(created["remote_share_id"], 15)
            state["status"] = "approved"
            listed = await list_shares(db, doctor, str(patient_id))
            self.assertEqual(listed[0]["status"], "source_approved")
            self.assertTrue(listed[0]["access_granted"])

    def test_measurements_come_only_from_written_numbers(self):
        found = extract_measurements("收缩压 120 mmHg\n第 1 页\n空腹血糖：5.6 mmol/L")
        self.assertEqual([(item["label"], item["value"], item["unit"]) for item in found],
                         [("收缩压", "120", "mmHg"), ("空腹血糖", "5.6", "mmol/L")])

    async def test_report_excerpt_keeps_measurements_unconfirmed(self):
        db, doctor, patient_id = self._pair()
        with patch("app.clinical.workspace._report_excerpt", new=AsyncMock(return_value=("收缩压 120 mmHg", "PDF文字层，待人工审核"))):
            report = await add_report(db, doctor, str(patient_id), filename="a.pdf", content_type="application/pdf",
                                      content=b"%PDF", report_date="2026-11-10", stated_patient_id=str(patient_id))
        self.assertEqual(report["parse_status"], "model_suggested")
        self.assertEqual(report["extracted_values"][0]["value"], "120")
        self.assertEqual(report["extracted_values"][0]["source"], "报告原文，待人工审核")

    async def test_browser_transcript_stays_unconfirmed_until_saved(self):
        db, doctor, patient_id = self._pair()
        patient = SimpleNamespace(id=patient_id, role="patient")
        voice = await add_voice(db, patient, str(patient_id), content_type="audio/webm", content=b"abc",
                                consent=True, browser_transcript="走路有点喘")
        self.assertEqual(voice["transcription_status"], "browser_suggested")
        self.assertEqual(voice["transcript"], "走路有点喘")
        legacy_id = ObjectId()
        db.voice_notes.docs.append({"_id": legacy_id, "patient_id": str(patient_id)})

        async def timeline_states():
            record = await portrait(db, doctor, str(patient_id))
            return {item["id"]: item["state"] for item in record["timeline"] if item["kind"] == "voice"}

        self.assertEqual(await timeline_states(), {voice["id"]: "browser_suggested", str(legacy_id): "not_transcribed"})
        updated = await write_transcript(db, doctor, voice["id"], "医护核对后的文字")
        self.assertEqual((await timeline_states())[voice["id"]], updated["transcription_status"])
        self.assertEqual(updated["transcription_status"], "manual")

    async def test_indicator_dictionary_compares_only_reviewed_findings(self):
        db, doctor, patient_id = self._pair()
        rule = await create_indicator(db, doctor, label="收缩压", source_label="收缩压", unit="mmHg",
                                     low=90, high=140, icf_code="b420")
        report = await add_report(db, doctor, str(patient_id), filename="a.pdf", content_type="application/pdf",
                                  content=b"%PDF", report_date="2026-11-10", stated_patient_id=str(patient_id))
        await add_finding(db, doctor, report["id"], "收缩压", "150", "mmHg", expected_version=0)
        await review_report(db, doctor, report["id"], accepted=True, note="已核对原件", expected_version=1)
        result = await evaluate_indicators(db, doctor, str(patient_id))
        self.assertEqual(result["indicators"][0]["state"], "outside")
        self.assertEqual(result["indicators"][0]["icf_code"], "b420")
        self.assertIsNone(result["indicators"][0].get("score"))
        self.assertIn("不计算 ICF 评分", result["message"])
        await retire_indicator(db, doctor, rule["id"])
        empty = await evaluate_indicators(db, doctor, str(patient_id))
        self.assertFalse(empty["configured"])

    async def test_indicator_preserves_latest_report_unit_and_excludes_incomparable_results(self):
        db, doctor, patient_id = self._pair()
        for label in ("A", "B"):
            await create_indicator(db, doctor, label=label, source_label=label, unit="mg/L",
                                   low=0, high=10, icf_code="")
        for date, unit in (("2026-11-20", "g/L"), ("2026-11-10", "mg/L")):
            report = await add_report(db, doctor, str(patient_id), filename="a.pdf", content_type="application/pdf",
                                      content=b"%PDF", report_date=date, stated_patient_id=str(patient_id))
            await add_finding(db, doctor, report["id"], "A", "4", unit, expected_version=0)
            await add_finding(db, doctor, report["id"], "B", "NaN", "mg/L", expected_version=1)
            await review_report(db, doctor, report["id"], accepted=True, note="已确认", expected_version=2)
        result = await evaluate_indicators(db, doctor, str(patient_id))
        a, b = result["indicators"]
        self.assertEqual((a["state"], a["source_unit"], a["unit"]), ("unit_mismatch", "g/L", "mg/L"))
        self.assertEqual(a["report_date"], "2026-11-20")
        self.assertEqual(a["source_report_id"], str(db.clinical_reports.docs[0]["_id"]))
        self.assertEqual(b["state"], "not_numeric")
        self.assertIsNone(result["within_bounds"])
        with self.assertRaises(HTTPException):
            await create_indicator(db, doctor, label="C", source_label="C", unit="",
                                   low=float("inf"), high=None, icf_code="")
        db.clinical_indicator_rules.docs[0]["low"] = float("nan")
        legacy = (await evaluate_indicators(db, doctor, str(patient_id)))["indicators"][0]
        self.assertEqual(legacy["state"], "invalid_bounds")
        self.assertIsNone(legacy["low"])

    async def test_recorded_plan_leaves_missing_topics_blank(self):
        db, doctor, patient_id = self._pair()
        db.users.docs[0]["medical_info"] = {"diagnosis": "慢性肾病"}
        db.users.docs[0]["lifestyle"] = {"exercise": "每日步行 20 分钟"}
        suggestion = await recorded_plan_sources(db, doctor, str(patient_id))
        self.assertFalse(suggestion["published"])
        self.assertEqual(suggestion["missing"], ["基因"])
        self.assertEqual(suggestion["items"], [{
            "intervention_type": "exercise", "name": "已记录的运动", "description": "每日步行 20 分钟",
            "source": "患者档案中已保存的文字"}])
        self.assertIn("慢性肾病", suggestion["description"])
        self.assertIn("每日步行 20 分钟", suggestion["description"])
        self.assertNotIn("基因记录", suggestion["description"])

    def _pair(self):
        db = Database()
        patient_id = ObjectId()
        doctor_id = ObjectId()
        db.users.docs.extend([
            {"_id": patient_id, "role": "patient", "name": "甲", "practitioners": [str(doctor_id)]},
            {"_id": doctor_id, "role": "doctor"},
        ])
        return db, SimpleNamespace(id=doctor_id, role="doctor"), patient_id


if __name__ == "__main__":
    unittest.main()
