"""Project roster import assigns subjects as patients and leaves members unspecified."""
import os
import unittest
from unittest.mock import AsyncMock, patch
from types import SimpleNamespace

from bson import ObjectId
from fastapi import HTTPException

from app.integrations.forms.people_import import assign_imported_role, import_project_people, roster_page, set_imported_care


class Users:
    def __init__(self):
        self.docs = []

    async def create_index(self, *args, **kwargs):
        return "unique_source_person"

    async def find_one(self, query, projection=None, session=None):
        for doc in self.docs:
            matched = True
            for key, value in query.items():
                if isinstance(value, dict) and value.get("$type") == "string":
                    matched = isinstance(doc.get(key), str)
                elif doc.get(key) != value:
                    matched = False
                if not matched:
                    break
            if matched:
                return doc
        return None

    async def replace_one(self, query, document, *, upsert):
        self.docs = [row for row in self.docs if row["_id"] != query["_id"]] + [document]

    async def insert_one(self, document):
        self.docs.append(document)

    def find(self, query, session=None):
        def matches(doc, key, value):
            if isinstance(value, dict) and "$in" in value:
                return doc.get(key) in value["$in"]
            return doc.get(key) == value
        rows = [doc for doc in self.docs if all(matches(doc, k, v) for k, v in query.items())]
        return _Cursor(sorted(rows, key=lambda doc: doc.get("name") or ""))

    async def update_many(self, query, update, session=None):
        uid = query["$or"][0]["practitioners"]
        for doc in self.docs:
            if uid in doc.get("practitioners", []) or uid in doc.get("health_managers", []):
                doc["practitioners"] = [item for item in doc.get("practitioners", []) if item != uid]
                doc["health_managers"] = [item for item in doc.get("health_managers", []) if item != uid]

    async def update_one(self, query, update, session=None):
        for doc in self.docs:
            if doc["_id"] == query["_id"]:
                doc.update(update.get("$set") or {})
                for key, value in (update.get("$push") or {}).items():
                    doc.setdefault(key, []).append(value)
                from types import SimpleNamespace
                return SimpleNamespace(matched_count=1)
        from types import SimpleNamespace
        return SimpleNamespace(matched_count=0)


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, *args):
        return self

    def limit(self, count):
        return _Cursor(self.rows[:count])

    def __aiter__(self):
        self._index = 0
        return self

    async def __anext__(self):
        if self._index >= len(self.rows):
            raise StopAsyncIteration
        row = self.rows[self._index]
        self._index += 1
        return row


class Database:
    def __init__(self):
        self.users = Users()
        self.project_roster_archives = Users()


class Source:
    source_origin = "https://forms.example.test"

    def __init__(self, pages):
        self.pages = pages

    async def list_people(self, project_id, *, limit=50, cursor=None):
        assert project_id == 4
        return self.pages[cursor]


def person(kind, number, name):
    prefix = "patient" if kind == "subject" else "user"
    return {
        "person_key": f"{prefix}:{number}", "kind": kind, "display_name": name, "project_id": 4,
        "source": {"system": "form-platform-11344", "environment": "production"},
        "subject_id": number if kind == "subject" else None,
        "center_id": 8, "subject_code": "S1" if kind == "subject" else None,
        "subject_status": "enrolled" if kind == "subject" else None,
        "source_patient_id": number if kind == "subject" else None,
        "source_user_id": None if kind == "subject" else number,
        "oidc_subject": None, "source_roles": [] if kind == "subject" else ["crc"],
    }


