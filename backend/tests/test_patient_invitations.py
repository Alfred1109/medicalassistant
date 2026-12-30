"""Invitation and approval boundaries against an isolated Mongo replica set."""
import asyncio
import base64
from datetime import datetime, timezone
from io import BytesIO
import os
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from bson import ObjectId
from fastapi import HTTPException, Response
from motor.motor_asyncio import AsyncIOMotorClient
from PIL import Image

from app.integrations.forms.client import FormPlatformError
from app.integrations.identity import invitations as inv, router
from app.integrations.identity.applications import decide_application, submit_application, own_application
from app.integrations.identity.bindings import manage_binding
from test_integration_forms_contract import reviewed_documents

URI = os.getenv("REHAB_TEST_ACCESS_APPLICATIONS_URI")
ORIGIN = "https://form.example"
CODE = "a" * 32


def page(item, limit):
    return {"data": [item], "page": dict(limit=limit, has_more=False, next_cursor=None)}


@unittest.skipUnless(URI, "Set a local isolated REHAB_TEST_ACCESS_APPLICATIONS_URI")
class Invitations(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        assert URI.startswith(("mongodb://127.0.0.1:", "mongodb://localhost:"))
        mongo = AsyncIOMotorClient(URI)
        self.db = mongo["invitations_" + uuid4().hex]
        self.addCleanup(mongo.close)
        self.addAsyncCleanup(mongo.drop_database, self.db.name)
        self.config = SimpleNamespace(issuer=ORIGIN, public_base_url="https://rehab.test/medical")
        self.staff = SimpleNamespace(id=str(ObjectId()), role="health_manager")
        self.patient = SimpleNamespace(id=str(ObjectId()), role="patient")
        self.session = dict(issuer=ORIGIN, subject="new", authenticated=True, identity_state="pending_binding")
        self.link, _ = reviewed_documents(self.patient.id)
        self.ref = self.link["reference"]
        source = self.ref["source"]
        membership = [dict(center_id=2, role="operator")]
        self.person = dict(person_key="user:11", kind="member", project_id=1, source=source, source_user_id=11,
                           source_account_active=True, source_memberships=membership, oidc_subject="staff", display_name="staff")
        self.client = SimpleNamespace(source_origin=ORIGIN,
            list_projects=AsyncMock(return_value=page(dict(project_id=1, name="P", status="active", source=source), 100)),
            list_people=AsyncMock(return_value=page(self.person, 200)),
            get_patient_reference=AsyncMock(return_value=self.ref),
            staff_contact=AsyncMock(return_value=dict(project_id=1, member_ref="user:11", email="private")))
        await self.db.users.insert_many([
            dict(_id=ObjectId(self.staff.id), role=self.staff.role, is_active=True, name="邀请人",
                 source_project_id=1, source_origin=ORIGIN, source_person_ref="user:11",
                 source_account_active=True, source_memberships=membership),
            dict(_id=ObjectId(self.patient.id), role="patient", is_active=True, name="private")])
        await manage_binding(self.db, issuer=ORIGIN, subject="staff", actor_id=self.staff.id, reviewer="admin",
                             evidence_reference="fixture", approved_role=self.staff.role, apply=True)
        await self.db.external_patient_links.insert_one(self.link)
        for target, value in [
            ("app.integrations.identity.config.oidc_settings", self.config),
            ("app.integrations.identity.router.oidc_settings", self.config),
            ("app.integrations.identity.router.unified_authentication", lambda: True),
            ("app.integrations.forms.catalog_router.get_catalog_client", lambda: self.client),
        ]:
            mock = patch(target, value)
            mock.start()
            self.addCleanup(mock.stop)
        with patch.object(inv.secrets, "token_urlsafe", return_value=CODE):
            self.badge = await router.issue_invitation(Response(), self.staff, self.db, self.client)
        self.scope = await inv.resolve(self.db, self.client, self.config, CODE)

    async def refused(self, status, call):
        with self.assertRaises(HTTPException) as exc:
            await call
        self.assertEqual(exc.exception.status_code, status)
        self.assertNotIn("private", str(exc.exception.detail))

    def approve(self, receipt):
        return decide_application(self.db, SimpleNamespace(id=str(ObjectId())), receipt["id"], approved=True,
                                  local_user_id=self.patient.id, evidence_reference="reviewed", reason=None)

    def apply(self):
        return router.apply_invitation(router.InvitationCode(code=CODE), Response(), self.session, self.db, self.client)

    async def test_scan_rotation_expiry_and_minimal_preview(self):
        png = Image.open(BytesIO(base64.b64decode(self.badge["image"].split(",")[1])))
        self.assertEqual(png.format, "PNG")
        if os.getenv("REHAB_DECODE_TEST_QR"):
            import zxingcpp
            self.assertEqual(zxingcpp.read_barcode(png).text, self.config.public_base_url + "/invite?code=" + CODE)
        self.assertNotIn(CODE, str(await self.db.patient_invitations.find_one()))
        preview = await router.preview_invitation(Response(), CODE, self.db, self.client)
        self.assertEqual(set(preview), {"project_id", "project_name", "role", "inviter_name"})
        self.client.list_people.assert_not_called()
        await self.refused(403, inv.issue(self.db, self.client, self.config, self.patient))
        with patch.object(inv.secrets, "token_urlsafe", return_value="b"*32):
            await inv.issue(self.db, self.client, self.config, self.staff)
        await self.refused(410, inv.resolve(self.db, self.client, self.config, CODE))
        await self.db.patient_invitations.update_one({}, {"$set": {"expires_at": datetime(2000, 1, 1)}})
        await self.refused(410, inv.resolve(self.db, self.client, self.config, "b"*32))

    async def test_repeat_scan_review_rechecks_staff_and_patient(self):
        a, b = await asyncio.gather(self.apply(), self.apply())
        self.assertEqual(a, b)
        self.assertEqual(set(a), {"status", "id"})
        own = await own_application(self.db, self.session)
        self.assertEqual(own["invitation"], inv.public(self.scope))
        self.assertNotIn("private", str(own))
        self.client.list_people.assert_not_called()
        await self.refused(409, submit_application(self.db, self.session, "patient", "",
                                                  invitation=dict(self.scope, project_id=2)))
        self.person["source_account_active"] = False
        await self.refused(410, self.approve(a))
        self.person["source_account_active"] = True
        self.client.get_patient_reference.return_value = dict(self.ref, patient_archive_id=123)
        await self.refused(409, self.approve(a))
        self.assertEqual(await self.db.oidc_principal_bindings.count_documents({}), 1)
        self.client.get_patient_reference.return_value = self.ref
        self.assertEqual((await self.approve(a))["status"], "approved")
        await self.refused(404, self.approve(a))
        self.assertEqual(await self.db.oidc_principal_bindings.count_documents({}), 2)

    async def test_staff_local_link_and_revocation(self):
        await self.db.users.update_one({"_id": ObjectId(self.staff.id)}, {
            "$unset": {"source_project_id": "", "source_memberships": ""}, "$set": {"staff_local_link": True}})
        await self.db.project_roster_archives.insert_one({"members": [dict(linked_account=self.staff.id,
            source_kind="member", source_person_ref="user:11", source_project_id=1, source_account_active=True,
            source_memberships=self.person["source_memberships"])]})
        await self.refused(410, inv.resolve(self.db, self.client, self.config, CODE))
        scope = await inv.staff_scope(self.db, self.client, ORIGIN, self.staff.id)
        receipt = await submit_application(self.db, self.session, "patient", "", invitation=scope)
        self.assertEqual((await self.approve(receipt))["status"], "approved")
        await self.db.oidc_principal_bindings.update_one({"actor_id": self.staff.id}, {"$set": {"enabled": False}})
        await self.refused(410, inv.staff_scope(self.db, self.client, ORIGIN, self.staff.id))

    async def test_conflicts_and_outage_never_imply_a_new_record(self):
        check = lambda: inv.check_patient(self.db, self.client, self.patient, self.scope)
        self.assertEqual(await check(), {"status": "linked"})
        for key in ("source_subject_id", "source_project_id", "roster_center_id", "source_patient_id", "source_person_ref"):
            query = {"_id": ObjectId(self.patient.id)}
            await self.db.users.update_one(query, {"$set": {key: 88}})
            await self.refused(409, check())
            await self.db.users.update_one(query, {"$unset": {key: ""}})
        for source_error, status in ((409, 409), (503, 503)):
            self.client.get_patient_reference.side_effect = FormPlatformError("private", source_error)
            await self.refused(status, check())
        self.client.get_patient_reference.side_effect = None
        await self.db.external_patient_links.update_one({}, {"$push": {"references": dict(self.ref, project_id=2)}})
        await self.refused(409, check())
        await self.db.external_patient_links.delete_many({})
        await self.refused(409, check())
        self.assertEqual(await self.db.users.count_documents({}), 2)

    async def test_canonical_identity_rechecks_clinical_source(self):
        from app.patients.repository import STATE, STATE_ID
        entity = str(ObjectId())
        await self.db[STATE].insert_one(dict(_id=STATE_ID, mode="canonical", schema_version=1))
        source = dict(self.ref["source"], origin=ORIGIN, patient_id=999)
        await self.db.clinical_patients.insert_one(dict(patient_id=entity, status="active", source=source))
        await self.db.patient_account_links.insert_one(dict(
            account_id=self.patient.id, account_document_id=ObjectId(self.patient.id), patient_id=entity,
            status="verified", source="explicit_binding", schema_version=1,
            audit=[dict(reviewer="tester", evidence_reference="fixture", operation="explicit_binding",
                        at=datetime.now(timezone.utc))]))
        await self.db.external_patient_links.update_one({}, {"$set": {"local_patient_id": entity}})
        receipt = await self.apply()
        await self.refused(409, inv.check_patient(self.db, self.client, self.patient, self.scope))
        await self.refused(409, inv.my_assessments(self.db, self.client, self.patient, 0, 10))
        await self.refused(409, self.approve(receipt))
        await self.db.clinical_patients.update_one({}, {"$set": {"source.patient_id": 9}})
        self.assertEqual((await self.approve(receipt))["status"], "approved")

    async def test_self_history_is_reviewed_minimal_and_scoped(self):
        context = dict(patient_link_id=self.link["_id"], reference=self.ref, purpose="initial_assessment", title="步行评估")
        task = dict(status="confirmed", patient_id=self.patient.id, confirmed_at=datetime.now(timezone.utc),
                    confirmation={"response_id": 1, "answers": "private"}, remote_refs=self.ref, reviewed_context=context)
        await self.db.integration_fill_tasks.insert_many([task.copy(), task.copy(), dict(task, patient_id=str(ObjectId())),
            dict(task, reviewed_context=dict(context, reference=dict(self.ref, patient_archive_id=99))),
            dict(task, source_attention="private"), dict(task, status="cancelled"), dict(task, followup_visit_id="v")])
        first = await inv.my_assessments(self.db, self.client, self.patient, 0, 1)
        second = await inv.my_assessments(self.db, self.client, self.patient, 1, 1)
        self.assertTrue(first["more"])
        self.assertFalse(second["more"])
        self.assertEqual(first["items"][0]["title"], "步行评估")
        self.assertNotIn("private", str(first))
        await self.refused(403, inv.my_assessments(self.db, self.client, self.staff, 0, 10))
