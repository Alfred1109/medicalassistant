"""Store completed Veepoo waveform and history captures as raw device records."""
import hashlib
import json
import math
import re
from datetime import datetime, timedelta, timezone

from bson import ObjectId

from app.core.device_access import ensure_device_access
from app.db.transactions import run_transaction
from app.services.device_health_data import fence_device_patient, SOURCE_VEEPOO_WECHAT
from app.services.device_ingestion_service import (
    DeviceIngestionError, _same_hardware_id, veepoo_storage_receipt,
)
from app.services.device_service import DEVICE_READ_ROLES


MAX_ECG_PACKETS = 600
MAX_ECG_SAMPLES = 120_000
MAX_HISTORY_RECORDS = 2_000
MAX_CAPTURE_BYTES = 2_000_000


def _validate_time(value):
    now = datetime.now(timezone.utc)
    if value > now + timedelta(minutes=5) or value < now - timedelta(days=365):
        raise DeviceIngestionError("采集时间超出允许范围", 422)
    return value.astimezone(timezone.utc).replace(tzinfo=None)


async def _store_raw_bundle(db, device, actor, *, hardware_id, capture_id,
                            data_type, sdk_type, measured_at, bundle,
                            capture_time_source, metadata_extra=None, sync=None):
    try:
        serialized = json.dumps(bundle, ensure_ascii=False, allow_nan=False, sort_keys=True,
                                separators=(",", ":")).encode("utf-8")
    except (ValueError, TypeError, RecursionError) as exc:
        raise DeviceIngestionError("采集数据不是有效的 JSON", 422) from exc
    if len(serialized) > MAX_CAPTURE_BYTES:
        raise DeviceIngestionError("采集数据超过单次上传上限", 413)
    timestamp = _validate_time(measured_at)
    device_id = str(device["_id"])
    patient_id = str(device["patient_id"])
    provenance = f"{data_type}:{sdk_type}:{(metadata_extra or {}).get('kind', '')}:{timestamp.isoformat()}"
    content_hash = hashlib.sha256(provenance.encode("utf-8") + b"\0" + serialized).hexdigest()
    metadata = {
        "source": SOURCE_VEEPOO_WECHAT,
        "adapter_id": "veepoo-wechat-f300-v1",
        "sdk_type": sdk_type,
        "capture_id": capture_id,
        "capture_time_source": capture_time_source,
        "content_sha256": content_hash,
        "recorded_by": str(actor.id),
        **(metadata_extra or {}),
    }

    if sync:
        metadata["automatic"] = True
        if sync.kind == "daily" and len(bundle) > 300:
            raise DeviceIngestionError("单次同步请按天传入日常记录", 413)

    async def persist(session):
        current = await db.devices.find_one({"_id": ObjectId(device_id)}, session=session)
        if not current or current.get("status") == "deleted":
            raise DeviceIngestionError("设备已解绑或不存在，未保存采集数据", 409)
        if str(current.get("patient_id") or "") != patient_id:
            raise DeviceIngestionError("设备所属患者已变化，未保存采集数据", 409)
        await ensure_device_access(
            db, current, actor, DEVICE_READ_ROLES, write=True, session=session, fence=True)
        settings = current.get("settings") or {}
        expected_hardware_id = settings.get("veepoo_hardware_id")
        if not _same_hardware_id(expected_hardware_id, hardware_id):
            raise DeviceIngestionError("手表设备标识不匹配，未保存采集数据", 409)
        fence_value = current.get("_device_write_fence", 0)
        if type(fence_value) is not int or fence_value < 0:
            raise DeviceIngestionError("设备写入并发状态无效", 503)
        selector = {"_id": ObjectId(device_id), "patient_id": current.get("patient_id"),
                    "status": current.get("status"), "settings": settings,
                    "$or": ([{"_device_write_fence": 0},
                             {"_device_write_fence": {"$exists": False}}]
                            if fence_value == 0 else [{"_device_write_fence": fence_value}])}
        update = {"$inc": {"_device_write_fence": 1}}
        if sync:
            update["$max"] = {"last_connected": min(timestamp, datetime.utcnow())}
            if sync.battery_level is not None and (not current.get("last_connected")
                                                  or current["last_connected"] <= timestamp):
                update["$set"] = {"battery_level": sync.battery_level}
        changed = await db.devices.update_one(selector, update, session=session)
        if changed.matched_count != 1:
            raise DeviceIngestionError("设备状态已变化，未保存采集数据", 409)
        await fence_device_patient(db, current["patient_id"], session=session)
        receipt = {"capture_id": capture_id, "device_id": device_id, "patient_id": patient_id}

        async def response(action, saved=None):
            if sync and sync.kind == "daily":
                from .veepoo_sync import latest_packet
                receipt["latest"] = await latest_packet(db, device_id, patient_id, bundle, sync.read_at, session)
            if saved:
                receipt.update(veepoo_storage_receipt(saved))
            return {"action": action, **receipt}

        existing = await db.device_data.find_one({
            "device_id": device_id,
            "data_type": data_type,
            "metadata.source": SOURCE_VEEPOO_WECHAT,
            "metadata.capture_id": capture_id,
        }, session=session)
        if existing:
            if str(existing.get("patient_id") or "") != patient_id:
                raise DeviceIngestionError("同一采集已关联其他患者，未保存本次采集", 409)
            if (existing.get("metadata") or {}).get("content_sha256") != content_hash:
                raise DeviceIngestionError("capture_id 已用于不同采集数据", 409)
            return await response("duplicate", existing)
        # A wave explicitly saved by the patient can also appear on the next
        # automatic pass. Match the same watch time, identifier AND samples.
        if metadata.get("kind") == "ecgRecord" and metadata.get("watch_record_time"):
            record_id = bundle[0].get("watch_record_id")
            if type(record_id) is int and 1 <= record_id <= 65535:
                prior = await db.device_data.find_one({
                    "device_id": device_id, "patient_id": patient_id, "data_type": data_type,
                    "metadata.source": SOURCE_VEEPOO_WECHAT, "metadata.kind": "ecgRecord",
                    "metadata.watch_record_time": metadata["watch_record_time"],
                    "value.0.watch_record_id": record_id,
                    "value.0.wavefrom": bundle[0]["wavefrom"],
                }, session=session)
                if prior:
                    receipt["original_capture_id"] = prior["metadata"]["capture_id"]
                    return await response("duplicate", prior)
        records = bundle
        details = metadata.copy()
        if sync:
            from .veepoo_sync import unseen_records
            keys, records = await unseen_records(db, device_id, patient_id, sync.kind, bundle, session)
            if not records:
                receipt.update(new_records=0, new_readings=0)
                return await response("unchanged")
            details.update(sync_keys=keys, record_count=len(records))
        capture_document_id = ObjectId(hashlib.sha256(
            f"{device_id}:{data_type}:{capture_id}".encode("utf-8")).digest()[:12])
        document = {
            "_id": capture_document_id,
            "device_id": device_id,
            "patient_id": patient_id,
            "data_type": data_type,
            "value": records,
            "unit": None,
            "timestamp": timestamp,
            "metadata": details,
            "quality_flags": [],
            "created_at": datetime.utcnow(),
        }
        await db.device_data.insert_one(document, session=session)
        if sync:
            from .veepoo_sync import project_daily
            receipt["new_records"] = len(records)
            receipt["new_readings"] = (await project_daily(db, current, document, sync.read_at, session)
                                       if sync.kind == "daily" else 0)
        return await response("stored", document)

    return await run_transaction(
        db, persist, error_code="DEVICE_TRANSACTION_UNAVAILABLE",
        error_message="采集数据保存事务未能确认，请使用相同 capture_id 重试")


