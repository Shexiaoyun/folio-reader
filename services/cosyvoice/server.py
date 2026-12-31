"""
Optional OpenAI-compatible local zero-shot TTS server powered by CosyVoice2-0.5B.
Custom voices live in services/cosyvoice/voices/ as pairs:
  <voice_name>.wav (or .mp3)   -- 5~15s clean reference audio
  <voice_name>.txt             -- exact transcript spoken in the reference audio

Endpoints:
  GET  /health
  GET  /v1/models
  GET  /v1/audio/voices
  POST /v1/audio/speech        -> returns audio/wav (24kHz PCM_16)
"""

from __future__ import annotations

import io
import os
import sys
from pathlib import Path
from typing import List, Optional

import soundfile as sf
import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

BASE_DIR = Path(__file__).resolve().parent
MODELS_DIR = BASE_DIR / "models" / "CosyVoice2-0.5B"
VOICES_DIR = BASE_DIR / "voices"
REPO_DIR = BASE_DIR / "CosyVoice"

VOICES_DIR.mkdir(parents=True, exist_ok=True)

# Add cloned CosyVoice repo & Matcha-TTS to import path when installed
if REPO_DIR.exists():
    sys.path.insert(0, str(REPO_DIR))
    matcha_dir = REPO_DIR / "third_party" / "Matcha-TTS"
    if matcha_dir.exists():
        sys.path.insert(0, str(matcha_dir))

app = FastAPI(title="Folio Local CosyVoice2 TTS")
_cosy = None
_spk_cache: dict[str, tuple[int, str, str]] = {}
_synth_lock = None


def _get_synth_lock():
    global _synth_lock
    if _synth_lock is None:
        import threading

        _synth_lock = threading.Lock()
    return _synth_lock


def list_reference_voices() -> List[dict]:
    items = []
    if not VOICES_DIR.exists():
        return items
    seen = set()
    for fp in sorted(VOICES_DIR.iterdir()):
        if not fp.is_file():
            continue
        if fp.suffix.lower() not in (".wav", ".mp3", ".flac", ".m4a"):
            continue
        vid = fp.stem
        if vid in seen:
            continue
        seen.add(vid)
        txt_path = VOICES_DIR / f"{vid}.txt"
        has_prompt = txt_path.exists() and bool(txt_path.read_text(encoding="utf-8").strip())
        items.append(
            {
                "id": vid,
                "name": f"克隆音色：{vid}" + ("" if has_prompt else " (缺参考文本)"),
                "audioPath": str(fp),
                "hasPromptText": has_prompt,
            }
        )
    return items


def get_cosyvoice():
    global _cosy
    if _cosy is not None:
        return _cosy
    model_dir = Path(os.environ.get("COSYVOICE_MODEL_DIR", str(MODELS_DIR)))
    if not model_dir.exists():
        raise FileNotFoundError(f"CosyVoice2 model directory not found: {model_dir}")

    from cosyvoice.cli.cosyvoice import CosyVoice2

    # pyworld is only used by training-time compute_f0 inside processor.py
    if "pyworld" not in sys.modules:
        try:
            import pyworld  # noqa: F401
        except ImportError:
            import types

            sys.modules["pyworld"] = types.ModuleType("pyworld")

    # torchaudio 2.11+ defaults torchaudio.load to torchcodec; bridge cleanly via soundfile
    import torch
    import torchaudio

    def _soundfile_torchaudio_load(uri, *args, **kwargs):
        data, sr = sf.read(uri, dtype="float32", always_2d=True)
        return torch.from_numpy(data.T.copy()), sr

    torchaudio.load = _soundfile_torchaudio_load

    use_fp16 = torch.cuda.is_available()
    _cosy = CosyVoice2(str(model_dir), load_jit=False, load_trt=False, fp16=use_fp16)
    return _cosy


