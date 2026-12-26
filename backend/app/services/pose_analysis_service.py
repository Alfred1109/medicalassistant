"""Asynchronous background pose analysis service for patient rehabilitation videos."""
from __future__ import annotations

import asyncio
from contextlib import suppress
from datetime import datetime, timedelta, timezone
from uuid import uuid4
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

from app.core.logging import app_logger as logger
from app.services.pose_analysis_engine import (
    analyze_video_file,
    build_reference_profile,
    evaluate_pose_from_metrics,
)

COLLECTION = "rehab_pose_analyses"
REF_COLLECTION = "rehab_reference_poses"
EXERCISE_MEDIA_DIR = Path(__file__).resolve().parents[2] / "data" / "exercise-media"
_ACTIVE_TASKS: Dict[str, asyncio.Task] = {}


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _project_analysis(doc: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not doc:
        return None
    updated = doc.get("updated_at")
    if doc["status"] in {"pending", "processing"} and isinstance(updated, datetime):
        stamp = updated if updated.tzinfo else updated.replace(tzinfo=timezone.utc)
        if stamp < _now_utc() - timedelta(minutes=15):
            # Read-only timeout: a slow worker can still finish until explicitly retried.
            doc = {**doc, "status": "failed", "error": "分析超时或服务中断，请重新分析"}
    return {
        "media_id": doc["media_id"],
        "plan_id": doc["plan_id"],
        "patient_id": doc["patient_id"],
        "feedback_id": doc.get("feedback_id"),
        "prescription_item_id": doc.get("prescription_item_id"),
        "exercise_name": doc.get("exercise_name") or "",
        "body_part": doc.get("body_part") or "",
        "status": doc["status"],
        "has_preview": bool(doc.get("preview")) and doc["status"] == "completed",
        "video_meta": doc.get("video_meta"),
        "quality": doc.get("quality"),
        "joint_rom": doc.get("joint_rom"),
        "evaluation": doc.get("evaluation"),
        "error": doc.get("error"),
        "created_at": doc.get("created_at"),
        "updated_at": doc.get("updated_at"),
        "completed_at": doc.get("completed_at"),
    }


async def ensure_pose_analysis_indexes(db) -> None:
    coll = db[COLLECTION]
    await coll.create_index("media_id", unique=True, name="uniq_pose_media_id")
    await coll.create_index([("plan_id", 1), ("status", 1)], name="idx_pose_plan_status")
    await coll.create_index([("feedback_id", 1)], name="idx_pose_feedback_id")
    await db[REF_COLLECTION].create_index("media_key", unique=True, name="uniq_ref_media_key")


def resolve_local_guidance_video(
    guidance_video_url: str,
    exercise_media_dir: Optional[Path] = None,
) -> Optional[Tuple[str, Path]]:
    """Resolve a same-origin exercise-media video URL to a local file path."""
    if not guidance_video_url:
        return None
    raw_path = urlparse(guidance_video_url.strip()).path
    prefix = "/exercises/media/"
    idx = raw_path.find(prefix)
    if idx < 0:
        return None
    filename = raw_path[idx + len(prefix):]
    if not filename or "/" in filename or "\\" in filename or ".." in filename:
        return None
    base_dir = exercise_media_dir or EXERCISE_MEDIA_DIR
    candidate = base_dir / filename
    if not candidate.is_file():
        return None
    return f"exercise-media:{filename}", candidate


async def stop_pose_analysis_tasks() -> None:
    tasks = list(_ACTIVE_TASKS.values())
    _ACTIVE_TASKS.clear()
    for task in tasks:
        if not task.done():
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task


async def wait_for_pose_task(media_id: str, timeout: float = 30.0) -> None:
    task = _ACTIVE_TASKS.get(media_id)
    if task and not task.done():
        await asyncio.wait_for(asyncio.shield(task), timeout=timeout)


class PoseAnalysisService:
    def __init__(self, db):
        self.db = db
        self.coll = db[COLLECTION]
        self.ref_coll = db[REF_COLLECTION]

    async def get_or_extract_reference(
        self,
        guidance_video_url: str,
        *,
        exercise_media_dir: Optional[Path] = None,
    ) -> Optional[Dict[str, Any]]:
        resolved = resolve_local_guidance_video(guidance_video_url, exercise_media_dir=exercise_media_dir)
        if not resolved:
            return None
        media_key, file_path = resolved
        await ensure_pose_analysis_indexes(self.db)
        cached = await self.ref_coll.find_one({"media_key": media_key})
        if cached and cached.get("profile"):
            return cached["profile"]

        try:
            raw = await asyncio.to_thread(analyze_video_file, file_path)
            profile = build_reference_profile(raw)
        except Exception as exc:
            logger.warning("Reference skeleton extraction failed for %s: %s", media_key, exc)
            return None

        now = _now_utc()
        await self.ref_coll.update_one(
            {"media_key": media_key},
            {"$set": {
                "media_key": media_key,
                "guidance_video_url": guidance_video_url,
                "file_path": str(file_path),
                "profile": profile,
                "updated_at": now,
            }},
            upsert=True,
        )
        return profile

    async def enqueue_reference_extraction(self, filename: str, file_path: str) -> None:
        media_key = f"exercise-media:{filename}"
        await ensure_pose_analysis_indexes(self.db)
        existing = await self.ref_coll.find_one({"media_key": media_key})
        if existing and existing.get("profile"):
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return

        async def _runner():
            try:
                raw = await asyncio.to_thread(analyze_video_file, file_path)
                profile = build_reference_profile(raw)
                await self.ref_coll.update_one(
                    {"media_key": media_key},
                    {"$set": {
                        "media_key": media_key,
                        "guidance_video_url": f"/api/rehabilitation/exercises/media/{filename}",
                        "file_path": file_path,
                        "profile": profile,
                        "updated_at": _now_utc(),
                    }},
                    upsert=True,
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("Background reference extraction failed for %s: %s", media_key, exc)
            finally:
                current = _ACTIVE_TASKS.get(media_key)
                if current is asyncio.current_task():
                    _ACTIVE_TASKS.pop(media_key, None)

        if media_key not in _ACTIVE_TASKS or _ACTIVE_TASKS[media_key].done():
            _ACTIVE_TASKS[media_key] = loop.create_task(_runner(), name=f"pose-ref:{filename}")

    async def enqueue_media_analysis(
        self,
        *,
        media_id: str,
        plan_id: str,
        patient_id: str,
        file_path: str,
        content_type: str,
        exercise_name: str = "",
        body_part: str = "",
    ) -> Dict[str, Any]:
        await ensure_pose_analysis_indexes(self.db)
        now = _now_utc()
        existing = await self.coll.find_one({"media_id": media_id})
        if existing:
            if existing.get("plan_id") != plan_id or existing.get("patient_id") != patient_id:
                raise ValueError("Analysis media owner mismatch")
            return _project_analysis(existing)  # type: ignore[return-value]

        doc = {
            "media_id": media_id,
            "plan_id": plan_id,
            "patient_id": patient_id,
            "file_path": file_path,
            "content_type": content_type,
            "feedback_id": None,
            "prescription_item_id": None,
            "exercise_name": exercise_name,
            "body_part": body_part,
            "status": "pending",
            "attempt_id": uuid4().hex,
            "video_meta": None,
            "quality": None,
            "joint_rom": None,
            "evaluation": None,
            "error": None,
            "created_at": now,
            "updated_at": now,
            "completed_at": None,
        }
        # Two readers can both notice a missing job. Only its creator may schedule
        # it, and a later read must not erase a concurrent binding or a retry.
        inserted = await self.coll.update_one(
            {"media_id": media_id}, {"$setOnInsert": doc}, upsert=True)
        if inserted.matched_count:
            current = await self.coll.find_one({
                "media_id": media_id, "plan_id": plan_id, "patient_id": patient_id})
            if not current:
                raise ValueError("Analysis media owner mismatch")
            return _project_analysis(current)  # type: ignore[return-value]
        self._schedule_task(media_id)
        return _project_analysis(doc)  # type: ignore[return-value]

    async def reanalyze_media(
        self,
        *,
        media_id: str,
        plan_id: str,
        patient_id: str,
        file_path: str,
        content_type: str,
        exercise_name: Optional[str] = None,
        body_part: Optional[str] = None,
    ) -> Dict[str, Any]:
        await ensure_pose_analysis_indexes(self.db)
        now = _now_utc()
        existing = await self.coll.find_one({"media_id": media_id})
        resolved_name = exercise_name if exercise_name is not None else (existing or {}).get("exercise_name", "")
        resolved_part = body_part if body_part is not None else (existing or {}).get("body_part", "")
        update_fields: Dict[str, Any] = {
            "plan_id": plan_id,
            "patient_id": patient_id,
            "file_path": file_path,
            "content_type": content_type,
            "exercise_name": resolved_name,
            "body_part": resolved_part,
            "status": "pending",
            "attempt_id": uuid4().hex,
            "video_meta": None,
            "quality": None,
            "joint_rom": None,
            "evaluation": None,
            "preview": None,
            "error": None,
            "updated_at": now,
            "completed_at": None,
        }
        if not existing:
            update_fields.update({
                "media_id": media_id,
                "feedback_id": None,
                "prescription_item_id": None,
                "created_at": now,
            })
        await self.coll.update_one({"media_id": media_id}, {"$set": update_fields}, upsert=True)
        self._schedule_task(media_id, force=True)
        saved = await self.coll.find_one({"media_id": media_id})
        return _project_analysis(saved)  # type: ignore[return-value]

    async def bind_feedback_context(
        self,
        *,
        media_ids: List[str],
        feedback_id: str,
        prescription_item_id: str,
        exercise_name: str = "",
        body_part: str = "",
        guidance_video_url: str = "",
        plan_id: Optional[str] = None,
        patient_id: Optional[str] = None,
    ) -> bool:
        complete = True
        reference_profile = None
        reference_loaded = False
        for media_id in media_ids:
            query = {"media_id": media_id}
            if plan_id is not None:
                query["plan_id"] = plan_id
            if patient_id is not None:
                query["patient_id"] = patient_id
            doc = await self.coll.find_one(query)
            attempt_id = doc.get("attempt_id") if doc else None
            for _ in range(16):
                if not doc or doc.get("attempt_id") != attempt_id or doc.get("feedback_id") not in (None, feedback_id):
                    complete = False
                    break
                if doc.get("feedback_id") == feedback_id:
                    if doc.get("prescription_item_id") != prescription_item_id:
                        complete = False
                    break
                if guidance_video_url and not reference_loaded:
                    reference_profile = await self.get_or_extract_reference(guidance_video_url)
                    reference_loaded = True
                updates: Dict[str, Any] = {
                    "feedback_id": feedback_id,
                    "prescription_item_id": prescription_item_id,
                    "exercise_name": exercise_name,
                    "body_part": body_part,
                    "guidance_video_url": guidance_video_url,
                    "updated_at": _now_utc(),
                }
                if doc.get("status") == "completed" and doc.get("joint_rom") is not None and doc.get("quality") is not None:
                    updates["evaluation"] = evaluate_pose_from_metrics(
                        doc["joint_rom"], doc["quality"], exercise_name=exercise_name,
                        body_part=body_part, reference_profile=reference_profile,
                    )
                # Completion can win after the read. Retry against its metrics, but
                # never attach this feedback to a replacement attempt or owner.
                saved = await self.coll.update_one({**query, "feedback_id": doc.get("feedback_id"),
                    "prescription_item_id": doc.get("prescription_item_id"),
                    "attempt_id": attempt_id, "status": doc.get("status")}, {"$set": updates})
                if saved.matched_count:
                    break
                doc = await self.coll.find_one(query)
            else:
                complete = False
        return complete

    async def preview(self, plan_id, media_id, path):
        from app.services.pose_preview import render_preview
        doc = await self.coll.find_one({"plan_id": plan_id, "media_id": media_id, "status": "completed"})
        if doc and doc.get("preview"):
            return await asyncio.to_thread(render_preview, path, doc["preview"])
        return None

    async def get_by_media_id(self, plan_id: str, media_id: str) -> Optional[Dict[str, Any]]:
        doc = await self.coll.find_one({"plan_id": plan_id, "media_id": media_id})
        return _project_analysis(doc)

    async def list_by_media_ids(self, plan_id: str, media_ids: List[str]) -> List[Dict[str, Any]]:
        if not media_ids:
            return []
        cursor = self.coll.find({"plan_id": plan_id, "media_id": {"$in": media_ids}})
        docs = await cursor.to_list(length=len(media_ids))
        by_id = {doc["media_id"]: _project_analysis(doc) for doc in docs}
        return [by_id[mid] for mid in media_ids if by_id.get(mid) is not None]  # type: ignore[misc]

    def _schedule_task(self, media_id: str, *, force: bool = False) -> None:
        existing_task = _ACTIVE_TASKS.get(media_id)
        if existing_task and not existing_task.done():
            if not force:
                return
            existing_task.cancel()
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return

        async def _runner():
            try:
                await self.process_media_job(media_id)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # pragma: no cover - defensive guard
                logger.exception("Unexpected error in pose analysis task for %s: %s", media_id, exc)
            finally:
                current = _ACTIVE_TASKS.get(media_id)
                if current is asyncio.current_task():
                    _ACTIVE_TASKS.pop(media_id, None)

        _ACTIVE_TASKS[media_id] = loop.create_task(_runner(), name=f"pose-analysis:{media_id}")

    async def process_media_job(self, media_id: str) -> Optional[Dict[str, Any]]:
        doc = await self.coll.find_one({"media_id": media_id})
        if not doc:
            return None

        attempt = {"media_id": media_id, "attempt_id": doc.get("attempt_id")}
        claimed = await self.coll.update_one(
            {**attempt, "status": "pending"},
            {"$set": {"status": "processing", "updated_at": _now_utc()}},
        )
        if not claimed.matched_count:
            return _project_analysis(await self.coll.find_one({"media_id": media_id}))

        file_path = doc["file_path"]
        initial_name = doc.get("exercise_name") or ""
        initial_part = doc.get("body_part") or ""

        try:
            result = await asyncio.to_thread(
                analyze_video_file,
                file_path,
                exercise_name=initial_name,
                body_part=initial_part,
            )
            # A binding may arrive while reference extraction or evaluation runs.
            # Compare the exact context used for evaluation before publishing it.
            for _ in range(16):
                latest = await self.coll.find_one(attempt)
                if not latest or latest.get("status") != "processing":
                    break
                final_name = latest.get("exercise_name") or ""
                final_part = latest.get("body_part") or ""
                final_guidance_url = latest.get("guidance_video_url") or ""
                reference_profile = None
                if final_guidance_url:
                    reference_profile = await self.get_or_extract_reference(final_guidance_url)
                evaluation = result["evaluation"]
                if (final_name, final_part) != (initial_name, initial_part) or reference_profile is not None:
                    evaluation = evaluate_pose_from_metrics(
                        result["joint_rom"], result["quality"], exercise_name=final_name,
                        body_part=final_part, reference_profile=reference_profile,
                    )
                now = _now_utc()
                context = {key: latest.get(key) for key in (
                    "feedback_id", "prescription_item_id", "exercise_name", "body_part", "guidance_video_url")}
                saved = await self.coll.update_one(
                    {**attempt, "status": "processing", **context},
                    {"$set": {"status": "completed", "preview": result.get("preview"),
                        "video_meta": result["video_meta"], "quality": result["quality"],
                        "joint_rom": result["joint_rom"], "evaluation": evaluation, "error": None,
                        "updated_at": now, "completed_at": now}},
                )
                if saved.matched_count:
                    break
            else:
                raise RuntimeError("分析上下文持续变化，请重新分析")
        except asyncio.CancelledError:
            await self.coll.update_one({**attempt, "status": "processing"}, {"$set": {
                "status": "failed", "error": "分析中断，请重新分析", "updated_at": _now_utc()}})
            raise
        except Exception as exc:
            logger.warning("Pose analysis failed for media %s: %s", media_id, exc)
            await self.coll.update_one(
                {**attempt, "status": "processing"},
                {
                    "$set": {
                        "status": "failed",
                        "error": str(exc)[:300],
                        "updated_at": _now_utc(),
                    }
                },
            )

        updated = await self.coll.find_one({"media_id": media_id})
        return _project_analysis(updated)
