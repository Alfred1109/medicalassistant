"""Unit and async integration tests for pose analysis engine, service, and router."""
from __future__ import annotations

import tempfile
import unittest
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import cv2
import numpy as np
from bson import ObjectId
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from httpx import ASGITransport, AsyncClient

from app.api.routers.rehab_feedback_router import get_current_active_user, get_database, router
from app.core.exceptions import AppBaseException
from app.services.pose_analysis_engine import (
    LM_LEFT_ANKLE,
    LM_LEFT_ELBOW,
    LM_LEFT_HIP,
    LM_LEFT_KNEE,
    LM_LEFT_SHOULDER,
    LM_LEFT_WRIST,
    LM_RIGHT_ANKLE,
    LM_RIGHT_HIP,
    LM_RIGHT_KNEE,
    LM_RIGHT_SHOULDER,
    analyze_video_file,
    paired_angle_gaps,
    assess_video_quality,
    build_reference_profile,
    calculate_angle_2d,
    evaluate_pose_against_reference,
    evaluate_pose_from_metrics,
    extract_frame_angles,
    summarize_joint_rom,
)
from app.services.pose_analysis_service import PoseAnalysisService, wait_for_pose_task


def _lm(x: float, y: float, visibility: float = 0.99):
    return SimpleNamespace(x=x, y=y, z=0.0, visibility=visibility)


def _blank_landmarks():
    return [_lm(0.5, 0.5, 0.0) for _ in range(33)]


class _FakeCursor:
    def __init__(self, docs):
        self._docs = docs

    async def to_list(self, length=None):
        return deepcopy(self._docs[:length] if length is not None else self._docs)


class _FakeCollection:
    def __init__(self):
        self.docs = []

    async def create_index(self, *args, **kwargs):
        return "ok"

    def _matches(self, doc, filt):
        for k, v in filt.items():
            if isinstance(v, dict) and "$in" in v:
                if doc.get(k) not in v["$in"]:
                    return False
            elif doc.get(k) != v:
                return False
        return True

    async def find_one(self, filt, projection=None, session=None):
        for doc in self.docs:
            if self._matches(doc, filt):
                return deepcopy(doc)
        return None

    def find(self, filt, projection=None, session=None):
        return _FakeCursor([d for d in self.docs if self._matches(d, filt)])

    async def insert_one(self, doc, session=None):
        self.docs.append(deepcopy(doc))
        return SimpleNamespace(inserted_id=doc.get("_id"))

    async def insert_many(self, docs, session=None):
        for doc in docs:
            self.docs.append(deepcopy(doc))
        return SimpleNamespace(inserted_ids=[d.get("_id") for d in docs])

    async def update_one(self, filt, update, upsert=False, session=None):
        for idx, doc in enumerate(self.docs):
            if self._matches(doc, filt):
                if "$set" in update:
                    self.docs[idx] = {**doc, **deepcopy(update["$set"])}
                return SimpleNamespace(matched_count=1, modified_count=1)
        if upsert:
            new_doc = {**deepcopy(filt), **deepcopy(update.get("$setOnInsert", {})),
                       **deepcopy(update.get("$set", {}))}
            self.docs.append(new_doc)
            return SimpleNamespace(matched_count=0, modified_count=1)
        return SimpleNamespace(matched_count=0, modified_count=0)


class _FakeDB:
    def __init__(self):
        self._collections = {}

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        return self._collections.setdefault(name, _FakeCollection())

    def __getitem__(self, name):
        return getattr(self, name)


