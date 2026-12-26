import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from app.services.dashboard_service import DashboardService


class DashboardTodoCenterTests(unittest.IsolatedAsyncioTestCase):
    async def test_diary_is_actionable_only_for_active_plan_and_missing_day(self):
        db = MagicMock()
        actor = SimpleNamespace(id="account", role="patient")
        db.rehab_plans.find_one = AsyncMock(side_effect=[None, None, {"_id": 1}, {"_id": 1}])
        db.icf_assessments.find_one = AsyncMock(return_value=None)
        diary = db["patientmanager.daily_records"].find_one = AsyncMock(side_effect=[None, {"_id": 2}])
        with patch.dict("os.environ", REHAB_DEMO_JOURNEY="0"), patch(
                "app.services.dashboard_service.resolve_self_patient_entity", AsyncMock(return_value="person")), patch(
                "app.clinical.intake.get_intake", AsyncMock(return_value={"status": "approved"})), patch(
                "app.services.dashboard_service.RehabPublicationService.visible_patient_plans",
                AsyncMock(return_value={"patient_id": "person"})):
            for types in ([], ["diary"], []):
                result = {"items": [], "source_errors": []}
                await DashboardService.append_routine(db, actor, result)
                self.assertEqual(result["source_errors"], [])
                self.assertEqual([row["type"] for row in result["items"]], types)
                if types:
                    self.assertEqual(result["items"][0]["href"], "/app/patient/daily-records?action=today")
                    self.assertNotIn("care_stage", result)
        self.assertEqual(diary.await_args.args[0]["user_id"], "account")
        self.assertEqual(db.rehab_plans.find_one.await_args.args[0],
                         {"patient_id": "person", "status": {"$in": ["active", "draft"]}})

    async def test_waiting_stage_only_exposes_public_milestones(self):
        db = MagicMock()
        db.rehab_plans.find_one = AsyncMock(return_value=None)
        for status, assessment, expected in [
            ("pending", None, "intake_review"), ("approved", None, "awaiting_assessment"),
            ("approved", {"_id": "private"}, "awaiting_plan"), ("returned", None, None)
        ]:
            db.icf_assessments.find_one = AsyncMock(return_value=assessment)
            result = {}
            await DashboardService._waiting_stage(db, {"patient_id": "person"}, {"status": status}, result)
            self.assertEqual(result, {"care_stage": expected} if expected else {})

    async def test_only_signed_outcome_for_latest_visible_completed_version(self):
        db = MagicMock()
        db.rehab_plans.find_one = AsyncMock(return_value={"_id": "plan", "published_version_id": "version"})
        reports = db.rehab_progress_reports.find_one = AsyncMock(side_effect=[None, {"_id": "report"}])
        visible = {"patient_id": "person", "published_version_id": {"$ne": None}}
        for expected in ({}, {"outcome_plan_id": "plan", "outcome_report_id": "report"}):
            result = {}
            await DashboardService._waiting_stage(db, visible, {"status": "approved"}, result)
            self.assertEqual(result, expected)
        self.assertEqual(db.rehab_plans.find_one.await_args.args[0], {**visible, "status": "completed"})
        self.assertEqual(reports.await_args.args[0], {"patient_id": "person", "plan_id": "plan",
                         "kind": "outcome", "status": "published", "snapshot.publication_id": "version"})

    async def test_aggregates_only_actionable_stored_tasks_and_pending_consents(self):
        tasks = {"items": [
            {"id": "assigned-id", "status": "assigned", "visitName": "初诊问卷", "createdAt": "2026-11-01"},
            {"id": "active-id", "status": "active", "visitName": "复诊问卷"},
            {"id": "submitted-id", "status": "submitted", "visitName": "已提交问卷"},
        ], "total": 3}
        consents = [{"id": "pending-id", "title": "知情同意"}]
        actor = SimpleNamespace(id="account-id", role="patient")
        training = [{"_id": "old-feedback-id", "plan_id": "plan-id", "prescription_item_id": "exercise-id",
                     "clinical_review": {"note": "请补拍一遍"}, "plan": {"name": "康复训练"}}]
        with patch("app.services.dashboard_service.patient_self.list_tasks", new=AsyncMock(return_value=tasks)) as list_tasks, \
             patch("app.services.dashboard_service.list_pending_consent_summaries",
                   new=AsyncMock(return_value=consents)) as list_consents, \
             patch("app.services.dashboard_service.RehabFeedbackService") as feedback:
            feedback.return_value.pending_supplements = AsyncMock(return_value=training)
            result = await DashboardService.get_todo_center(object(), actor)

        self.assertEqual([row["type"] for row in result["items"]], ["training_supplement", "questionnaire", "questionnaire", "consent"])
        self.assertEqual(result["source_errors"], [])
        self.assertEqual(result["items"][0]["href"], "/app/rehab-plans/plan-id#feedback-old-feedback-id")
        self.assertEqual(result["items"][1]["href"], "/app/patient/questionnaires/assigned-id")
        self.assertEqual(result["items"][3]["href"], "/app/patient/documents/pending-id")
        list_tasks.assert_awaited_once()
        list_consents.assert_awaited_once_with(unittest.mock.ANY, actor)

    async def test_source_failure_does_not_hide_other_source(self):
        actor = SimpleNamespace(id="account-id", role="patient")
        with patch("app.services.dashboard_service.patient_self.list_tasks", new=AsyncMock(side_effect=RuntimeError())), \
             patch("app.services.dashboard_service.list_pending_consent_summaries", new=AsyncMock(return_value=[
                 {"id": "pending-id", "title": "知情同意"}
             ])), patch("app.services.dashboard_service.RehabFeedbackService") as feedback:
            feedback.return_value.pending_supplements = AsyncMock(side_effect=RuntimeError())
            result = await DashboardService.get_todo_center(object(), actor)

        self.assertEqual(result["source_errors"], ["questionnaires_unavailable", "training_unavailable"])
        self.assertEqual(len(result["items"]), 1)
        self.assertEqual(result["items"][0]["type"], "consent")


if __name__ == "__main__":
    unittest.main()
