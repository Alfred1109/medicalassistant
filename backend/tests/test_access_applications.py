"""A verified questionnaire login can request access; an admin binds an existing local person."""
import asyncio
import os
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from bson import ObjectId
from fastapi import HTTPException
from motor.motor_asyncio import AsyncIOMotorClient

from app.integrations.identity.applications import application_candidates, decide_application, submit_application
from app.integrations.identity.service import digest


MONGO_URI = os.environ.get("REHAB_TEST_ACCESS_APPLICATIONS_URI")


class Collection:
    def __init__(self):
        self.docs = []

    async def create_index(self, *args, **kwargs):
        return "index"

    async def find_one(self, query, sort=None, **kwargs):
        rows = [doc for doc in self.docs if all(doc.get(key) == value for key, value in query.items())]
        if sort:
            rows.sort(key=lambda doc: doc.get(sort[0][0]) or "", reverse=sort[0][1] < 0)
        return rows[0] if rows else None

    async def insert_one(self, document, **kwargs):
        if any(doc.get("issuer") == document.get("issuer") and doc.get("subject") == document.get("subject")
               and doc.get("status") == "pending" and document.get("status") == "pending" for doc in self.docs):
            raise type("DuplicateKeyError", (Exception,), {})("duplicate")
        self.docs.append(document)

    async def update_one(self, query, update, **kwargs):
        for doc in self.docs:
            if all(doc.get(key) == value for key, value in query.items()):
                doc.update(update["$set"])
                return SimpleNamespace(matched_count=1, modified_count=1)
        return SimpleNamespace(matched_count=0, modified_count=0)

    def find(self, query):
        return _Cursor([doc for doc in self.docs if all(doc.get(key) == value for key, value in query.items())])


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    def sort(self, *args):
        return self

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
        self.access_applications = Collection()
        self.users = Collection()
        self.oidc_principal_bindings = Collection()


class AccessApplicationTests(unittest.IsolatedAsyncioTestCase):
    async def test_pending_login_can_apply_once_and_admin_binds_matching_role(self):
        db = Database()
        actor_id = ObjectId()
        db.users.docs.append({"_id": actor_id, "role": "patient", "is_active": True})
        session = {"authenticated": True, "identity_state": "pending_binding",
                   "issuer": "https://forms.example.test", "subject": "subject-1"}
        first = await submit_application(db, session, "patient", "申请查看康复记录")
        second = await submit_application(db, session, "patient", "再次提交")
        self.assertEqual(first["id"], second["id"])
        self.assertEqual(first["status"], "pending")
        admin = SimpleNamespace(id=ObjectId(), role="admin")

        async def inline_transaction(database, callback, **kwargs):
            return await callback(object())

        with patch("app.integrations.identity.applications.run_transaction", new=inline_transaction):
            approved = await decide_application(
                db, admin, first["id"], approved=True, local_user_id=str(actor_id),
                evidence_reference="核实记录 2026-11-10", reason="")
        self.assertEqual(approved["status"], "approved")
        self.assertEqual(db.oidc_principal_bindings.docs[0]["approved_role"], "patient")

    async def test_bound_login_cannot_apply(self):
        with self.assertRaises(HTTPException) as caught:
            await submit_application(Database(), {"authenticated": True, "identity_state": "bound"}, "patient", "")
        self.assertEqual(caught.exception.status_code, 403)


