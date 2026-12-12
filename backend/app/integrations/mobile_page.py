"""Standalone WebView pages: inline styles only, no external resources or storage."""
import asyncio
from html import escape

from pymongo.errors import PyMongoError

from app.directory.appearance import platform_appearance
from .design_tokens import PALETTES, TYPOGRAPHY


def page_style(palette, mode, nonce=None, reading="system"):
    def rule(variant):
        values = PALETTES[palette][variant]
        return ":root{" + "".join(f"--{key}:{color};" for key, color in values.items()) + "}"

    colors = rule("dark" if mode == "dark" else "light")
    if mode == "auto":
        colors += "@media(prefers-color-scheme:dark){" + rule("dark") + "}"
    attr = f' nonce="{escape(nonce, quote=True)}"' if nonce else ""
    scales = TYPOGRAPHY["scales"]
    scale = scales.get(reading, 1) if isinstance(reading, str) else 1
    root = "100%" if reading == "system" else f"max({scale * 100:g}%, {scale * 16:g}px)"
    sizes = TYPOGRAPHY["sizes"]
    typography = (f'html{{font-size:{root};font-family:{TYPOGRAPHY["family"]};'
                  f'--body:{sizes["body"] / 16:g}rem;--page:{sizes["page"] / 16:g}rem}}')
    return f"<style{attr}>" + typography + colors + """
*{box-sizing:border-box}
body{margin:0;padding:24px 16px;background:var(--canvas);color:var(--ink);font-size:var(--body);line-height:1.6}
main{max-width:420px;margin:auto;padding:24px;border:1px solid var(--line);border-radius:16px;background:var(--surface);overflow-wrap:anywhere}
h1{margin:0 0 12px;font-size:var(--page);line-height:1.35}
p{margin:0 0 12px;text-wrap:pretty}
@media(max-width:360px){main{padding:16px}}
button{padding:10px 14px;overflow-wrap:anywhere;width:100%;min-height:48px;border:0;border-radius:10px;background:var(--accent);color:var(--on-accent);font:inherit;font-weight:600}
button:enabled:hover,button:enabled:active{background:var(--hover)}
button:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
button:disabled{background:var(--disabled-bg);color:var(--disabled)}
#result:not(:empty){margin:12px 0 0}
</style>"""


async def account_style(db, actor, nonce=None):
    role = actor["role"]
    reading = "system"
    palette, mode = "peach" if role == "patient" else "professional", "auto"
    try:
        # A display read must not prevent a single-use handoff.
        platform, row = await asyncio.wait_for(asyncio.gather(
            platform_appearance(db, role),
            db.user_preferences.find_one({"_id": str(actor["_id"])}, {"ui.palette": 1, "ui.theme": 1, "ui.reading": 1}),
        ), timeout=0.35)
        ui = {**platform["ui"], **((row or {}).get("ui") or {})}
        if ui.get("palette") in PALETTES:
            palette = ui["palette"]
        mode = ui.get("theme")
        reading = ui.get("reading")
    except (asyncio.TimeoutError, PyMongoError, ValueError, TypeError, KeyError):
        pass
    return page_style(palette, mode, nonce, reading)


def message_page(message):
    return ('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            '<title>康复助手</title>' + page_style("peach", "auto") +
            '</head><body><main><h1>暂时无法继续</h1><p role="alert">' +
            escape(message) + '</p></main></body></html>')
