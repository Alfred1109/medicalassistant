"""Two center processes and one custodian exchange real signed artifacts over TLS."""
import asyncio
import csv
import json
import os
import socket
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
import uvicorn
from fastapi import FastAPI, Header
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import MongoClient

pytest.importorskip("phe")
from app.api.routers import research_router
from app.core.auth import get_current_active_user
from app.core.config import settings
from app.db.mongodb import get_database
from app.federated import artifacts as a, protocol as p, vault

ROOT = Path(__file__).resolve().parents[1]
URI = os.getenv("REHAB_TEST_RESEARCH_MONGO_URI")


@pytest.mark.skipif(not URI, reason="requires isolated test Mongo")
def test_https_exchange_review_and_filtered_publication(tmp_path, monkeypatch):
    name = "test_research_" + uuid4().hex
    authority, signer = a.signing_keypair()
    authfile = tmp_path / "authority.json"
    a.write_json(authfile, {"public": authority})
    centers = {}
    for site in ("east", "west"):
        pub, secret = a.signing_keypair()
        centers[site] = pub
        a.write_json(tmp_path / (site + ".key"), {"private": secret, "public": pub}, private=True)
    dbfile = tmp_path / "vault.sqlite"
    custodian = vault.initialize(dbfile, authority)
    manifest = p.make_manifest("https-training", ["x"], "y", centers, custodian, 2, 1, 0.5,
                               int(time.time()) + 300, signer, allow_evaluation=True)
    key = a.digest(manifest)
    taskfile = tmp_path / "task.json"
    a.write_json(taskfile, manifest)
    app = FastAPI()
    app.include_router(research_router.router, prefix="/api")
    mongo = None
    async def database():
        nonlocal mongo
        if mongo is None:
            mongo = AsyncIOMotorClient(URI)
        return mongo[name]
    async def user(x_test_actor: str = Header("outsider")):
        return SimpleNamespace(id=x_test_actor, role="doctor")
    app.dependency_overrides[get_database] = database
    app.dependency_overrides[get_current_active_user] = user
    monkeypatch.setattr(settings, "FEDERATED_RESEARCH_USERS", "author,reviewer")
    monkeypatch.setattr(settings, "FEDERATED_AUTHORITY_PUBLIC", authority)
    cert, tlskey = tmp_path / "cert.pem", tmp_path / "tls.key"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj",
                    "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
                    "-keyout", str(tlskey), "-out", str(cert)], capture_output=True, check=True)
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    api = f"https://127.0.0.1:{sock.getsockname()[1]}/api"
    server = uvicorn.Server(uvicorn.Config(app, log_level="error", ssl_certfile=str(cert), ssl_keyfile=str(tlskey)))
    thread = threading.Thread(target=lambda: asyncio.run(server.serve(sockets=[sock])), daemon=True)
    thread.start()
    try:
        for _ in range(100):
            if server.started:
                break
            time.sleep(.05)
        with httpx.Client(base_url=api + "/", verify=str(cert), trust_env=False) as web:
            assert web.get("research/tasks").status_code == 403
            author = {"x-test-actor": "author"}
            reviewer = {"x-test-actor": "reviewer"}
            assert web.post("research/tasks", json=manifest, headers=author).status_code == 200
            assert web.get("research/tasks", params={"status": "running"}, headers=author).json()["items"][0]["id"] == key
            assert web.get("research/tasks", params={"status": "review"}, headers=author).json()["items"] == []
            path = "research/tasks/" + key
            wrong = {"proof": a.sign(signer, {"role": "custodian", "at": int(time.time())}), "payload": {}}
            assert web.post(f"research/exchange/{key}/bundle", json=wrong).status_code == 403

            def worker(role, *args):
                return subprocess.run([sys.executable, "-m", "scripts.research_node", role, "--api", api,
                                       "--ca", str(cert), "--manifest", str(taskfile), "--wait-seconds", "65", *args],
                                      cwd=ROOT, capture_output=True, text=True, timeout=80)

            with ThreadPoolExecutor(max_workers=3) as pool:
                jobs = [pool.submit(worker, "custodian", "--vault", str(dbfile))]
                for i, site in enumerate(centers):
                    paths = [tmp_path / (site + suffix) for suffix in ("-train.csv", "-hold.csv")]
                    for j, dest in enumerate(paths):
                        with dest.open("w", newline="") as fd:
                            csv.writer(fd).writerows([("x", "y"), (-0.9 + i * .1 + j * .1, 0), (.5 + j * .1, 1)])
                    jobs.append(pool.submit(worker, "center", "--center", site, "--key", str(tmp_path/(site+".key")),
                                            "--authority", str(authfile), "--approve-manifest", key,
                                            "--data", str(paths[0]), "--holdout", str(paths[1]),
                                            "--site-limitations", "Small synthetic cohort"))
                for job in jobs:
                    result = job.result()
                    assert result.returncode == 0, result.stderr
            view = web.get(path, headers=reviewer).json()
            assert view["status"] == "review" and len(view["sites"]) == 2
            decision = dict(version=view["version"], action="approve", outputs=["metrics"], note="Checked against sites")
            assert web.post(path+"/review", headers=author, json=decision).status_code == 403
            response = web.post(path+"/review", headers=reviewer, json=decision)
            assert response.status_code == 200, response.text
            output = response.json()["publication"]
            assert output["metrics"]["correct"] == output["metrics"]["n"] == 4
            assert not {"model","sites","weights","manifest"}.intersection(output)
            assert web.post(path+"/review", headers=reviewer, json=decision).status_code == 409
    finally:
        server.should_exit = True
        thread.join(timeout=5)
        if mongo is not None:
            mongo.close()
        with MongoClient(URI) as cleanup:
            cleanup.drop_database(name)