@unittest.skipUnless(MONGO_URI, "set an isolated local REHAB_TEST_ACCESS_APPLICATIONS_URI")
class AccessApplicationTransactionTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.assertTrue(MONGO_URI.startswith(("mongodb://127.0.0.1:", "mongodb://localhost:")))
        self.client = AsyncIOMotorClient(MONGO_URI, serverSelectionTimeoutMS=3000)
        self.db = self.client["rehab_access_application_test_" + uuid4().hex]
        await self.db.users.create_index("_id")
        await self.db.oidc_principal_bindings.create_index(
            [("issuer", 1), ("actor_id", 1)], unique=True, name="issuer_actor_unique")
        await self.db.access_applications.create_index(
            [("issuer", 1), ("subject", 1)], unique=True, name="one_open_access_application",
            partialFilterExpression={"status": "pending"})
        self.actor_id = ObjectId()
        self.admin = SimpleNamespace(id=ObjectId(), role="admin")
        self.issuer = "https://identity.example.test"
        self.subject = uuid4().hex
        await self.db.users.insert_one({"_id": self.actor_id, "role": "patient", "is_active": True})
        result = await self.db.access_applications.insert_one({
            "issuer": self.issuer, "subject": self.subject, "requested_role": "patient",
            "note": "", "status": "pending", "created_at": datetime.now(timezone.utc)})
        self.application_id = str(result.inserted_id)

    async def asyncTearDown(self):
        await self.client.drop_database(self.db.name)
        self.client.close()

    async def decide(self, *, approved, local_user_id=None, evidence_reference="核实记录", reason="重复申请"):
        return await decide_application(
            self.db, self.admin, self.application_id, approved=approved,
            local_user_id=local_user_id or str(self.actor_id),
            evidence_reference=evidence_reference, reason=reason)

    async def test_candidate_search_limits_role_identity_and_pages_before_a_decision(self):
        users = [{"_id": ObjectId(), "name": "甲乙", "role": "patient", "is_active": True} for _ in range(3)]
        await self.db.users.insert_many(users + [
            {"_id": ObjectId(), "name": "甲乙", "role": "doctor", "is_active": True},
            {"_id": ObjectId(), "name": "甲乙", "role": "patient", "is_active": False}])
        await self.db.oidc_principal_bindings.insert_one({"issuer": self.issuer, "actor_id": str(users[0]["_id"])})
        first = await application_candidates(self.db, self.application_id, "甲", 0, 1)
        second = await application_candidates(self.db, self.application_id, "甲", 1, 1)
        self.assertTrue(first["more"])
        self.assertFalse(second["more"])
        self.assertEqual({r["id"] for r in first["items"] + second["items"]}, {str(u["_id"]) for u in users[1:]})
        self.assertEqual(set(first["items"][0]), {"id", "name"})
        await self.decide(approved=False)
        with self.assertRaises(HTTPException):
            await application_candidates(self.db, self.application_id, "", 0, 20)

    async def test_approval_commits_application_binding_and_audit_together(self):
        result = await self.decide(approved=True)
        application = await self.db.access_applications.find_one({"_id": ObjectId(self.application_id)})
        binding = await self.db.oidc_principal_bindings.find_one(
            {"_id": digest(self.issuer + "\0" + self.subject)})
        self.assertEqual(result["status"], "approved")
        self.assertEqual(application["status"], "approved")
        self.assertEqual(application["local_user_id"], str(self.actor_id))
        self.assertTrue(binding["enabled"])
        self.assertEqual(binding["audit"][-1]["evidence_reference"], "核实记录")

    async def test_binding_failure_rolls_back_application_decision(self):
        with self.assertRaises(HTTPException) as caught:
            await self.decide(approved=True, local_user_id=str(ObjectId()))
        self.assertEqual(caught.exception.status_code, 409)
        application = await self.db.access_applications.find_one({"_id": ObjectId(self.application_id)})
        self.assertEqual(application["status"], "pending")
        self.assertEqual(await self.db.oidc_principal_bindings.count_documents({}), 0)

    async def test_approval_and_rejection_compete_for_one_pending_state(self):
        outcomes = await asyncio.gather(
            self.decide(approved=True), self.decide(approved=False), return_exceptions=True)
        successes = [value for value in outcomes if isinstance(value, dict)]
        failures = [value for value in outcomes if isinstance(value, HTTPException)]
        self.assertEqual(len(successes), 1)
        self.assertEqual(len(failures), 1)
        self.assertEqual(failures[0].status_code, 404)
        application = await self.db.access_applications.find_one({"_id": ObjectId(self.application_id)})
        binding = await self.db.oidc_principal_bindings.find_one(
            {"_id": digest(self.issuer + "\0" + self.subject)})
        self.assertIn(application["status"], {"approved", "rejected"})
        self.assertEqual(application["status"] == "approved", binding is not None)


if __name__ == "__main__":
    unittest.main()
