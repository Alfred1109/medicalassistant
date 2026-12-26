"""Paginated route contract, using only synthetic in-memory collections."""
import copy
import re
import unittest
from datetime import datetime
from pymongo.errors import AutoReconnect
import test_rehab_plan_list_scope as fixtures
from test_rehab_plan_list_scope import Collection, Cursor, DOCTOR, PATIENT_A, PATIENT_B, PATIENT_C


class PageCollection(Collection):
    def filtered(self, query):
        def match(row):
            for key, value in query.items():
                if key == '$or':
                    if not any(re.search(next(iter(item.values()))['$regex'], str(row.get(field, '')), re.I)
                               for item in value for field in item):
                        return False
                elif isinstance(value, dict) and '$in' in value:
                    if row.get(key) not in value['$in']:
                        return False
                elif row.get(key) != value:
                    return False
            return True
        return [copy.deepcopy(row) for row in self.documents if match(row)]

    def aggregate(self, pipeline):
        self.pipeline = copy.deepcopy(pipeline)
        rows = self.filtered(pipeline[0]['$match'])
        expression = pipeline[1]['$project']['__page_sort']
        page = pipeline[-1]['$facet']['items']
        by_count = 'exercise_count' in page[0]['$sort']
        if by_count:
            key = lambda row: len(row.get('exercises') or [])
        elif '$ifNull' in expression:
            key = lambda row: row.get('name') or row.get('title') or ''
        else:
            key = lambda row: row.get('start_date') or row.get('startDate') or datetime.min
        rows.sort(key=lambda row: str(row['_id']))
        rows.sort(key=key, reverse=by_count)
        skip, limit = page[1]['$skip'], page[2]['$limit']
        return Cursor([{'items': rows[skip:skip + limit], 'count': [{'total': len(rows)}]}])


class RehabPlanPageTests(unittest.IsolatedAsyncioTestCase):
    auth = fixtures.RehabPlanListScopeTests.auth
    get = fixtures.RehabPlanListScopeTests.get
    asyncTearDown = fixtures.RehabPlanListScopeTests.asyncTearDown

    async def asyncSetUp(self):
        await fixtures.RehabPlanListScopeTests.asyncSetUp(self)
        original = self.database.rehab_plans.documents
        self.database.rehab_plans = PageCollection(original + [
            {'_id': __import__('bson').ObjectId(), 'patient_id': PATIENT_A, 'name': f'计划 {i:03}',
             'description': '特殊描述' if i == 100 else '普通', 'status': 'active', 'exercises': []}
            for i in range(101)
        ] + [{'_id': __import__('bson').ObjectId(), 'patient_id': PATIENT_C,
              'name': '受限结果', 'description': '特殊描述', 'status': 'active'}])
        self.service.plans_collection = self.database.rehab_plans

    async def test_page_scope_count_search_order_and_legacy_compatibility(self):
        result = await self.get('doctor', DOCTOR, '/page?limit=20&skip=100&status=active&sort=name')
        self.assertEqual(result.status_code, 200, result.text)
        body = result.json()
        self.assertEqual(body['total'], 101)
        self.assertEqual([row['name'] for row in body['items']], ['计划 100'])
        query = self.database.rehab_plans.pipeline[0]['$match']
        self.assertEqual(query['patient_id'], {'$in': [PATIENT_A, PATIENT_B]})
        self.assertEqual(self.database.rehab_plans.pipeline[2]['$facet']['count'], [{'$count': 'total'}])
        self.assertEqual(self.database.rehab_plans.pipeline[2]['$facet']['items'][0]['$sort'], {'__page_sort': 1, '_id': 1})
        result = await self.get('doctor', DOCTOR, '/page?q=特殊描述')
        self.assertEqual(result.json()['total'], 1)  # excluded other patient's matching plan
        self.assertEqual(result.json()['items'][0]['name'], '计划 100')
        result = await self.get('doctor', DOCTOR, '/page?q=%5B')  # literal, not regex injection
        self.assertEqual(result.json()['total'], 0)
        self.assertIsInstance((await self.get('doctor', DOCTOR, '?limit=1')).json(), list)
        self.assertEqual((await self.get('patient', PATIENT_A, '/page')).status_code, 403)
        self.assertEqual((await self.get('doctor', DOCTOR, '/page?limit=101')).status_code, 422)

    async def test_database_failure_is_not_an_empty_list(self):
        def broken(_query):
            raise AutoReconnect('synthetic')
        self.database.rehab_plans.aggregate = broken
        response = await self.get('doctor', DOCTOR, '/page')
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()['error'], 'REHAB_PLAN_READ_FAILED')
