"""De un texto a su audio: lo que comparten una frase suelta y un libro entero."""

from __future__ import annotations

import numpy as np

from .audio import join
from .engines import Job, Manager
from .spoken import aloud
from .text import split


def ask(manager: Manager, text: str, engine: str, voice: dict, lang: str, priority: int) -> list[Job]:
    # Unos puntos suspensivos o un asterisco no se leen: son silencio.
    return [manager.submit(t, engine, voice, lang, priority) for t in split(aloud(text, lang)) if any(c.isalnum() for c in t)]


def finish(jobs: list[Job], pause: float) -> tuple[np.ndarray, int]:
    sr = jobs[0].sample_rate if jobs else 24000
    # Lo que un narrador calla después de la frase. Va dentro del audio para que suene igual sin conexión o en un MP3.
    x = np.concatenate([join([j.audio for j in jobs], sr), np.zeros(int(sr * pause), dtype=np.float32)])
    if len(x) < sr // 5:
        x = np.concatenate([x, np.zeros(sr // 5 - len(x), dtype=np.float32)])
    return x, sr
