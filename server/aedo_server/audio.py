"""Acabado del audio: silencios, volumen y formato."""

from __future__ import annotations

import io

import numpy as np
import soundfile as sf

MIME = {"mp3": "audio/mpeg", "wav": "audio/wav", "flac": "audio/flac", "opus": "audio/ogg", "pcm": "audio/pcm"}


def trim(x: np.ndarray, sr: int, head: float = 0.04, tail: float = 0.16) -> np.ndarray:
    """Recorta los silencios de los extremos: así todas las frases enlazan con la misma pausa."""
    if x.size == 0:
        return x
    win = max(1, int(sr * 0.01))
    n = len(x) // win
    if n < 3:
        return x
    rms = np.sqrt(np.mean(x[: n * win].reshape(n, win) ** 2, axis=1))
    loud = np.nonzero(rms > max(0.004, float(rms.max()) * 0.02))[0]
    if loud.size == 0:
        return x
    a = max(0, loud[0] * win - int(head * sr))
    b = min(len(x), (loud[-1] + 1) * win + int(tail * sr))
    y = x[a:b].copy()
    fade = min(len(y) // 4, int(sr * 0.006))
    if fade > 1:
        ramp = np.linspace(0, 1, fade, dtype=np.float32)
        y[:fade] *= ramp
        y[-fade:] *= ramp[::-1]
    return y


def level(x: np.ndarray, target: float = 0.075, ceiling: float = 0.96) -> np.ndarray:
    """Iguala el volumen entre voces y frases sin llegar a saturar."""
    if x.size == 0:
        return x
    voiced = np.abs(x) > 0.01
    rms = float(np.sqrt(np.mean(x[voiced] ** 2))) if voiced.any() else 0.0
    if rms < 1e-4:
        return x
    gain = min(target / rms, ceiling / max(1e-6, float(np.abs(x).max())), 6.0)
    return x * gain


def join(parts: list[np.ndarray], sr: int, gap: float = 0.12) -> np.ndarray:
    if len(parts) == 1:
        return parts[0]
    space = np.zeros(int(sr * gap), dtype=np.float32)
    out: list[np.ndarray] = []
    for i, p in enumerate(parts):
        if i:
            out.append(space)
        out.append(p)
    return np.concatenate(out) if out else np.zeros(0, dtype=np.float32)


def encode(x: np.ndarray, sr: int, fmt: str) -> bytes:
    x = np.clip(x, -1, 1)
    if fmt == "pcm":
        return (x * 32767).astype("<i2").tobytes()
    buf = io.BytesIO()
    if fmt == "mp3":
        # 0 es la mejor calidad y 1 la peor: con voz, 0,35 no se distingue del original.
        sf.write(buf, x, sr, format="MP3", subtype="MPEG_LAYER_III", compression_level=0.35, bitrate_mode="VARIABLE")
    elif fmt == "opus":
        sf.write(buf, x, sr, format="OGG", subtype="OPUS")
    else:
        sf.write(buf, x, sr, format=fmt.upper(), subtype="PCM_16")
    return buf.getvalue()
