"""Device writes serialize with account, patient assignment and device removal."""
import asyncio
import os
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import urlsplit
from uuid import uuid4
from bson import ObjectId
from fastapi import HTTPException
from motor.motor_asyncio import AsyncIOMotorClient, AsyncIOMotorCollection
from app.services.device_service import DeviceService
from app.api.routers.device_router import VeePooECGCaptureRequest, VeePooHistoryBatchRequest
from app.services.device_ingestion_service import DeviceIngestionError
from app.services.veepoo_capture_service import store_veepoo_ecg_capture, store_veepoo_history_batch
from app.core.patient_access import PatientAccessError

@unittest.skipUnless(os.getenv('REHAB_TEST_DEVICE_MUTATION_MONGO_URI'), 'isolated replica set required')
class DeviceMutationTransactions(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        uri = os.environ['REHAB_TEST_DEVICE_MUTATION_MONGO_URI']
        if urlsplit(uri).hostname not in {'127.0.0.1', 'localhost', '::1'}:
            raise RuntimeError('Only disposable local Mongo databases are allowed')
        self.mongo = AsyncIOMotorClient(uri, serverSelectionTimeoutMS=3000)
        self.db = self.mongo['rehab_device_mutation_' + uuid4().hex]
        self.pid, self.did = ObjectId(), ObjectId()
        self.actor = SimpleNamespace(id=str(ObjectId()), role='doctor')
        await self.db.users.insert_many([
            {'_id': ObjectId(self.actor.id), 'role': 'doctor', 'is_active': True},
            {'_id': self.pid, 'role': 'patient', 'is_active': True, 'practitioners': [self.actor.id]}])
        await self.db.devices.insert_one({'_id': self.did, 'patient_id': str(self.pid), 'status': 'active', 'settings': {'old': 'kept'}})
        self.service = DeviceService(self.db)
    async def asyncTearDown(self):
        await self.mongo.drop_database(self.db.name)
        self.mongo.close()
    async def reading(self):
        return await self.service.record_manual_reading(str(self.did), 'synthetic', '1', 'unit', datetime.utcnow(), actor=self.actor)

    async def test_veepoo_raw_captures_are_fenced_and_idempotent(self):
        hardware_id = 'AA:BB:CC:DD:EE:01'
        await self.db.devices.update_one({'_id': self.did}, {
            '$set': {'settings.veepoo_hardware_id': hardware_id}})
        device = await self.db.devices.find_one({'_id': self.did})
        now = datetime.now(timezone.utc)
        ecg = VeePooECGCaptureRequest(hardware_id=hardware_id, capture_id='ecg-1',
            sdk_type=42, completed=True, measured_at=now, packets=[{'samples': [-1.5, 0, 1.5]}])
        history = VeePooHistoryBatchRequest(hardware_id=hardware_id, capture_id='history-1',
            kind='motionRecord', sdk_type=16, read_at=now, records=[{'startTime': 'raw-device-time'}])

        self.assertEqual((await store_veepoo_ecg_capture(self.db, device, self.actor, ecg))['action'], 'stored')
        self.assertEqual((await store_veepoo_ecg_capture(self.db, device, self.actor, ecg))['action'], 'duplicate')
        self.assertEqual((await store_veepoo_history_batch(self.db, device, self.actor, history))['action'], 'stored')
        conflicting = history.model_copy(update={'records': [{'startTime': 'different'}]})
        with self.assertRaises(DeviceIngestionError) as rejected:
            await store_veepoo_history_batch(self.db, device, self.actor, conflicting)
        self.assertEqual(rejected.exception.status_code, 409)
        rows = await self.db.device_data.find().to_list(length=10)
        self.assertEqual({row['data_type'] for row in rows}, {'ecg_waveform', 'veepoo_history'})
        self.assertTrue(all(row['patient_id'] == str(self.pid) and row['unit'] is None for row in rows))
        self.assertEqual(await self.db.health_data.count_documents({}), 0)

    async def test_unified_ecg_archive_keeps_ids_times_and_observation_boundaries(self):
        hardware_id = 'AA:BB:CC:DD:EE:01'
        await self.db.devices.update_one({'_id': self.did}, {
            '$set': {'settings.veepoo_hardware_id': hardware_id}})
        device = await self.db.devices.find_one({'_id': self.did})
        stamp = datetime.now(timezone.utc)
        ecg = VeePooECGCaptureRequest(hardware_id=hardware_id, capture_id='live-1',
            sdk_type=42, completed=True, measured_at=stamp, packets=[{'samples': [-1, 1]}])
        watch_ecg = VeePooHistoryBatchRequest(hardware_id=hardware_id, capture_id='watch-1',
            kind='ecgRecord', sdk_type=42, read_at=stamp,
            records=[{'time': '2026-11-22-9-08-07', 'wavefrom': [1, 3, -2]}])
        non_ecg = VeePooHistoryBatchRequest(hardware_id=hardware_id, capture_id='steps-1',
            kind='steps', sdk_type=8, read_at=stamp, records=[{'steps': 20}])
        await store_veepoo_ecg_capture(self.db, device, self.actor, ecg)
        await store_veepoo_history_batch(self.db, device, self.actor, watch_ecg)
        await store_veepoo_history_batch(self.db, device, self.actor, non_ecg)
        foreign = str(ObjectId())
        await self.db.device_data.insert_one({'device_id': str(self.did), 'data_type': 'ecg_waveform',
            'metadata': {'source': 'simulated', 'simulated': True}, 'timestamp': stamp})
        foreign_record = await self.db.device_data.insert_one({'device_id': foreign, 'data_type': 'ecg_waveform',
            'metadata': {'source': 'veepoo_wechat', 'capture_id': 'watch-1'}, 'timestamp': stamp})
        did = str(self.did)
        page_one = await self.service.get_device_data(did, ecg_only=True, metadata_only=True, limit=1)
        page_two = await self.service.get_device_data(
            did, ecg_only=True, metadata_only=True, before_id=page_one[0]['_id'], limit=1)
        self.assertEqual({item['metadata']['capture_id'] for item in page_one + page_two}, {'live-1', 'watch-1'})
        self.assertTrue(all(item['value'] is None for item in page_one + page_two))
        self.assertEqual(await self.service.get_device_data(did, ecg_only=True,
            before_id=str(foreign_record.inserted_id)), [])
        self.assertIsNone(await self.service.get_device_data_item(did, str(foreign_record.inserted_id)))
        for capture_id, waveform_key, waveform in [('watch-1', 'wavefrom', [1, 3, -2]), ('live-1', 'samples', [-1, 1])]:
            [saved] = await self.service.get_device_data(did, ecg_only=True, capture_id=capture_id, metadata_only=True)
            self.assertEqual(saved['metadata']['sample_count'], len(waveform))
            detail = await self.service.get_device_data_item(did, saved['_id'])
            self.assertEqual(detail['value'][0][waveform_key], waveform)
            if capture_id == 'watch-1':
                self.assertEqual(saved['metadata']['watch_record_time'], '2026-11-22T09:08:07')
                self.assertEqual(saved['metadata']['capture_time_source'], 'phone_history_read')
        [other] = await self.service.get_device_data(did, ecg_only=False, data_type='veepoo_history')
        self.assertEqual(other['metadata']['capture_id'], 'steps-1')

    async def test_archive_scopes_summary_cursor_detail_and_legacy_facts_by_patient(self):
        stamp = datetime.now(timezone.utc)
        device_id = str(self.did)
        other_id = ObjectId()
        def observation(seconds, **fields):
            return {"_id": ObjectId(), "device_id": device_id,
                    "timestamp": stamp + timedelta(seconds=seconds), "created_at": stamp,
                    "data_type": "heart_rate", "value": 78, "unit": "bpm", **fields}

        scalar = observation(5, patient_id=self.pid, metadata={
            "source": "veepoo_wechat", "capture_id": "mine", "raw_payload": {"large": "x" * 500},
        })
        wave = observation(4, patient_id=str(self.pid), data_type="ecg_waveform", value=[{"samples": [1, 2, 3]}],
                           metadata={"capture_id": "wave", "sample_count": 3})
        older = observation(3, metadata={"source": "手工登记"})
        no_proof = observation(7, metadata={"source": "veepoo_wechat", "capture_id": "unknown"})
        non_f300_import = observation(6)
        other = observation(9, patient_id=str(other_id), metadata={"capture_id": "other"})
        wrong_fact = observation(8)
        malformed = observation(10, patient_id=[str(self.pid), str(other_id)])
        await self.db.device_data.insert_many([scalar, wave, older, no_proof, non_f300_import, other, wrong_fact, malformed])
        await self.db.health_data.insert_many([
            {"_id": record["_id"], "source": "device", "device_id": device_id, "patient_id": owner,
             "metadata": {"device_data_id": str(record["_id"])}}
            for record, owner in ((older, str(self.pid)), (wrong_fact, other_id))
        ])

        first = await self.service.get_device_data(device_id, owner_patient_id=str(self.pid), summary_only=True, limit=2)
        self.assertEqual([row["_id"] for row in first], [str(scalar["_id"]), str(wave["_id"])])
        self.assertEqual(first[0]["value"], 78)
        self.assertEqual(first[0]["metadata"]["capture_id"], "mine")
        self.assertNotIn("raw_payload", first[0]["metadata"])
        self.assertIsNone(first[1]["value"])
        self.assertEqual(first[1]["metadata"]["sample_count"], 3)
        [next_row] = await self.service.get_device_data(
            device_id, owner_patient_id=self.pid, before_id=str(wave["_id"]), summary_only=True, limit=2)
        self.assertEqual(next_row["_id"], str(older["_id"]))
        self.assertEqual(await self.service.get_device_data(
            device_id, owner_patient_id=self.pid, before_id=str(other["_id"])), [])
        for record in (no_proof, non_f300_import, other, wrong_fact, malformed):
            self.assertIsNone(await self.service.get_device_data_item(
                device_id, str(record["_id"]), owner_patient_id=self.pid))
        [compatible] = await self.service.get_device_data(
            device_id, owner_patient_id=self.pid, allow_unowned_legacy=True, limit=1)
        self.assertEqual(compatible["_id"], str(non_f300_import["_id"]))
        self.assertEqual(await self.service.get_device_data(
            device_id, owner_patient_id=other_id, capture_id="mine", limit=1), [])
        detail = await self.service.get_device_data_item(
            device_id, str(wave["_id"]), owner_patient_id=self.pid)
        self.assertEqual(detail["value"], [{"samples": [1, 2, 3]}])

    async def paused_mutation(self, operation, collection_name, identifier, revoke):
        original = AsyncIOMotorCollection.update_one
        reached, proceed = asyncio.Event(), asyncio.Event()
        paused = False
        async def intercept(collection, query, update, **kwargs):
            nonlocal paused
            if not paused and collection.name == collection_name and query.get('_id') == identifier:
                paused = True; reached.set()
                await asyncio.wait_for(proceed.wait(), 5)
            return await original(collection, query, update, **kwargs)
        with patch.object(AsyncIOMotorCollection, 'update_one', intercept):
            task = asyncio.create_task(operation())
            try:
                await asyncio.wait_for(reached.wait(), 5)
                await revoke(original)
            finally:
                proceed.set()
            with self.assertRaises((HTTPException, PatientAccessError)) as raised:
                await task
            self.assertIn(raised.exception.status_code, {403, 404, 409})
    async def test_assignment_removed_during_manual_reading_rejects_write(self):
        async def revoke(original):
            await original(self.db.users, {'_id': self.pid}, {'$set': {'practitioners': []}})
        await self.paused_mutation(self.reading, 'users', self.pid, revoke)
        self.assertEqual(await self.db.device_data.count_documents({}), 0)
        self.assertEqual(await self.db.health_data.count_documents({}), 0)
    async def test_device_removed_during_manual_reading_rejects_write(self):
        async def revoke(original):
            await original(self.db.devices, {'_id': self.did}, {'$set': {'status': 'deleted'}})
        await self.paused_mutation(self.reading, 'devices', self.did, revoke)
        self.assertEqual(await self.db.device_data.count_documents({}), 0)
        self.assertEqual(await self.db.health_data.count_documents({}), 0)
    async def test_account_disabled_during_configure_rolls_back(self):
        async def operation():
            return await self.service.configure_device(str(self.did), {'new': 'blocked'}, actor=self.actor)
        async def revoke(original):
            await original(self.db.users, {'_id': ObjectId(self.actor.id)}, {'$set': {'is_active': False}})
        await self.paused_mutation(operation, 'users', ObjectId(self.actor.id), revoke)
        device = await self.db.devices.find_one({'_id': self.did})
        self.assertEqual(device['settings'], {'old': 'kept'})
    async def test_concurrent_config_merges_distinct_keys_and_preserves_manual_source(self):
        await asyncio.gather(*(self.service.configure_device(str(self.did), {key: True}, actor=self.actor) for key in ('a', 'b')))
        row = await self.db.devices.find_one({'_id': self.did})
        self.assertEqual(row['settings'], {'old': 'kept', 'a': True, 'b': True})
        reading = await self.reading()
        self.assertEqual(reading['metadata']['source'], '手工登记')
        self.assertEqual(reading['metadata']['recorded_by'], self.actor.id)
        self.assertNotIn('last_connected', row)
    async def test_new_registration_does_not_claim_a_real_connection(self):
        row = await self.service.bind_device(str(self.pid), {'device_type': '血压计', 'name': 'synthetic'}, actor=self.actor)
        self.assertIsNone(row['last_connected'])
        status = await self.service.get_device_status(row['_id'])
        self.assertEqual(status['status'], 'offline')
    async def test_health_manager_reading_allowed_but_configuration_rejected(self):
        manager = SimpleNamespace(id=str(ObjectId()), role='health_manager')
        await self.db.users.insert_one({'_id': ObjectId(manager.id), 'role': manager.role, 'is_active': True})
        await self.db.users.update_one({'_id': self.pid}, {'$set': {'health_managers': [manager.id]}})
        with self.assertRaises(HTTPException) as raised:
            await self.service.configure_device(str(self.did), {'forbidden': True}, actor=manager)
        self.assertEqual(raised.exception.status_code, 403)
        await self.service.record_manual_reading(str(self.did), 'synthetic', '1', 'unit', datetime.utcnow(), actor=manager)
        self.assertEqual(await self.db.device_data.count_documents({}), 1)