class ProjectPeopleImport(unittest.IsolatedAsyncioTestCase):
    async def test_second_project_only_gets_roster_identity(self):
        db = Database()
        actor = SimpleNamespace(id="admin")
        page = {"data": [person("subject", 7, "S1"), person("member", 9, "乙")],
                "page": {"limit": 100, "has_more": False, "next_cursor": None}}
        source = Source({None: page})
        first = await import_project_people(db, source, actor, 4)
        self.assertIn("姓名待核实", [p["name"] for p in first["people"]])
        for doc in db.users.docs:
            doc["source_project_id"] = 2
        page["data"][0]["subject_code"] = "P4"
        for _ in range(2):
            result = await import_project_people(db, source, actor, 4)
            self.assertEqual(len(result["people"]), 2)
            self.assertTrue(all(not p["role_mutable"] for p in result["people"]))
            self.assertEqual(len(db.users.docs), 2)
            self.assertEqual(db.users.docs[0]["source_subject_code"], "S1")

    async def test_disabled_member_is_project_scoped_archive_not_an_account(self):
        db = Database()
        actor = SimpleNamespace(id="admin")
        row = dict(person("member", 8, "档案甲"), source_account_active=False,
                   center_id=None, source_roles=["project_manager", "cra"],
                   source_memberships=[{"center_id": None, "role": "project_manager"},
                                       {"center_id": 8, "role": "cra"}])
        page = {"data": [row], "page": {"limit": 100, "has_more": False, "next_cursor": None}}
        source = Source({None: page})
        result = await import_project_people(db, source, actor, 4)
        archive, = result["people"]
        self.assertEqual(result["created"], 1)
        self.assertFalse(archive["role_mutable"])
        self.assertFalse(archive["source_account_active"])
        self.assertEqual(archive["source_roles"], ["project_manager", "cra"])
        filtered = roster_page([archive], skip=0, limit=20, search="", kind="member",
                               center_id=8, role="", order="name")
        self.assertEqual(filtered["people"], [archive])
        self.assertEqual(filtered["clinicians"], [])
        self.assertFalse(ObjectId.is_valid(archive["id"]))
        self.assertEqual(db.users.docs, [])
        again = await import_project_people(db, source, actor, 4)
        self.assertEqual((again["created"], again["existing"]), (0, 1))
        row["source_account_active"] = "false"
        with self.assertRaises(HTTPException):
            await import_project_people(db, source, actor, 4)
        self.assertEqual(db.project_roster_archives.docs[0]["members"], [archive])
        page["data"] = []
        self.assertEqual((await import_project_people(db, source, actor, 4))["people"], [])

    async def test_subjects_become_patients_and_members_stay_unassigned(self):
        page = {"data": [person("subject", 15, "受试者甲"), person("member", 9, "协调员乙")],
                "page": {"limit": 100, "has_more": False, "next_cursor": None}}
        db = Database()
        actor = SimpleNamespace(id="admin-1", role="admin")
        result = await import_project_people(db, Source({None: page}), actor, 4)
        self.assertEqual((result["created"], result["existing"]), (2, 0))
        roles = {row["name"]: row["role"] for row in db.users.docs}
        self.assertEqual(roles, {"受试者甲": "patient", "协调员乙": "unassigned"})
        member = next(p for p in result["people"] if p["source_kind"] == "member")
        self.assertEqual(member["source_roles"], ["crc"])
        self.assertEqual(member["center_id"], 8)
        self.assertNotIn("source_center_id", db.users.docs[1])
        db.users.docs[1]["role"] = "doctor"
        page["data"][1]["source_roles"] = ["cra"]
        page["data"][1]["center_id"] = None
        again = await import_project_people(db, Source({None: page}), actor, 4)
        refreshed = next(p for p in again["people"] if p["source_kind"] == "member")
        self.assertEqual(refreshed["role"], "doctor")
        self.assertEqual(refreshed["source_roles"], ["cra"])
        self.assertIsNone(refreshed["center_id"])
        self.assertEqual((again["created"], again["existing"], len(db.users.docs)), (0, 2, 2))

    async def test_role_change_clears_previous_patient_assignment(self):
        page = {"data": [person("member", 9, "协调员乙")],
                "page": {"limit": 100, "has_more": False, "next_cursor": None}}
        db = Database()
        actor = SimpleNamespace(id="admin-1")
        await import_project_people(db, Source({None: page}), actor, 4)
        member = db.users.docs[0]
        member["role"] = "doctor"
        patient = {"_id": ObjectId(), "role": "patient", "practitioners": [str(member["_id"])],
                   "health_managers": [], "source_person_key": None}
        db.users.docs.append(patient)
        async def fake_transaction(database, callback, **kwargs):
            return await callback(None)
        with patch("app.integrations.forms.people_import.run_transaction", new=fake_transaction), \
             patch("app.services.conversation_policy.ConversationPolicy.mark_care_conversations_before_role_change",
                   new=AsyncMock()):
            with self.assertRaises(HTTPException) as stale:
                await assign_imported_role(db, actor, str(member["_id"]), "health_manager", "旧审核",
                                           expected_role="unassigned")
            self.assertEqual(stale.exception.status_code, 409)
            self.assertEqual(patient["practitioners"], [str(member["_id"])])
            updated = await assign_imported_role(
                db, actor, str(member["_id"]), "health_manager", "复核-1")
        self.assertEqual(updated["role"], "health_manager")
        self.assertEqual(patient["practitioners"], [])
        self.assertEqual(member["patients"], [])
        self.assertEqual(member["role_reviews"][0]["previous_role"], "doctor")

    async def test_care_assignment_stays_inside_one_project_and_current_roles(self):
        page = {"data": [person("subject", 15, "受试者甲"), person("member", 9, "协调员乙"), person("member", 10, "未定丙")],
                "page": {"limit": 100, "has_more": False, "next_cursor": None}}
        db = Database()
        actor = SimpleNamespace(id="admin-1")
        await import_project_people(db, Source({None: page}), actor, 4)
        patient = next(doc for doc in db.users.docs if doc["name"] == "受试者甲")
        doctor = next(doc for doc in db.users.docs if doc["name"] == "协调员乙")
        pending = next(doc for doc in db.users.docs if doc["name"] == "未定丙")
        doctor["role"] = "doctor"
        assigned = await set_imported_care(db, actor, str(patient["_id"]), str(doctor["_id"]),
                                           assigned=True, evidence_reference="责任-1")
        self.assertEqual(assigned["practitioners"], [str(doctor["_id"])])
        self.assertEqual(doctor["patients"], [str(patient["_id"])])
        removed = await set_imported_care(db, actor, str(patient["_id"]), str(doctor["_id"]),
                                          assigned=False, evidence_reference="责任-2")
        self.assertEqual(removed["practitioners"], [])
        self.assertEqual(doctor["patients"], [])
        with self.assertRaises(Exception) as pending_error:
            await set_imported_care(db, actor, str(patient["_id"]), str(pending["_id"]),
                                    assigned=True, evidence_reference="责任-3")
        self.assertEqual(pending_error.exception.detail["code"], "CARE_ROLE_MISMATCH")


