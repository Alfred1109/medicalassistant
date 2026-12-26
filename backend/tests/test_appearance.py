"""Exercise normal HTTP paths against a disposable database, never a configured application DB."""
import asyncio
import os
import unittest
from types import SimpleNamespace
from uuid import uuid4

import httpx
from motor.motor_asyncio import AsyncIOMotorClient

from app.core.auth import get_current_user
from app.db.mongodb import get_database
from app.main import app

URI = os.environ.get('REHAB_TEST_APPEARANCE_URI')


@unittest.skipUnless(URI, 'requires explicit loopback MongoDB')
class AppearanceTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.assertTrue(URI.startswith('mongodb://127.0.0.1:'))
        client = AsyncIOMotorClient(URI, serverSelectionTimeoutMS=5000)
        self.addCleanup(client.close)
        self.db = client['appearance_' + uuid4().hex]
        self.addAsyncCleanup(client.drop_database, self.db.name)
        self.actor = SimpleNamespace(id='admin-1', role='admin', is_active=True)
        previous = app.dependency_overrides.copy()
        self.addCleanup(setattr, app, 'dependency_overrides', previous)
        app.dependency_overrides[get_database] = lambda: self.db
        app.dependency_overrides[get_current_user] = lambda: self.actor
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='https://test')
        self.addAsyncCleanup(self.http.aclose)

    async def test_appearance(self):
        personal = '/api/settings/me'
        admin = '/api/admin/settings/appearance'
        await self.db.user_preferences.insert_one({'_id': self.actor.id, 'ui': {'theme': 'auto',
            'showAdvancedFeatures': True}, 'notifications': {'email': False}})
        await self.db.system_settings.insert_one({'_id': 'system', 'maintenance_mode': False})
        data = (await self.http.get(personal)).json()
        self.assertEqual(data['ui_revision'], 0)
        self.assertEqual(data['platform']['role_palette'], 'professional')
        payload = {'revision': 0, 'ui': {**data['platform']['ui'], 'palette': 'candy', 'compactMode': True}}
        results = await asyncio.gather(*(self.http.put(admin, json=payload) for _ in range(2)))
        self.assertEqual(sorted(r.status_code for r in results), [200, 409])
        self.assertEqual(await self.db.system_settings.find_one({'_id': 'system'}),
                         {'_id': 'system', 'maintenance_mode': False})
        self.assertEqual((await self.http.put(admin, json={'revision': 1, 'ui': {**payload['ui'],
                          'maintenance_mode': True}})).status_code, 422)
        update = {'ui_revision': 0, 'ui': {'palette': 'peach', 'compactMode': False}}
        saved = (await self.http.put(personal, json=update)).json()
        self.assertEqual(saved['platform']['ui'], payload['ui'])
        self.assertEqual(saved['ui']['theme'], 'auto')
        self.assertIs(saved['ui']['compactMode'], False)
        self.assertEqual((await self.http.put(personal, json=update)).status_code, 409)
        for invalid in ({'ui': {'palette': 'custom'}}, {'inherit': ['notifications']},
                        {'inherit': ['palette'], 'ui': {'palette': 'peach'}}):
            self.assertEqual((await self.http.put(personal, json={'ui_revision': 1, **invalid})).status_code, 422)
        reset = await self.http.put(personal, json={'inherit': ['theme','palette','compactMode'], 'ui_revision': 1})
        self.assertEqual(reset.json()['ui'], {'showAdvancedFeatures': True})
        self.assertEqual(reset.json()['notifications'], {'email': False})
        self.assertEqual((await self.http.put(personal, json={'ui': {'theme':'dark'}})).status_code, 200)
        for role in ('doctor', 'health_manager', 'patient'):
            self.actor = SimpleNamespace(id=role, role=role, is_active=True)
            self.assertEqual((await self.http.put(admin, json=payload)).status_code, 403)
            fresh = (await self.http.get(personal)).json()
            self.assertEqual(fresh['ui'], {})
            self.assertEqual(fresh['platform']['ui'], payload['ui'])
            self.assertEqual(fresh['platform']['role_palette'], 'peach' if role == 'patient' else 'professional')
            saved = (await self.http.put(personal, json=update)).json()
            self.assertEqual(saved['ui'], update['ui'])

    async def test_mobile_and_web_share_only_display(self):
        from app.integrations.identity.access import mini_bearer_route
        web = '/api/settings/me'
        mobile = web + '/appearance'
        for method in ('GET', 'PUT'):
            self.assertTrue(mini_bearer_route(method, mobile))
            self.assertFalse(mini_bearer_route(method, web))
            self.assertFalse(mini_bearer_route(method, '/api/admin/settings/appearance'))
        self.assertFalse(mini_bearer_route('POST', mobile))
        await self.http.put(web, json={'ui': {'language': 'en-US', 'theme': 'auto'}, 'notifications': {'email': True}})
        data = (await self.http.get(mobile)).json()
        self.assertNotIn('notifications', data)
        self.assertEqual(data['ui'], {'theme': 'auto'})
        self.assertEqual(data['platform']['ui'], {'palette': 'role', 'theme': 'light', 'reading': 'system'})
        change = {'ui_revision': data['ui_revision'], 'ui': {'palette': 'candy'}}
        for extra in ({'notifications': {}}, {'ui': {'language': 'zh-CN'}}, {'inherit': ['palette']},
                      {'inherit': ['compactMode']}, {'ui': {'palette': None}}):
            self.assertEqual((await self.http.put(mobile, json={**change, **extra})).status_code, 422)
        saved = await self.http.put(mobile, json=change)
        self.assertEqual(saved.json()['ui'], {'theme': 'auto', 'palette': 'candy'})
        self.assertEqual((await self.http.put(mobile, json=change)).status_code, 409)
        row = (await self.http.get(web)).json()
        self.assertEqual(row['ui'], {'theme': 'auto', 'language': 'en-US', 'palette': 'candy'})
        self.assertEqual(row['notifications'], {'email': True})
        await self.http.put(mobile, json={'ui_revision': row['ui_revision'], 'ui': {}, 'inherit': ['palette']})
        self.assertNotIn('palette', (await self.http.get(web)).json()['ui'])

    async def test_h5_style_uses_only_validated_display_values(self):
        from app.integrations.mobile_page import account_style, message_page
        actor = {'_id': self.actor.id, 'role': 'admin'}
        await self.http.put('/api/settings/me', json={'ui_revision': 0, 'ui': {'palette': 'candy', 'theme': 'dark'}})
        style = await account_style(self.db, actor, 'example')
        self.assertIn('<style nonce="example">', style)
        self.assertIn('--accent:#FF9FCD;', style)
        self.assertNotIn('prefers-color-scheme', style)
        await self.db.user_preferences.update_one({'_id': self.actor.id},
            {'$set': {'ui.palette': '</style><script>', 'ui.theme': 'auto'}})
        style = await account_style(self.db, actor)
        self.assertNotIn('<script>', style)
        # The administrator's role palette is professional blue; arbitrary
        # persisted palette strings must never be interpolated into the CSS.
        self.assertIn('--accent:#095EC4;', style)
        self.assertIn('prefers-color-scheme', style)
        self.assertIn('&lt;script&gt;', message_page('<script>'))

    async def test_reading_is_independent_revisioned_and_compatible(self):
        web, mini = '/api/settings/me', '/api/settings/me/appearance'
        admin = '/api/admin/settings/appearance'
        old = dict(palette='role', theme='auto', language='zh-CN', compactMode=True, enableAnimations=True)
        await self.db.system_settings.insert_one({'_id': 'appearance', 'ui': old})
        self.assertEqual((await self.http.get(mini)).json()['platform']['ui']['reading'], 'system')
        response = await self.http.put(admin, json={'revision': 0, 'ui': {**old, 'reading': 'comfortable'}})
        self.assertEqual(response.status_code, 200)
        # An older admin client that doesn't know about reading must not reset it.
        response = await self.http.put(admin, json={'revision': 1, 'ui': {**old, 'theme':'dark'}})
        self.assertEqual(response.json()['ui']['reading'], 'comfortable')
        self.assertEqual((await self.http.put(web, json={'ui': {'reading':'large'}})).status_code, 422)
        for endpoint in [web, mini]:
            bad = await self.http.put(endpoint, json={'ui_revision': 0, 'ui': {'reading':'bogus'}})
            self.assertEqual(bad.status_code, 422)
        change = {'ui_revision': 0, 'ui': {'reading':'large'}}
        self.assertEqual((await self.http.put(mini, json=change)).json()['ui'], {'reading':'large'})
        from app.integrations.mobile_page import account_style
        style = await account_style(self.db, {'_id': self.actor.id, 'role': self.actor.role})
        self.assertIn('font-size:max(125%, 20px)', style)
        self.assertEqual((await self.http.put(web, json=change)).status_code, 409)
        self.assertEqual((await self.http.get(web)).json()['ui']['reading'], 'large')
        await self.http.put(web, json={'ui_revision': 1, 'inherit':['reading']})
        self.assertEqual((await self.http.get(mini)).json()['ui'], {})
        self.assertEqual((await self.http.get(mini)).json()['platform']['ui']['reading'], 'comfortable')
