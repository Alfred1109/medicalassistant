"""One patient submits and revises intake after a scoped doctor review."""
import os
import unittest
from types import SimpleNamespace
from urllib.parse import urlsplit
from uuid import uuid4

from bson import ObjectId
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from httpx import ASGITransport, AsyncClient
from motor.motor_asyncio import AsyncIOMotorClient

from app.clinical import intake
from app.clinical.router import get_current_active_user, get_database, router
from app.core.exceptions import AppBaseException

URI = os.environ.get("REHAB_TEST_INTAKE_MONGO_URI")


@unittest.skipUnless(URI, "requires an isolated local Mongo test instance")
class PatientIntakeTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        if urlsplit(URI).hostname not in {"127.0.0.1", "localhost", "::1"}:
            raise RuntimeError("A local test database is required")
        self.mongo = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=3000)
        self.db = self.mongo["rehab_intake_test_" + uuid4().hex]
        self.patient = SimpleNamespace(id=str(ObjectId()), role="patient")
        self.other = SimpleNamespace(id=str(ObjectId()), role="patient")
        self.doctor = SimpleNamespace(id=str(ObjectId()), role="doctor")
        self.manager = SimpleNamespace(id=str(ObjectId()), role="health_manager")
        self.actor = self.patient
        await self.db.users.insert_many([
            {"_id": ObjectId(self.patient.id), "role": "patient", "name": "演示患者",
             "practitioners": [self.doctor.id], "health_managers": [self.manager.id]},
            {"_id": ObjectId(self.other.id), "role": "patient"},
            {"_id": ObjectId(self.doctor.id), "role": "doctor"},
            {"_id": ObjectId(self.manager.id), "role": "health_manager"},
        ])
        self.report_id = ObjectId()
        self.other_report = ObjectId()
        await self.db.clinical_reports.insert_many([
            {"_id": self.report_id, "patient_id": self.patient.id},
            {"_id": self.other_report, "patient_id": self.other.id},
        ])
        app = FastAPI()
        app.include_router(router, prefix="/api")
        app.dependency_overrides[get_database] = lambda: self.db
        app.dependency_overrides[get_current_active_user] = lambda: self.actor

        @app.exception_handler(AppBaseException)
        async def app_error(_request, error):
            return JSONResponse({"code": error.error_code}, status_code=error.status_code)

        self.client = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")
        self.path = f"/api/clinical/patients/{self.patient.id}/intake"
        self.proposal = {"expected_revision": 0, "kidney_type": "hemodialysis", "treatment": "患者自报",
                         "concerns": "记录自己的训练感受", "goal": "按计划反馈", "report_ids": [str(self.report_id)]}

    async def asyncTearDown(self):
        await self.client.aclose()
        await self.mongo.drop_database(self.db.name)
        self.mongo.close()

    async def test_self_report_clinician_return_revision_and_approval(self):
        before = await self.db.users.find_one({"_id": ObjectId(self.patient.id)})
        self.assertIsNone((await self.client.get(self.path)).json())
        mismatched = await self.client.post(self.path, json={**self.proposal, "report_ids": [str(self.other_report)]})
        self.assertEqual(mismatched.status_code, 422, mismatched.text)
        first = await self.client.post(self.path, json=self.proposal)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(first.json()["status"], "pending")
        self.assertEqual(first.json()["revision"], 1)
        self.assertEqual((await self.client.post(self.path + "/review", json={
            "expected_revision": 1, "decision": "approved", "note": "无权代审",
        })).status_code, 403)
        self.actor = self.other
        self.assertEqual((await self.client.get(self.path)).status_code, 403)
        self.actor = self.manager
        self.assertEqual((await self.client.get(self.path)).status_code, 200)
        self.assertEqual((await self.client.post(self.path + "/review", json={
            "expected_revision": 1, "decision": "approved", "note": "等待医生",
        })).status_code, 403)
        self.actor = self.doctor
        returned = await self.client.post(self.path + "/review", json={
            "expected_revision": 1, "decision": "returned", "note": "请补充当前关注的问题",
        })
        self.assertEqual(returned.status_code, 200, returned.text)
        self.assertEqual(returned.json()["revision"], 2)
        self.actor = self.patient
        self.assertEqual((await self.client.post(self.path, json=self.proposal)).status_code, 409)
        revised = await self.client.post(self.path, json={**self.proposal, "expected_revision": 2, "goal": "补充后的目标"})
        self.assertEqual(revised.status_code, 200, revised.text)
        self.assertEqual(revised.json()["history"][0]["proposal"]["goal"], "按计划反馈")
        self.assertEqual(revised.json()["history"][0]["review"]["decision"], "returned")
        self.actor = self.doctor
        self.assertEqual((await self.client.post(self.path + "/review", json={
            "expected_revision": 1, "decision": "approved", "note": "旧版本",
        })).status_code, 409)
        approved = await self.client.post(self.path + "/review", json={
            "expected_revision": 3, "decision": "approved", "note": "已核对患者填写内容",
        })
        self.assertEqual(approved.status_code, 200, approved.text)
        self.assertEqual(approved.json()["status"], "approved")
        self.assertEqual((await self.db[intake.COLLECTION].find_one({"_id": self.patient.id}))["review"]["reviewed_by"], self.doctor.id)
        self.assertEqual(await self.db.users.find_one({"_id": ObjectId(self.patient.id)}), before)
