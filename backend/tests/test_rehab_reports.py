"""Exercise report creation, review, privacy and PDF through the registered API."""
import asyncio
import os
from datetime import datetime
from types import SimpleNamespace
from urllib.parse import urlsplit
from uuid import uuid4

import pytest
from bson import ObjectId
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from httpx import ASGITransport, AsyncClient
from motor.motor_asyncio import AsyncIOMotorClient

from app.api.router_registry import register_routers
from app.core.auth import get_current_active_user
from app.core.exceptions import AppBaseException
from app.db.mongodb import get_database


URI = os.environ.get("REHAB_TEST_REPORT_MONGO_URI")


@pytest.mark.skipif(not URI, reason="requires disposable MongoDB replica set")
def test_report_draft_review_publish_and_patient_pdf():
    asyncio.run(_exercise_report_api())


async def _exercise_report_api():
    assert urlsplit(URI).hostname == "127.0.0.1"
    mongo = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=3000)
    assert (await mongo.admin.command("hello")).get("setName")
    db = mongo["rehab_report_test_" + uuid4().hex]
    try:
        roles = {"patient": "patient", "other": "patient", "doctor": "doctor",
                 "outside": "doctor", "manager": "health_manager", "admin": "admin"}
        accounts = {name: ObjectId() for name in roles}
        await db.users.insert_many([
            {"_id": account, "name": "测试患者", "role": roles[name], "is_active": True,
             **({"practitioners": [str(accounts["doctor"])],
                 "health_managers": [str(accounts["manager"])]} if name == "patient" else {})}
            for name, account in accounts.items()
        ])
        plan, publication = ObjectId(), ObjectId()
        patient = str(accounts["patient"])
        at = datetime(2024, 4, 15, 4)
        await db.rehab_plans.insert_one({"_id": plan, "patient_id": patient, "name": "康复计划",
                                        "published_version_id": str(publication), "status": "active"})
        await db.rehab_plan_versions.insert_one({
            "_id": publication, "plan_id": str(plan), "patient_id": patient,
            "status": "published", "workflow": "patient_publication", "published_at": at,
            "snapshot": {"name": "康复计划", "goal": "恢复日常活动", "description": "阶段目标", "start_date": at},
        })
        await db.followup_records.insert_one({"patient_id": patient, "status": "completed",
                                             "review": {"decision": "approved", "reviewed_at": at}})
        await db.integration_fill_tasks.insert_many([
            {"patient_id": patient, "status": "confirmed", "confirmed_at": at, "confirmation": {"response_id": 12}},
            {"patient_id": patient, "status": "confirmed", "confirmed_at": at, "confirmation": {"response_id": 13},
             "source_attention": {"response_id": 13}},
        ])
        await db.health_data.insert_many([
            {"patient_id": patient, "data_type": "vital_sign", "recorded_at": at,
             "data": {"type": "heart_rate", "value": 72, "unit": "bpm"}},
            {"patient_id": patient, "data_type": "vital_sign", "recorded_at": at,
             "data": {"type": "heart_rate", "value": 999, "unit": "bpm"},
             "metadata": {"simulated": True}},
        ])
        event = {"patient_id": patient, "plan_id": str(plan), "event_type": "patient_report",
                 "schema_version": 1, "performed_at": at, "clinical_review": {"status": "verified"}}
        await db.rehab_execution_events.insert_one(dict(event))
        await db.rehab_training_cycles.insert_one({"plan_id": str(plan), "status": "accepted",
                                                  "start_date": "2024-04-01", "end_date": "2024-04-20"})

        app = FastAPI()
        register_routers(app)

        @app.exception_handler(AppBaseException)
        async def handle_error(request, failure):
            return JSONResponse({"error": failure.error_code, "message": failure.message},
                                status_code=failure.status_code)

        def actor(request: Request):
            name = request.headers["x-test-role"]
            return SimpleNamespace(id=str(accounts[name]), role=roles[name])

        app.dependency_overrides[get_current_active_user] = actor
        app.dependency_overrides[get_database] = lambda: db
        root = "/api/rehabilitation/reports"
        period = {"plan_id": str(plan), "start_date": "2024-04-01", "end_date": "2024-04-30"}

        async with AsyncClient(transport=ASGITransport(app=app), base_url="https://test") as http:
            async def request(method, path, role, **kwargs):
                return await http.request(method, root + path, headers={"x-test-role": role}, **kwargs)

            assert (await request("GET", f"/patients/{patient}/plans", "manager")).json()["items"][0]["id"] == str(plan)
            assert (await request("POST", f"/patients/{patient}", "outside", json=period)).status_code == 403
            responses = await asyncio.gather(*[
                request("POST", f"/patients/{patient}", "manager", json=period) for _ in range(2)])
            assert all(item.status_code == 200 for item in responses), [item.text for item in responses]
            draft = responses[0].json()
            assert responses[1].json()["id"] == draft["id"]
            assert await db.rehab_progress_reports.count_documents({}) == 1
            assert draft["snapshot"]["questionnaire_count"] == 1
            assert draft["snapshot"]["measurements"][0]["value"] == "72"
            assert draft["snapshot"]["measurements"][0]["count"] == 1
            assert draft["snapshot"]["feedback_count"] == 1
            assert draft["snapshot"]["accepted_cycle_count"] == 1
            report = "/" + draft["id"]
            assert (await request("GET", "", "patient")).json()["items"] == []
            assert (await request("GET", report, "patient")).status_code == 404
            assert (await request("GET", report + "/pdf", "doctor")).status_code == 409

            notes = {"expected_revision": 1, "conclusion": "训练过程平稳", "next_steps": "按医护已发布安排继续"}
            assert (await request("POST", report + "/publish", "manager", json=notes)).status_code == 403
            saved = await request("PUT", report + "/draft", "manager", json=notes)
            assert saved.json()["revision"] == 2
            await db.rehab_execution_events.insert_one(dict(event))
            notes["expected_revision"] = 2
            rejected = await request("POST", report + "/publish", "doctor", json=notes)
            assert rejected.status_code == 409
            assert rejected.json()["error"] == "REHAB_REPORT_SOURCE_CHANGED"
            refreshed = await request("POST", f"/patients/{patient}", "doctor", json={**period, "refresh_revision": 2})
            assert refreshed.json()["snapshot"]["verified_feedback_count"] == 2
            assert refreshed.json()["conclusion"] == notes["conclusion"]
            notes["expected_revision"] = 3
            published = await request("POST", report + "/publish", "doctor", json=notes)
            assert published.status_code == 200, published.text
            assert (await request("POST", report + "/publish", "doctor", json=notes)).json() == published.json()
            assert (await request("PUT", report + "/draft", "manager", json=notes)).status_code == 409
            assert (await request("GET", report, "other")).status_code == 403
            assert (await request("GET", report + "/pdf", "other")).status_code == 403
            assert (await request("GET", report, "patient")).json()["status"] == "published"
            output = await request("GET", report + "/pdf", "patient")
            assert output.status_code == 200 and output.content.startswith(b"%PDF-")
            assert output.headers["cache-control"] == "no-store"
    finally:
        await mongo.drop_database(db.name)
        mongo.close()
