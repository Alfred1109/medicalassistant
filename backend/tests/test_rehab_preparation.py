"""Synthetic role, scope and workflow cases for the preparation projection."""
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

from bson import ObjectId
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.api.routers.rehab_report_router import router
from app.core.auth import get_current_active_user
from app.core.clinical_scope import clinical_scope, clinical_scope_from_grants
from app.core.exceptions import AppBaseException
from app.db.mongodb import get_database
from app.services.rehab_preparation import has_reviewed_icf, list_preparation


class Cursor:
    def __init__(self, rows):
        self.rows = list(rows)
        self.index = 0

    def sort(self, key, direction):
        self.rows.sort(key=lambda row: str(row.get(key, '')), reverse=direction < 0)
        return self

    def __aiter__(self):
        self.index = 0
        return self

    async def __anext__(self):
        if self.index == len(self.rows):
            raise StopAsyncIteration
        row = self.rows[self.index]
        self.index += 1
        return row

    async def to_list(self, length=None):
        return self.rows if length is None else self.rows[:length]


def matches(row, query):
    for key, expected in query.items():
        actual = row.get(key)
        if isinstance(expected, dict):
            if '$in' in expected:
                actual_values = actual if isinstance(actual, list) else [actual]
                if not any(value in expected['$in'] for value in actual_values):
                    return False
            if '$ne' in expected and actual == expected['$ne']:
                return False
            if '$gt' in expected and (actual is None or actual <= expected['$gt']):
                return False
        elif actual != expected:
            return False
    return True


class Collection:
    def __init__(self, rows=()):
        self.rows = list(rows)
        self.calls = 0

    def find(self, query, projection=None, **kwargs):
        self.calls += 1
        return Cursor(row for row in self.rows if matches(row, query))

    async def find_one(self, query, projection=None, **kwargs):
        rows = self.find(query, projection, **kwargs).rows
        return rows[0] if rows else None


class FakeContext:
    def __init__(self, ids, canonical=False):
        self.ids = ids
        self.is_canonical = canonical

    async def assigned_scope_ids(self, actor, role, **kwargs):
        return self.ids

    def entity_id(self, doc):
        return str(doc['patient_id'] if self.is_canonical else doc['_id'])


def build(canonical=False):
    # Identifiers sort in the same deterministic order independently of names.
    ids = [str(ObjectId(f'{i:024x}')) for i in range(1, 15)]
    doctor = SimpleNamespace(id='doctor-id', role='doctor')
    account = {'_id': 'doctor-id', 'role': 'doctor', 'is_active': True,
               'source_project_id': 'p1', 'source_center_id': 1}
    patients = [{'_id': ObjectId(pid), 'patient_id': pid, 'role': 'patient', 'name': f'患者{i}',
                 'is_active': True, 'status': 'active', 'source_project_id': 'p1', 'source_center_id': 1,
                 'practitioners': ['doctor-id'], 'health_managers': ['doctor-id']}
                for i, pid in enumerate(ids)]
    patients[8]['source_project_id'] = 'p2'  # assigned does not bypass project boundary
    patients[9]['source_center_id'] = 2     # one explicit center grant
    patients[10]['source_center_id'] = 2    # duplicate grants deny access
    patients[11]['is_active'] = False
    patients[11]['status'] = 'inactive'
    today = datetime.now(timezone.utc)
    grants = [{ 'patient_id': ids[9], 'source_center_id': 2, 'target_center_id': 1,
                'status': 'active', 'expires_at': today + timedelta(days=1)},
              *[{'patient_id': ids[10], 'source_center_id': 2, 'target_center_id': 1,
                 'status': 'active', 'expires_at': today + timedelta(days=1)} for _ in range(2)]]
    draft, active, completed, other, initial_plan = [ObjectId() for _ in range(5)]
    db = SimpleNamespace(
        users=Collection(patients), clinical_patients=Collection(patients), center_grants=Collection(grants),
        clinical_patient_intakes=Collection([{'_id': ids[1], 'status': 'pending'}, {'_id': ids[2], 'status': 'approved'}]),
        clinical_charts=Collection([{'_id': ids[i], 'revision': 1} for i in [3,4,5,6,7,8,9,10,11,12,13]]),
        icf_assessments=Collection([{'patient_id': ids[i], 'review_status': 'reviewed'} for i in [4,5,8,9,10,11]] +
            [{'patient_id': ids[3], 'review_status': 'draft'}, {'patient_id': ids[12], 'review_status': 'reviewed', 'deleted': True}]),
        rehab_plans=Collection([
            {'_id': draft, 'patient_id': ids[5], 'status': 'draft'},
            {'_id': active, 'patient_id': ids[6], 'status': 'active', 'published_version_id': str(ObjectId())},
            {'_id': completed, 'patient_id': ids[7], 'status': 'completed', 'published_version_id': str(ObjectId())},
            {'_id': other, 'patient_id': ids[8], 'status': 'draft'},
            {'_id': initial_plan, 'patient_id': ids[13], 'status': 'draft'},
        ]),
        rehab_assessments=Collection([
            {'patient_id': ids[12], 'plan_id': str(other), 'assessment_type': 'initial'},
            {'patient_id': ids[13], 'plan_id': str(initial_plan), 'assessment_type': 'initial'},
        ]),
    )
    return db, ids, doctor, account, FakeContext(ids, canonical), draft, initial_plan


