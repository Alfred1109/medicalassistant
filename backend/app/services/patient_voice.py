"""Ephemeral patient dictation. No clinical writes, cloud calls or audio files."""
from functools import lru_cache
import os
from pathlib import Path
import re
import subprocess


class UnclearAudio(ValueError):
    pass


# Restrict rewriting to colloquial equivalents. Never infer a cause, measurement
# or diagnosis, convert spoken numbers, or drop a qualifier ("好像", "不太").
_PHRASES = {
    "今儿个": "今天", "昨儿个": "昨天", "昨儿晚上": "昨天晚上",
    "今儿": "今天", "昨儿": "昨天", "有点儿": "有点",
    "肚子疼": "腹部疼痛", "肚子痛": "腹部疼痛", "头疼": "头痛",
    "腿肚子": "小腿", "脚脖子": "脚踝", "腰疼": "腰痛", "膝盖疼": "膝盖痛",
    "没力气": "没有力气", "睡觉的时候": "睡觉时",
    "做完训练以后": "完成训练后", "做完训练之后": "完成训练后",
    "锻炼完以后": "锻炼后", "锻炼完了以后": "锻炼后",
    "请问一下": "请问", "该咋办": "该怎么办", "咋办": "该怎么办",
    "咋回事": "怎么回事", "咋样": "怎么样",
}
_PATTERN = re.compile("|".join(_PHRASES))


def standard_expression(transcript: str) -> str:
    text = re.sub(r"^(?:嗯+|呃+)[，,、\s]+(?=\S)", "", transcript.strip())
    text = _PATTERN.sub(lambda match: _PHRASES[match[0]], text)
    # ASR often returns one continuous sentence. Only split at explicit
    # connectors or a closing question, without changing the order of clauses.
    text = re.sub(r"(?<=[\u4e00-\u9fff])(?<!不)(?=但是|然后我|所以我|请问)", "，", text)
    text = re.sub(r"(?<=[酸痛疼累喘晕麻肿])(?=我?该怎么办[？?]?$)", "，", text)
    if text and text[-1] not in "。！？…!?.":
        text += "？" if text.endswith(("吗", "么", "怎么办", "怎么回事", "怎么样", "行不行")) else "。"
    return text


@lru_cache(maxsize=1)
def _recognizer():
    import sherpa_onnx
    default = Path(__file__).resolve().parents[2] / "data/models/voice"
    root = Path(os.getenv("REHAB_VOICE_MODEL_DIR") or default)
    model, tokens = root / "model.int8.onnx", root / "tokens.txt"
    if not model.is_file() or not tokens.is_file():
        raise FileNotFoundError
    return sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(model), tokens=str(tokens), num_threads=2, language="zh", use_itn=False,
    )


def transcribe(audio: bytes) -> str:
    import numpy as np
    # Accept browser and WeChat mic containers only. Never follow external URLs.
    result = subprocess.run([
        "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "pipe",
        "-format_whitelist", "matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,wav,ogg",
        "-threads", "1", "-i", "pipe:0", "-map", "0:a:0", "-t", "33",
        "-ar", "16000", "-ac", "1", "-f", "f32le", "pipe:1",
    ], input=audio, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=8)
    samples = np.frombuffer(result.stdout, dtype="<f4")
    if (result.returncode or not 6400 <= samples.size <= 32 * 16000
            or not np.isfinite(samples).all() or np.max(np.abs(samples)) < .002):
        raise UnclearAudio
    model = _recognizer()
    stream = model.create_stream()
    stream.accept_waveform(16000, samples)
    model.decode_stream(stream)
    text = stream.result.text.strip()
    if not any(ch.isalnum() for ch in text):
        raise UnclearAudio
    return text