def test_research_access_uses_the_same_allowlist_as_tasks(monkeypatch):
    app = FastAPI()
    app.include_router(research_router.router, prefix="/api")
    actor = SimpleNamespace(id="permitted", role="doctor")
    app.dependency_overrides[research_router.get_current_active_user] = lambda: actor
    app.dependency_overrides[get_database] = lambda: None
    monkeypatch.setattr(settings, "FEDERATED_RESEARCH_USERS", " permitted ")
    monkeypatch.setattr(settings, "FEDERATED_AUTHORITY_PUBLIC", "")

    async def check():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://test") as web:
            path = "/api/research/access"
            tasks = "/api/research/tasks"
            assert (await web.get(path)).json() == {"allowed": True}
            assert (await web.get(tasks)).status_code == 503
            actor.id = "ordinary"
            assert (await web.get(path)).json() == {"allowed": False}
            assert (await web.get(tasks)).status_code == 403
            actor.id, actor.role = "permitted", "patient"
            assert (await web.get(path)).json() == {"allowed": False}
            assert (await web.get(tasks)).status_code == 403

    asyncio.run(check())


def test_unified_browser_csrf_is_preserved_for_research_management_and_exchange(monkeypatch):
    from app.integrations.identity import access
    app = FastAPI()
    app.include_router(research_router.router, prefix="/api")
    app.add_middleware(access.IdentityCsrfMiddleware)
    monkeypatch.setattr(access, "unified_authentication", lambda: True)
    monkeypatch.setattr(settings, "FEDERATED_AUTHORITY_PUBLIC", "")
    path = "/api/research/exchange/" + "a" * 64 + "/state"
    async def check():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://test") as web:
            assert (await web.post(path)).status_code == 503  # Reached node route without browser credentials.
            for headers in ({"cookie": "session=x"}, {"authorization": "Bearer x"}, {"origin": "https://other.example"}):
                assert (await web.post(path, headers=headers)).status_code == 403
            assert (await web.post("/api/research/tasks")).status_code == 403
    asyncio.run(check())
