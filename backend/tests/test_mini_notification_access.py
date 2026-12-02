import unittest

from app.integrations.identity.access import mini_bearer_route


class MiniNotificationAccessTests(unittest.TestCase):
    def test_business_notifications_allow_only_list_count_and_single_read(self):
        notification = "/api/notifications/0123456789abcdef01234567"
        self.assertTrue(mini_bearer_route("GET", "/api/notifications/"))
        self.assertTrue(mini_bearer_route("GET", "/api/notifications/unread/count"))
        self.assertTrue(mini_bearer_route("PUT", notification + "/read"))
        self.assertFalse(mini_bearer_route("GET", notification))
        self.assertFalse(mini_bearer_route("GET", "/api/notifications/settings"))
        self.assertFalse(mini_bearer_route("DELETE", notification))
        self.assertFalse(mini_bearer_route("DELETE", "/api/notifications/clear-all"))
        self.assertFalse(mini_bearer_route("PUT", "/api/notifications/read-all"))
        self.assertFalse(mini_bearer_route("PUT", "/api/notifications/not-an-id/read"))
        self.assertFalse(mini_bearer_route("PUT", notification + "/read/extra"))

    def test_upcoming_followups_are_read_only(self):
        path = "/api/health-records/followups/upcoming"
        self.assertTrue(mini_bearer_route("GET", path))
        self.assertFalse(mini_bearer_route("POST", path))
        self.assertFalse(mini_bearer_route("GET", path + "/extra"))
