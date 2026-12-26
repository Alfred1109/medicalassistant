"""Keep mini-program report access limited to its read-only routes."""
import unittest

from app.integrations.identity.access import mini_bearer_route


class MiniRehabReportAccessTest(unittest.TestCase):
    def test_exact_read_routes_only(self):
        root = "/api/rehabilitation/reports"
        report = root + "/" + "a1" * 32
        for path in (root, root + "/preparation", report):
            self.assertTrue(mini_bearer_route("GET", path), path)
            for method in ("POST", "PUT", "DELETE"):
                self.assertFalse(mini_bearer_route(method, path), (method, path))
            self.assertFalse(mini_bearer_route("GET", path + "/extra"))

        for path in (root + "/preparation/", root + "/patients/example/journey",
                     root + "/" + "a" * 63, root + "/" + "g" * 64,
                     report + "/pdf"):
            self.assertFalse(mini_bearer_route("GET", path), path)
