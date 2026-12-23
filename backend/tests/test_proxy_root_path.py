"""Real ASGI router redirects/docs under a trusted stripped proxy prefix."""
import unittest
from unittest.mock import patch

import httpx

from app.core.config import Settings
from fastapi import Request
from fastapi.responses import RedirectResponse
from app.main import app, _restore_slash_prefix


class ProxyRootPathTests(unittest.IsolatedAsyncioTestCase):
    def test_only_unprefixed_router_slash_redirect_is_repaired(self):
        scope = dict(type="http", scheme="https", server=("care.test", 443), headers=[],
                     root_path="/medical", path="/api/users/", query_string=b"x=a%2Fb&x=2")
        target = "https://care.test/api/users?x=a%2Fb&x=2"
        response = RedirectResponse(target)
        _restore_slash_prefix(Request(scope), response)
        self.assertEqual(response.headers["location"], "https://care.test/medical/api/users?x=a%2Fb&x=2")
        for overrides, location in [
            ({}, "https://other.test/api/users?x=a%2Fb&x=2"),
            ({}, "https://care.test/medical/api/users?x=a%2Fb&x=2"),
            ({"path": "/medical/api/users/"}, target),
            ({"endpoint": object()}, target),
        ]:
            response = RedirectResponse(location)
            _restore_slash_prefix(Request({**scope, **overrides}), response)
            self.assertEqual(response.headers["location"], location)

    async def test_root_deployment_keeps_root_locations_and_ignores_public_prefix_header(self):
        with patch.object(app, "root_path", ""):
            async with httpx.AsyncClient(app=app, base_url="https://care.test") as client:
                response = await client.get("/api/users", headers={"x-forwarded-prefix": "/untrusted"})
                self.assertEqual(response.status_code, 307)
                self.assertEqual(response.headers["location"], "https://care.test/api/users/")
                docs = await client.get("/docs")
                self.assertIn("url: '/openapi.json'", docs.text)

    async def test_subpath_preserves_prefix_host_port_scheme_query_and_docs(self):
        with patch.object(app, "root_path", "/medical"):
            async with httpx.AsyncClient(app=app, base_url="https://care.test:8443") as client:
                response = await client.get("/api/users?role=doctor", headers={"x-forwarded-prefix": "/untrusted"})
                self.assertEqual(response.status_code, 307)
                self.assertEqual(response.headers["location"], "https://care.test:8443/medical/api/users/?role=doctor")
                docs = await client.get("/docs")
                self.assertIn("url: '/medical/openapi.json'", docs.text)
                self.assertIn("oauth2RedirectUrl: window.location.origin + '/medical/docs/oauth2-redirect'", docs.text)

    def test_deployment_prefix_validation_rejects_urls_and_traversal(self):
        for value in ("medical", "/medical/", "//medical", "/../medical", "/medical/..",
                      "/medical?query", "https://care.test/medical", "/medical%2fhidden", "/medical\\hidden"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                Settings(MEDICALASSISTANT_ROOT_PATH=value)
        self.assertEqual(Settings(MEDICALASSISTANT_ROOT_PATH="/medical").MEDICALASSISTANT_ROOT_PATH, "/medical")
        self.assertEqual(Settings(MEDICALASSISTANT_ROOT_PATH="/").MEDICALASSISTANT_ROOT_PATH, "")
