"""Signed criteria, source snapshots and scoped exports on an isolated replica set."""
import asyncio
from datetime import datetime, timezone
from os import getenv
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from bson import ObjectId
from fastapi import FastAPI, HTTPException
from motor.motor_asyncio import AsyncIOMotorClient

from app.api.routers.quality_monitoring_router import router
from app.core.auth import get_current_active_user
from app.db.mongodb import get_database
from app.schemas.clinical_quality import CenterAuthorization, GenerateRequest, ReconcileRequest, RuleDraft
from app.services.clinical_quality_metrics import compute_metrics
from app.services.clinical_quality_service import ClinicalQualityService
from app.patients.repository import PATIENTS, STATE, STATE_ID


def test_quality_does_not_guess_same_day_icf_or_invalid_followup():
    criteria = {"icf": {"codes": ["b130", "b152"], "attainment_qualifier": 1,
                        "attainment_rate": 0.5, "improvement_points": 1, "improvement_rate": 0.5},
                "followup": {"completion_rate": 0.5, "overdue_rate": 0.2, "lost_rate": 0.1}}
    old = datetime(2026, 11, 1)
    new = datetime(2026, 11, 2)
    observations = [
        {"_id": ObjectId(), "patient_id": "p1", "assessed_at": instant,
         "items": [{"code": "b130", "qualifier": value, "qualifier_kind": "numeric"}]}
        for instant, value in ((old, 3), (new, 1), (new, 0))
    ]
    followups = [{"_id": ObjectId(), "patient_id": "p1", "status": status, "scheduled_date": old}
                 for status in ("done", "void", "overdue", ["wrong-schema"], "lost")]
    metrics, audit = compute_metrics(criteria, {"p1": 1}, observations, followups)
    counts = {r["metric"]: (r["numerator"], r["denominator"], r["missing"], r["state"]) for r in metrics}
    assert counts == {"icf_attainment": (0, 0, 2, "insufficient_data"),
                      "icf_improvement": (0, 0, 2, "insufficient_data"),
                      "followup_completion": (1, 3, 1, "breach"),
                      "followup_overdue": (1, 3, 1, "breach"),
                      "followup_lost": (1, 3, 1, "breach")}
    assert len(audit["icf_assessments"]) == 3
    assert len(audit["followup_records"]) == 5


@pytest.mark.parametrize("mode", ["legacy", "canonical"])
def test_formal_quality_scope_signatures_comparison_and_exports(mode):
    asyncio.run(check_quality_with_mongo(mode))


