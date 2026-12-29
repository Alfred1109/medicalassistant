"""End-to-end F300 upload acceptance against an isolated Mongo replica set.

Run only with REHAB_TEST_VEEPOO_F300_URI pointed at a disposable local replica
set. The test uses real signed bearer tokens and the production router/services.
"""
import os
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit

import pytest
from bson import ObjectId
from fastapi import FastAPI
from fastapi.testclient import TestClient
from jose import jwt
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import MongoClient

from app.api.routers.device_router import router as device_router
from app.api.routers.device_router import get_device_ingestion_service
from app.core.config import settings
from app.core.exceptions import AppBaseException
from app.main import app_exception_handler
from app.db.mongodb import get_database
from app.services.device_ingestion_service import DeviceIngestionService


URI = os.getenv("REHAB_TEST_VEEPOO_F300_URI")
pytestmark = pytest.mark.skipif(not URI, reason="requires isolated Mongo replica-set URI")


def _token(user_id):
    return jwt.encode({
        "sub": str(user_id), "token_type": "access",
        "exp": datetime.now(timezone.utc) + timedelta(minutes=5),
    }, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


def test_authenticated_f300_bind_upload_dedup_and_scope():
    # Fail closed unless this points at a loopback replica set. The database
    # name is generated per run and dropped at teardown.
    uri = urlsplit(URI)
    assert uri.hostname in {"127.0.0.1", "localhost", "::1"}
    assert uri.port and uri.port != 27017, "use a dedicated test port, not the app Mongo port"
    assert parse_qs(uri.query).get("directConnection") == ["true"], \
        "directConnection=true prevents discovery outside the isolated test port"
    sync_client = MongoClient(URI, serverSelectionTimeoutMS=3000)
    hello = sync_client.admin.command("hello")
    assert hello.get("setName"), "test Mongo must be a replica set"
    hosts = hello.get("hosts") or []
    assert hosts and all(host.startswith(("127.0.0.1:", "localhost:")) for host in hosts), \
        "test Mongo must be isolated on loopback"
    database_name = f"rehab_veepoo_f300_test_{uuid.uuid4().hex}"
    sync_db = sync_client[database_name]
    async_client = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=3000)
    async_db = async_client[database_name]

    doctor_id = ObjectId()
    patient_id = ObjectId()
    other_patient_id = ObjectId()
    device_hardware_id = "F300-手环-设备-001"
    now = datetime.now(timezone.utc)
    sync_db.users.insert_many([
        {"_id": doctor_id, "email": f"doctor-{doctor_id}@example.com", "name": "F300 Reviewer",
         "role": "doctor", "is_active": True, "created_at": now, "updated_at": now},
        {"_id": patient_id, "email": f"f300-{patient_id}@example.com", "name": "F300 Test",
         "role": "patient", "is_active": True, "created_at": now, "updated_at": now,
         "practitioners": [str(doctor_id)], "health_managers": []},
        {"_id": other_patient_id, "email": f"other-{other_patient_id}@example.com", "name": "Other",
         "role": "patient", "is_active": True, "created_at": now, "updated_at": now,
         "practitioners": [], "health_managers": []},
    ])

    service = DeviceIngestionService(db=async_db)
    app = FastAPI()
    app.add_exception_handler(AppBaseException, app_exception_handler)
    app.include_router(device_router, prefix="/api")
    app.dependency_overrides[get_database] = lambda: async_db
    app.dependency_overrides[get_device_ingestion_service] = lambda: service
    try:
        with TestClient(app) as client:
            patient_headers = {"Authorization": f"Bearer {_token(patient_id)}"}
            other_headers = {"Authorization": f"Bearer {_token(other_patient_id)}"}

            bind = client.post("/api/devices/bind", headers=patient_headers, json={
                "device_type": "手环", "name": "F300 实机测试", "manufacturer": "Veepoo",
                "model": "F300", "connection_type": "bluetooth",
                "settings": {"claimed_hardware_id": device_hardware_id},
            })
            assert bind.status_code == 200, bind.text
            device_id = bind.json()["id"]
            bound_document = sync_db.devices.find_one({"_id": ObjectId(device_id)})
            assert str(bound_document["patient_id"]) == str(patient_id)

            timestamp = datetime.now(timezone.utc).isoformat()
            payload = {
                "hardware_id": device_hardware_id,
                "readings": [{
                    "data_type": "heart_rate", "value": 82, "unit": "bpm",
                    "measured_at": timestamp, "sdk_type": 51,
                    "record_key": f"{device_hardware_id}:heart_rate:e2e-1",
                    "raw_payload": {"heartRate": 82},
                }],
            }
            upload_url = f"/api/devices/{device_id}/veepoo/readings"
            claimed_mismatch = {**payload, "hardware_id": "F3:00:AA:BB:CC:DD"}
            claim_rejected = client.post(upload_url, headers=patient_headers,
                                         json=claimed_mismatch)
            assert claim_rejected.status_code == 409, claim_rejected.text
            assert "veepoo_hardware_id" not in sync_db.devices.find_one(
                {"_id": ObjectId(device_id)}).get("settings", {})

            scalar_capture_id = uuid.uuid4().hex
            payload.update(expected_patient_id=str(patient_id), capture_id=scalar_capture_id)
            first = client.post(upload_url, headers=patient_headers, json=payload)
            assert first.status_code == 200, first.text
            assert first.json()["accepted_count"] == 1
            assert first.json()["clinical_facts_created"] == 1
            assert first.json()["patient_id"] == str(patient_id)
            assert first.json()["capture_id"] == scalar_capture_id

            stored_device = sync_db.devices.find_one({"_id": ObjectId(device_id)})
            raw = list(sync_db.device_data.find({"device_id": device_id}))
            facts = list(sync_db.health_data.find({"patient_id": str(patient_id)}))
            assert stored_device["settings"]["veepoo_hardware_id"] == device_hardware_id
            assert len(raw) == 1 and raw[0]["metadata"]["source"] == "veepoo_wechat"
            assert raw[0]["metadata"]["capture_id"] == scalar_capture_id
            assert first.json()["readings"][0]["data_id"] == str(raw[0]["_id"])
            assert first.json()["readings"][0]["capture_id"] == scalar_capture_id
            assert first.json()["saved_at"] == raw[0]["created_at"].replace(
                tzinfo=timezone.utc).isoformat(timespec="milliseconds")
            assert len(facts) == 1
            assert facts[0]["data"]["type"] == "heart_rate"
            assert facts[0]["data"]["value"] == 82

            duplicate = client.post(upload_url, headers=patient_headers, json=payload)
            assert duplicate.status_code == 200, duplicate.text
            assert duplicate.json()["duplicate_count"] == 1
            assert duplicate.json()["saved_at"] == first.json()["saved_at"]
            assert duplicate.json()["readings"][0]["data_id"] == first.json()["readings"][0]["data_id"]
            assert duplicate.json()["readings"][0]["capture_id"] == scalar_capture_id
            replay_id = uuid.uuid4().hex
            replay = client.post(upload_url, headers=patient_headers, json={**payload, "capture_id": replay_id})
            assert replay.status_code == 200, replay.text
            assert replay.json()["capture_id"] == replay_id
            assert replay.json()["readings"][0]["capture_id"] == scalar_capture_id
            archive_url = f"/api/devices/{device_id}/data"
            assert client.get(archive_url, headers=patient_headers, params={"capture_id": replay_id}).json() == []
            [matched] = client.get(archive_url, headers=patient_headers,
                params={"capture_id": replay.json()["readings"][0]["capture_id"]}).json()
            assert matched["id"] == replay.json()["readings"][0]["data_id"]

            conflict = client.post(upload_url, headers=patient_headers, json={**payload,
                "readings": [{**payload["readings"][0], "value": 99}]})
            assert conflict.status_code == 200, conflict.text
            assert conflict.json()["accepted_count"] == conflict.json()["duplicate_count"] == 0
            [failure] = conflict.json()["rejected"]
            assert failure["error_code"] == "VEEPOO_READING_CONFLICT"
            assert "data_id" not in failure and "capture_id" not in failure

            legacy = client.post(upload_url, headers=patient_headers, json={
                key: value for key, value in payload.items()
                if key not in {"expected_patient_id", "capture_id"}
            })
            assert legacy.status_code == 200, legacy.text
            assert legacy.json()["duplicate_count"] == 1
            assert "capture_id" not in legacy.json()
            assert sync_db.device_data.count_documents({"device_id": device_id}) == 1
            assert sync_db.health_data.count_documents({"patient_id": str(patient_id)}) == 1

            # A pre-existing watch recording must be retrievable by its receipt by assigned staff.
            capture_id = uuid.uuid4().hex
            samples = [0, 2, 1, -1]
            history = {"hardware_id": device_hardware_id, "capture_id": capture_id, "kind": "ecgRecord",
                       "expected_patient_id": str(patient_id),
                       "sdk_type": 42, "read_at": timestamp,
                       "records": [{"time": "2026-11-30-10-00-00", "watch_record_id": 7, "wavefrom": samples}]}
            history_url = f"/api/devices/{device_id}/veepoo/history"
            for records, status in [
                ([{"time": "2026-11-30-10-00-00"}], 422),
                ([{"wavefrom": []}], 422),
                ([{"wavefrom": [False]}], 422),
                (history["records"] * 2, 422),
                ([{"wavefrom": [0] * 120001}], 413),
            ]:
                invalid = client.post(history_url, headers=patient_headers,
                                      json={**history, "records": records})
                assert invalid.status_code == status
            assert sync_db.device_data.count_documents({"device_id": device_id}) == 1
            history_receipts = []
            for expected in ("stored", "duplicate"):
                receipt = client.post(history_url, headers=patient_headers, json=history)
                assert receipt.status_code == 200, receipt.text
                assert receipt.json()["capture_id"] == capture_id
                assert receipt.json()["action"] == expected
                assert receipt.json()["patient_id"] == str(patient_id)
                history_receipts.append(receipt.json())
            assert history_receipts[1] == {**history_receipts[0], "action": "duplicate"}
            assert datetime.fromisoformat(history_receipts[0]["saved_at"]).tzinfo is not None

            ecg_url = f"/api/devices/{device_id}/veepoo/ecg"
            ecg = {"hardware_id": device_hardware_id, "capture_id": uuid.uuid4().hex,
                   "expected_patient_id": str(patient_id), "sdk_type": 42, "completed": True,
                   "measured_at": timestamp, "packets": [{"samples": samples}]}
            live = client.post(ecg_url, headers=patient_headers, json=ecg)
            assert live.status_code == 200, live.text
            assert live.json()["action"] == "stored"
            assert live.json()["device_id"] == device_id
            assert live.json()["patient_id"] == str(patient_id)
            live_retry = client.post(ecg_url, headers=patient_headers, json=ecg)
            assert live_retry.json() == {**live.json(), "action": "duplicate"}
            doctor_headers = {"Authorization": f"Bearer {_token(doctor_id)}"}
            selection = {"capture_id": capture_id, "ecg_only": True, "metadata_only": True}
            archive = client.get(archive_url, headers=doctor_headers, params=selection)
            assert archive.status_code == 200, archive.text
            [entry] = archive.json()
            assert history_receipts[0]["data_id"] == entry["id"]
            assert entry["metadata"]["capture_id"] == capture_id
            detail = client.get(archive_url + "/" + entry["id"], headers=doctor_headers)
            assert detail.status_code == 200, detail.text
            assert detail.json()["value"][0]["wavefrom"] == samples
            assert client.get(archive_url, headers=other_headers, params=selection).status_code == 403

            sync_url = f"/api/devices/{device_id}/veepoo/sync"
            auto_ecg = client.post(sync_url, headers=patient_headers, json={**history, "capture_id": "auto-ecg"})
            assert auto_ecg.json()["action"] == "duplicate"
            assert auto_ecg.json()["original_capture_id"] == capture_id
            assert auto_ecg.json()["data_id"] == entry["id"]
            watch = now.astimezone(timezone(timedelta(hours=8))).replace(second=0, microsecond=0)
            packet = {"date": watch.strftime("%Y-%m-%d-%H-%M"), "pulseReat": [76, 0, 0, 0, 0],
                      "bloodOxygen": {"oxygens": [98, 0]}, "step": {"stepCount": 0},
                      "bodyTemperature": {"bodyTemperature": 36.4}, "pressure": [255],
                      "respirationRate": [255], "bloodPressure": {"bloodPressureHigh": 0}}
            batch = {**history, "kind": "daily", "sdk_type": 5, "records": [packet, packet],
                     "capture_id": "sync-1", "read_at": datetime.now(watch.tzinfo).isoformat(), "battery_level": 81,
                     "expected_patient_id": str(patient_id)}
            assert client.post(sync_url, headers=doctor_headers, json=batch).status_code == 403
            assert client.post(sync_url, headers=other_headers, json=batch).status_code == 403
            first_sync = client.post(sync_url, headers=patient_headers, json=batch)
            assert first_sync.status_code == 200, first_sync.text
            assert first_sync.json()["new_records"] == 1 and first_sync.json()["new_readings"] == 4
            assert sync_db.devices.find_one({"_id": ObjectId(device_id)})["battery_level"] == 81
            assert client.post(sync_url, headers=patient_headers, json=batch).json()["action"] == "duplicate"
            second = {**batch, "capture_id": "sync-2", "records": [{**packet, "currentPackageNum": 9}]}
            assert client.post(sync_url, headers=patient_headers, json=second).json()["action"] == "unchanged"
            changed = client.post(sync_url, headers=patient_headers, json={
                **batch, "capture_id": "sync-correction", "records": [{**packet, "pulseReat": [80]}]})
            assert changed.json()["latest"]["heart_rate"] == 76
            assert changed.json()["new_readings"] == 0
            prior = {**packet, "date": (watch - timedelta(minutes=5)).strftime("%Y-%m-%d-%H-%M")}
            extra = client.post(sync_url, headers=patient_headers,
                                json={**batch, "capture_id": "sync-3", "records": [packet, prior]})
            assert extra.json()["new_records"] == 1 and extra.json()["new_readings"] == 4
            facts = list(sync_db.health_data.find({"metadata.adapter_id": "veepoo-wechat-daily-v1"}))
            assert len(facts) == 8
            assert {fact["data"]["type"] for fact in facts} == {
                "heart_rate", "oxygen_saturation", "steps_interval", "body_temperature"}
            assert max(fact["recorded_at"] for fact in facts) == now.replace(
                tzinfo=None, second=0, microsecond=0)
            assert all(fact["patient_id"] == str(patient_id) for fact in facts)
            assert client.post(sync_url, headers=patient_headers, json={
                **batch, "expected_patient_id": str(other_patient_id)}).status_code == 409

            mismatched_hardware = {**payload, "hardware_id": "F3:00:AA:BB:CC:DD"}
            rejected_hardware = client.post(upload_url, headers=patient_headers,
                                            json=mismatched_hardware)
            assert rejected_hardware.status_code == 409, rejected_hardware.text

            # Simulate a binding change after the route loaded the expected
            # identifier but before the reading transaction begins.
            original_pin = service.pin_veepoo_hardware_id

            async def pin_then_change_binding(device, hardware_id, *, actor):
                pinned = await original_pin(device, hardware_id, actor=actor)
                sync_db.devices.update_one(
                    {"_id": ObjectId(device_id)},
                    {"$set": {"settings.veepoo_hardware_id": "F3:00:AA:BB:CC:DD"}})
                return pinned

            service.pin_veepoo_hardware_id = pin_then_change_binding
            raced_payload = {
                **payload,
                "readings": [{**payload["readings"][0],
                              "measured_at": datetime.now(timezone.utc).isoformat(),
                              "record_key": f"{device_hardware_id}:heart_rate:e2e-race"}],
            }
            changed_during_upload = client.post(
                upload_url, headers=patient_headers, json=raced_payload)
            service.pin_veepoo_hardware_id = original_pin
            assert changed_during_upload.status_code == 409, changed_during_upload.text

            denied = client.post(upload_url, headers=other_headers, json=payload)
            assert denied.status_code == 403, denied.text
            assert denied.json()["message"] == "无权访问该患者的数据"

            # Simulate an administrative data correction that changes the
            # patient on an existing device record. The new owner has access to
            # the device but cannot attach the old capture or claim its receipt.
            sync_db.devices.update_one(
                {"_id": ObjectId(device_id)},
                {"$set": {"patient_id": str(other_patient_id),
                          "settings.veepoo_hardware_id": device_hardware_id}})
            for url, body in [(upload_url, payload), (history_url, history), (ecg_url, ecg)]:
                mismatch = client.post(url, headers=other_headers, json=body)
                assert mismatch.status_code == 409, mismatch.text
                assert "设备所属患者已变化" in mismatch.text
                cross_patient_duplicate = client.post(url, headers=other_headers, json={
                    **body, "expected_patient_id": str(other_patient_id),
                })
                assert cross_patient_duplicate.status_code == 409, cross_patient_duplicate.text
                assert "已关联其他患者" in cross_patient_duplicate.text
            assert client.get(archive_url, headers=other_headers).json() == []
            assert client.get(archive_url, headers=other_headers, params=selection).json() == []
            assert client.get(archive_url + "/" + entry["id"], headers=other_headers).status_code == 404
            assert sync_db.device_data.count_documents({"device_id": device_id}) == 3 + 3 + 8  # manual captures, sync batches, interval readings
            assert sync_db.health_data.count_documents({"patient_id": str(patient_id)}) == 1 + 8
            assert sync_db.health_data.count_documents({"patient_id": str(other_patient_id)}) == 0

            unbound = client.delete(f"/api/devices/{device_id}/unbind", headers=other_headers)
            assert unbound.status_code == 200, unbound.text
            rebound = client.post("/api/devices/bind", headers=other_headers, json={
                "device_type": "手环", "name": "F300 rebound", "model": "F300",
                "settings": {"claimed_hardware_id": device_hardware_id},
            })
            assert rebound.status_code == 200, rebound.text
            rebound_device_id = rebound.json()["id"]
            assert rebound_device_id != device_id
            for url, body in [(upload_url, payload), (history_url, history), (ecg_url, ecg)]:
                assert client.post(url, headers=other_headers, json=body).status_code == 409
                mismatch = client.post(url.replace(device_id, rebound_device_id), headers=other_headers, json=body)
                assert mismatch.status_code == 409, mismatch.text
            assert sync_db.device_data.count_documents({"device_id": rebound_device_id}) == 0
    finally:
        async_client.close()
        sync_client.drop_database(database_name)
        sync_client.close()
