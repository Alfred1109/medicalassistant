"""Opt-in real source login to reviewed fill task; disposable data only."""
import os,time
import json
from urllib.parse import urljoin, urlsplit, parse_qs
import sqlite3
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import patch
import httpx
from bson import ObjectId
from pymongo import MongoClient
from tests import test_oidc_source_interop as base
from app.integrations.forms.client import FormPlatformClient
from app.integrations.forms.router import get_form_platform_client
from app.integrations.forms.patient_links import bind_reviewed_patient,PatientLinkRequest
from app.integrations.forms.form_bindings import bind_form,FormBindingRequest
from app.integrations.forms.catalog_service import form_version
from app.integrations.identity.bindings import manage_binding

SCRIPT=base.SOURCE_SCRIPT.replace("'name':'Synthetic Rehabman'","'name':'Synthetic Rehabman','integration_client_id':'test-catalog-client'")
SCRIPT=SCRIPT.replace("    user=User(username='interop_user',email='interop@example.invalid',role=User.ROLE_USER,is_active=True)\n    user.set_password('Synthetic-Interop-User-Password-42');db.session.add(user);db.session.commit();uid=user.id",'''    import importlib.util
    spec=importlib.util.spec_from_file_location('fill_fixture',root/'tests/test_integration_catalog_api.py')
    fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
    data=fixture._make_base_data(capability_profile='fill');ids={key:getattr(value,'id',None) for key,value in data.items()}
    user=data['operator'];user.username='interop_user';user.set_password('Synthetic-Interop-User-Password-42');uid=user.id
    from app.models import PatientArchive
    db.session.add(PatientArchive(patient_id=ids['patient_a'],organization_id=ids['org'],status='active'));db.session.commit();ids['user']=uid''').replace("'ids':{'user':uid}","'ids':ids")
SCRIPT = SCRIPT.replace("server=make_server", """@app.before_request
def synthetic_void_response():
    action = store / 'void-response'
    if action.is_file():
        from app.models import Response
        from app.services.record_lifecycle_service import RecordLifecycleService
        response = db.session.get(Response, int(action.read_text()))
        RecordLifecycleService.dispose_response(response, reason='Isolated interop fixture')
        db.session.commit()
        action.unlink()
    history_action = store / 'answer-history-action'
    if history_action.is_file():
        from app.models.response_change import ResponseChangeEvent
        from app.services.record_lifecycle_service import RecordLifecycleService
        mode = history_action.read_text()
        if mode not in {'retire', 'append'}:
            raise ValueError('invalid isolated history action')
        new_response = fixture._make_submitted_response(ids, visit_code=f'HISTORY-{mode}')
        RecordLifecycleService.dispose_response(new_response, reason='Isolated retention fixture')
        db.session.commit()
        if mode == 'retire':
            ResponseChangeEvent.query.delete(synchronize_session=False)
            db.session.commit()
        history_action.unlink()
server=make_server""")