class PoseEngineUnitTests(unittest.TestCase):
    def test_calculate_angle_2d(self):
        self.assertEqual(calculate_angle_2d((0.0, 1.0), (0.0, 0.0), (1.0, 0.0)), 90.0)
        self.assertEqual(calculate_angle_2d((-1.0, 0.0), (0.0, 0.0), (1.0, 0.0)), 180.0)
        self.assertEqual(calculate_angle_2d((0.0, 0.0), (0.0, 0.0), (1.0, 0.0)), 0.0)

    def test_extract_frame_angles_and_visibility_filter(self):
        lms = _blank_landmarks()
        # Left arm raised 90 deg at shoulder (hip->shoulder->elbow), elbow bent 90 deg
        lms[LM_LEFT_HIP] = _lm(0.5, 0.6, 0.95)
        lms[LM_LEFT_SHOULDER] = _lm(0.5, 0.3, 0.95)
        lms[LM_LEFT_ELBOW] = _lm(0.7, 0.3, 0.95)
        lms[LM_LEFT_WRIST] = _lm(0.7, 0.1, 0.95)
        lms[LM_RIGHT_SHOULDER] = _lm(0.4, 0.3, 0.95)
        lms[LM_RIGHT_HIP] = _lm(0.4, 0.6, 0.95)

        angles = extract_frame_angles(lms, 640, 640)
        self.assertAlmostEqual(angles["left_shoulder"], 90.0, delta=0.5)
        self.assertAlmostEqual(angles["left_elbow"], 90.0, delta=0.5)
        self.assertIn("trunk_lean", angles)
        self.assertNotIn("left_knee", angles)

        # Low visibility should exclude the joint
        lms[LM_LEFT_WRIST] = _lm(0.7, 0.1, 0.2)
        angles_occluded = extract_frame_angles(lms, 640, 640)
        self.assertNotIn("left_elbow", angles_occluded)

    def test_summarize_joint_rom_and_rule_evaluation(self):
        records = [
            {"timestamp_sec": 0.0, "angles": {"right_shoulder": 25.0, "trunk_lean": 5.0}},
            {"timestamp_sec": 1.0, "angles": {"right_shoulder": 95.0, "trunk_lean": 8.0}},
            {"timestamp_sec": 2.0, "angles": {"right_shoulder": 135.0, "trunk_lean": 10.0}},
            {"timestamp_sec": 3.0, "angles": {"right_shoulder": 30.0, "trunk_lean": 6.0}},
        ]
        rom = summarize_joint_rom(records)
        self.assertEqual(rom["right_shoulder"]["min_deg"], 25.0)
        self.assertEqual(rom["right_shoulder"]["max_deg"], 135.0)
        self.assertEqual(rom["right_shoulder"]["range_deg"], 110.0)
        self.assertEqual(rom["right_shoulder"]["max_at_sec"], 2.0)

        quality = assess_video_quality(10, 8, 8, 8)
        self.assertTrue(quality["person_detected"])
        self.assertTrue(quality["full_body_visible"])

        ev = evaluate_pose_from_metrics(rom, quality, exercise_name="肩关节外展上举", body_part="肩部")
        self.assertEqual(ev["assessment"], "adequate")
        self.assertEqual(ev["rule_id"], "shoulder_elevation")
        self.assertGreaterEqual(ev["score"], 80)

    def test_squat_and_quality_gate_evaluations(self):
        quality_bad = assess_video_quality(10, 1, 1, 1)
        self.assertFalse(quality_bad["person_detected"])
        ev_bad = evaluate_pose_from_metrics({}, quality_bad, exercise_name="靠墙静蹲")
        self.assertEqual(ev_bad["assessment"], "unverified_quality")

        quality_ok = assess_video_quality(10, 9, 9, 9)
        rom_shallow = summarize_joint_rom([
            {"timestamp_sec": 0.0, "angles": {"left_knee": 175.0}},
            {"timestamp_sec": 1.0, "angles": {"left_knee": 152.0}},
        ])
        ev_shallow = evaluate_pose_from_metrics(rom_shallow, quality_ok, exercise_name="深蹲训练", body_part="下肢")
        self.assertEqual(ev_shallow["rule_id"], "knee_squat")
        self.assertEqual(ev_shallow["assessment"], "inadequate")

        rom_deep = summarize_joint_rom([
            {"timestamp_sec": 0.0, "angles": {"left_knee": 175.0}},
            {"timestamp_sec": 1.5, "angles": {"left_knee": 98.0}},
        ])
        ev_deep = evaluate_pose_from_metrics(rom_deep, quality_ok, exercise_name="深蹲训练", body_part="下肢")
        self.assertEqual(ev_deep["assessment"], "adequate")

    def test_cycle_count_rejects_noise_and_gaps(self):
        from app.services.pose_analysis_engine import motion_cycles
        track = [(v, i / 4) for i, v in enumerate([30, 70, 120, 70, 30, 70, 120, 70, 30])]
        self.assertEqual(motion_cycles(track), 2)
        self.assertIsNone(motion_cycles(track[:4] + track[6:]))
        self.assertIsNone(motion_cycles([(v / 10, t) for v, t in track]))

    def test_paired_angles_require_simultaneous_observations(self):
        records = [{"angles": {"left_knee": 40, "right_knee": right}} for right in (10, 40, 70)]
        records.append({"angles": {"left_knee": 180}})
        self.assertEqual(paired_angle_gaps(records), {"knee": {"samples": 3, "mean_abs_deg": 20}})
        self.assertEqual(paired_angle_gaps(records[1:]), {})

    def test_analyze_video_file_smoke_with_real_mp4(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            video_path = Path(tmpdir) / "smoke.mp4"
            fourcc = cv2.VideoWriter_fourcc(*"mp4v")
            writer = cv2.VideoWriter(str(video_path), fourcc, 10.0, (320, 240))
            self.assertTrue(writer.isOpened())
            for _ in range(12):
                frame = np.zeros((240, 320, 3), dtype=np.uint8)
                writer.write(frame)
            writer.release()

            from app.services.pose_preview import render_preview
            preview = render_preview(video_path, {"frame": 1, "points": {"11": [0.2, 0.2], "13": [0.4, 0.4]}})
            self.assertTrue(preview.startswith("data:image/jpeg;base64,"))
            result = analyze_video_file(video_path, exercise_name="肩部抬举")
            self.assertIn("video_meta", result)
            self.assertEqual(result["video_meta"]["engine"], "mediapipe_pose_2d")
            self.assertFalse(result["video_meta"]["sample_limit_reached"])
            limited = analyze_video_file(video_path, max_frames=2, sample_fps=5)
            self.assertTrue(limited["video_meta"]["sample_limit_reached"])
            self.assertEqual(limited["video_meta"]["last_sample_sec"], 0.2)
            self.assertNotIn("paired_angle_gaps", result["quality"])
            self.assertGreater(result["video_meta"]["sampled_frames"], 0)
            self.assertEqual(result["evaluation"]["assessment"], "unverified_quality")

    def test_build_reference_profile_and_compare(self):
        ref_rom = summarize_joint_rom([
            {"timestamp_sec": 0.0, "angles": {"right_shoulder": 20.0, "trunk_lean": 5.0}},
            {"timestamp_sec": 1.5, "angles": {"right_shoulder": 140.0, "trunk_lean": 8.0}},
        ])
        ref_profile = build_reference_profile({
            "quality": {"person_detected": True},
            "joint_rom": ref_rom,
            "video_meta": {"duration_sec": 3.0},
        })
        self.assertTrue(ref_profile["valid"])
        self.assertEqual(ref_profile["primary_joints"], ["right_shoulder"])

        quality_ok = assess_video_quality(10, 9, 9, 9)

        # >= 85% of 120 deg -> adequate
        pat_good = summarize_joint_rom([
            {"timestamp_sec": 0.0, "angles": {"right_shoulder": 25.0, "trunk_lean": 6.0}},
            {"timestamp_sec": 1.2, "angles": {"right_shoulder": 135.0, "trunk_lean": 9.0}},
        ])
        ev_good = evaluate_pose_from_metrics(pat_good, quality_ok, reference_profile=ref_profile)
        self.assertEqual(ev_good["rule_id"], "reference_video_rom")
        self.assertEqual(ev_good["assessment"], "adequate")

        # 60%-85% -> partial
        pat_partial = summarize_joint_rom([
            {"timestamp_sec": 0.0, "angles": {"right_shoulder": 20.0, "trunk_lean": 5.0}},
            {"timestamp_sec": 1.0, "angles": {"right_shoulder": 105.0, "trunk_lean": 28.0}},
        ])
        ev_partial = evaluate_pose_against_reference(pat_partial, quality_ok, ref_profile)
        self.assertIsNotNone(ev_partial)
        self.assertEqual(ev_partial["assessment"], "partial")
        self.assertTrue(any("躯干前倾" in line for line in ev_partial["key_findings"]))

        # < 60% -> inadequate
        pat_low = summarize_joint_rom([
            {"timestamp_sec": 0.0, "angles": {"right_shoulder": 20.0}},
            {"timestamp_sec": 1.0, "angles": {"right_shoulder": 65.0}},
        ])
        ev_low = evaluate_pose_from_metrics(pat_low, quality_ok, reference_profile=ref_profile)
        self.assertEqual(ev_low["assessment"], "inadequate")

        # Invalid reference falls back cleanly to keyword rule
        invalid_ref = build_reference_profile({"quality": {"person_detected": False}, "joint_rom": {}})
        self.assertFalse(invalid_ref["valid"])
        ev_fallback = evaluate_pose_from_metrics(
            pat_good, quality_ok, exercise_name="肩部抬举", reference_profile=invalid_ref
        )
        self.assertEqual(ev_fallback["rule_id"], "shoulder_elevation")


class PoseAsyncServiceAndRouterTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.db = _FakeDB()
        self.plan_id = str(ObjectId())
        self.patient_id = str(ObjectId())
        self.doctor_id = str(ObjectId())
        self.media_id = "a" * 32
        await self.db.rehab_plans.insert_one({
            "_id": ObjectId(self.plan_id),
            "patient_id": self.patient_id,
            "practitioner_id": self.doctor_id,
            "status": "active",
            "deleted": False,
        })
        await self.db.users.insert_many([
            {"_id": ObjectId(self.patient_id), "role": "patient", "is_active": True,
             "practitioners": [self.doctor_id], "health_managers": []},
            {"_id": ObjectId(self.doctor_id), "role": "doctor", "is_active": True},
        ])
        self.actor = SimpleNamespace(id=self.patient_id, role="patient", is_active=True)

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

    async def test_binding_and_completion_races_keep_evaluation_in_sync(self):
        for binding_wins in (True, False):
            with self.subTest(binding_wins=binding_wins):
                db = _FakeDB()
                service = PoseAnalysisService(db)
                coll = db.rehab_pose_analyses
                await coll.insert_one({"media_id": self.media_id, "plan_id": self.plan_id,
                    "patient_id": self.patient_id, "file_path": "/tmp/video.mp4", "status": "pending",
                    "attempt_id": "attempt-a", "exercise_name": "", "body_part": "",
                    "feedback_id": None, "prescription_item_id": None})
                result = {"video_meta": {}, "quality": {"ok": True}, "joint_rom": {"angle": 42},
                    "evaluation": {"context": "initial"}}
                original_update = coll.update_one
                injected = False
                bind_args = dict(media_ids=[self.media_id], feedback_id="feedback-a",
                    prescription_item_id="item-a", exercise_name="肩部动作", body_part="肩部", plan_id=self.plan_id)

                async def interleaved_update(filt, update, **kwargs):
                    nonlocal injected
                    is_completion = update.get("$set", {}).get("status") == "completed"
                    is_bind = update.get("$set", {}).get("feedback_id") == "feedback-a"
                    if not injected and ((binding_wins and is_completion) or (not binding_wins and is_bind)):
                        injected = True
                        if binding_wins:
                            self.assertTrue(await service.bind_feedback_context(**bind_args))
                        else:
                            await service.process_media_job(self.media_id)
                    return await original_update(filt, update, **kwargs)

                def evaluate(rom, quality, **kwargs):
                    self.assertEqual(rom, result["joint_rom"])
                    return {"context": kwargs["exercise_name"]}

                with patch.object(coll, "update_one", side_effect=interleaved_update), \
                     patch("app.services.pose_analysis_service.analyze_video_file", return_value=result) as decode, \
                     patch("app.services.pose_analysis_service.evaluate_pose_from_metrics", side_effect=evaluate):
                    if binding_wins:
                        await service.process_media_job(self.media_id)
                    else:
                        self.assertTrue(await service.bind_feedback_context(**bind_args))
                doc = await coll.find_one({"media_id": self.media_id})
                self.assertTrue(injected)
                self.assertEqual(decode.call_count, 1)
                self.assertEqual(doc["status"], "completed")
                self.assertEqual(doc["feedback_id"], "feedback-a")
                self.assertEqual(doc["evaluation"], {"context": "肩部动作"})

    async def test_binding_race_does_not_claim_replacement_attempt(self):
        service = PoseAnalysisService(self.db)
        coll = self.db.rehab_pose_analyses
        await coll.insert_one({"media_id": self.media_id, "plan_id": self.plan_id, "status": "processing",
            "attempt_id": "old", "feedback_id": None, "prescription_item_id": None})
        original_update = coll.update_one
        async def replace_attempt(filt, update, **kwargs):
            await original_update({"media_id": self.media_id}, {"$set": {"attempt_id": "new", "status": "pending"}})
            return await original_update(filt, update, **kwargs)
        with patch.object(coll, "update_one", side_effect=replace_attempt):
            bound = await service.bind_feedback_context(media_ids=[self.media_id], feedback_id="feedback-a",
                prescription_item_id="item-a", plan_id=self.plan_id)
        self.assertFalse(bound)
        row = await coll.find_one({"media_id": self.media_id})
        self.assertEqual(row["attempt_id"], "new")
        self.assertIsNone(row["feedback_id"])

    async def test_enqueue_complete_and_bind_context_reevaluates(self):
        fake_result = {
            "video_meta": {"duration_sec": 4.0, "fps": 25.0, "width": 640, "height": 480,
                           "sampled_frames": 16, "detected_frames": 15},
            "quality": {"person_detected": True, "full_body_visible": True, "detection_rate": 0.938,
                        "upper_body_rate": 0.938, "lower_body_rate": 0.938, "warnings": []},
            "joint_rom": {
                "right_shoulder": {"label": "右肩关节", "min_deg": 20.0, "max_deg": 136.0,
                                   "range_deg": 116.0, "mean_deg": 78.0, "min_at_sec": 0.2,
                                   "max_at_sec": 2.1, "samples": 15},
            },
            "evaluation": evaluate_pose_from_metrics(
                {"right_shoulder": {"label": "右肩关节", "min_deg": 20.0, "max_deg": 136.0,
                                    "range_deg": 116.0, "mean_deg": 78.0, "min_at_sec": 0.2,
                                    "max_at_sec": 2.1, "samples": 15}},
                {"person_detected": True, "full_body_visible": True, "warnings": []},
            ),
        }

        service = PoseAnalysisService(self.db)
        with patch("app.services.pose_analysis_service.analyze_video_file", return_value=fake_result):
            queued = await service.enqueue_media_analysis(
                media_id=self.media_id,
                plan_id=self.plan_id,
                patient_id=self.patient_id,
                file_path="/tmp/fake.mp4",
                content_type="video/mp4",
            )
            self.assertEqual(queued["status"], "pending")
            await wait_for_pose_task(self.media_id)

        done = await service.get_by_media_id(self.plan_id, self.media_id)
        self.assertIsNotNone(done)
        self.assertEqual(done["status"], "completed")
        self.assertEqual(done["evaluation"]["rule_id"], "general_mobility")

        # Binding exercise context re-evaluates without re-running video decoding
        feedback_id = str(ObjectId())
        await service.bind_feedback_context(
            media_ids=[self.media_id],
            feedback_id=feedback_id,
            prescription_item_id=str(ObjectId()),
            exercise_name="肩部外展上举",
            body_part="肩部",
        )
        rebound = await service.get_by_media_id(self.plan_id, self.media_id)
        self.assertEqual(rebound["feedback_id"], feedback_id)
        self.assertEqual(rebound["evaluation"]["rule_id"], "shoulder_elevation")
        self.assertEqual(rebound["evaluation"]["assessment"], "adequate")

    async def test_failed_analysis_records_error_gracefully(self):
        service = PoseAnalysisService(self.db)
        with patch("app.services.pose_analysis_service.analyze_video_file", side_effect=ValueError("corrupt mp4")):
            await service.enqueue_media_analysis(
                media_id=self.media_id,
                plan_id=self.plan_id,
                patient_id=self.patient_id,
                file_path="/tmp/corrupt.mp4",
                content_type="video/mp4",
            )
            await wait_for_pose_task(self.media_id)

        failed = await service.get_by_media_id(self.plan_id, self.media_id)
        self.assertEqual(failed["status"], "failed")
        self.assertIn("corrupt mp4", failed["error"])

    async def test_preview_is_private_and_scoped_to_patient(self):
        media = {"plan_id": self.plan_id, "patient_id": self.patient_id}
        await self.db.patient_feedback_media.insert_one({
            **media, "_id": self.media_id, "content_type": "video/mp4", "suffix": ".mp4",
            "bound_event_id": "patient-report:x",
        })
        await self.db.rehab_pose_analyses.insert_one({
            **media, "media_id": self.media_id, "status": "completed",
            "preview": {"frame": 0, "points": {"11": [0.2, 0.2], "13": [0.4, 0.4]}},
        })
        url = f"/api/rehabilitation/plans/{self.plan_id}/patient-feedback/media/{self.media_id}/pose-preview"
        with tempfile.TemporaryDirectory() as tmpdir, patch("app.services.rehab_feedback_service.MEDIA_DIR", Path(tmpdir)):
            path = Path(tmpdir) / f"{self.media_id}.mp4"
            writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), 10.0, (320, 240))
            writer.write(np.zeros((240, 320, 3), dtype=np.uint8))
            writer.release()
            own = await self.client.get(url)
            self.assertEqual(own.status_code, 200)
            self.assertEqual(own.headers["cache-control"], "no-store")
            self.assertTrue(own.json()["image"].startswith("data:image/jpeg;base64,"))
            self.actor = SimpleNamespace(id=str(ObjectId()), role="patient", is_active=True)
            other = await self.client.get(url)
            self.assertIn(other.status_code, (403, 404))
            self.assertNotIn("image", other.json())

    async def test_router_authorization_and_pose_endpoint(self):
        await self.db.patient_feedback_media.insert_one({
            "_id": self.media_id,
            "plan_id": self.plan_id,
            "patient_id": self.patient_id,
            "content_type": "video/mp4",
            "name": "train.mp4",
            "suffix": ".mp4",
            "size": 100,
            "bound_event_id": None,
            "created_at": datetime.now(timezone.utc),
        })
        await self.db.rehab_pose_analyses.insert_one({
            "media_id": self.media_id,
            "plan_id": self.plan_id,
            "patient_id": self.patient_id,
            "feedback_id": None,
            "prescription_item_id": None,
            "exercise_name": "肩部上举",
            "body_part": "肩部",
            "status": "completed",
            "video_meta": {"duration_sec": 3.0},
            "quality": {"person_detected": True},
            "joint_rom": {},
            "evaluation": {"assessment": "adequate", "score": 88},
            "error": None,
            "created_at": datetime.now(timezone.utc),
            "updated_at": datetime.now(timezone.utc),
            "completed_at": datetime.now(timezone.utc),
        })

        # Patient can read their own uploaded media pose analysis
        res = await self.client.get(f"/api/rehabilitation/plans/{self.plan_id}/patient-feedback/media/{self.media_id}/pose-analysis")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["evaluation"]["assessment"], "adequate")

        # Doctor cannot read unbound media
        self.actor = SimpleNamespace(id=self.doctor_id, role="doctor", is_active=True)
        res_doc_unbound = await self.client.get(
            f"/api/rehabilitation/plans/{self.plan_id}/patient-feedback/media/{self.media_id}/pose-analysis"
        )
        self.assertEqual(res_doc_unbound.status_code, 404)

        # Once bound to a feedback event, doctor can read it
        await self.db.patient_feedback_media.update_one(
            {"_id": self.media_id}, {"$set": {"bound_event_id": "patient-report:x"}}
        )
        res_doc_bound = await self.client.get(
            f"/api/rehabilitation/plans/{self.plan_id}/patient-feedback/media/{self.media_id}/pose-analysis"
        )
        self.assertEqual(res_doc_bound.status_code, 200)

        # Image attachments are rejected for pose analysis
        img_id = "b" * 32
        await self.db.patient_feedback_media.insert_one({
            "_id": img_id,
            "plan_id": self.plan_id,
            "patient_id": self.patient_id,
            "content_type": "image/jpeg",
            "name": "meal.jpg",
            "suffix": ".jpg",
            "size": 100,
            "bound_event_id": "patient-report:x",
            "created_at": datetime.now(timezone.utc),
        })
        res_img = await self.client.get(
            f"/api/rehabilitation/plans/{self.plan_id}/patient-feedback/media/{img_id}/pose-analysis"
        )
        self.assertEqual(res_img.status_code, 422)
        self.assertEqual(res_img.json()["code"], "REHAB_POSE_VIDEO_ONLY")

    async def test_bind_feedback_context_extracts_and_caches_reference_video(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            demo_name = "demo_shoulder.mp4"
            demo_file = Path(tmpdir) / demo_name
            demo_file.write_bytes(b"fake-demo")

            demo_analysis = {
                "video_meta": {"duration_sec": 3.0},
                "quality": {"person_detected": True, "full_body_visible": True, "warnings": []},
                "joint_rom": {
                    "right_shoulder": {
                        "label": "右肩关节", "min_deg": 20.0, "max_deg": 140.0,
                        "range_deg": 120.0, "mean_deg": 80.0, "min_at_sec": 0.1,
                        "max_at_sec": 1.5, "samples": 12,
                    }
                },
            }
            patient_analysis = {
                "video_meta": {"duration_sec": 3.0},
                "quality": {"person_detected": True, "full_body_visible": True, "warnings": []},
                "joint_rom": {
                    "right_shoulder": {
                        "label": "右肩关节", "min_deg": 22.0, "max_deg": 130.0,
                        "range_deg": 108.0, "mean_deg": 76.0, "min_at_sec": 0.2,
                        "max_at_sec": 1.4, "samples": 12,
                    }
                },
                "evaluation": evaluate_pose_from_metrics(
                    {"right_shoulder": {"label": "右肩关节", "min_deg": 22.0, "max_deg": 130.0,
                                        "range_deg": 108.0, "mean_deg": 76.0, "min_at_sec": 0.2,
                                        "max_at_sec": 1.4, "samples": 12}},
                    {"person_detected": True, "full_body_visible": True, "warnings": []},
                ),
            }

            def _fake_analyze(path, **kwargs):
                return demo_analysis if Path(path).name == demo_name else patient_analysis

            service = PoseAnalysisService(self.db)
            with patch("app.services.pose_analysis_service.EXERCISE_MEDIA_DIR", Path(tmpdir)), \
                 patch("app.services.pose_analysis_service.analyze_video_file", side_effect=_fake_analyze) as mocked:
                await service.enqueue_media_analysis(
                    media_id=self.media_id,
                    plan_id=self.plan_id,
                    patient_id=self.patient_id,
                    file_path="/tmp/patient.mp4",
                    content_type="video/mp4",
                )
                await wait_for_pose_task(self.media_id)

                await service.bind_feedback_context(
                    media_ids=[self.media_id],
                    feedback_id=str(ObjectId()),
                    prescription_item_id=str(ObjectId()),
                    exercise_name="自定义动作",
                    guidance_video_url=f"/api/rehabilitation/exercises/media/{demo_name}",
                )
                first = await service.get_by_media_id(self.plan_id, self.media_id)
                self.assertEqual(first["evaluation"]["rule_id"], "reference_video_rom")
                self.assertEqual(first["evaluation"]["assessment"], "adequate")
                self.assertEqual(mocked.call_count, 2)  # 1 patient + 1 demo

                # Second bind reuses cached reference without decoding demo again
                await service.bind_feedback_context(
                    media_ids=[self.media_id],
                    feedback_id=str(ObjectId()),
                    prescription_item_id=str(ObjectId()),
                    exercise_name="自定义动作",
                    guidance_video_url=f"/api/rehabilitation/exercises/media/{demo_name}",
                )
                self.assertEqual(mocked.call_count, 2)


def test_interrupted_pose_projection_does_not_mask_a_later_result():
    from app.services.pose_analysis_service import _project_analysis, _now_utc
    from datetime import timedelta
    row = dict(media_id="clip", plan_id="plan", patient_id="owner", status="processing",
               updated_at=_now_utc().replace(tzinfo=None))
    assert _project_analysis(row)["status"] == "processing"
    row["updated_at"] -= timedelta(minutes=16)
    assert _project_analysis(row)["status"] == "failed"
    assert row["status"] == "processing"
    row["status"] = "completed"
    assert _project_analysis(row)["status"] == "completed"
