import unittest

from app.core.review_policy import export_gate, matches_version, required_note, review_changes


class ReviewPolicyTests(unittest.TestCase):
    def test_strict_revision_and_note(self):
        self.assertTrue(matches_version(0, 0))
        for pair in ((True, 1), (1, True), (2, 1), (-1, -1), (1, 1.0)):
            self.assertFalse(matches_version(*pair))
        with self.assertRaisesRegex(ValueError, "REVIEW_NOTE_REQUIRED"):
            required_note("  ")
        self.assertEqual(required_note(" checked "), "checked")

    def test_export_requires_accepted_unchanged_snapshot(self):
        for accepted in (True, False):
            changes = review_changes({"content": "v1"}, expected_version=3, accepted=accepted,
                                     note="checked", actor_id="reviewer", now="t",
                                     snapshot_of=lambda row: row["content"])
            self.assertEqual(changes["mutation_version"], 4)
            self.assertEqual(export_gate(changes, "v1"), accepted)
            self.assertFalse(export_gate(changes, "v2"))