async def store_veepoo_ecg_capture(db, device, actor, payload):
    packets = [packet.model_dump() for packet in payload.packets]
    sample_count = sum(len(packet["samples"]) for packet in packets)
    if sample_count > MAX_ECG_SAMPLES:
        raise DeviceIngestionError("ECG 样本数量超过单次上报上限", 413)
    return await _store_raw_bundle(
        db, device, actor, hardware_id=payload.hardware_id,
        capture_id=payload.capture_id, data_type="ecg_waveform", sdk_type=42,
        measured_at=payload.measured_at, bundle=packets,
        capture_time_source="phone_capture_completion",
        metadata_extra={"completed": True, "sample_count": sample_count,
                        "packet_count": len(packets)})


async def store_veepoo_history_batch(db, device, actor, payload, *, automatic=False):
    records = payload.records
    if len(records) > MAX_HISTORY_RECORDS:
        raise DeviceIngestionError("历史记录条数超过单次上报上限", 413)
    metadata = {"kind": payload.kind, "record_count": len(records)}
    if payload.kind == "ecgRecord":
        if len(records) != 1:
            raise DeviceIngestionError("每次只能上传一条手表心电记录", 422)
        waveform = records[0].get("wavefrom")
        if not isinstance(waveform, list) or not waveform:
            raise DeviceIngestionError("手表心电记录缺少波形样本", 422)
        if len(waveform) > MAX_ECG_SAMPLES:
            raise DeviceIngestionError("ECG 样本数量超过单次上报上限", 413)
        if not all(type(sample) is int or (type(sample) is float and math.isfinite(sample))
                   for sample in waveform):
            raise DeviceIngestionError("手表心电样本必须为有限数值", 422)
        metadata["sample_count"] = len(waveform)
        raw_time = records[0].get("time")
        if isinstance(raw_time, str) and re.fullmatch(r"\d{4}(?:-\d{1,2}){5}", raw_time):
            try:
                metadata["watch_record_time"] = datetime(*map(int, raw_time.split("-"))).isoformat()
            except ValueError:
                pass
    return await _store_raw_bundle(
        db, device, actor, hardware_id=payload.hardware_id,
        capture_id=payload.capture_id, data_type="veepoo_history",
        sdk_type=payload.sdk_type, measured_at=payload.read_at,
        bundle=records, capture_time_source="phone_history_read",
        metadata_extra=metadata, sync=payload if automatic else None)
