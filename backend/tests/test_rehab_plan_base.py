"""Real Mongo base-plan contract; only an explicitly supplied loopback replica set.

    REHAB_TEST_PATIENT_FEEDBACK_URI=mongodb://127.0.0.1:<port>/?replicaSet=<name>&directConnection=true \
      python -m pytest tests/test_rehab_plan_base.py

Every test uses and drops only its own UUID-suffixed database. No existing application
or named URI database is read or modified.
"""
import os
import unittest
from datetime import datetime
from types import SimpleNamespace
from uuid import uuid4

from bson import ObjectId
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from httpx import ASGITransport, AsyncClient
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo.uri_parser import parse_uri

from app.api.dependencies import get_rehabilitation_service
from app.api.routers.rehabilitation_router import router as rehabilitation_router
from app.api.routers.rehab_publication_router import router as rehab_publication_router
from app.core.auth import get_current_active_user
from app.core.exceptions import AppBaseException
from app.db.mongodb import get_database
from app.services.rehabilitation_service import RehabilitationService

URI = os.environ.get('REHAB_TEST_PATIENT_FEEDBACK_URI')


@unittest.skipUnless(URI, 'set REHAB_TEST_PATIENT_FEEDBACK_URI to an isolated local replica set')
class BasePlanMongoTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        # URI parsing rejects multi-host non-loopback seeds and SRV; force direct
        # connections so replica-set discovery cannot expand the allowed host set.
        if not URI.startswith('mongodb://'):
            self.fail('only a mongodb:// loopback test URI is accepted')
        try:
            parsed = parse_uri(URI)
        except Exception as exc:
            self.fail(f'invalid isolated test URI: {exc}')
        if len(parsed['nodelist']) != 1 or parsed['nodelist'][0][0] not in ('localhost', '127.0.0.1', '::1'):
            self.fail('only one explicit loopback MongoDB host is accepted')
        self.mongo = AsyncIOMotorClient(URI, directConnection=True, serverSelectionTimeoutMS=3000)
        db_name = 'rehab_plan_base_test_' + uuid4().hex
        self.db = self.mongo[db_name]

        async def cleanup():
            try:
                await self.mongo.drop_database(db_name)
            finally:
                self.mongo.close()
        self.addAsyncCleanup(cleanup)
        self.patient, self.other, self.admin, self.doctor = [ObjectId() for _ in range(4)]
        await self.db.users.insert_many([
            {'_id': self.patient, 'role': 'patient', 'is_active': True, 'name': '合成患者',
             'practitioners': [str(self.doctor)]},
            {'_id': self.other, 'role': 'patient', 'is_active': True, 'name': '另一合成患者'},
            {'_id': self.admin, 'role': 'admin', 'is_active': True},
            {'_id': self.doctor, 'role': 'doctor', 'is_active': True},
        ])
        self.actor = SimpleNamespace(id=str(self.admin), role='admin', is_active=True)
        self.service = RehabilitationService(self.db)
        app = FastAPI()
        app.include_router(rehabilitation_router, prefix='/api/rehabilitation')
        app.include_router(rehab_publication_router, prefix='/api')
        app.dependency_overrides[get_current_active_user] = lambda: self.actor
        app.dependency_overrides[get_database] = lambda: self.db
        app.dependency_overrides[get_rehabilitation_service] = lambda: self.service

        @app.exception_handler(AppBaseException)
        async def domain_error(_request, error):
            return JSONResponse(status_code=error.status_code,
                                content={'error': error.error_code, 'message': error.message})

        self.client = AsyncClient(transport=ASGITransport(app=app), base_url='http://test')
        self.addAsyncCleanup(self.client.aclose)

    def payload(self):
        return {'patient_id': str(self.patient), 'name': '合成方案', 'description': '实际保存的说明',
                'goal': '合成目标', 'start_date': '2026-01-02T08:00:00',
                'end_date': '2026-03-04T08:00:00', 'condition': '合成康复需求',
                'frequency': '每周两次', 'status': 'draft', 'exercises': [],
                'notes': '内部记录', 'metadata': {'origin': 'isolated-test'}}

    async def create(self):
        response = await self.client.post('/api/rehabilitation/plans', json=self.payload())
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    async def test_create_update_revision_conflict_and_patient_draft_privacy(self):
        created = await self.create()
        plan_id = created['_id']
        stored = await self.db.rehab_plans.find_one({'_id': ObjectId(plan_id)})
        for key in ('patient_id', 'name', 'description', 'goal', 'condition', 'frequency',
                    'status', 'exercises', 'notes', 'metadata'):
            self.assertEqual(stored[key], self.payload()[key], key)
        self.assertEqual(stored['start_date'], datetime(2026, 1, 2, 8))
        self.assertEqual(stored['end_date'], datetime(2026, 3, 4, 8))
        self.assertEqual(stored.get('content_revision', 0), 0)
        update = {'name': '修订方案', 'description': '修订说明', 'goal': '修订目标',
                  'condition': '修订需求', 'frequency': '每周三次',
                  'end_date': '2026-04-05T08:00:00', 'expected_content_revision': 0}
        response = await self.client.put('/api/rehabilitation/plans/' + plan_id, json=update)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['content_revision'], 1)
        after = await self.db.rehab_plans.find_one({'_id': ObjectId(plan_id)})
        for key in ('name', 'description', 'goal', 'condition', 'frequency'):
            self.assertEqual(after[key], update[key], key)
        self.assertEqual(after['end_date'], datetime(2026, 4, 5, 8))
        self.assertEqual(after['status'], 'draft')
        self.assertNotIn('expected_content_revision', after)
        stale = await self.client.put('/api/rehabilitation/plans/' + plan_id,
                                      json={**update, 'name': '不应覆盖'})
        self.assertEqual(stale.status_code, 409, stale.text)
        self.assertEqual(stale.json()['error'], 'REHAB_PLAN_CONFLICT')
        self.assertEqual(await self.db.rehab_plans.find_one({'_id': ObjectId(plan_id)}), after)

        self.actor = SimpleNamespace(id=str(self.patient), role='patient', is_active=True)
        listing = await self.client.get('/api/rehabilitation/publications/my-plans')
        self.assertEqual(listing.status_code, 200, listing.text)
        self.assertEqual((listing.json()['total'], listing.json()['items']), (0, []))
        detail = await self.client.get('/api/rehabilitation/publications/my-plans/' + plan_id)
        self.assertEqual(detail.status_code, 404, detail.text)
        self.assertEqual(detail.json()['error'], 'REHAB_PUBLICATION_NOT_FOUND')

    async def test_counts_prefer_published_exercise_items_and_never_infer_zero_from_broken_links(self):
        version = ObjectId()
        published, mismatch, legacy, draft, withdrawn = [ObjectId() for _ in range(5)]
        base = {'patient_id': str(self.patient), 'status': 'active', 'exercises': [{'name': '旧练习'}]}
        await self.db.rehab_plans.insert_many([
            {**base, '_id': published, 'published_version_id': str(version), 'exercises': [],
             'active_draft_version_id': str(ObjectId())},
            {**base, '_id': mismatch, 'published_version_id': str(version)},
            {**base, '_id': legacy},
            {**base, '_id': draft, 'active_draft_version_id': str(ObjectId())},
            {**base, '_id': withdrawn, 'has_publication_history': True},
        ])
        await self.db.rehab_plan_versions.insert_one({
            '_id': version, 'plan_id': str(published), 'patient_id': str(self.patient),
            'workflow': 'patient_publication', 'status': 'published',
            'items_snapshot': [{'intervention_type': kind} for kind in ['exercise', 'diet', 'exercise']],
        })
        for sort in ('exercises', 'startDate'):
            page = await self.client.get('/api/rehabilitation/plans/page', params={'sort': sort})
            self.assertEqual(page.status_code, 200, page.text)
            items = page.json()['items']
            if sort == 'exercises':
                self.assertEqual([row['_id'] for row in items[:2]], [str(published), str(legacy)])
            self.assertEqual({row['_id']: (row['exercise_source'], row['exercise_count']) for row in items}, {
                str(published): ('published', 2), str(mismatch): ('published', None),
                str(legacy): ('base', 1), str(draft): ('draft', None), str(withdrawn): ('inactive', None)})
            for item in items:
                self.assertFalse({'__snapshot', '__version', 'items_snapshot', 'exercises'}.intersection(item))

    async def test_actual_mongo_search_count_scope_and_stable_pages(self):
        # Equal sort keys stress the _id tie-breaker over more than one page.
        rows = [{'_id': ObjectId(), 'patient_id': str(self.patient), 'name': '相同名称',
                 'description': '匹配描述 [精确]', 'status': 'draft',
                 'start_date': datetime(2026, 1, 1), 'exercises': []} for _ in range(101)]
        rows += [{'_id': ObjectId(), 'patient_id': str(self.other), 'name': '相同名称',
                  'description': '匹配描述 [精确]', 'status': 'draft', 'exercises': []},
                 {'_id': ObjectId(), 'patient_id': str(self.patient), 'name': '非草稿',
                  'description': '匹配描述 [精确]', 'status': 'active', 'exercises': []}]
        rows[0].update(exercises=[{"name": "仅详情"}], notes="内部备注", metadata={"source": "test"})
        await self.db.rehab_plans.insert_many(rows)
        self.actor = SimpleNamespace(id=str(self.doctor), role='doctor', is_active=True)
        ranked = await self.client.get('/api/rehabilitation/plans/page?sort=exercises&limit=1')
        first = ranked.json()['items'][0]
        self.assertEqual(first['exercise_count'], 1)
        self.assertFalse({'notes', 'exercises', 'metadata', '__page_sort'}.intersection(first))
        collected = []
        for offset in range(0, 101, 20):
            response = await self.client.get('/api/rehabilitation/plans/page', params={
                'q': '[精确]', 'status': 'draft', 'sort': 'name', 'skip': offset, 'limit': 20})
            self.assertEqual(response.status_code, 200, response.text)
            body = response.json()
            self.assertEqual(body['total'], 101)
            self.assertEqual((body['skip'], body['limit']), (offset, 20))
            collected += [entry['_id'] for entry in body['items']]
        expected = sorted(str(row['_id']) for row in rows[:101])
        self.assertEqual(collected, expected)
        self.assertEqual(len(set(collected)), 101)
        again = await self.client.get('/api/rehabilitation/plans/page', params={
            'q': '[精确]', 'status': 'draft', 'sort': 'name', 'skip': 20, 'limit': 20})
        self.assertEqual([entry['_id'] for entry in again.json()['items']], expected[20:40])
        none = await self.client.get('/api/rehabilitation/plans/page', params={'q': '[不存在]', 'limit': 20})
        self.assertEqual((none.json()['total'], none.json()['items']), (0, []))
