"""
Lightweight OpenAI-compatible local TTS server powered by kokoro-onnx (v1.1-zh).
Endpoints:
  GET  /health
  GET  /v1/models
  GET  /v1/audio/voices
  POST /v1/audio/speech   -> returns audio/wav (24kHz PCM_16)
"""

from __future__ import annotations

import io
import os
import re
from pathlib import Path
from typing import List, Optional

import numpy as np
import soundfile as sf
import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

BASE_DIR = Path(__file__).resolve().parent
MODELS_DIR = BASE_DIR / "models"
DEFAULT_MODEL = (
    MODELS_DIR / "kokoro-v1.1-zh.onnx"
    if (MODELS_DIR / "kokoro-v1.1-zh.onnx").exists()
    else MODELS_DIR / "kokoro-v1.1-zh-int8.onnx"
)
DEFAULT_VOICES = MODELS_DIR / "voices-v1.1-zh.bin"
CUSTOM_VOICES_DIR = BASE_DIR / "custom_voices"
DEFAULT_CONFIG = MODELS_DIR / "config.json"

VOICE_LABELS = {
    "zf_001": "中文女声 001 (默认推荐)",
    "zf_002": "中文女声 002",
    "zf_003": "中文女声 003",
    "zf_004": "中文女声 004",
    "zf_005": "中文女声 005",
    "zm_009": "中文男声 009 (推荐)",
    "zm_010": "中文男声 010",
    "zm_011": "中文男声 011",
    "af_maple": "Maple (英文女声)",
    "af_sol": "Sol (英文女声)",
    "bf_vale": "Vale (英式女声)",
}

app = FastAPI(title="Folio Local Kokoro TTS")
_kokoro = None
_zh_g2p = None
_voices: List[str] = []
_custom_voices: dict[str, np.ndarray] = {}


def get_kokoro():
    global _kokoro, _voices
    if _kokoro is not None:
        return _kokoro
    from kokoro_onnx import Kokoro

    model_path = Path(os.environ.get("KOKORO_MODEL", str(DEFAULT_MODEL)))
    voices_path = Path(os.environ.get("KOKORO_VOICES", str(DEFAULT_VOICES)))
    config_path = Path(os.environ.get("KOKORO_CONFIG", str(DEFAULT_CONFIG)))
    if not model_path.exists() or not voices_path.exists():
        raise FileNotFoundError(
            f"Missing Kokoro model files: {model_path} / {voices_path}"
        )

    if config_path.exists():
        _kokoro = Kokoro(str(model_path), str(voices_path), vocab_config=str(config_path))
    else:
        _kokoro = Kokoro(str(model_path), str(voices_path))

    try:
        raw_voices = list(_kokoro.get_voices())
    except Exception:
        raw_voices = []

    # Load optional custom voice embeddings from services/kokoro/custom_voices/ (.npy / .bin)
    _custom_voices.clear()
    CUSTOM_VOICES_DIR.mkdir(parents=True, exist_ok=True)
    for fp in sorted(CUSTOM_VOICES_DIR.iterdir()):
        if not fp.is_file():
            continue
        ext = fp.suffix.lower()
        try:
            if ext == ".npy":
                arr = np.load(fp).astype(np.float32)
                _custom_voices[fp.stem] = arr
            elif ext == ".bin":
                raw = np.fromfile(fp, dtype=np.float32)
                if raw.size > 0 and raw.size % 256 == 0:
                    _custom_voices[fp.stem] = raw.reshape(-1, 1, 256)
        except Exception as exc:
            print(f"[kokoro] skip custom voice {fp.name}: {exc}")

    merged = list(dict.fromkeys(list(_custom_voices.keys()) + raw_voices))
    _voices = sorted(
        merged,
        key=lambda v: (
            -1 if v in _custom_voices else 0 if v.startswith("zf_") else 1 if v.startswith("zm_") else 2,
            v,
        ),
    )
    return _kokoro


def resolve_voice_style(kokoro, requested: str, text: str):
    """
    Supports:
      - Built-in voice IDs (e.g. 'zf_001')
      - Custom .npy/.bin files in custom_voices/
      - Blended voices with '+' (e.g. 'zf_001+zf_002' or '0.7*zf_001+0.3*zm_009')
    """
    if "+" in requested:
        total_w = 0.0
        blended = None
        for part in requested.split("+"):
            part = part.strip()
            if not part:
                continue
            w = 1.0
            vid = part
            if "*" in part:
                w_str, vid = part.split("*", 1)
                try:
                    w = float(w_str.strip())
                except ValueError:
                    w = 1.0
                vid = vid.strip()
            vec = (
                _custom_voices[vid]
                if vid in _custom_voices
                else kokoro.get_voice_style(vid)
                if vid in _voices
                else None
            )
            if vec is None:
                continue
            blended = vec * w if blended is None else blended + vec * w
            total_w += w
        if blended is not None and total_w > 0:
            return (blended / total_w).astype(np.float32)

    if requested in _custom_voices:
        return _custom_voices[requested]
    if requested and _voices and requested not in _voices:
        raise ValueError(
            f"Kokoro 未找到音色「{requested}」（如果是 CosyVoice2 克隆音色，请将 TTS Base URL 改为 http://127.0.0.1:9880/v1；否则请点击「拉取音色」选择如 zf_001 / zm_009）"
        )
    return pick_voice(requested, text)


