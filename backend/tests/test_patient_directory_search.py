"""Mongo-backed tests for the full, role-scoped patient search."""

import asyncio
import os
from types import SimpleNamespace
from uuid import uuid4

from bson import ObjectId
from fastapi import HTTPException
from motor.motor_asyncio import AsyncIOMotorClient
import pytest

from app.api.routers.doctor_router import get_doctor_patients
from app.api.routers.health_manager_router import get_manager_patients
from app.api.routers.system_admin_router import list_clinical_patients
from app.patients.repository import STATE, SCHEMA_VERSION, STATE_ID


URI = os.getenv("REHAB_TEST_CANONICAL_LOOP_URI")
pytestmark = pytest.mark.skipif(not URI, reason="requires a loopback Mongo instance")


@pytest.mark.parametrize("mode", ["legacy", "canonical"])
def test_patient_search_filters_before_pagination_without_widening_role_scope(mode):
    asyncio.run(check_patient_directory_search(mode))


async def check_patient_directory_search(mode):
    assert URI.startswith(("mongodb://127.0.0.1:", "mongodb://localhost:"))
    client = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=3000)
    db = client["rehab_patient_directory_test_" + uuid4().hex]
    doctor = SimpleNamespace(id=str(ObjectId()), role="doctor")
    manager = SimpleNamespace(id=str(ObjectId()), role="health_manager")
    admin = SimpleNamespace(id=str(ObjectId()), role="admin")
    other_doctor = str(ObjectId())
    other_manager = str(ObjectId())
    patient_ids = [ObjectId(f"{index + 1:024x}") for index in range(104)]

    def patient_row(index):
        scoped = index <= 101
        row = {
            "_id": patient_ids[index],
            "name": "匹配.[考核]" if index >= 100 else f"显示在前页-{index}",
            "practitioners": [ObjectId(doctor.id) if scoped else other_doctor],
            "health_managers": [manager.id if scoped else ObjectId(other_manager)],
            "medical_info": {"diagnosis": "术后康复"},
        }
        if mode == "canonical":
            row.update(patient_id=f"clinical-{index:03}", status="active" if index != 103 else "inactive")
        else:
            row.update(role="patient", is_active=index != 103)
        return row

    def patient_id(index):
        return f"clinical-{index:03}" if mode == "canonical" else str(patient_ids[index])

    try:
        if mode == "canonical":
            await db[STATE].insert_one({"_id": STATE_ID, "schema_version": SCHEMA_VERSION, "mode": "canonical"})
            await db.clinical_patients.insert_many([patient_row(index) for index in range(104)])
        else:
            await db.users.insert_many([patient_row(index) for index in range(104)])

        for actor, endpoint in [(doctor, get_doctor_patients), (manager, get_manager_patients)]:
            first = await endpoint(skip=0, limit=100, q="", current_user=actor, db=db)
            assert len(first) == 100 and patient_id(100) not in {row["id"] for row in first}
            matched = await endpoint(skip=0, limit=1, q=" .[考核] ", current_user=actor, db=db)
            following = await endpoint(skip=1, limit=5, q=".[考核]", current_user=actor, db=db)
            assert [row["id"] for row in matched + following] == [patient_id(100), patient_id(101)]
            assert matched[0]["diagnosis"] == "术后康复"
            exact_id = await endpoint(skip=0, limit=5, q=patient_id(101), current_user=actor, db=db)
            assert [row["id"] for row in exact_id] == [patient_id(101)]
            assert await endpoint(skip=0, limit=5, q=patient_id(102), current_user=actor, db=db) == []
            assert await endpoint(skip=0, limit=5, q=".*", current_user=actor, db=db) == []

        for endpoint in [get_doctor_patients, get_manager_patients]:
            with pytest.raises(HTTPException) as denied:
                await endpoint(skip=0, limit=5, q="术后", current_user=SimpleNamespace(id="patient", role="patient"), db=db)
            assert denied.value.status_code == 403

        admin_rows = await list_clinical_patients(skip=0, limit=10, q=".[考核]", current_user=admin, db=db)
        assert [row["id"] for row in admin_rows] == [patient_id(100), patient_id(101), patient_id(102)]
        with pytest.raises(HTTPException) as denied:
            await list_clinical_patients(skip=0, limit=10, q="术后", current_user=doctor, db=db)
        assert denied.value.status_code == 403
    finally:
        await client.drop_database(db.name)
        client.close()
