from fastapi import HTTPException, APIRouter, Depends, Response
from fastapi.responses import PlainTextResponse
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictBool, model_validator

from app.core.auth import get_current_active_user
from app.db.mongodb import get_database
from .appearance import AppearanceKey, Palette, ReadingMode, platform_appearance
from . import project_consent
from .records import (
    document_view,
    create_template, issue_consent, list_consents, list_templates, read_consent, read_preferences,
    save_preferences, sign_consent,
)

router = APIRouter(tags=["directory"])


class TemplateWrite(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=120)
    body: str = Field(min_length=1, max_length=20000)


class IssueWrite(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    template_id: str = Field(min_length=24, max_length=24)
    patient_id: str = Field(min_length=1, max_length=32)


class SignatureWrite(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    signed_name: str = Field(default="", max_length=120)
    accepted: StrictBool
    version: str | None = Field(default=None, max_length=40)
    strokes: list[list[tuple[StrictInt, StrictInt]]] | None = Field(default=None, max_length=100)

    @model_validator(mode="after")
    def check_pad(self):
        if self.strokes is not None and (sum(map(len, self.strokes)) > 4096 or any(
                not 0 <= x <= 1000 or not 0 <= y <= 500 for line in self.strokes for x, y in line)):
            raise ValueError("Invalid signature coordinates")
        return self


class InterfacePreferenceWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    language: Literal["zh-CN", "zh-TW", "en-US"] | None = None
    palette: Palette | None = None
    reading: ReadingMode | None = None
    theme: Literal["light", "dark", "auto"] | None = None
    compactMode: StrictBool | None = None
    enableAnimations: StrictBool | None = None
    showAdvancedFeatures: StrictBool | None = None


class PreferenceWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ui: InterfacePreferenceWrite | None = None
    notifications: dict | None = None
    ui_revision: int | None = Field(default=None, strict=True, ge=0, le=9007199254740991)
    inherit: set[AppearanceKey] = Field(default_factory=set)

    @model_validator(mode="after")
    def validate_changes(self):
        if self.inherit and self.ui and self.inherit.intersection(self.ui.model_fields_set):
            raise ValueError("A field cannot be overridden and inherited at the same time")
        if (self.inherit or (self.ui and (self.ui.palette or self.ui.reading))) and self.ui_revision is None:
            raise ValueError("Appearance changes require the current revision")
        return self


def _private(response: Response):
    response.headers["Cache-Control"] = "no-store"


@router.get("/consent/templates")
async def templates(response: Response, actor=Depends(get_current_active_user), db=Depends(get_database)):
    _private(response)
    local = await list_templates(db)
    try:
        projects = await project_consent.templates(db, actor)
    except HTTPException:
        return {"templates": local, "project_unavailable": True}
    return {"templates": projects + local}


@router.post("/consent/templates", status_code=201)
async def add_template(payload: TemplateWrite, response: Response, actor=Depends(get_current_active_user),
                       db=Depends(get_database)):
    _private(response)
    return await create_template(db, actor, payload.title, payload.body)


@router.get("/consent/documents")
async def documents(response: Response, patient_id: str | None = None, actor=Depends(get_current_active_user),
                    db=Depends(get_database)):
    _private(response)
    return {"documents": await list_consents(db, actor, patient_id)}


@router.post("/consent/documents", status_code=201)
async def add_document(payload: IssueWrite, response: Response, actor=Depends(get_current_active_user),
                       db=Depends(get_database)):
    _private(response)
    return await issue_consent(db, actor, payload.template_id, payload.patient_id)


@router.get("/consent/documents/{document_id}")
async def document(document_id: str, response: Response, actor=Depends(get_current_active_user),
                   db=Depends(get_database)):
    _private(response)
    row = await read_consent(db, actor, document_id)
    return document_view(row)


@router.post("/consent/documents/{document_id}/sync")
async def retry_signature(document_id: str, response: Response,
                          actor=Depends(get_current_active_user), db=Depends(get_database)):
    _private(response)
    row = await read_consent(db, actor, document_id)
    return document_view(await project_consent.deliver(db, actor, row))


@router.post("/consent/documents/{document_id}/signature")
async def signature(document_id: str, payload: SignatureWrite, response: Response,
                    actor=Depends(get_current_active_user), db=Depends(get_database)):
    _private(response)
    return await sign_consent(db, actor, document_id, payload.signed_name, payload.accepted,
                              version=payload.version, strokes=payload.strokes)


@router.get("/consent/documents/{document_id}/text")
async def document_text(document_id: str, actor=Depends(get_current_active_user), db=Depends(get_database)):
    row = await read_consent(db, actor, document_id)
    signed = row.get("signed_name") or "未签署"
    text = f"{row['title']}\n\n{row['body']}\n\n状态：{row['status']}\n签署姓名：{signed}\n"
    if row.get("version"):
        text += f"项目 {row['project_name']} · 版本 {row['version']}\n"
        if row.get("signed_at"):
            text += f"记录时间（UTC） {row['signed_at']}\n"
        if row.get("sync_status"):
            text += f"同步状态 {row['sync_status']} · 回执 {row.get('receipt_id') or '待确认'}\n"
    return PlainTextResponse(text, headers={"Cache-Control": "no-store"})


@router.get("/settings/me")
async def my_settings(response: Response, actor=Depends(get_current_active_user), db=Depends(get_database)):
    _private(response)
    return {**await read_preferences(db, actor.id), "platform": await platform_appearance(db, actor.role)}


@router.put("/settings/me")
async def update_my_settings(payload: PreferenceWrite, response: Response, actor=Depends(get_current_active_user),
                             db=Depends(get_database)):
    _private(response)
    saved = await save_preferences(db, actor.id, ui=payload.ui.model_dump(exclude_none=True) if payload.ui else None,
                                   notifications=payload.notifications, inherit=payload.inherit,
                                   ui_revision=payload.ui_revision)
    return {**saved, "platform": await platform_appearance(db, actor.role)}


class DisplayOverrides(BaseModel):
    model_config = ConfigDict(extra="forbid")
    palette: Palette | None = None
    reading: ReadingMode | None = None
    theme: Literal["light", "dark", "auto"] | None = None


class DisplayWrite(BaseModel):
    """A mobile client cannot edit unrelated account or platform fields."""
    ui: DisplayOverrides
    ui_revision: int = Field(strict=True, ge=0, le=9007199254740991)
    inherit: set[Literal["palette", "theme", "reading"]] = Field(default_factory=set)
    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="after")
    def check_selection(self):
        if not self.inherit and not self.ui.model_fields_set:
            raise ValueError("No change requested")
        if self.inherit.intersection(self.ui.model_fields_set) or any(
                getattr(self.ui, k) is None for k in self.ui.model_fields_set):
            raise ValueError("Choose an override or inheritance")
        return self


def _display_only(settings):
    def display(ui):
        return {key: ui[key] for key in ("palette", "theme", "reading") if key in ui}

    platform = settings["platform"]
    return {"ui_revision": settings["ui_revision"], "ui": display(settings["ui"]),
            "platform": {**platform, "ui": display(platform["ui"])}}


@router.get("/settings/me/appearance")
async def mobile_display(response: Response, actor=Depends(get_current_active_user), db=Depends(get_database)):
    return _display_only(await my_settings(response, actor, db))


@router.put("/settings/me/appearance")
async def change_mobile_display(payload: DisplayWrite, response: Response,
                                actor=Depends(get_current_active_user), db=Depends(get_database)):
    changes = PreferenceWrite.model_validate(payload.model_dump(exclude_none=True))
    return _display_only(await update_my_settings(changes, response, actor, db))
