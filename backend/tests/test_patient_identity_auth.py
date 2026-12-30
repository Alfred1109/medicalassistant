"""Unit tests for patient identity lookup, activation, registration, and login."""
import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from app.integrations.forms import patient_identity_auth as pia

VALID_ID = "110101199001011114"


class _FakeUsers:
    def __init__(self):
        self.docs = []

    async def find_one(self, query):
        for doc in self.docs:
            if all(doc.get(k) == v for k, v in query.items()):
                return dict(doc)
        return None

    async def insert_one(self, doc):
        self.docs.append(dict(doc))

    async def update_one(self, query, update):
        for doc in self.docs:
            if all(doc.get(k) == v for k, v in query.items()):
                doc.update(update.get("$set", {}))
                return


class _FakeDB:
    def __init__(self):
        self.users = _FakeUsers()
        self.audit_logs = _FakeUsers()
        self.system_settings = _FakeUsers()
        self.user_sessions = _FakeUsers()


class _FakeClient:
    source_origin = "https://forms.example.test"

    def __init__(self, lookup_result=None, create_result=None):
        self.lookup_patient_by_identity = AsyncMock(return_value=lookup_result or {})
        self.create_patient_archive = AsyncMock(return_value=create_result or {})


class PatientIdentityAuthTests(unittest.TestCase):
    def setUp(self):
        pia._failed_attempts.clear()

    def test_id_card_validation(self):
        self.assertTrue(pia.is_valid_id_card(VALID_ID))
        self.assertFalse(pia.is_valid_id_card("110101199001011110"))
        self.assertFalse(pia.is_valid_id_card("not-an-id"))

    def test_rejects_last_six_digits_as_password(self):
        with self.assertRaises(HTTPException) as ctx:
            pia._validate_strong_password(VALID_ID[-6:], VALID_ID)
        self.assertEqual(ctx.exception.status_code, 422)
        with self.assertRaises(HTTPException) as ctx2:
            pia._validate_strong_password(VALID_ID[-8:], VALID_ID)
        self.assertEqual(ctx2.exception.status_code, 422)

    def test_activate_existing_archive_stores_only_blind_hash_and_allows_login(self):
        async def run():
            db = _FakeDB()
            client = _FakeClient(lookup_result={
                "source": {"system": "rehab-questionnaire", "environment": "test"},
                "matched": True,
                "exists": True,
                "patient_id": 42,
                "patient_archive_id": 88,
                "name": "张三",
                "gender": "男",
                "birth_date": "1990-01-01",
            })
            with patch.object(pia, "_get_client", return_value=client), \
                 patch.object(pia, "_ensure_clinical_patient", new=AsyncMock(return_value=None)):
                lookup = await pia.lookup_patient_identity(
                    pia.IdentityLookupRequest(name="张三", id_card_no=VALID_ID), db=db,
                )
                self.assertEqual(lookup["status"], "archive_exists")

                activated = await pia.activate_existing_patient(
                    pia.IdentityActivateRequest(name="张三", id_card_no=VALID_ID, password="StrongPassword!1"),
                    db=db,
                )
                self.assertIn("access_token", activated)
                self.assertEqual(len(db.users.docs), 1)
                stored = db.users.docs[0]
                self.assertNotIn(VALID_ID, str(stored))
                self.assertIn("identity_lookup_hash", stored)

                logged = await pia.login_patient_by_identity(
                    pia.IdentityLoginRequest(id_card_no=VALID_ID, password="StrongPassword!1"),
                    db=db,
                )
                self.assertIn("access_token", logged)

        asyncio.run(run())

    def test_register_creates_upstream_archive_and_local_account(self):
        async def run():
            db = _FakeDB()
            client = _FakeClient(create_result={
                "source": {"system": "rehab-questionnaire", "environment": "test"},
                "created": True,
                "patient_id": 99,
                "patient_archive_id": 120,
                "name": "李四",
            })
            with patch.object(pia, "_get_client", return_value=client), \
                 patch.object(pia, "_ensure_clinical_patient", new=AsyncMock(return_value=None)):
                created = await pia.register_and_sync_patient(
                    pia.IdentityRegisterRequest(
                        name="李四", id_card_no=VALID_ID, password="AnotherStrongPass!2", phone="13800000000",
                    ),
                    db=db,
                )
                self.assertTrue(created["upstream_created"])
                self.assertIn("access_token", created)
                client.create_patient_archive.assert_awaited_once()
                self.assertNotIn(VALID_ID, str(db.users.docs[0]))

        asyncio.run(run())

    def test_mismatch_lockout_after_five_failures(self):
        async def run():
            db = _FakeDB()
            client = _FakeClient(lookup_result={"exists": True, "matched": False})
            with patch.object(pia, "_get_client", return_value=client):
                for _ in range(5):
                    with self.assertRaises(HTTPException) as ctx:
                        await pia.lookup_patient_identity(
                            pia.IdentityLookupRequest(name="错误姓名", id_card_no=VALID_ID), db=db,
                        )
                    self.assertEqual(ctx.exception.status_code, 403)
                with self.assertRaises(HTTPException) as locked:
                    await pia.lookup_patient_identity(
                        pia.IdentityLookupRequest(name="错误姓名", id_card_no=VALID_ID), db=db,
                    )
                self.assertEqual(locked.exception.status_code, 429)

        asyncio.run(run())


if __name__ == "__main__":
    unittest.main()
