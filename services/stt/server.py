"""
Optional OpenAI-compatible local STT server powered by faster-whisper.
Endpoints:
  GET  /health
  GET  /v1/models
  POST /v1/audio/transcriptions   -> returns { "text": "..." }
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path
from typing import Optional

import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import JSONResponse

BASE_DIR = Path(__file__).resolve().parent
MODELS_DIR = BASE_DIR / "models"
MODELS_DIR.mkdir(parents=True, exist_ok=True)

DEFAULT_MODEL = os.environ.get("WHISPER_MODEL", "small")
AVAILABLE_MODELS = ["large-v3-turbo", "small", "base", "medium"]

app = FastAPI(title="Folio Local Faster-Whisper STT")
_model = None
_model_name = DEFAULT_MODEL
_device = "cpu"


def detect_device_and_compute() -> tuple[str, str]:
    forced = os.environ.get("WHISPER_DEVICE", "").strip().lower()
    if forced == "cpu":
        return "cpu", "int8"
    if forced == "cuda":
        return "cuda", "float16"
    try:
        import ctranslate2

        if ctranslate2.get_cuda_device_count() > 0:
            return "cuda", "float16"
    except Exception:
        pass
    return "cpu", "int8"


def get_model(requested_name: Optional[str] = None):
    global _model, _model_name, _device
    target = (requested_name or DEFAULT_MODEL).strip() or DEFAULT_MODEL
    if _model is not None and target == _model_name:
        return _model

    from faster_whisper import WhisperModel

    device, compute_type = detect_device_and_compute()
    try:
        _model = WhisperModel(
            target,
            device=device,
            compute_type=compute_type,
            download_root=str(MODELS_DIR),
        )
        _device = device
    except Exception:
        # Clean fallback to CPU int8 if CUDA runtime libs are missing
        _model = WhisperModel(
            target,
            device="cpu",
            compute_type="int8",
            download_root=str(MODELS_DIR),
        )
        _device = "cpu"
    _model_name = target
    return _model


@app.get("/health")
def health():
    return {
        "ok": True,
        "engine": "faster-whisper",
        "model": _model_name,
        "device": _device,
        "loaded": _model is not None,
    }


@app.get("/v1/models")
def list_models():
    ordered = list(dict.fromkeys([_model_name, *AVAILABLE_MODELS]))
    return {
        "object": "list",
        "data": [{"id": m, "object": "model", "owned_by": "local"} for m in ordered],
    }


def decode_audio_to_16k(path: str):
    """Decode any audio/webm/wav/mp3 file to 16kHz mono float32 numpy array (compatible with av 19+)."""
    import av
    import numpy as np

    chunks = []
    with av.open(path, mode="r") as container:
        stream = next((s for s in container.streams if s.type == "audio"), None)
        if stream is None:
            raise ValueError("No audio stream found in uploaded file")
        resampler = av.audio.resampler.AudioResampler(
            format="fltp", layout="mono", rate=16000
        )
        for frame in container.decode(stream):
            for out_frame in resampler.resample(frame):
                chunks.append(out_frame.to_ndarray()[0])
        for out_frame in resampler.resample(None):
            chunks.append(out_frame.to_ndarray()[0])
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    return np.concatenate(chunks).astype(np.float32)


@app.post("/v1/audio/transcriptions")
async def transcribe(
    file: UploadFile = File(...),
    model: str = Form(default=DEFAULT_MODEL),
    language: Optional[str] = Form(default="zh"),
):
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty audio file")

    suffix = Path(file.filename or "audio.webm").suffix or ".webm"
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            tmp.write(raw)
            tmp_path = tmp.name

        req_model = (model or "").strip()
        if req_model.startswith("Systran/faster-whisper-"):
            req_model = req_model.replace("Systran/faster-whisper-", "", 1)
        whisper = get_model(req_model if req_model in AVAILABLE_MODELS else DEFAULT_MODEL)
        audio_np = decode_audio_to_16k(tmp_path)
        lang = (language or "").strip() or None
        try:
            segments, _info = whisper.transcribe(
                audio_np,
                language=lang,
                vad_filter=True,
                beam_size=5,
            )
            text = "".join(seg.text for seg in segments).strip()
        except RuntimeError as rerr:
            err_msg = str(rerr).lower()
            if any(k in err_msg for k in ("cublas", "cudnn", "cuda")):
                # CUDA DLLs missing -> switch cleanly to CPU int8
                global _model, _device
                from faster_whisper import WhisperModel

                _model = WhisperModel(
                    _model_name,
                    device="cpu",
                    compute_type="int8",
                    download_root=str(MODELS_DIR),
                )
                _device = "cpu"
                segments, _info = _model.transcribe(
                    audio_np,
                    language=lang,
                    vad_filter=True,
                    beam_size=5,
                )
                text = "".join(seg.text for seg in segments).strip()
            else:
                raise
        return JSONResponse(content={"text": text})
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Whisper transcribe failed: {exc}")
    finally:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


if __name__ == "__main__":
    host = os.environ.get("WHISPER_HOST", "127.0.0.1")
    port = int(os.environ.get("WHISPER_PORT", "8000"))
    uvicorn.run(app, host=host, port=port, log_level="warning")