def _ensure_cached_speaker(cosy, voice_id: str, audio_path: str, prompt_text: str) -> str:
    """Cache reference speaker features in memory so repeated sentences skip re-encoding."""
    import hashlib

    mtime_ns = Path(audio_path).stat().st_mtime_ns
    prompt_hash = hashlib.md5(prompt_text.encode("utf-8")).hexdigest()[:12]
    spk_id = f"folio_{voice_id}_{prompt_hash}"
    cached = _spk_cache.get(voice_id)
    if cached and cached == (mtime_ns, prompt_hash, spk_id):
        return spk_id

    cosy.add_zero_shot_spk(prompt_text, audio_path, spk_id)
    _spk_cache[voice_id] = (mtime_ns, prompt_hash, spk_id)
    return spk_id


class SpeechRequest(BaseModel):
    model: Optional[str] = "cosyvoice2"
    input: str
    voice: Optional[str] = ""
    speed: Optional[float] = 1.0
    response_format: Optional[str] = "wav"


@app.get("/health")
def health():
    voices = list_reference_voices()
    model_exists = Path(os.environ.get("COSYVOICE_MODEL_DIR", str(MODELS_DIR))).exists()
    return {
        "ok": model_exists,
        "engine": "cosyvoice2",
        "loaded": _cosy is not None,
        "voices": len(voices),
    }


@app.get("/v1/models")
def list_models():
    return {
        "object": "list",
        "data": [{"id": "cosyvoice2", "object": "model", "owned_by": "local"}],
    }


@app.get("/v1/audio/voices")
def list_voices():
    return {"voices": [{"id": v["id"], "name": v["name"]} for v in list_reference_voices()]}


@app.post("/v1/audio/speech")
def create_speech(req: SpeechRequest):
    text = (req.input or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="input text is empty")

    voices = list_reference_voices()
    if not voices:
        raise HTTPException(
            status_code=400,
            detail="尚未添加参考音色，请在设置 → CosyVoice2 中上传 5~15 秒参考音频及对应文字。",
        )

    requested = (req.voice or "").strip()
    if requested:
        chosen = next((v for v in voices if v["id"] == requested), None)
        if chosen is None:
            available = ", ".join(v["id"] for v in voices)
            raise HTTPException(
                status_code=400,
                detail=f"未找到参考音色「{requested}」，当前可用音色：{available}",
            )
    else:
        chosen = voices[0]
    audio_path = chosen["audioPath"]
    txt_path = VOICES_DIR / f"{chosen['id']}.txt"
    prompt_text = txt_path.read_text(encoding="utf-8").strip() if txt_path.exists() else ""

    try:
        import numpy as np

        with _get_synth_lock():
            cosy = get_cosyvoice()
            speed = max(0.5, min(2.0, float(req.speed or 1.0)))

            chunks = []
            if prompt_text:
                spk_id = _ensure_cached_speaker(cosy, chosen["id"], audio_path, prompt_text)
                generator = cosy.inference_zero_shot(
                    text, "", "", zero_shot_spk_id=spk_id, stream=False, speed=speed
                )
            else:
                generator = cosy.inference_cross_lingual(
                    text, audio_path, stream=False, speed=speed
                )

            for out in generator:
                wav_tensor = out["tts_speech"]
                chunks.append(wav_tensor.squeeze(0).cpu().numpy())

        if not chunks:
            raise RuntimeError("CosyVoice2 returned empty audio")

        samples = np.concatenate(chunks, axis=-1)
        buf = io.BytesIO()
        sf.write(buf, samples, cosy.sample_rate, format="WAV", subtype="PCM_16")
        return Response(content=buf.getvalue(), media_type="audio/wav")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"CosyVoice2 synthesis failed: {exc}")


if __name__ == "__main__":
    host = os.environ.get("COSYVOICE_HOST", "127.0.0.1")
    port = int(os.environ.get("COSYVOICE_PORT", "9880"))
    uvicorn.run(app, host=host, port=port, log_level="warning")