class PreparationTests(unittest.IsolatedAsyncioTestCase):
    async def test_scopes_pagination_and_current_evidence_in_both_patient_domains(self):
        for canonical in (False, True):
            db, ids, actor, account, context, draft, initial_plan = build(canonical)
            with patch('app.services.rehab_preparation.patient_domain_context', return_value=context), \
                 patch('app.services.rehab_preparation.resolve_unique_account', return_value=account):
                page = await list_preparation(db, actor, 0, 50)
                by_id = {item['patient_id']: item for item in page['items']}
                self.assertEqual({pid: item['step'] for pid, item in by_id.items()}, {
                    ids[1]: 'intake', ids[2]: 'chart', ids[3]: 'assess', ids[4]: 'create',
                    ids[5]: 'draft', ids[9]: 'create', ids[12]: 'assess', ids[13]: 'draft'})
                self.assertEqual(by_id[ids[5]]['plan_id'], str(draft))
                self.assertEqual(by_id[ids[13]]['plan_id'], str(initial_plan))
                self.assertEqual(page['total'], 8)
                first = await list_preparation(db, actor, 0, 3)
                second = await list_preparation(db, actor, 3, 3)
                last = await list_preparation(db, actor, 6, 3)
                self.assertEqual(first['items'] + second['items'] + last['items'], page['items'])
                self.assertEqual([first['total'], second['total'], last['total']], [8, 8, 8])
                # One batch read per collection per request, independent of roster size.
                self.assertLessEqual(db.rehab_assessments.calls, 4)
                self.assertLessEqual(db.center_grants.calls, 4)
                self.assertTrue(await has_reviewed_icf(db, ids[4]))
                self.assertFalse(await has_reviewed_icf(db, ids[3]))
                self.assertFalse(await has_reviewed_icf(db, ids[12]))

    async def test_reviewed_icf_accepts_both_identifier_shapes(self):
        db, ids, *_ = build()
        db.icf_assessments.rows.append({'patient_id': ObjectId(ids[3]), 'review_status': 'reviewed'})
        self.assertTrue(await has_reviewed_icf(db, ids[3]))

    async def test_manager_cannot_receive_intake_review(self):
        db, ids, actor, account, context, *_ = build()
        actor.role = account['role'] = 'health_manager'
        with patch('app.services.rehab_preparation.patient_domain_context', return_value=context), \
             patch('app.services.rehab_preparation.resolve_unique_account', return_value=account):
            result = await list_preparation(db, actor)
        self.assertNotIn(ids[1], {item['patient_id'] for item in result['items']})
        self.assertNotIn('intake', {item['step'] for item in result['items']})

    async def test_invalid_roles_or_disabled_account_cannot_read(self):
        db, ids, actor, account, context, *_ = build()
        actor.role = 'patient'
        with self.assertRaises(AppBaseException):
            await list_preparation(db, actor)
        actor.role = 'doctor'
        account['is_active'] = False
        with patch('app.services.rehab_preparation.patient_domain_context', return_value=context), \
             patch('app.services.rehab_preparation.resolve_unique_account', return_value=account):
            with self.assertRaises(AppBaseException):
                await list_preparation(db, actor)

    async def test_batch_scope_decision_matches_single_patient_scope(self):
        now = datetime.now(timezone.utc)
        viewer = {'source_project_id': 'p', 'source_center_id': 1}
        for patient, grants in [
            ({}, []),
            ({'source_project_id': 'other'}, []),
            ({'source_center_id': 2}, []),
            ({'source_center_id': 2}, [{'patient_id': 'id', 'source_center_id': 2,
               'target_center_id': 1, 'status': 'active', 'expires_at': now + timedelta(days=1)}]),
            ({'source_center_id': 2}, [{'patient_id': 'id', 'source_center_id': 2,
               'target_center_id': 1, 'status': 'active', 'expires_at': now - timedelta(days=1)}]),
        ]:
            db = SimpleNamespace(center_grants=Collection(grants))
            valid = sum(row['expires_at'] > now for row in grants)
            self.assertEqual(await clinical_scope(db, 'id', patient, viewer, 'doctor'),
                             clinical_scope_from_grants(patient, viewer, 'doctor', valid))

    async def test_preparation_route_precedes_report_detail(self):
        db, ids, actor, account, context, *_ = build()
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_current_active_user] = lambda: actor
        app.dependency_overrides[get_database] = lambda: db
        with patch('app.services.rehab_preparation.patient_domain_context', return_value=context), \
             patch('app.services.rehab_preparation.resolve_unique_account', return_value=account):
            async with AsyncClient(transport=ASGITransport(app=app), base_url='https://test') as client:
                response = await client.get('/rehabilitation/reports/preparation?skip=0&limit=2')
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json()['total'], 8)
                self.assertEqual(len(response.json()['items']), 2)