async def check_quality_with_mongo(mode):
    uri = getenv("REHAB_TEST_MONGO_URI")
    if not uri:
        pytest.skip("isolated replica-set URI not supplied")
    assert uri.startswith("mongodb://127.0.0.1:")
    client = AsyncIOMotorClient(uri, serverSelectionTimeoutMS=4000)
    db = client["rehab_clinical_quality_" + uuid4().hex]
    assert (await client.admin.command("hello")).get("setName")
    admin, physician, reviewer, other, patient_user = [
        SimpleNamespace(id=str(ObjectId()), role=role) for role in ("admin", "doctor", "doctor", "doctor", "patient")]
    entities = [str(ObjectId()) for _ in range(4)]
    first, second, disallowed, ambiguous = entities
    service = ClinicalQualityService(db)

    async def authorize(actor, center, active=True):
        return await service.set_authorization(admin, CenterAuthorization(
            project_id=22, center_id=center, account_id=actor.id, active=active,
            evidence_reference="机构复算授权 Q-01", operation_id=uuid4().hex))

    async def fail(code, operation):
        with pytest.raises(HTTPException) as error:
            await operation
        assert error.value.detail["code"] == code

    async def start_report(rule_id, centers, actor):
        return await service.generate(actor, GenerateRequest(rule_id=rule_id, center_ids=centers,
            start="2026-11-01T00:00:00Z", end="2026-11-11T00:00:00Z", operation_id=uuid4().hex))

    try:
        await db.users.insert_many([{"_id": ObjectId(actor.id), "role": actor.role, "is_active": True}
                                      for actor in (admin, physician, reviewer, other, patient_user)])
        if mode == "canonical":
            await db[STATE].insert_one({"_id": STATE_ID, "mode": "canonical", "schema_version": 1})
        for identifier, center in zip(entities, (2, 7, 9, 2)):
            patient = {"practitioners": [physician.id, reviewer.id], "source_project_id": 22, "source_center_id": center}
            if mode == "canonical":
                # Independently linked patient without redundant project metadata.
                await db[PATIENTS].insert_one({"patient_id": identifier, "status": "active", "schema_version": 1,
                                              "practitioners": patient["practitioners"]})
            else:
                await db.users.insert_one({"_id": ObjectId(identifier), "role": "patient", "is_active": True, **patient})
            refs = [{"project_id": 22, "center_id": center}]
            if identifier == ambiguous:
                refs.append({"project_id": 22, "center_id": 7})
            await db.external_patient_links.insert_one({"local_patient_id": identifier, "status": "verified", "references": refs})

        await authorize(physician, 2)
        await authorize(reviewer, 2)
        rule = await service.create_rule(admin, RuleDraft(title="临床口径，规则 Q1", evidence_reference="会议纪要 Q1",
             project_id=22, center_ids=[2, 7], operation_id=uuid4().hex,
             icf={"codes": ["b130"], "attainment_qualifier": 1, "attainment_rate": 0.5,
                  "improvement_points": 1, "improvement_rate": 0.5},
             followup={"completion_rate": 0.5, "overdue_rate": 0.5, "lost_rate": 0.5}))
        await fail("QUALITY_RULE_NOT_SIGNED", start_report(rule["id"], [2], admin))
        await fail("QUALITY_SIGNER_REQUIRED", service.sign(other, rule["id"], 2, "核对"))
        await authorize(physician, 7)
        await authorize(reviewer, 7)
        signed = await asyncio.gather(*(service.sign(reviewer, rule["id"], center, "依据 Q1") for center in (2, 7)))
        assert "signed" in {item["status"] for item in signed}
        assert len((await service.list_rules(admin, 22))[0]["signatures"]) == 2
        await fail("QUALITY_RULE_SCOPE_MISMATCH", start_report(rule["id"], [9], admin))

        when = datetime(2026, 11, 4, tzinfo=timezone.utc)
        for identifier, value in zip(entities, (0, 3, 0, 0)):
            await db.icf_assessments.insert_one(
                {"patient_id": identifier, "assessed_at": when, "review_status": "reviewed", "mutation_version": 2,
                 "items": [{"code": "b130", "qualifier_kind": "numeric", "qualifier": value}]})
            await db.followup_records.insert_one({"patient_id": identifier, "status": "done", "scheduled_date": when})
        await db.followup_records.insert_one({"patient_id": first, "status": "overdue", "scheduled_date": when})
        await db.followup_records.insert_one({"patient_id": first, "status": "scheduled", "scheduled_date": when, "deleted": True})
        await db.followup_records.insert_one({"patient_id": first, "status": "scheduled"})
        await db.followup_records.insert_one({"patient_id": first, "status": "scheduled", "scheduled_date": [when]})
        await db.icf_assessments.insert_one(
            {"patient_id": first, "assessed_at": datetime(2026, 11, 5), "review_status": "pending",
             "items": [{"code": "b130", "qualifier_kind": "numeric", "qualifier": 4}]})

        report = await start_report(rule["id"], [2, 7], physician)
        assert report["patient_count"] == 2
        assert report["status"] == "pending_comparison"
        assert [section["center_id"] for section in report["centers"]] == [2, 7]
        assert (report["metrics"][0]["numerator"], report["metrics"][0]["denominator"]) == (1, 2)
        assert (report["metrics"][2]["numerator"], report["metrics"][2]["denominator"]) == (2, 3)
        assert report["date_quality"]["followup_records"] == {"missing": 1, "invalid": 1}
        await fail("QUALITY_ALERT_REQUIRES_PATIENT", service.notify_findings(physician, report["id"], "中心报告"))

        app = FastAPI()
        app.include_router(router, prefix="/api")
        current = reviewer
        app.dependency_overrides[get_current_active_user] = lambda: current
        app.dependency_overrides[get_database] = lambda: db
        report_url = "/api/quality-monitoring/clinical/reports/" + report["id"]
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://test") as browser:
            documents = await browser.get(report_url)
            assert documents.status_code == 200
            assert documents.headers["cache-control"] == "no-store"
            assert (await browser.get(report_url + "/print")).status_code == 409
            assert (await browser.get(report_url + "/report.csv")).status_code == 409
            current = patient_user
            assert (await browser.get(report_url)).status_code == 403
            current = other
            assert (await browser.get(report_url)).status_code == 403

        expected = [{key: item[key] for key in ("metric", "numerator", "denominator")} for item in report["metrics"]]
        incorrect = [{**expected[0], "numerator": 0}, *expected[1:]]
        result = await service.compare(reviewer, report["id"], ReconcileRequest(
            counts=incorrect, evidence_reference="复算 1", operation_id=uuid4().hex))
        assert result["status"] == "discrepancy"
        submission = ReconcileRequest(counts=expected, evidence_reference="<script>unsafe()</script> 复算 2", operation_id=uuid4().hex)
        result = await service.compare(reviewer, report["id"], submission)
        assert result["status"] == "reconciled"
        assert (await service.compare(reviewer, report["id"], submission))["comparison_history"] == result["comparison_history"]
        data = (await service.report(reviewer, report["id"], include_export=True)).decode("utf-8-sig")
        assert "临床口径，规则 Q1" in data
        html = await service.report(reviewer, report["id"], include_export=True, printable=True)
        assert "打印或另存 PDF" in html
        assert "<script>unsafe()" not in html and "&lt;script&gt;unsafe()" in html
        assert data.count("icf_assessments,来源记录,") == 2
        assert data.count("followup_records,来源记录,") == 3
        assert all(identifier not in data for identifier in entities)
        await authorize(reviewer, 7, active=False)
        await fail("QUALITY_CENTER_SCOPE_FORBIDDEN", service.report(reviewer, report["id"]))
        await service.retire(admin, rule["id"], "规则换版")
        await fail("QUALITY_RULE_NOT_SIGNED", start_report(rule["id"], [2], admin))
        assert (await service.report(physician, report["id"]))["status"] == "reconciled"
    finally:
        await client.drop_database(db.name)
        client.close()