@base.harness.unittest.skipUnless(os.environ.get('REHAB_TEST_OIDC_FILL_INTEROP')=='1','explicit isolated process opt-in required')
class OidcFillInterop(base.OidcSourceInterop):
    __unittest_skip__=os.environ.get('REHAB_TEST_OIDC_FILL_INTEROP')!='1'
    test_real_login_binding_and_source_disable_fail_closed=None
    @classmethod
    def setUpClass(cls):
        original=base.harness.subprocess.check_output
        def command(args,**kwargs):
            if args[:2]==['docker','run']:args=list(args)+['--replSet','reviewed_fill']
            return original(args,**kwargs)
        with patch.object(base,'SOURCE_SCRIPT',SCRIPT),patch.object(base.harness.subprocess,'check_output',command):super().setUpClass()
        try:
            with MongoClient(cls.mongo_uri,serverSelectionTimeoutMS=10000) as mongo:
                mongo.admin.command('replSetInitiate',{'_id':'reviewed_fill','members':[{'_id':0,'host':'127.0.0.1:27017'}]})
                for _ in range(100):
                    if mongo.admin.command('hello').get('isWritablePrimary'):break
                    time.sleep(.1)
                else:raise RuntimeError('isolated replica not primary')
        except BaseException:cls.tearDownClass();raise
    async def test_real_reviewed_fill_identity(self):
        with self.application() as app,patch.dict(os.environ,{'FORM_PLATFORM_FILL_ENABLED':'true'}), patch('app.integrations.identity.config.oidc_settings',self.config), patch('app.integrations.identity.service.OidcClient',return_value=self.service):
            self.http=httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='https://rp.synthetic')
            pending=await self.login_and_consent();self.assertEqual(pending.status_code,200,pending.text)
            actor_id=ObjectId();patient_id=ObjectId()
            await self.db.users.insert_one({'_id':actor_id,'name':'Reviewed actor','email':'reviewed@example.com','role':'doctor','is_active':True,'created_at':datetime.utcnow(),'updated_at':datetime.utcnow()})
            await self.db.users.insert_one({'_id':patient_id,'role':'patient','is_active':True,'practitioners':[str(actor_id)]})
            await manage_binding(self.db,issuer=self.origin,subject=pending.json()['subject'],actor_id=str(actor_id),reviewer='reviewer',evidence_reference='review/account',approved_role='doctor',apply=True)
            self.assertEqual((await self.login_and_consent()).status_code,200)
            source=FormPlatformClient(self.origin,'test-catalog-client','catalog-client-secret',5,verify_tls=self.context)
            actor=SimpleNamespace(id=str(actor_id))
            assessment = os.environ.get('REHAB_TEST_ASSESSMENT') == '1'
            app.dependency_overrides[get_form_platform_client]=lambda:source
            if assessment:
                listing = await self.http.get('/api/integrations/forms/assessment-entry?binding_id=directory')
                self.assertEqual(listing.json(), {"binding_id": "directory", "url": self.origin + "/questionnaire/list"})
                catalog = await self.browser.get(listing.json()["url"])
                self.assertEqual(catalog.status_code, 200)
            await bind_reviewed_patient(self.db,source,actor,PatientLinkRequest(local_patient_id=str(patient_id),project_id=self.ids['project'],center_id=self.ids['center'],subject_id=self.ids['subject'],evidence_reference='review/patient',identity_verified=True))
            version=await form_version(source,self.ids['project'],self.ids['questionnaire'])
            purpose = 'initial_assessment' if assessment else 'followup'
            binding=await bind_form(self.db,source,actor,FormBindingRequest(project_id=self.ids['project'],form_id=self.ids['questionnaire'],version=version['version']['version'],purpose=purpose,confirmed=True,evidence_reference='review/form'))
            if assessment:
                entry = await self.http.get('/api/integrations/forms/assessment-entry',
                                            params={'binding_id': binding['id']})
                self.assertEqual(entry.status_code, 200, entry.text)
                self.assertEqual(entry.headers['Cache-Control'], 'no-store')
                self.assertEqual(entry.json()['url'], self.origin +
                    f"/questionnaire/projects/{self.ids['project']}/questionnaires/{self.ids['questionnaire']}/fill")
                native = await self.browser.get(entry.json()['url'])
                self.assertEqual(native.status_code, 200)
                self.assertIn('questionnaire_version_presentation', base.Inputs(native.text).values)
                self.history_url = f"/api/integrations/forms/fill-tasks?assessment_history=true&patient_id={patient_id}"
            payload={'patient_id':str(patient_id),'remote_project_id':self.ids['project'],'remote_center_id':self.ids['center'],'remote_subject_id':self.ids['subject'],'remote_questionnaire_id':self.ids['questionnaire'],'form_binding_id':binding['id'],'form_purpose':purpose,'allowed_origin':'https://rp.synthetic'}
            headers={'Origin':'https://rp.synthetic','X-CSRF-Token':self.http.cookies.get('__Host-rehab_csrf')}
            if os.environ.get("REHAB_TEST_INVITATION") == "1":
                from app.integrations.forms.catalog_router import get_catalog_client
                from app.integrations.forms.catalog_service import people
                from app.integrations.identity import invitations
                app.dependency_overrides[get_catalog_client] = lambda: source
                roster = await people(source, self.ids["project"], limit=200)
                member = next(row for row in roster["data"] if row["source_user_id"] == self.ids["user"])
                await self.db.users.update_one({"_id":actor_id}, {"$set":{
                    "source_origin":source.source_origin, "source_person_ref":member["person_key"],
                    "source_account_active":member["source_account_active"],
                    "source_memberships":member["source_memberships"], "source_project_id":member["project_id"]}})
                code = "I"*32
                with patch.object(invitations.secrets, "token_urlsafe", return_value=code):
                    badge = await self.http.post("/api/auth/invitations", headers=headers)
                self.assertEqual(badge.status_code, 200, badge.text[:100])
                self.assertTrue(badge.json()["image"].startswith("data:image/png;base64,"))
                self.assertEqual((await self.http.post("/api/auth/invitations")).status_code, 403)
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="https://rp.synthetic") as visitor:
                    scan = await visitor.get("/api/auth/invitations/preview", params={"code":code})
                    self.assertEqual(scan.status_code, 200, scan.text)
                    self.assertEqual(scan.json()["project_id"], self.ids["project"])
                    self.assertNotIn("image",scan.json())
                    self.assertEqual((await visitor.post("/api/auth/invitations/apply",json={"code":code})).status_code,403)
                scope = await invitations.staff_scope(self.db,source,self.origin,str(actor_id),approving=True)
                self.invited = SimpleNamespace(id=str(patient_id),role="patient")
                self.assertEqual(await invitations.check_patient(self.db,source,self.invited,scope),{"status":"linked"})
            rejected=await self.http.post('/api/integrations/forms/fill-tasks',json={**payload,'remote_operator_user_id':999},headers=headers);self.assertEqual(rejected.status_code,422,rejected.text)
            original_create = source.create_fill_session
            async def create_with_stale_version(body, **kwargs):
                stale = dict(body['questionnaire_version_ref'])
                stale['version'] += 1
                return await original_create({**body, 'questionnaire_version_ref': stale}, **kwargs)
            with patch.object(source, 'create_fill_session', side_effect=create_with_stale_version):
                stale = await self.http.post('/api/integrations/forms/fill-tasks', json=payload, headers=headers)
            self.assertEqual(stale.status_code, 409, stale.text)
            self.assertEqual(await self.db.integration_fill_tasks.count_documents({}), 0)
            with sqlite3.connect(f'file:{self.store / "source.sqlite"}?mode=ro', uri=True) as source_db:
                self.assertEqual(source_db.execute('SELECT COUNT(*) FROM integration_fill_session').fetchone()[0], 0)
            created=await self.http.post('/api/integrations/forms/fill-tasks',json=payload,headers=headers);self.assertEqual(created.status_code,200,created.text)
            stored=await self.db.integration_fill_tasks.find_one({'_id':ObjectId(created.json()['id'])})
            self.assertEqual(stored['operator']['remote_user_id'],self.ids['user'])
            remote=await source.get_fill_session(created.json()['session']['sessionUuid']);self.assertEqual(remote['operator_user_id'],self.ids['user'])
            self.assertEqual(remote['subject_id'],self.ids['subject'])
            self.assertEqual(remote['questionnaire_id'],self.ids['questionnaire'])
            self.assertNotIn('embedToken', created.json())
            # T44 双端幂等/对账：同一 payload 重试（缺省 ma_task_ref 由任务身份
            # 确定性派生）→ 源端活跃引用唯一 409 指针 → 康复端找回既有任务，
            # 源端不新建会话（源端失败响应不消费幂等键的语义由源端侧测试锁定）。
            replayed = await self.http.post('/api/integrations/forms/fill-tasks', json=payload, headers=headers)
            self.assertEqual(replayed.status_code, 200, replayed.text)
            self.assertEqual(replayed.json()['id'], created.json()['id'])
            self.assertEqual(replayed.json()['session']['sessionUuid'], created.json()['session']['sessionUuid'])
            with sqlite3.connect(f'file:{self.store / "source.sqlite"}?mode=ro', uri=True) as source_db:
                self.assertEqual(source_db.execute('SELECT COUNT(*) FROM integration_fill_session').fetchone()[0], 1)
            old_entry = await self.http.get('/api/integrations/forms/fill-tasks/' + created.json()['id'] + '/embed-url')
            self.assertEqual(old_entry.status_code, 410)
            launched = await self.http.post('/api/integrations/forms/fill-tasks/' + created.json()['id'] + '/launch', headers=headers)
            self.assertEqual(launched.status_code, 200, launched.text)
            self.assertEqual(launched.headers['Cache-Control'], 'no-store')
            opening = launched.json()
            self.assertEqual(opening['mode'], 'launch')
            source_headers = {'Origin': 'https://rp.synthetic'}
            consumed = await self.browser.post(opening['action'], data={'token': opening['token']}, headers=source_headers)
            self.assertEqual(consumed.status_code, 303, consumed.text)
            replay = await self.browser.post(opening['action'], data={'token': opening['token']}, headers=source_headers)
            self.assertEqual(replay.status_code, 410, replay.text)
            fill_url = urljoin(self.origin, consumed.headers['Location'])
            fill_page = await self.browser.get(fill_url)
            self.assertEqual(fill_page.status_code, 200, fill_page.text)
            inputs = base.Inputs(fill_page.text).values
            submit_url = fill_url.rsplit('/fill', 1)[0] + '/submit'
            draft = await self.browser.post(submit_url, data={
                'submit_type': 'draft',
                'questionnaire_version_presentation': inputs['questionnaire_version_presentation'],
                'csrf_token': inputs['csrf_token'],
                f'question_{self.ids["question"]}': 'synthetic draft preserved',
            }, headers={'Origin': self.origin, 'Referer': fill_url})
            self.assertEqual(draft.status_code, 302, draft.text)
            resumed = await self.http.post('/api/integrations/forms/fill-tasks/' + created.json()['id'] + '/launch', headers=headers)
            self.assertEqual(resumed.status_code, 200, resumed.text)
            self.assertEqual(resumed.json()['mode'], 'resume')
            self.assertNotIn('token', resumed.json())
            restored = await self.browser.get(resumed.json()['url'])
            self.assertEqual(restored.status_code, 303, restored.text)
            draft_id = parse_qs(urlsplit(restored.headers['Location']).query)['response_id'][0]
            recovered = await self.browser.get(urljoin(self.origin, restored.headers['Location']))
            self.assertEqual(recovered.status_code, 200, recovered.text)
            self.assertIn('synthetic draft preserved', recovered.text)
            async with httpx.AsyncClient(verify=self.context, follow_redirects=False) as clean_browser:
                denied_resume = await clean_browser.get(resumed.json()['url'])
                self.assertEqual(denied_resume.status_code, 403)
            for collection in await self.db.list_collection_names():
                rows = await self.db[collection].find({}).to_list(None)
                self.assertNotIn(opening['token'], json.dumps(rows, default=str))
            with sqlite3.connect(f'file:{self.store / "source.sqlite"}?mode=ro', uri=True) as source_db:
                row = source_db.execute('SELECT response_id,embed_token_hash FROM integration_fill_session').fetchone()
                self.assertEqual(str(row[0]), draft_id)
                self.assertNotEqual(row[1], opening['token'])
                self.assertEqual(source_db.execute('SELECT COUNT(*) FROM response WHERE id=?', (draft_id,)).fetchone()[0], 1)
            if assessment:
                self.assertEqual(created.json()["assessment"]["purpose"], purpose)
                self.assertEqual((await self.http.get(self.history_url)).json()["items"], [])
            if assessment or os.environ.get("REHAB_TEST_SOURCE_ANSWER_CHANGES") == "1":
                await self._assert_answer_change_flow(source, created.json()["id"], draft_id, recovered,
                                                     submit_url, fill_url, headers)
            (self.store/'disable-account').touch()
            disabled=await self.http.post('/api/integrations/forms/fill-tasks',json=payload,headers=headers);self.assertEqual(disabled.status_code,401,disabled.text)
            self.assertEqual(await self.db.integration_fill_tasks.count_documents({}),1)


    async def _assert_answer_change_flow(self, source, task_id, response_id, recovered, submit_url, fill_url, headers):
        from app.integrations.forms.change_sync import bootstrap_cursor, pull_changes, sync_status
        from app.integrations.forms.change_sync_runtime import ChangeSyncRuntime

        await bootstrap_cursor(self.db, source, "isolated-interop-admin")
        before = await pull_changes(self.db, source)
        self.assertEqual(before["accepted"], 0, "saving a draft must not emit a submission")
        inputs = base.Inputs(recovered.text).values
        submitted = await self.browser.post(submit_url, data={
            "submit_type": "submit",
            "questionnaire_version_presentation": inputs["questionnaire_version_presentation"],
            "csrf_token": inputs["csrf_token"],
            "response_id": response_id,
            f"question_{self.ids['question']}": "synthetic final answer",
        }, headers={"Origin": self.origin, "Referer": fill_url})
        self.assertEqual(submitted.status_code, 302, submitted.text)
        self.assertIn("submission-success", submitted.headers["Location"])

        with patch.object(FormPlatformClient, "from_settings", return_value=source):
            await ChangeSyncRuntime().run_if_due(self.db, 30)
        receipt = (await sync_status(self.db))["last_page"]
        self.assertEqual(receipt["accepted"], 1)
        stored = await self.db.integration_change_events.find_one({"response_id": int(response_id)})
        self.assertEqual(stored["event_type"], "response.submitted")
        self.assertEqual(stored["revision"], 1)
        self.assertNotIn("answers", stored)
        self.assertEqual((await pull_changes(self.db, source))["accepted"], 0)

        confirmed = await self.http.post(f"/api/integrations/forms/fill-tasks/{task_id}/confirm", headers=headers)
        self.assertEqual(confirmed.status_code, 200, confirmed.text)
        self.assertEqual(confirmed.json()["confirmation"]["revision"], 1)

        if hasattr(self, "history_url"):
            history = (await self.http.get(self.history_url)).json()
            self.assertEqual([item["id"] for item in history["items"]], [task_id])
            self.assertFalse(history["items"][0]["needsReview"])
            self.assertNotIn("synthetic final answer", json.dumps(history))

        if hasattr(self, "invited"):
            from app.integrations.identity import invitations
            personal = await invitations.my_assessments(self.db, source, self.invited, 0, 10)
            self.assertEqual(len(personal["items"]), 1)
            self.assertNotIn("synthetic final answer", json.dumps(personal, default=str))

        (self.store / "void-response").write_text(response_id)
        changed = await pull_changes(self.db, source)
        self.assertEqual(changed["accepted"], 1)
        self.assertFalse((self.store / "void-response").exists())
        task = await self.db.integration_fill_tasks.find_one({"_id": ObjectId(task_id)})
        self.assertEqual(task["source_attention"]["event_type"], "response.voided")
        self.assertEqual(task["source_attention"]["revision"], 2)
        if hasattr(self, "invited"):
            self.assertEqual((await invitations.my_assessments(self.db, source, self.invited, 0, 10))["items"], [])
        if hasattr(self, "history_url"):
            self.assertTrue((await self.http.get(self.history_url)).json()["items"][0]["needsReview"])
        rechecked = await self.http.post(f"/api/integrations/forms/fill-tasks/{task_id}/confirm", headers=headers)
        self.assertEqual(rechecked.status_code, 200, rechecked.text)
        self.assertEqual(rechecked.json()["sourceAttention"]["remoteStatus"], "voided")
        self.assertEqual(rechecked.json()["confirmation"], confirmed.json()["confirmation"])
        self.assertEqual((await pull_changes(self.db, source))["accepted"], 0)
        await self._assert_history_recovery(source, task_id, int(response_id), confirmed.json()["confirmation"])

    async def _assert_history_recovery(self, source, task_id, response_id, original):
        from app.integrations.forms import change_reconciliation as reconciliation
        from app.integrations.forms import change_sync, models
        from app.integrations.forms.change_sync_runtime import ChangeSyncRuntime
        from app.integrations.forms.service import FormIntegrationError

        action = self.store / "answer-history-action"
        action.write_text("retire")
        await self.db[change_sync.CURSOR_COLLECTION].update_one(
            {"_id": change_sync.CURSOR_ID}, {"$set": {"automatic.next_attempt_at": models.utcnow()}})
        with patch.object(FormPlatformClient, "from_settings", return_value=source):
            await ChangeSyncRuntime().run_if_due(self.db, 30)
        self.assertEqual((await change_sync.sync_status(self.db))["automatic"]["failure_code"], "CURSOR_EXPIRED")
        self.assertFalse(action.exists())

        snapshot = await source.list_change_snapshot(limit=1)
        row = snapshot["data"][0]
        self.assertEqual((row["response_id"], row["revision"], row["status"]), (response_id, 2, "voided"))
        self.assertNotIn("answers", row)
        self.assertTrue(snapshot["page"]["has_more"])
        self.assertGreater(snapshot["page"]["checkpoint_seq"], (await change_sync.sync_status(self.db))["last_seq"])
        terminal = await source.list_change_snapshot(snapshot["page"]["next_cursor"], limit=1)
        self.assertFalse(terminal["page"]["has_more"])
        self.assertEqual(terminal["page"]["checkpoint_cursor"], snapshot["page"]["checkpoint_cursor"])
        self.assertNotEqual(terminal["data"][0]["response_id"], response_id)

        actor_id = "isolated-interop-admin"
        run = await reconciliation.start(self.db, source, actor_id)
        self.assertEqual(run["status"], "source_scan")
        run = await reconciliation.advance(self.db, source, run["run_id"])
        self.assertEqual(run["status"], "local_scan")
        run = await reconciliation.advance(self.db, source, run["run_id"])
        self.assertEqual(run["status"], "ready")
        self.assertEqual(run["counts"]["source_rows"], 2)
        self.assertEqual(run["counts"]["source_only"], 1)
        self.assertEqual(run["counts"]["status_changed"], 1)
        difference = run["differences"][0]
        self.assertEqual((difference["task_id"], difference["response_id"], difference["reason"]),
                         (task_id, response_id, "status_changed"))
        self.assertEqual((difference["local_revision"], difference["source_revision"]), (1, 2))

        with self.assertRaises(FormIntegrationError) as unacknowledged:
            await reconciliation.apply(self.db, source, run["run_id"], actor_id=actor_id,
                                       acknowledge_differences=False)
        self.assertEqual(unacknowledged.exception.error_code, "CHANGE_RECONCILIATION_REVIEW_REQUIRED")
        action.write_text("append")
        applied = await reconciliation.apply(self.db, source, run["run_id"], actor_id=actor_id,
                                             acknowledge_differences=True)
        self.assertEqual(applied["status"], "applied")
        self.assertFalse(action.exists(), "the source appended a newer event during checkpoint verification")
        self.assertEqual((await change_sync.sync_status(self.db))["last_seq"], snapshot["page"]["checkpoint_seq"])

        with patch.object(FormPlatformClient, "from_settings", return_value=source):
            await ChangeSyncRuntime().run_if_due(self.db, 30)
        status = await change_sync.sync_status(self.db)
        self.assertIsNone(status["automatic"]["failure_code"])
        receipt = status["last_page"]
        self.assertEqual(receipt["accepted"], 1)
        self.assertGreater(receipt["last_seq"], snapshot["page"]["checkpoint_seq"])
        latest = await self.db.integration_change_events.find_one({"seq": receipt["last_seq"]})
        self.assertEqual(latest["event_type"], "response.voided")
        self.assertNotEqual(latest["response_id"], response_id)
        self.assertEqual((await change_sync.pull_changes(self.db, source))["accepted"], 0)
        task = await self.db.integration_fill_tasks.find_one({"_id": ObjectId(task_id)})
        self.assertEqual(task["confirmation"], original)
