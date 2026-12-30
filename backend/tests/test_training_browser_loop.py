"""Exercise the built Web app and production routers against a disposable local replica.

Set REHAB_TRAINING_BROWSER=1, REHAB_WEB_DIST (built for /medical), and
REHAB_TEST_MONGO_URI (mongodb://127.0.0.1:PORT/?replicaSet=NAME).
Needs Python Playwright, Chrome, ffmpeg and openssl. The login shell is simulated,
but each API request uses a locally signed access token and real role checks.
"""
import asyncio
import os
import re
import secrets
import socket
import ssl
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import pytest
from bson import ObjectId
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from httpx import AsyncClient
from jose import jwt
from motor.motor_asyncio import AsyncIOMotorClient

from app.api.router_registry import register_routers
from app.core.config import settings
from app.core.exceptions import AppBaseException
from app.db.mongodb import get_database
from app.main import app_exception_handler
from app.services import rehab_feedback_service
from app.services.rehab_training_tasks import today


@pytest.mark.skipif(os.getenv("REHAB_TRAINING_BROWSER") != "1", reason="local Chrome + ffmpeg + isolated replica required")
def test_training_browser_loop(tmp_path, monkeypatch):
    uri = os.environ["REHAB_TEST_MONGO_URI"]
    assert re.fullmatch(r"mongodb://127\.0\.0\.1:(?!27017/)\d+/\?replicaSet=[\w-]+", uri)
    monkeypatch.setattr(settings, "SECRET_KEY", secrets.token_urlsafe(48))
    monkeypatch.setattr(rehab_feedback_service, "MEDIA_DIR", tmp_path / "uploads")
    asyncio.run(drill(uri, tmp_path))


async def drill(uri, tmp_path):
    import uvicorn
    from playwright.async_api import async_playwright

    dist = Path(os.environ["REHAB_WEB_DIST"]).resolve()
    mongo = AsyncIOMotorClient(uri, directConnection=True, serverSelectionTimeoutMS=3000)
    db = mongo["rehab_training_drill_" + uuid4().hex]
    app = FastAPI()
    register_routers(app)
    app.add_exception_handler(AppBaseException, app_exception_handler)
    app.dependency_overrides[get_database] = lambda: db
    app.mount("/assets", StaticFiles(directory=dist / "assets"))

    @app.get("/vite.svg")
    async def icon():
        return FileResponse(dist / "vite.svg")

    @app.get("/app/{path:path}")
    async def index(path: str):
        return FileResponse(dist / "index.html")

    root = FastAPI()
    root.mount("/medical", app)
    cert, key = tmp_path / "cert.pem", tmp_path / "key.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
                    "-keyout", str(key), "-out", str(cert)], check=True, capture_output=True)
    server = uvicorn.Server(uvicorn.Config(root, lifespan="off", access_log=False, log_level="error",
                                           ssl_certfile=str(cert), ssl_keyfile=str(key)))
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        base = f"https://127.0.0.1:{sock.getsockname()[1]}/medical"
        task = asyncio.create_task(server.serve(sockets=[sock]))
        try:
            while not server.started:
                if task.done():
                    await task
                    raise RuntimeError("browser fixture failed to start")
                await asyncio.sleep(.02)
            tls = ssl.create_default_context(cafile=cert)
            async with async_playwright() as pw, AsyncClient(
                verify=tls, trust_env=False, base_url=base + "/api/"
            ) as api:
                browser = await pw.chromium.launch(executable_path=os.getenv("CHROME_BIN", "/usr/bin/google-chrome"))
                try:
                    await journey(browser, base, api, db, tmp_path)
                finally:
                    await browser.close()
        finally:
            server.should_exit = True
            await task
            await mongo.drop_database(db.name)
            mongo.close()


