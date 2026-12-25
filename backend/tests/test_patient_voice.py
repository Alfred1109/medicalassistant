import shutil
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
import httpx

from app.api.routers.patient_voice_router import router, _slot
from app.core.auth import get_current_active_user
from app.integrations.identity.access import mini_bearer_route
from app.services import patient_voice


PATH = '/api/patient-voice/transcribe'


class VoiceTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.actor = SimpleNamespace(role='patient')
        app = FastAPI()
        app.include_router(router, prefix='/api')
        app.dependency_overrides[get_current_active_user] = lambda: self.actor
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test')
        self.addAsyncCleanup(self.client.aclose)

    async def post(self, audio=b'example', content_type='audio/webm;codecs=opus'):
        return await self.client.post(PATH, content=audio, headers={'Content-Type': content_type})

    async def test_original_and_optional_wording(self):
        raw = '嗯，我昨儿晚上走了三百步，今天没有头疼，左脚脖子有点儿酸'
        with patch.object(patient_voice, 'transcribe', return_value=raw):
            res = await self.post()
        self.assertEqual(res.headers['cache-control'], 'no-store')
        self.assertEqual(res.json(), {'transcript': raw,
            'standard_text': '我昨天晚上走了三百步，今天没有头痛，左脚踝有点酸。'})
        self.assertEqual(patient_voice.standard_expression('今儿做完训练以后有点儿累但是没头疼'),
                         '今天完成训练后有点累，但是没头痛。')
        self.assertEqual(patient_voice.standard_expression('我膝盖疼咋办'), '我膝盖痛，该怎么办？')
        for phrase in ('今天血压 125/80，不太确定。', '好像没有不舒服？', '我没吃药，走了 2.5 公里。', '我该怎么办？', '不但是昨天，今天也累。'):
            self.assertEqual(patient_voice.standard_expression(phrase), phrase)

    async def test_patient_only_and_exact_scope(self):
        self.assertTrue(mini_bearer_route('POST', PATH))
        self.assertFalse(mini_bearer_route('GET', PATH))
        self.assertFalse(mini_bearer_route('POST', PATH + '/save'))
        self.actor.role = 'doctor'
        with patch.object(patient_voice, 'transcribe') as transcribe:
            self.assertEqual((await self.post()).status_code, 403)
            transcribe.assert_not_called()

    async def test_limits_and_failure_recovery(self):
        with patch.object(patient_voice, 'transcribe', side_effect=RuntimeError('sensitive')) as transcribe:
            self.assertEqual((await self.post(b'')).status_code, 422)
            self.assertEqual((await self.post(content_type='application/json')).status_code, 415)
            self.assertEqual((await self.post(b'x' * 2097153)).status_code, 413)
            with _slot:
                self.assertEqual((await self.post()).status_code, 429)
            transcribe.assert_not_called()
            response = await self.post()
            self.assertEqual(response.status_code, 503)
            self.assertNotIn('sensitive', response.text)
            transcribe.side_effect = patient_voice.UnclearAudio
            self.assertEqual((await self.post()).status_code, 422)

    @unittest.skipUnless(shutil.which('ffmpeg'), 'local audio decoder not installed')
    async def test_bad_container_never_reaches_model(self):
        with patch.object(patient_voice, '_recognizer') as recognizer:
            self.assertEqual((await self.post(b'not audio')).status_code, 422)
            recognizer.assert_not_called()
