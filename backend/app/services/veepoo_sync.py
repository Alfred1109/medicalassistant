"""Project timestamped Veepoo daily packets, retaining the original watch data."""
import hashlib
import json
import math
import re
from datetime import datetime, timedelta, timezone

from bson import ObjectId

from .device_health_data import device_health_document, SOURCE_VEEPOO_WECHAT
from .device_ingestion_service import device_ingestion_service, DeviceIngestionError


def fingerprint(kind, record):
    # A packet can be returned at a different position after reconnecting.
    content = {k: v for k, v in record.items() if k != "currentPackageNum"}
    encoded = json.dumps([kind, content], sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(encoded.encode()).hexdigest()


async def unseen_records(db, device_id, patient_id, kind, records, session):
    by_key = {fingerprint(kind, record): record for record in records}
    query = {"device_id": device_id, "patient_id": patient_id, "data_type": "veepoo_history",
             "metadata.sync_keys": {"$in": list(by_key)}}
    async for row in db.device_data.find(query, {"metadata.sync_keys": 1}, session=session):
        for key in row["metadata"]["sync_keys"]:
            by_key.pop(key, None)
    return list(by_key), list(by_key.values())


def daily_values(packet, read_at):
    # SDK 9.5 gives one watch-local timestamp per group. Do not invent minute
    # offsets for array entries or substitute a later sample for an absent first.
    date = packet.get("date")
    if not isinstance(date, str) or not re.fullmatch(r"\d{4}(?:-\d{1,2}){4}", date):
        return
    try:
        wall = datetime.strptime(date, "%Y-%m-%d-%H-%M").replace(tzinfo=read_at.tzinfo)
    except ValueError:
        return
    if not 0 <= (read_at.date() - wall.date()).days <= 2 or wall > read_at + timedelta(minutes=5):
        return
    timestamp = wall.astimezone(timezone.utc).replace(tzinfo=None)
    def first(values):
        return values[0] if isinstance(values, list) and values else None

    def group(key):
        return packet[key] if isinstance(packet.get(key), dict) else {}

    bp = group("bloodPressure")
    for metric, value, unit, low, high in (
        ("heart_rate", first(packet.get("pulseReat")), "bpm", 30, 250),
        ("spo2", first(group("bloodOxygen").get("oxygens")), "%", 70, 100),
        ("body_temperature", group("bodyTemperature").get("bodyTemperature"), "°C", 30, 43),
        ("systolic_pressure", bp.get("bloodPressureHigh"), "mmHg", 50, 250),
        ("diastolic_pressure", bp.get("bloodPressureLow"), "mmHg", 30, 150),
        ("stress", first(packet.get("pressure")), "index", 1, 99),
        ("respiration_rate", first(packet.get("respirationRate")), "breaths/min", 1, 100),
        ("steps_interval", group("step").get("stepCount"), "count", 0, 65534),
    ):
        if type(value) in (float, int) and low <= value <= high and math.isfinite(value):
            yield timestamp, metric, value, unit


async def latest_packet(db, device_id, patient_id, records, read_at, session):
    """Read back the stored group. A revised raw packet cannot replace a health fact."""
    times = {ts for record in records for ts, metric, _, _ in daily_values(record, read_at)
             if metric in {"heart_rate", "spo2", "body_temperature"}}
    if not times:
        return {}
    query = {"device_id": device_id, "patient_id": patient_id, "timestamp": {"$in": list(times)},
             "metadata.adapter_id": "veepoo-wechat-daily-v1",
             "data_type": {"$in": ["heart_rate", "spo2", "body_temperature"]}}
    summary = {}
    fields = {"timestamp": 1, "data_type": 1, "value": 1}
    async for row in db.device_data.find(query, fields, session=session).sort("timestamp", -1):
        instant = row["timestamp"].isoformat() + "Z"
        if summary and summary["at"] != instant:
            break
        summary.update(at=instant)
        summary[row["data_type"]] = row["value"]
    return summary


async def project_daily(db, device, archive, read_at, session):
    """Bulk insert paired observations under the same device fence as the archive."""
    candidates = {}
    device_id = archive["device_id"]
    patient_id = archive["patient_id"]
    config = device_ingestion_service._quality_config(device)
    for record in archive["value"]:
        for ts, metric, value, unit in daily_values(record, read_at):
            if device_ingestion_service._validate_timestamp(ts, config):
                continue
            key = (ts, metric)
            candidates[key] = {
                "_id": ObjectId(), "device_id": device_id, "patient_id": patient_id,
                "timestamp": ts, "created_at": archive["created_at"], "data_type": metric,
                "value": value, "unit": unit,
                "quality_flags": device_ingestion_service._range_flags(metric, value, config),
                "metadata": {
                    "source": SOURCE_VEEPOO_WECHAT, "sdk_type": 5,
                    "adapter_id": "veepoo-wechat-daily-v1", "capture_time_source": "watch_packet",
                    "recorded_by": archive["metadata"]["recorded_by"],
                    "history_id": str(archive["_id"]), "watch_date": record["date"],
                },
            }
    if not candidates:
        return 0
    query = {"device_id": device_id, "metadata.source": SOURCE_VEEPOO_WECHAT,
             "timestamp": {"$in": list({ts for ts, _ in candidates})},
             "data_type": {"$in": list({metric for _, metric in candidates})}}
    fields = {"timestamp": 1, "data_type": 1, "patient_id": 1}
    async for row in db.device_data.find(query, fields, session=session):
        key = row["timestamp"], row["data_type"]
        if key in candidates and str(row.get("patient_id")) != patient_id:
            raise DeviceIngestionError("同一读数已关联其他患者", 409)
        # Keep an existing reading immutable. Revised packets remain in the archive.
        candidates.pop(key, None)
    if candidates:
        rows = list(candidates.values())
        await db.device_data.insert_many(rows, session=session)
        await db.health_data.insert_many([device_health_document(row, patient_id) for row in rows],
                                         session=session)
    return len(candidates)
