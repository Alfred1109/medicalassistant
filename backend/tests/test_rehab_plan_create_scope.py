"""Create route role and patient checks with isolated synthetic dependencies."""
import unittest
from unittest.mock import AsyncMock, patch
from app.core.patient_access import PatientAccessError
import test_rehab_agent_auth_contract as fixtures


class RehabCreateScopeTests(unittest.IsolatedAsyncioTestCase):
    setUp = fixtures.RehabAgentAuthContractTests.setUp
    asyncTearDown = fixtures.RehabAgentAuthContractTests.asyncTearDown
    auth = fixtures.RehabAgentAuthContractTests.auth
    set_operator = fixtures.RehabAgentAuthContractTests.set_operator
    plan_payload = fixtures.RehabAgentAuthContractTests.plan_payload

    async def test_admin_requires_active_patient_and_allows_unbound(self):
        self.set_operator('admin')
        with patch('app.api.routers.rehabilitation_router.load_patient_doc', new=AsyncMock()) as load:
            for patient in ({'patient_id':'clinical-patient', 'status':'active'}, {'is_active':True}):
                load.return_value = patient
                response = await self.client.post('/api/rehabilitation/plans', json=self.plan_payload(), headers=self.auth())
                self.assertEqual(response.status_code, 200, response.text)
            self.rehab_service.create_rehab_plan.reset_mock()
            load.return_value = {'is_active':False}
            response = await self.client.post('/api/rehabilitation/plans', json=self.plan_payload(), headers=self.auth())
            self.assertEqual(response.status_code, 404)
            self.rehab_service.create_rehab_plan.assert_not_awaited()
            load.side_effect = PatientAccessError('患者不存在', error_code='PATIENT_NOT_FOUND', status_code=404)
            response = await self.client.post('/api/rehabilitation/plans', json=self.plan_payload(), headers=self.auth())
            self.assertEqual(response.status_code, 404)
            self.rehab_service.create_rehab_plan.assert_not_awaited()

    async def test_patient_cannot_create_even_for_self(self):
        self.set_operator('patient')
        response = await self.client.post('/api/rehabilitation/plans', json=self.plan_payload(), headers=self.auth())
        self.assertEqual(response.status_code, 403)
        self.rehab_service.create_rehab_plan.assert_not_awaited()
