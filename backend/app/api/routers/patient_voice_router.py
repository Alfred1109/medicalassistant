import asyncio
from threading import BoundedSemaphore

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from app.core.auth import get_current_active_user
from app.services import patient_voice

router = APIRouter(prefix="/patient-voice", tags=["patient-voice"])
_MAX_BYTES = 2 * 1024 * 1024
_slot = BoundedSemaphore(1)


def _decode(data: bytes) -> str:
    # Keep the slot until native inference exits, even on client cancellation.
    if not _slot.acquire(blocking=False):
        raise HTTPException(429, "语音服务繁忙，请稍后重试")
    try:
        return patient_voice.transcribe(data)
    except patient_voice.UnclearAudio:
        raise HTTPException(422, "没听清，请靠近麦克风重录") from None
    except Exception:
        raise HTTPException(503, "语音服务暂不可用，请稍后重试") from None
    finally:
        _slot.release()


@router.post("/transcribe")
async def transcribe(request: Request, response: Response, actor=Depends(get_current_active_user)):
    if actor.role != "patient":
        raise HTTPException(403, "仅限患者本人录入")
    if request.headers.get("content-type", "").split(";")[0].lower() not in {
        "audio/mpeg", "audio/webm", "audio/mp4", "audio/ogg", "audio/wav",
    }:
        raise HTTPException(415, "不支持此录音格式")
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > _MAX_BYTES:
            raise HTTPException(413, "录音过大，请分段录入")
        data.extend(chunk)
    if not data:
        raise HTTPException(422, "录音为空，请重录")
    text = await asyncio.to_thread(_decode, bytes(data))
    response.headers["Cache-Control"] = "no-store"
    return {"transcript": text, "standard_text": patient_voice.standard_expression(text)}
