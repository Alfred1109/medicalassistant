"""Patient report upload, self scope and the clinical review handoff."""
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from bson import ObjectId
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from httpx import ASGITransport, AsyncClient

from app.clinical.router import router, get_current_active_user, get_database
from app.core.exceptions import AppBaseException
from app.integrations.identity.access import mini_bearer_route
from tests.test_clinical_workspace import Database


class PatientClinicalReports(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.db = Database()
        self.patient = SimpleNamespace(id=str(ObjectId()), role="patient")
        self.other = SimpleNamespace(id=str(ObjectId()), role="patient")
        self.doctor = SimpleNamespace(id=str(ObjectId()), role="doctor")
        self.actor = self.patient
        self.db.users.docs.extend([
            {"_id": ObjectId(self.patient.id), "role": "patient", "practitioners": [self.doctor.id]},
            {"_id": ObjectId(self.other.id), "role": "patient"},
            {"_id": ObjectId(self.doctor.id), "role": "doctor"},
        ])
        app = FastAPI()
        app.include_router(router, prefix="/api")
        app.dependency_overrides[get_database] = lambda: self.db
        app.dependency_overrides[get_current_active_user] = lambda: self.actor

        @app.exception_handler(AppBaseException)
        async def app_error(_request, error):
            return JSONResponse({"code": error.error_code}, status_code=error.status_code)

        self.client = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")
        self.path = "/api/clinical/patient-reports"

    async def asyncTearDown(self):
        await self.client.aclose()

    async def upload(self, content=b"%PDF-1.4\nsynthetic", mime="application/octet-stream"):
        return await self.client.post(
            self.path + "?patient_id=" + self.other.id,
            data={"report_date": "2026-12-01", "stated_patient_id": self.other.id},
            files={"file": ("report.pdf", content, mime)},
        )

    async def test_submission_and_review_remain_bound_to_self(self):
        excerpt = AsyncMock(return_value=("检查摘要", "原文摘录，待人工审核"))
        with patch("app.clinical.workspace._report_excerpt", excerpt):
            submitted = await self.upload()
        self.assertEqual(submitted.status_code, 201, submitted.text)
        self.assertEqual(submitted.headers["cache-control"], "no-store")
        self.assertEqual(set(submitted.json()), {"id", "review_status"})
        self.assertEqual(submitted.json()["review_status"], "pending")
        observed = (await self.client.get(self.path)).json()["reports"][0]
        self.assertEqual(observed["patient_id"], self.patient.id)
        self.assertEqual(observed["content_type"], "application/pdf")
        self.assertEqual(observed["findings"], [])
        self.actor = self.other
        self.assertEqual((await self.client.get(self.path + "?patient_id=" + self.patient.id)).json(), {"reports": []})
        review_path = f"/api/clinical/reports/{observed['id']}/review"
        review = {"expected_version": 0, "accepted": True, "note": "已核对原件"}
        self.assertEqual((await self.client.post(review_path, json=review)).status_code, 403)
        self.actor = self.doctor
        accepted = await self.client.post(review_path, json=review)
        self.assertEqual(accepted.status_code, 200, accepted.text)
        self.actor = self.patient
        observed = (await self.client.get(self.path)).json()["reports"][0]
        self.assertEqual(observed["findings"][0]["value"], "检查摘要")
        self.assertEqual(observed["review_note"], "已核对原件")
        self.assertIs(observed["review_current"], True)

    async def test_native_endpoint_denies_nonpatient_and_invalid_files(self):
        self.actor = self.doctor
        self.assertEqual((await self.client.get(self.path)).status_code, 403)
        self.assertEqual((await self.upload()).status_code, 403)
        self.actor = self.patient
        response = await self.upload(b"claimed pdf", "application/pdf")
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["detail"]["code"], "UNSUPPORTED_FILE")
        self.assertEqual(self.db.clinical_reports.docs, [])

    def test_only_self_report_endpoints_accept_mini_bearer(self):
        for method in ("GET", "POST"):
            self.assertTrue(mini_bearer_route(method, self.path))
            self.assertFalse(mini_bearer_route(method, f"/api/clinical/patients/{self.patient.id}/reports"))
            self.assertFalse(mini_bearer_route(method, self.path + "/extra"))
        self.assertFalse(mini_bearer_route("PUT", self.path))