async def journey(browser, base, api, db, tmp_path):
    await rehab_feedback_service.ensure_feedback_indexes(db)
    users, headers = {}, {}
    now = datetime.now(timezone.utc)
    for key, name in [("doctor", "演示医生"), ("health_manager", "演示治疗师"), ("patient", "演示患者"), ("other", "其他患者")]:
        uid = ObjectId()
        row = dict(name=name, role=key if key != "other" else "patient", is_active=True)
        users[key] = dict(row, id=str(uid))
        if key == "patient":
            row.update(practitioners=[users["doctor"]["id"]], health_managers=[users["health_manager"]["id"]])
        await db.users.insert_one(dict(row, _id=uid, email=f"{uid}@example.com", created_at=now, updated_at=now))
        token = jwt.encode({"sub": str(uid), "token_type": "access", "exp": now + timedelta(minutes=5)},
                           settings.SECRET_KEY, algorithm=settings.ALGORITHM)
        headers[key] = {"Authorization": f"Bearer {token}"}

    async def request(actor, method, url, **options):
        response = await api.request(method, url, headers=headers[actor], **options)
        assert response.is_success, (url, response.status_code, response.text[:300])
        return response.json()

    day = today()
    content = dict(name="联测训练计划", description="演示方案", goal="记录本次训练",
                   start_date=day + "T00:00:00+08:00", end_date=day + "T23:59:59+08:00")
    plan = await request("doctor", "POST", "rehabilitation/plans", json=dict(
        content, patient_id=users["patient"]["id"], practitioner_id=users["doctor"]["id"]))
    pid = plan["_id"]
    url = "rehabilitation/publications/plans/" + pid
    item = dict(intervention_type="exercise", name="演示动作", description="上传演示视频", training_slots=[day + "T00:00"])
    await request("doctor", "PUT", url + "/draft", json=dict(
        request_id=uuid4().hex, content=content, items=[item]))

    page_errors = []

    async def page_for(role, width):
        page = await browser.new_page(ignore_https_errors=True, viewport={"width": width, "height": 844}, timezone_id="Asia/Shanghai")
        page.set_default_timeout(4500)

        async def local(route):
            path = route.request.url.removeprefix(base)
            if not path.startswith("/"):
                return await route.abort()
            if path == "/api/auth/config":
                return await route.fulfill(json={"mode": "oidc", "login_url": base + "/api/auth/oidc/start"})
            if path == "/api/auth/session":
                return await route.fulfill(json={"authenticated": True, "identity_state": "bound",
                                                 "clinical_access": True, "user": users[role]})
            await route.continue_(headers={**route.request.headers, **headers[role]})
        await page.context.add_cookies([dict(name="__Host-rehab_csrf", value="test", url=base.split("/medical")[0], secure=True)])
        await page.route("**/*", local)
        page.on("pageerror", lambda error: page_errors.append((role, str(error))))
        return page

    async def shot(page, name):
        if folder := os.getenv("REHAB_TRAINING_SHOTS"):
            await page.screenshot(path=Path(folder) / f"{name}.png", animations="disabled")
        assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth")

    video = tmp_path / "sample.mp4"
    second_video = tmp_path / "supplement.mp4"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=15",
                    "-t", "1", "-c:v", "libx264", "-movflags", "+faststart", str(video)], check=True)
    doctor = await page_for("doctor", 1440)
    await doctor.goto(base + "/app/rehab-plans?patientId=" + users["patient"]["id"])
    await doctor.get_by_role("button", name="管理方案").click()
    await doctor.get_by_role("tab", name="确认发布").click()
    await doctor.get_by_role("checkbox", name=re.compile("我已核对以上完整方案")).check()
    await doctor.get_by_role("checkbox", name=re.compile("我已阅读并同意以上签署声明")).check()
    await doctor.get_by_label("确认说明").fill("已核对演示内容和场次")
    await shot(doctor, "doctor")
    async with doctor.expect_response("**/plans/" + pid + "/publish") as publish:
        await doctor.get_by_role("button", name="确认并签署发布方案").click()
    assert (await publish.value).ok
    await doctor.get_by_text("已发布 · 患者可见").first.wait_for()
    patient = await page_for("patient", 390)
    await patient.goto(base + "/app/rehab-plans/" + pid)
    await patient.get_by_role("link", name=re.compile("00:00.*去训练")).press("Enter")
    feelings = patient.get_by_role("textbox", name="您的感受或遇到的问题")
    await feelings.fill("首次演示记录")
    await patient.get_by_role("combobox", name="执行情况").click()
    await patient.get_by_role("option", name="已执行", exact=True).click()
    await patient.get_by_label("执行时间").first.fill(day + "T00:00")
    await feelings.locator('xpath=ancestor::*[.//input[@type="file"]][1]').locator("input[type=file]").first.set_input_files(video)
    await patient.get_by_role("button", name="提交反馈", exact=True).click()
    await patient.get_by_text(re.compile("今日训练 · 已提交 1/1")).wait_for()
    await patient.evaluate("scrollTo(0,0)")
    await shot(patient, "training")
    queue_path = "rehabilitation/plans/training-review-queue"
    async with doctor.expect_response("**/training-review-queue?*") as pending:
        await doctor.goto(base + "/app/doctor/tasks?queue=training")
    result = await (await pending.value).json()
    assert result == {"items": [], "total": 0}
    await doctor.get_by_text("暂无待核验训练。").first.wait_for()
    await shot(doctor, "doctor-queue")
    feedback_path = f"rehabilitation/plans/{pid}/patient-feedback"
    first, = (await request("doctor", "GET", feedback_path))["items"]
    fid = first["id"]
    denied = await api.post(f"{feedback_path}/{fid}/review", headers=headers["doctor"],
                            json={"expected_revision": 0, "status": "verified", "note": "权限演练"})
    assert denied.status_code == 403
    assert await db.notifications.count_documents({}) == 0
    manager = await page_for("health_manager", 1440)
    for index, button in enumerate(["退回补充", "核验通过"]):
        pending_page = await request("health_manager", "GET", queue_path)
        assert pending_page["total"] == 1 and pending_page["items"][0]["id"] == fid
        assert (await request("doctor", "GET", queue_path))["total"] == 0
        await manager.goto(base + "/app/health-manager")
        await manager.get_by_role("navigation", name="治疗师常用功能").get_by_role("link", name="指导训练").press("Enter")
        queue = manager.get_by_role("region", name="待核验训练")
        await queue.get_by_text("演示患者").first.wait_for()
        await shot(manager, f"queue-{index}")
        await queue.get_by_role("link", name="核验", exact=True).click()
        await manager.get_by_role("button", name="加载附件").first.click()
        videos = manager.locator("video")
        for i in range(index + 1):
            await videos.nth(i).evaluate("v => {v.muted = true; return v.play()}")
            await manager.wait_for_function("i => document.querySelectorAll('video')[i].ended", arg=i)
        note = ["请补拍演示片段", "补交视频已核验"][index]
        await manager.get_by_role("textbox", name=re.compile("本次核验意见")).fill(note)
        await shot(manager, f"review-{index}")
        await manager.get_by_role("button", name=button, exact=True).click()
        await manager.get_by_text(["已退回，等待患者补充训练记录。", "训练记录核验通过。"][index]).first.wait_for()
        assert (await request("health_manager", "GET", queue_path))["total"] == 0
        await patient.goto(base + "/app/notifications")
        revision = [1, 3][index]
        async with patient.expect_response(re.compile(f"/reviews/{revision}/read$")) as read:
            await patient.get_by_text("你有一条新的训练反馈。", exact=True).first.click()
        assert (await read.value).ok
        notice = await db.notifications.find_one({"related_entity_id": f"{pid}:{fid}:{revision}"})
        assert notice["read"] and notice["recipient_id"] == users["patient"]["id"]
        assert await db.notifications.count_documents({}) == index + 1
        await patient.get_by_text(re.compile(note)).first.wait_for()
        await patient.get_by_role("button", name="通知中心", exact=True).wait_for()
        if not index:
            await patient.get_by_role("button", name="收起补交").first.wait_for()
        await shot(patient, f"notice-{index}")
        if index == 0:
            await patient.get_by_role("textbox", name="补充说明").first.fill("演示补交")
            subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(video), "-vf", "hflip",
                            "-c:v", "libx264", str(second_video)], check=True)
            await patient.locator('label:has-text("选择补充训练视频") input').first.set_input_files(second_video)
            await patient.get_by_role("button", name="提交补充，等待医护重新核验").first.click()
            await patient.get_by_text(re.compile("补充材料已")).first.wait_for()

    final, = (await request("doctor", "GET", feedback_path))["items"]
    assert final["id"] == fid and final["clinical_review"]["status"] == "verified"
    assert final["clinical_review"]["revision"] == 3
    addition, = final["supplements"]
    for attachment, original in [(final["attachments"][0], video), (addition["attachments"][0], second_video)]:
        path = feedback_path + "/media/" + attachment["id"]
        actual = await api.get(path, headers=headers["health_manager"])
        assert actual.is_success and actual.content == original.read_bytes()
        assert (await api.get(path, headers=headers["other"])).status_code in (403, 404)
    assert (await api.get(feedback_path, headers=headers["other"])).status_code in (403, 404)
    assert await request("other", "GET", "notifications/") == []
    await patient.reload()
    await patient.get_by_text("补交视频已核验", exact=False).first.wait_for()
    assert await db.notifications.count_documents({"read": False}) == 0
    assert not page_errors