class StaffAccountTests(unittest.IsolatedAsyncioTestCase):
    async def test_independent_staff_account_requires_per_project_verification(self):
        from app.integrations.forms.catalog_router import StaffAccountRequest, StaffPreview
        from app.integrations.forms.people_import import staff_account, list_imported_people, _storage_key
        db, actor = Database(), SimpleNamespace(id="admin")
        row = dict(person("member", 8, "档案甲"), source_account_active=False)
        source = Source({None: {"data": [row, person("subject", 3, "患者")],
                                "page": {"limit": 100, "has_more": False, "next_cursor": None}}})
        origin = source.source_origin
        await import_project_people(db, source, actor, 4)
        patient = db.users.docs[0]
        account = {"_id": ObjectId(), "role": "health_manager", "email": "staff@example.test",
                   "is_active": True, "name": "康复甲", "patients": [], "password_hash": "untouched"}
        db.users.docs.append(account)
        request = StaffAccountRequest(email=account["email"], member_ref="user:8")
        async def link(project=4):
            return await staff_account(db, origin, project, actor, request)
        for role, active in [("admin", True), ("patient", True), ("doctor", False)]:
            account.update(role=role, is_active=active)
            with self.assertRaises(HTTPException):
                await link()
        account.update(role="health_manager", is_active=True)
        db.users.docs.append(dict(account, _id=ObjectId()))
        with self.assertRaises(HTTPException) as duplicate:
            await link()
        self.assertEqual(duplicate.exception.detail["code"], "AMBIGUOUS_STAFF_ACCOUNT")
        db.users.docs.pop()
        request.expected = StaffPreview(**await link())
        request.evidence_reference = "线下核实"
        self.assertNotIn("source_person_key", account)
        async def transaction(database, callback, **kwargs):
            return await callback(None)
        with patch("app.integrations.forms.people_import.run_transaction", new=transaction):
            account.update(role="doctor")
            with self.assertRaises(HTTPException):
                await link()
            account.update(role="health_manager")
            result = await link()
            self.assertEqual(result["role"], "health_manager")
            self.assertFalse(result["source_account_active"])
            self.assertEqual(account["password_hash"], "untouched")
            self.assertNotIn("oidc_subject", account)
            with self.assertRaises(HTTPException):
                await link()
            await import_project_people(db, source, actor, 4)
            people = await list_imported_people(db, origin, 4)
            self.assertEqual(len(people), 2)
            self.assertTrue(next(p for p in people if p["source_kind"] == "member")["staff_local_link"])
            async def assign():
                return await set_imported_care(db, actor, str(patient["_id"]), str(account["_id"]),
                                               assigned=True, evidence_reference="核实")
            self.assertEqual((await assign())["health_managers"], [str(account["_id"])])
            patient["source_project_id"] = 5
            with self.assertRaises(HTTPException):
                await assign()
            archive = db.project_roster_archives.docs[0]["members"][0].copy()
            archive.pop("linked_account")
            archive["source_project_id"] = 5
            db.project_roster_archives.docs.append({"_id": _storage_key(origin, "project:5"),
                                                     "revision": ObjectId(), "members": [archive]})
            with self.assertRaises(HTTPException):
                await link(5)
            request.expected = None
            request.expected = StaffPreview(**await link(5))
            self.assertEqual((await link(5))["source_project_id"], 5)
            await assign()
            self.assertEqual([r["project_id"] for r in account["staff_link_reviews"]], [4, 5])

    @unittest.skipUnless(os.environ.get("REHAB_TEST_MONGO_URI"), "isolated replica set required")
    async def test_concurrent_staff_confirmation_and_therapist_assignment(self):
        import asyncio
        from motor.motor_asyncio import AsyncIOMotorClient
        from app.core.permissions import ROLE_PERMISSIONS
        from app.integrations.forms.catalog_router import StaffAccountRequest, StaffPreview
        from app.integrations.forms.people_import import staff_account
        uri = os.environ["REHAB_TEST_MONGO_URI"]
        self.assertTrue(uri.startswith("mongodb://127.0.0.1:"))
        client = AsyncIOMotorClient(uri, serverSelectionTimeoutMS=4000)
        self.addCleanup(client.close)
        self.assertTrue((await client.admin.command("hello")).get("setName"))
        db = client["staff_test_" + str(ObjectId())]
        self.addAsyncCleanup(client.drop_database, db.name)
        actor = SimpleNamespace(id=str(ObjectId()))
        row = dict(person("member", 8, "档案甲"), source_account_active=False)
        source = Source({None: {"data": [row, person("subject", 3, "患者")],
                                "page": {"limit": 100, "has_more": False, "next_cursor": None}}})
        await import_project_people(db, source, actor, 4)
        patient = await db.users.find_one({"role": "patient"})
        request = StaffAccountRequest(email="clinician@example.test", member_ref="user:8")
        account_id = (await db.users.insert_one({"name": "甲", "email": request.email, "is_active": True,
                    "role": "doctor", "permissions": ROLE_PERMISSIONS["doctor"]})).inserted_id
        async def link():
            return await staff_account(db, source.source_origin, 4, actor, request)
        request.expected = StaffPreview(**await link())
        request.evidence_reference = "核实"
        responses = await asyncio.gather(link(), link(), return_exceptions=True)
        self.assertEqual(sum(isinstance(item, dict) for item in responses), 1, responses)
        self.assertEqual([item.status_code for item in responses if isinstance(item, HTTPException)], [409])
        updated = await assign_imported_role(db, actor, str(account_id), "health_manager", "核实",
                                             project_id=4, expected_role="doctor")
        self.assertEqual(updated["role"], "health_manager")
        clinician = await db.users.find_one({"_id": account_id})
        self.assertEqual(len(clinician["staff_link_reviews"]), 1)
        self.assertEqual(clinician["permissions"], ROLE_PERMISSIONS["health_manager"])
        assigned = await set_imported_care(db, actor, str(patient["_id"]), str(account_id),
                                          assigned=True, evidence_reference="核实")
        self.assertEqual(assigned["health_managers"], [str(account_id)])

    async def test_old_archive_resolves_contact_without_reimport_and_rechecks_on_confirm(self):
        from app.integrations.forms.catalog_router import StaffAccountRequest, StaffPreview
        from app.integrations.forms.people_import import staff_account
        db, actor = Database(), SimpleNamespace(id="admin")
        row = dict(person("member", 8, "档案甲"), source_account_active=False)
        source = Source({None: {"data": [row], "page": {"limit": 100, "has_more": False, "next_cursor": None}}})
        await import_project_people(db, source, actor, 4)
        request = StaffAccountRequest(member_ref="user:8")
        contact = {"project_id": 4, "member_ref": "user:8", "email": "staff@example.com"}
        source.staff_contact = AsyncMock(return_value=contact)
        async def resolve():
            return await staff_account(db, source.source_origin, 4, actor, request, client=source)
        missing = await resolve()
        self.assertTrue(missing["can_create"])
        self.assertEqual(missing["email"], contact["email"])
        source.staff_contact.assert_awaited_once_with(4, 8)
        self.assertNotIn(contact["email"], str(db.project_roster_archives.docs))
        for bad in (dict(project_id=3), dict(member_ref="user:9"), dict(email=None)):
            source.staff_contact.return_value = {**contact, **bad}
            with self.assertRaises(HTTPException):
                await resolve()
        source.staff_contact.return_value = contact
        account = {"_id": ObjectId(), "role": "doctor", "email": contact["email"],
                   "is_active": True, "name": "甲"}
        db.users.docs.append(account)
        preview = await resolve()
        self.assertEqual(preview.pop("email"), contact["email"])
        request.expected = StaffPreview(**preview)
        request.evidence_reference = "线下核实"
        async def transaction(database, callback, **kwargs):
            return await callback(None)
        with patch("app.integrations.forms.people_import.run_transaction", new=transaction):
            source.staff_contact.return_value = {**contact, "email": "other@example.com"}
            with self.assertRaises(HTTPException):
                await resolve()
            self.assertNotIn("source_person_key", account)
            source.staff_contact.return_value = contact
            self.assertEqual((await resolve())["id"], str(account["_id"]))