def has_cjk(text: str) -> bool:
    return bool(re.search(r"[\u4e00-\u9fff]", text))


def get_zh_g2p():
    global _zh_g2p
    if _zh_g2p is not None:
        return _zh_g2p
    try:
        from misaki import espeak, zh

        en_fb = espeak.EspeakG2P(language="en-us")

        def en_callable(text: str) -> str:
            ph, _ = en_fb(text)
            return ph

        _zh_g2p = zh.ZHG2P(version="1.1", en_callable=en_callable)
    except Exception:
        _zh_g2p = False
    return _zh_g2p


def pick_voice(requested: str, text: str) -> str:
    if not _voices:
        return requested or "zf_001"
    if requested in _voices:
        return requested
    cjk = has_cjk(text)
    if cjk:
        for candidate in ("zf_001", "zf_002", "zm_009"):
            if candidate in _voices:
                return candidate
        zh_list = [v for v in _voices if v.startswith(("zf_", "zm_"))]
        if zh_list:
            return zh_list[0]
    else:
        for candidate in ("af_maple", "af_sol", "bf_vale"):
            if candidate in _voices:
                return candidate
    return _voices[0]


def label_voice(voice_id: str) -> str:
    if voice_id in _custom_voices:
        return f"自定义音色：{voice_id}"
    if voice_id in VOICE_LABELS:
        return VOICE_LABELS[voice_id]
    if voice_id.startswith("zf_"):
        return f"中文女声 {voice_id[3:]}"
    if voice_id.startswith("zm_"):
        return f"中文男声 {voice_id[3:]}"
    return voice_id


class SpeechRequest(BaseModel):
    model: Optional[str] = "kokoro"
    input: str
    voice: Optional[str] = "zf_001"
    speed: Optional[float] = 1.0
    response_format: Optional[str] = "wav"


@app.on_event("startup")
def _warmup():
    try:
        get_kokoro()
        get_zh_g2p()
    except Exception as exc:
        print(f"[kokoro] warmup skipped: {exc}")


@app.get("/health")
def health():
    try:
        get_kokoro()
        return {"ok": True, "engine": "kokoro-onnx-v1.1-zh", "voices": len(_voices)}
    except Exception as exc:
        return JSONResponse(status_code=503, content={"ok": False, "error": str(exc)})


@app.get("/v1/models")
def list_models():
    return {
        "object": "list",
        "data": [{"id": "kokoro", "object": "model", "owned_by": "local"}],
    }


@app.get("/v1/audio/voices")
def list_voices():
    try:
        get_kokoro()
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc))

    return {"voices": [{"id": v, "name": label_voice(v)} for v in _voices]}


@app.post("/v1/audio/speech")
def create_speech(req: SpeechRequest):
    text = (req.input or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="input text is empty")

    try:
        kokoro = get_kokoro()
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc))

    requested_voice = (req.voice or "zf_001").strip()
    try:
        voice_arg = resolve_voice_style(kokoro, requested_voice, text)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    is_zh = requested_voice.startswith(("zf_", "zm_")) or has_cjk(text)
    speed = max(0.5, min(2.0, float(req.speed or 1.0)))
    config_exists = Path(os.environ.get("KOKORO_CONFIG", str(DEFAULT_CONFIG))).exists()

    try:
        if is_zh and config_exists:
            g2p = get_zh_g2p()
            if g2p:
                phonemes, _ = g2p(text)
                samples, sample_rate = kokoro.create(
                    phonemes,
                    voice=voice_arg,
                    speed=speed,
                    is_phonemes=True,
                )
            else:
                samples, sample_rate = kokoro.create(
                    text, voice=voice_arg, speed=speed, lang="cmn"
                )
        elif has_cjk(text):
            samples, sample_rate = kokoro.create(
                text, voice=voice_arg, speed=speed, lang="cmn"
            )
        else:
            samples, sample_rate = kokoro.create(
                text, voice=voice_arg, speed=speed, lang="en-us"
            )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Kokoro synthesis failed: {exc}")

    buf = io.BytesIO()
    sf.write(buf, samples, sample_rate, format="WAV", subtype="PCM_16")
    return Response(content=buf.getvalue(), media_type="audio/wav")


if __name__ == "__main__":
    host = os.environ.get("KOKORO_HOST", "127.0.0.1")
    port = int(os.environ.get("KOKORO_PORT", "8880"))
    uvicorn.run(app, host=host, port=port, log_level="warning")
